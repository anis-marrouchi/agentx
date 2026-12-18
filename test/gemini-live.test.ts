import { describe, expect, it } from "vitest"
import type { WsLike } from "../src/voice/live/qwen-live"
import { GEMINI_LIVE_DUPLEX_MODEL, GEMINI_LIVE_URL, GEMINI_TOOL_RULES, GeminiLive, GeminiLiveError } from "../src/voice/live/gemini-live"
import { LiveSession, type OrbSocket } from "../src/voice/live/session"
import { geminiConfigOf, liveSessionFactory, testLive } from "../src/daemon/voice-live-wiring"
import { daemonConfigSchema } from "../src/daemon/config"

// #3449: Gemini Live Duplex 1 as a live engine, against a fake Live Interactions socket.

const KEY = "AIza-gemini-secret-3449"
const GCFG = { apiKey: KEY, model: GEMINI_LIVE_DUPLEX_MODEL }

class FakeGemini implements WsLike {
  readyState = 0
  sent: any[] = []
  onopen: WsLike["onopen"] = null
  onmessage: WsLike["onmessage"] = null
  onerror: WsLike["onerror"] = null
  onclose: WsLike["onclose"] = null
  constructor(readonly url: string, readonly headers: Record<string, string>, private auto: "ok" | "refuse-key" | "rate" | "binary" = "ok") {
    queueMicrotask(() => {
      if (auto === "refuse-key") { this.onclose?.({ code: 1008, reason: `API key not valid: ${KEY}` }); return }
      this.readyState = 1
      this.onopen?.({})
    })
  }
  send(data: string) {
    const ev = JSON.parse(data)
    this.sent.push(ev)
    if (ev.event_type === "interaction.create") {
      if (this.auto === "ok") this.emit({ event_type: "interaction.created", interaction: { id: "i-1" } })
      if (this.auto === "binary") {
        const bytes = new TextEncoder().encode(JSON.stringify({ event_type: "interaction.created", interaction: { id: "i-1" } }))
        this.onmessage?.({ data: bytes.buffer })
      }
      if (this.auto === "rate") this.emit({ event_type: "error", error: { code: "RESOURCE_EXHAUSTED", message: "Quota exceeded" } })
    }
  }
  close() { if (this.readyState === 3) return; this.readyState = 3; queueMicrotask(() => this.onclose?.({ code: 1000, reason: "" })) }
  emit(ev: unknown) { this.onmessage?.({ data: JSON.stringify(ev) }) }
  of(type: string) { return this.sent.filter((e) => e.event_type === type) }
}

class FakeOrb implements OrbSocket {
  out: Array<string | Buffer> = []
  private handlers: Record<string, Function[]> = {}
  send(d: string | Buffer) { this.out.push(d) }
  close() {}
  on(event: string, fn: Function) { (this.handlers[event] ??= []).push(fn) }
  get events(): any[] { return this.out.filter((x) => typeof x === "string").map((x) => JSON.parse(x as string)) }
  get audio(): Buffer[] { return this.out.filter((x) => Buffer.isBuffer(x)) as Buffer[] }
}

const wait = (ms = 0) => new Promise((r) => setTimeout(r, ms))
const b64 = (bytes: number[]) => Buffer.from(bytes).toString("base64")

const cfg = (voice?: unknown) => daemonConfigSchema.parse({
  node: { id: "n", name: "n", defaultAgent: "coder" },
  agents: { coder: { name: "Coder", tier: "claude-code", workspace: "/tmp" } },
  ...(voice ? { voice } : {}),
})
const onGemini = cfg({ jobs: { live: { provider: "gemini" } } })

describe("Gemini Live client", () => {
  it("opens Live Interactions with the key in the header only, Duplex 1, a 16 kHz mic and two tools", async () => {
    let made!: FakeGemini
    const g = new GeminiLive({ ...GCFG, instructions: "You are Coder." }, {}, (u, h) => (made = new FakeGemini(u, h)))
    await g.open()
    expect(made.url).toBe(GEMINI_LIVE_URL)
    expect(made.url).not.toContain(KEY)
    expect(made.headers).toEqual({ "x-goog-api-key": KEY })
    const create = made.sent[0]
    expect(create).toMatchObject({
      event_type: "interaction.create", model: "gemini-live-duplex-1", store: false,
      generation_config: { audio_config: { input_stream: "audio/pcm;rate=16000" } },
    })
    // The live endpoint takes the voice only as a one-element list (a flat object is refused).
    expect(create.generation_config.speech_config).toEqual([{ voice: "Fola" }])
    expect((made as any).binaryType).toBe("arraybuffer")
    expect(create.system_instruction).toContain("You are Coder.")
    expect(create.tools.map((t: any) => t.name)).toEqual(["hand_over", "task_news"])
    g.close()
    expect(made.of("interaction.disconnect")).toHaveLength(1)
  })

  it("opens when Gemini sends its events as binary frames", async () => {
    let made!: FakeGemini
    const g = new GeminiLive(GCFG, {}, (u, h) => {
      made = new FakeGemini(u, h, "binary")
      return made
    })
    await g.open()
    expect(made.of("interaction.create")).toHaveLength(1)
    g.close()
  })

  it("a refused key and a rate limit are said in words, without the key", async () => {
    const e = await new GeminiLive(GCFG, {}, (u, h) => new FakeGemini(u, h, "refuse-key")).open().catch((x) => x)
    expect(e).toBeInstanceOf(GeminiLiveError)
    expect(e.kind).toBe("auth")
    expect(e.message).not.toContain(KEY)
    const r = await new GeminiLive(GCFG, {}, (u, h) => new FakeGemini(u, h, "rate")).open().catch((x) => x)
    expect(r.kind).toBe("rate")
  })

  it("relays audio and final words, and says a cut-in on the person's first interim words", async () => {
    let made!: FakeGemini
    const heard: string[] = [], said: string[] = [], audio: Buffer[] = []
    let cuts = 0
    const g = new GeminiLive(GCFG, { audio: (b) => audio.push(b), userSpeech: (t) => heard.push(t), voiceSpeech: (t) => said.push(t), cutIn: () => cuts++ }, (u, h) => (made = new FakeGemini(u, h)))
    await g.open()
    g.sendAudio(Buffer.from([1, 2]))
    expect(made.sent.at(-1)).toEqual({ event_type: "input.audio.append", data: b64([1, 2]) })
    made.emit({ event_type: "output.audio.append", data: b64([9, 8]) })
    expect(audio).toEqual([Buffer.from([9, 8])])
    made.emit({ event_type: "output.transcript.delta", source: "model", transcription_type: "final", text: "Hello." })
    made.emit({ event_type: "output.transcript.delta", source: "user", transcription_type: "interim", text: "wai" })
    made.emit({ event_type: "output.transcript.delta", source: "user", transcription_type: "final", text: "wait" })
    expect(said).toEqual(["Hello."])
    expect(heard).toEqual(["wait"])
    expect(cuts).toBe(1)
    g.close()
  })

  it("hands a task over as a call, answers it with the result, and keeps later words as news", async () => {
    let made!: FakeGemini
    const handed: string[] = []
    const g = new GeminiLive(GCFG, { delegation: (d) => handed.push(`${d.id}: ${d.summary}`) }, (u, h) => (made = new FakeGemini(u, h)))
    await g.open()
    made.emit({ event_type: "function_call", call_id: "c1", name: "hand_over", arguments: { task: "open PRs?" } })
    expect(handed).toEqual(["c1: open PRs?"])
    g.sendResult("c1", "Two PRs are open.")
    expect(made.of("function_result").at(-1)).toEqual({ event_type: "function_result", call_id: "c1", name: "hand_over", is_error: false, result: "Two PRs are open." })
    // The call is answered: more words wait for task_news.
    g.sendResult("c1", "One needs review.")
    g.sendCommentary("Build is green.")
    made.emit({ event_type: "function_call", call_id: "n1", name: "task_news", arguments: {} })
    expect(made.of("function_result").at(-1)).toMatchObject({ call_id: "n1", name: "task_news", result: "One needs review. Build is green." })
    // A task_news call with nothing waiting is answered when news comes.
    made.emit({ event_type: "function_call", call_id: "n2", name: "task_news", arguments: {} })
    expect(made.of("function_result").some((e) => e.call_id === "n2")).toBe(false)
    g.sendText("The deploy finished.")
    expect(made.of("function_result").at(-1)).toMatchObject({ call_id: "n2", result: "The deploy finished." })
    g.close()
  })

  it("sends silence while the mic is quiet, so the session does not time out", async () => {
    let made!: FakeGemini
    const g = new GeminiLive(GCFG, {}, (u, h) => (made = new FakeGemini(u, h)))
    await g.open()
    await wait(600)
    const silence = made.of("input.audio.append")
    expect(silence.length).toBeGreaterThanOrEqual(1)
    expect(Buffer.from(silence[0].data, "base64").every((b) => b === 0)).toBe(true)
    g.close()
  })
})

describe("the owner comes first while agent updates stream in (#3510)", () => {
  const user = (made: FakeGemini, text: string, kind = "interim") =>
    made.emit({ event_type: "output.transcript.delta", source: "user", transcription_type: kind, text })
  const news = (made: FakeGemini, id: string) => made.emit({ event_type: "function_call", call_id: id, name: "task_news", arguments: {} })
  const resultOf = (made: FakeGemini, id: string) => made.of("function_result").filter((e) => e.call_id === id)

  it("holds the agent's steps while the person talks, lets the voice answer, then gives every held step", async () => {
    let made!: FakeGemini
    let now = 1_000_000
    const notes: string[] = []
    const g = new GeminiLive(GCFG, { note: (m) => notes.push(m) }, (u, h) => (made = new FakeGemini(u, h)), () => now)
    await g.open()
    // The voice is following the run: a task_news call waits for the next step.
    news(made, "n1")
    // The person cuts in; steps keep landing while they talk.
    user(made, "wait, what about")
    g.sendProgress("Reading a web page.")
    now += 300
    g.sendProgress("Using the browser.")
    user(made, "wait, what about the build?", "final")
    // Nothing reaches the voice while the person talks: the mic's words go first.
    expect(resultOf(made, "n1")).toHaveLength(0)
    now += 900
    // The voice answers the person (its speech after their words) ...
    made.emit({ event_type: "output.audio.append", data: Buffer.alloc(48 * 500).toString("base64") })
    made.emit({ event_type: "output.transcript.delta", source: "model", transcription_type: "final", text: "The build is green." })
    g.sendProgress("Clicked New game")
    expect(resultOf(made, "n1")).toHaveLength(0)
    // ... and once its answer is over, the held steps go, none dropped.
    now += 2_000
    await wait(300)
    const r = resultOf(made, "n1")
    expect(r).toHaveLength(1)
    expect(r[0].result).toContain("Reading a web page.")
    expect(r[0].result).toContain("Using the browser.")
    expect(r[0].result).toContain("Clicked New game")
    expect(notes.some((n) => /held 3 update/.test(n))).toBe(true)
    g.close()
  })

  it("a task_news call while the person talks waits, and gets the news once the hold ends", async () => {
    let made!: FakeGemini
    let now = 1_000_000
    const g = new GeminiLive(GCFG, {}, (u, h) => (made = new FakeGemini(u, h)), () => now)
    await g.open()
    g.sendProgress("Step one.")
    user(made, "hold on")
    // The voice asks for news while the person talks: not answered with the news.
    news(made, "n1")
    expect(resultOf(made, "n1")).toHaveLength(0)
    // The person never gets an answer from the voice: the hold has a limit.
    now += 9_000
    await wait(300)
    expect(resultOf(made, "n1")[0]?.result).toBe("Step one.")
    g.close()
  })

  it("a task's result from before the person spoke waits for their turn; the answer to their own words goes at once", async () => {
    let made!: FakeGemini
    let now = 1_000_000
    const g = new GeminiLive(GCFG, {}, (u, h) => (made = new FakeGemini(u, h)), () => now)
    await g.open()
    made.emit({ event_type: "function_call", call_id: "old", name: "hand_over", arguments: { task: "run the tests" } })
    now += 5_000
    user(made, "open the board")
    made.emit({ event_type: "function_call", call_id: "mine", name: "hand_over", arguments: { task: "open the board" } })
    g.sendResult("old", "All tests pass.")
    g.sendResult("mine", "The board is open.")
    expect(resultOf(made, "old")).toHaveLength(0)
    expect(resultOf(made, "mine")[0]?.result).toBe("The board is open.")
    now += 3_000
    await wait(300)
    expect(resultOf(made, "old")[0]?.result).toBe("All tests pass.")
    g.close()
  })

  it("steps the voice did not ask for are never dropped: many are given whole, repeats counted, to sum up", async () => {
    let made!: FakeGemini
    const g = new GeminiLive(GCFG, {}, (u, h) => (made = new FakeGemini(u, h)))
    await g.open()
    for (let i = 1; i <= 9; i++) g.sendProgress(`Step ${i}.`)
    g.sendProgress("Using the browser.")
    g.sendProgress("Using the browser.")
    news(made, "n1")
    const r = resultOf(made, "n1")[0].result as string
    for (let i = 1; i <= 9; i++) expect(r).toContain(`Step ${i}.`)
    expect(r).toContain("Using the browser. (2 times)")
    expect(r).toMatch(/11 updates/)
    g.close()
  })

  it("the voice is told the person comes first", () => {
    expect(GEMINI_TOOL_RULES).toMatch(/user comes first/i)
  })
})

describe("a Gemini live talk", () => {
  it("opens only with its key, and the factory runs the talk on Gemini", async () => {
    expect(geminiConfigOf(onGemini, () => null)).toEqual({ refuse: expect.stringMatching(/Gemini Live needs its key/) })
    expect(geminiConfigOf(onGemini, () => KEY)).toEqual({ apiKey: KEY, model: GEMINI_LIVE_DUPLEX_MODEL })
    let made!: FakeGemini
    const make = liveSessionFactory({ config: () => onGemini, askUrl: "http://127.0.0.1:1/ask", usage: { record: () => {} } as any, log: () => {}, keyOf: () => KEY, ws: (u, h) => (made = new FakeGemini(u, h)) })
    const s = make(new FakeOrb(), { url: "/voice/live" }) as LiveSession
    expect(await s.start()).toBe(true)
    expect(made.url).toBe(GEMINI_LIVE_URL)
    expect(made.sent[0].system_instruction).toContain("Coder")
    s.stop("close_requested")
    const noKey = liveSessionFactory({ config: () => onGemini, askUrl: "", usage: {} as any, log: () => {}, keyOf: () => null })
    expect(noKey(new FakeOrb(), { url: "/voice/live" })).toEqual({ refuse: expect.stringMatching(/Gemini Live needs its key/) })
  })

  // #3476: Gemini told Anis "I cannot see your screen" and handed no 2048 move over.
  it("#3476: the voice is told it sees and acts on the screen, and hand_over says so", async () => {
    let made!: FakeGemini
    const make = liveSessionFactory({ config: () => onGemini, askUrl: "http://127.0.0.1:1/ask", usage: { record: () => {} } as any, log: () => {}, keyOf: () => KEY, ws: (u, h) => (made = new FakeGemini(u, h)) })
    const s = make(new FakeOrb(), { url: "/voice/live" }) as LiveSession
    expect(await s.start()).toBe(true)
    const open = made.sent[0]
    expect(open.system_instruction).toMatch(/You can see and act on the user's screen through your agent run/)
    expect(open.system_instruction).toMatch(/Never say you cannot see or act on the screen\. Hand every screen request over/)
    const handOver = open.tools.find((t: any) => t.name === "hand_over")
    expect(handOver.description).toMatch(/sees and acts on the user's screen[^:]*play games\): hand every screen request over here/)
    s.stop("close_requested")
  })

  it("the Test button opens and closes a Gemini session", async () => {
    expect(await testLive(onGemini, (u, h) => new FakeGemini(u, h), () => KEY)).toEqual({ ok: true })
    expect(await testLive(onGemini, (u, h) => new FakeGemini(u, h, "refuse-key"), () => KEY)).toEqual({ ok: false, error: "Gemini Live refused the key." })
    expect(await testLive(onGemini, undefined, () => null)).toEqual({ ok: false, error: expect.stringMatching(/needs its key/) })
  })

  it("the orb drops its queue on a cut-in, and a task's whole answer goes back in one result", async () => {
    let made!: FakeGemini
    const orb = new FakeOrb()
    const s = new LiveSession(orb, {
      gemini: GCFG, agent: "coder", usage: { record: () => {} } as any, log: () => {},
      ask: async () => "Three issues are open. The oldest is a week old.",
      ws: (u, h) => (made = new FakeGemini(u, h)),
    })
    expect(await s.start()).toBe(true)
    made.emit({ event_type: "output.audio.append", data: b64(new Array(4800).fill(1)) })
    made.emit({ event_type: "output.transcript.delta", source: "user", transcription_type: "interim", text: "st" })
    expect(orb.events).toContainEqual({ type: "flush" })
    made.emit({ event_type: "function_call", call_id: "c1", name: "hand_over", arguments: { task: "how many issues?" } })
    await wait(30)
    const results = made.of("function_result").filter((e) => e.call_id === "c1")
    expect(results).toHaveLength(1)
    expect(results[0].result).toContain("Three issues are open. The oldest is a week old.")
    s.stop("close_requested")
  })

  it("#3410: \"scroll down\" is done at once with no agent run; other work still goes to the agent", async () => {
    let made!: FakeGemini
    const asked: string[] = [], seen: string[][] = []
    const s = new LiveSession(new FakeOrb(), {
      gemini: GCFG, agent: "coder", usage: { record: () => {} } as any, log: () => {},
      ask: async (_a, m) => { asked.push(m); return "Two PRs wait." },
      instant: async (words) => { seen.push(words); return words.some((w) => /^scroll down$/i.test(w)) ? "Done: scroll down." : null },
      ws: (u, h) => (made = new FakeGemini(u, h)),
    })
    expect(await s.start()).toBe(true)
    made.emit({ event_type: "output.transcript.delta", source: "user", transcription_type: "final", text: "scroll down" })
    made.emit({ event_type: "function_call", call_id: "c1", name: "hand_over", arguments: { task: "Scroll the feed down" } })
    await wait(30)
    expect(seen[0]).toEqual(["Scroll the feed down", "scroll down"])
    expect(made.of("function_result").find((e) => e.call_id === "c1")?.result).toContain("Done: scroll down.")
    expect(asked).toEqual([])
    made.emit({ event_type: "function_call", call_id: "c2", name: "hand_over", arguments: { task: "which PRs wait?" } })
    await wait(30)
    expect(asked).toHaveLength(1)
    expect(made.of("function_result").find((e) => e.call_id === "c2")?.result).toContain("Two PRs wait.")
    s.stop("close_requested")
  })

  it("#3476: a finished answer goes back at once while Gemini is still talking, not after a 60 s hold", async () => {
    let made!: FakeGemini
    const logs: string[] = []
    const s = new LiveSession(new FakeOrb(), {
      gemini: GCFG, agent: "coder", usage: { record: () => {} } as any, log: (l) => logs.push(l),
      ask: async () => "The game is open.",
      ws: (u, h) => (made = new FakeGemini(u, h)),
    })
    expect(await s.start()).toBe(true)
    // 10 s of the voice's audio just arrived: the floor is the voice's for 10 s.
    made.emit({ event_type: "output.audio.append", data: Buffer.alloc(48 * 10_000).toString("base64") })
    made.emit({ event_type: "function_call", call_id: "c1", name: "hand_over", arguments: { task: "open 2048" } })
    await wait(30)
    expect(made.of("function_result").filter((e) => e.call_id === "c1")).toHaveLength(1)
    expect(logs.some((l) => l.includes("held a part"))).toBe(false)
    s.stop("close_requested")
  })

  it("AC6: a Gemini talk opens knowing the agent, its memory, its owner and the chat, and answers without checking first", async () => {
    const withPrompt = daemonConfigSchema.parse({
      node: { id: "n", name: "n", defaultAgent: "coder" },
      agents: { coder: { name: "Coder", tier: "claude-code", workspace: "/tmp", systemPrompt: "You are Coder.\n\nYou build AgentX for Noqta." } },
      voice: { jobs: { live: { provider: "gemini" } } },
    })
    const history = [
      { role: "user" as const, content: "What did we ship today?" },
      { role: "assistant" as const, content: "On it, checking." },
      { role: "user" as const, content: "And the voice PR?" },
      { role: "assistant" as const, content: "PR 3451 is a draft waiting on the Gemini key." },
    ]
    const queries: string[] = []
    let made!: FakeGemini
    const make = liveSessionFactory({
      config: () => withPrompt, askUrl: "", usage: { record: () => {} } as any, log: () => {}, keyOf: () => KEY,
      chat: () => ({ history, record: () => {} }),
      memory: (agent, q) => { queries.push(`${agent}: ${q}`); return "- Anis prefers short answers." },
      ws: (u, h) => (made = new FakeGemini(u, h)),
    })
    const s = make(new FakeOrb(), { url: "/voice/live" }) as LiveSession
    expect(await s.start()).toBe(true)
    const sys: string = made.sent[0].system_instruction
    expect(sys).toContain("You build AgentX for Noqta.") // the whole prompt, not its first paragraph
    expect(sys).toContain("your owner, the person you work for")
    expect(sys).toContain("Anis prefers short answers.")
    expect(queries).toEqual(["coder: What did we ship today? And the voice PR?"])
    expect(sys).toContain("YOU: PR 3451 is a draft waiting on the Gemini key.")
    expect(sys).toContain("answer from them at once")
    expect(sys).not.toContain("Never answer those from memory")
    expect(sys).not.toContain("so ask again")
    s.stop("close_requested")
  })

  it("AC5: Gemini talks, the chosen agent does the work on its own Claude model", async () => {
    const two = daemonConfigSchema.parse({
      node: { id: "n", name: "n", defaultAgent: "coder" },
      agents: { coder: { name: "Coder", tier: "claude-code", workspace: "/tmp" }, pm: { name: "Pm", tier: "claude-code", workspace: "/tmp" } },
      voice: { jobs: { live: { provider: "gemini" } } },
    })
    const runs: Array<{ agent: string; message: string; opts?: { model?: string } }> = []
    const claude = {
      ask: async (agent: string, message: string, on: { onText: (d: string) => void }, _s: AbortSignal, opts?: { model?: string }) => {
        runs.push({ agent, message, opts })
        on.onText("Pm says two PRs wait for review.")
        return "Pm says two PRs wait for review."
      },
    } as any
    let made!: FakeGemini
    const make = liveSessionFactory({ config: () => two, askUrl: "http://127.0.0.1:1/ask", usage: { record: () => {} } as any, log: () => {}, keyOf: () => KEY, claude, ws: (u, h) => (made = new FakeGemini(u, h)) })
    const s = make(new FakeOrb(), { url: "/voice/live?agent=pm" }) as LiveSession
    expect(await s.start()).toBe(true)
    expect(made.url).toBe(GEMINI_LIVE_URL)
    made.emit({ event_type: "function_call", call_id: "c1", name: "hand_over", arguments: { task: "which PRs wait for review?" } })
    await wait(30)
    expect(runs).toHaveLength(1)
    expect(runs[0].agent).toBe("pm")
    expect(runs[0].message).toContain("which PRs wait for review?")
    expect(runs[0].opts?.model).toBeUndefined()
    expect(made.of("function_result").find((e) => e.call_id === "c1")?.result).toContain("two PRs wait for review")
    s.stop("close_requested")
  })
})
