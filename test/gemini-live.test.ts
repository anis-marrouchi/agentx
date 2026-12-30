import { describe, expect, it, vi } from "vitest"
import type { WsLike } from "../src/voice/live/qwen-live"
import { GEMINI_LIVE_DUPLEX_MODEL, GEMINI_LIVE_URL, GEMINI_SCREEN_RULE, GEMINI_TOOL_RULES, GeminiLive, GeminiLiveError, HELD_NEWS, NOT_A_SCREEN_ACTION, STILL_RUNNING_NEWS } from "../src/voice/live/gemini-live"
import { ALREADY_ANSWERED, answersUnchecked, GUARD_RESULT_PREFIX, LiveSession, onlyClaims, smallTalk, STOPPED_RESULT, STOPPED_SAID, type OrbSocket } from "../src/voice/live/session"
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
  it("opens Live Interactions with the key in the header only, Duplex 1, a 16 kHz mic and its five tools", async () => {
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
    expect(create.tools.map((t: any) => t.name)).toEqual(["hand_over", "screen", "camera", "task_news", "received", "tell_run"])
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

  it("#3533: deltas without a source go by the source their transcript started with", async () => {
    let made!: FakeGemini
    const heard: string[] = [], said: string[] = [], notes: string[] = []
    let cuts = 0
    const g = new GeminiLive(GCFG, { userSpeech: (t) => heard.push(t), voiceSpeech: (t) => said.push(t), cutIn: () => cuts++, note: (m) => notes.push(m) }, (u, h) => (made = new FakeGemini(u, h)))
    await g.open()
    made.emit({ event_type: "output.transcript.start", transcript_id: "u1", source: "user" })
    made.emit({ event_type: "output.transcript.start", transcript_id: "m1", stream_id: "s", source: "model" })
    made.emit({ event_type: "output.transcript.delta", transcript_id: "u1", transcription_type: "interim", text: "in text" })
    made.emit({ event_type: "output.transcript.delta", transcript_id: "u1", transcription_type: "final", text: "In TextEdit, double-click banana." })
    made.emit({ event_type: "output.transcript.delta", transcript_id: "m1", transcription_type: "final", text: "On it." })
    expect(heard).toEqual(["In TextEdit, double-click banana."])
    expect(said).toEqual(["On it."])
    expect(cuts).toBe(1)
    expect(notes.some((n) => n.startsWith("first event output.transcript.delta/user/final"))).toBe(true)
    g.close()
  })

  it("uses the last interim words when no final ones came before the voice answers, and logs each event shape once (#3476)", async () => {
    let made!: FakeGemini
    const heard: string[] = [], notes: string[] = []
    const marks: unknown[] = []
    const g = new GeminiLive(GCFG, { userSpeech: (t, s) => { heard.push(t); marks.push(s) }, note: (m) => notes.push(m) }, (u, h) => (made = new FakeGemini(u, h)))
    await g.open()
    made.emit({ event_type: "output.transcript.delta", source: "user", transcription_type: "interim", text: "play" })
    made.emit({ event_type: "output.transcript.delta", source: "user", transcription_type: "interim", text: "play 2048" })
    expect(heard).toEqual([])
    made.emit({ event_type: "output.audio.append", data: b64([1]) })
    expect(heard).toEqual(["play 2048"])
    // Marked as a stand-in, with the time of the last interim words (not of the answer).
    expect(marks[0]).toMatchObject({ standIn: true })
    expect(typeof (marks[0] as { heardAt: number }).heardAt).toBe("number")
    // Only once: the next answer has no interim words left to give.
    made.emit({ event_type: "output.audio.append", data: b64([2]) })
    expect(heard).toEqual(["play 2048"])
    // An empty final event does not drop the interim words.
    made.emit({ event_type: "output.transcript.delta", source: "user", transcription_type: "interim", text: "go left" })
    made.emit({ event_type: "output.transcript.delta", source: "user", transcription_type: "final", text: "" })
    made.emit({ event_type: "output.audio.append", data: b64([3]) })
    expect(heard).toEqual(["play 2048", "go left"])
    // With final words the interim ones are dropped, not repeated.
    made.emit({ event_type: "output.transcript.delta", source: "user", transcription_type: "interim", text: "ok" })
    made.emit({ event_type: "output.transcript.delta", source: "user", transcription_type: "final", text: "okay" })
    made.emit({ event_type: "output.audio.append", data: b64([4]) })
    expect(heard).toEqual(["play 2048", "go left", "okay"])
    expect(notes.filter((n) => n.startsWith("first event output.transcript.delta/user/interim"))).toHaveLength(1)
    expect(notes.some((n) => n.includes("used the last interim words"))).toBe(true)
    expect(notes.join("\n")).not.toContain("play 2048")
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
    expect(made.of("function_result").at(-1)).toMatchObject({ call_id: "n1", name: "task_news", result: expect.stringMatching(/^\[\d\d:\d\d:\d\d\] One needs review\. \[\d\d:\d\d:\d\d\] Build is green\.$/) })
    // A task_news call with nothing waiting is answered when news comes.
    made.emit({ event_type: "function_call", call_id: "n2", name: "task_news", arguments: {} })
    expect(made.of("function_result").some((e) => e.call_id === "n2")).toBe(false)
    g.sendText("The deploy finished.")
    expect(made.of("function_result").at(-1)).toMatchObject({ call_id: "n2", result: expect.stringMatching(/^\[\d\d:\d\d:\d\d\] The deploy finished\.$/) })
    g.close()
  })

  it("#3510, #3476: a task_news call made while the person speaks stays open and gets the news on release", async () => {
    vi.useFakeTimers()
    try {
      let made!: FakeGemini
      const g = new GeminiLive(GCFG, {}, (u, h) => (made = new FakeGemini(u, h)))
      await g.open()
      g.hold(true)
      g.sendCommentary("Step 1: opened the page.")
      made.emit({ event_type: "function_call", call_id: "n1", name: "task_news", arguments: {} })
      expect(made.of("function_result").some((e) => e.call_id === "n1")).toBe(false)
      // A second call while held: the first gets the "talking" answer, not the news.
      made.emit({ event_type: "function_call", call_id: "n2", name: "task_news", arguments: {} })
      expect(made.of("function_result").at(-1)).toMatchObject({ call_id: "n1", result: HELD_NEWS })
      // 12 s in, still held: closed now, Gemini would not call again (live-95e667c7).
      vi.advanceTimersByTime(20_000)
      expect(made.of("function_result").some((e) => e.call_id === "n2")).toBe(false)
      g.hold(false)
      expect(made.of("function_result").at(-1)).toMatchObject({ call_id: "n2", result: expect.stringContaining("Step 1: opened the page.") })
      // A hold that never ends does not keep a call open forever.
      g.hold(true)
      made.emit({ event_type: "function_call", call_id: "n3", name: "task_news", arguments: {} })
      vi.advanceTimersByTime(60_000)
      expect(made.of("function_result").at(-1)).toMatchObject({ call_id: "n3", result: HELD_NEWS })
      g.close()
    } finally {
      vi.useRealTimers()
    }
  })

  describe("#3620, #3476: a slow hand_over stays open and its result is its answer", () => {
    const opened = async () => {
      let made!: FakeGemini
      const g = new GeminiLive(GCFG, {}, (u, h) => (made = new FakeGemini(u, h)))
      await g.open()
      return { g, made: () => made }
    }

    it("a result 87 s later is the call's one answer: nothing is sent on it before or after", async () => {
      vi.useFakeTimers()
      try {
        const { g, made } = await opened()
        made().emit({ event_type: "function_call", call_id: "c1", name: "hand_over", arguments: { task: "what version is deployed" } })
        vi.advanceTimersByTime(87_000)
        expect(made().of("function_result")).toHaveLength(0)
        g.sendResult("c1", "0.466.0 is deployed.")
        vi.advanceTimersByTime(60_000)
        const answers = made().of("function_result").filter((e) => e.call_id === "c1")
        expect(answers).toEqual([{ event_type: "function_result", call_id: "c1", name: "hand_over", is_error: false, result: "0.466.0 is deployed." }])
        g.close()
      } finally {
        vi.useRealTimers()
      }
    })

    it("replays live-96f7f79e: the result 30 s later, held for the person, goes on the open call as soon as they stop", async () => {
      vi.useFakeTimers()
      try {
        const { g, made } = await opened()
        made().emit({ event_type: "function_call", call_id: "c1", name: "hand_over", arguments: { task: "what version is deployed" } })
        // It calls task_news; with nothing yet the answer says to stay quiet and ask again.
        made().emit({ event_type: "function_call", call_id: "n1", name: "task_news", arguments: {} })
        vi.advanceTimersByTime(59_000)
        expect(made().of("function_result")).toHaveLength(0)
        vi.advanceTimersByTime(1_000)
        expect(made().of("function_result").at(-1)).toMatchObject({ call_id: "n1", result: STILL_RUNNING_NEWS })
        made().emit({ event_type: "function_call", call_id: "n2", name: "task_news", arguments: {} })
        // The person speaks as the result lands (the log: held, then released 0.6 s later).
        g.hold(true)
        vi.advanceTimersByTime(5_000)
        g.sendResult("c1", "AgentX 0.466.0 is deployed on the Mac.")
        expect(made().of("function_result").some((e) => e.result?.includes?.("0.466.0"))).toBe(false)
        g.hold(false)
        expect(made().of("function_result").filter((e) => e.call_id === "c1").map((e) => e.result)).toEqual(["AgentX 0.466.0 is deployed on the Mac."])
        // With the work done, an empty task_news is a plain "nothing new".
        made().emit({ event_type: "function_call", call_id: "n3", name: "task_news", arguments: {} })
        vi.advanceTimersByTime(12_000)
        expect(made().of("function_result").at(-1)).toMatchObject({ call_id: "n3", result: "Nothing new yet." })
        g.close()
      } finally {
        vi.useRealTimers()
      }
    })

    it("a result held for the person goes as the call's answer on release", async () => {
      vi.useFakeTimers()
      try {
        const { g, made } = await opened()
        made().emit({ event_type: "function_call", call_id: "c1", name: "hand_over", arguments: { task: "open PRs?" } })
        g.hold(true)
        g.sendResult("c1", "Two PRs are open.")
        vi.advanceTimersByTime(8_000)
        expect(made().of("function_result")).toHaveLength(0)
        g.hold(false)
        expect(made().of("function_result")).toEqual([{ event_type: "function_result", call_id: "c1", name: "hand_over", is_error: false, result: "Two PRs are open." }])
        g.close()
      } finally {
        vi.useRealTimers()
      }
    })

    it("tells the voice to say it is waiting at most once, and never once the result is there", () => {
      expect(GEMINI_TOOL_RULES).toContain("at most once per task")
      expect(GEMINI_TOOL_RULES).toContain("never say that you are still waiting for it")
      expect(GEMINI_TOOL_RULES).toContain("\"Call task news now\" are a signal from the system")
    })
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

  // #3624: the voice sees the front window as frames, not screenshots.
  it("#3624: with a screen feed the voice gets frames as input.video.append and is told not to screenshot to check", async () => {
    let made!: FakeGemini
    const feeds: Array<{ send: (j: Buffer) => void; started: boolean; stopped: boolean }> = []
    const screenFeed = (send: (j: Buffer) => void) => {
      const f = { send, started: false, stopped: false }
      feeds.push(f)
      return { start: () => { f.started = true }, stop: () => { f.stopped = true } }
    }
    const shared = cfg({ jobs: { live: { provider: "gemini" } }, live: { screen: true } })
    const make = liveSessionFactory({ config: () => shared, askUrl: "http://127.0.0.1:1/ask", usage: { record: () => {} } as any, log: () => {}, keyOf: () => KEY, ws: (u, h) => (made = new FakeGemini(u, h)), screenFeed })
    const s = make(new FakeOrb(), { url: "/voice/live" }) as LiveSession
    expect(await s.start()).toBe(true)
    expect(made.sent[0].system_instruction).toContain(GEMINI_SCREEN_RULE)
    expect(feeds).toHaveLength(1)
    expect(feeds[0]!.started).toBe(true)
    feeds[0]!.send(Buffer.from([0xff, 0xd8, 0xff]))
    expect(made.of("input.video.append")).toEqual([{ event_type: "input.video.append", mime_type: "image/jpeg", data: b64([0xff, 0xd8, 0xff]) }])
    s.stop("close_requested")
    expect(feeds[0]!.stopped).toBe(true)
    // After the talk ended nothing more is sent.
    feeds[0]!.send(Buffer.from([1]))
    expect(made.of("input.video.append")).toHaveLength(1)
  })

  // #3429: the voice looks through the camera the owner shares.
  it("#3429: the camera tool sends the newest picture as a video input and answers; with none shared it says why", async () => {
    let made!: FakeGemini
    const asked: string[] = []
    const camera = (agent: string) => async () => {
      asked.push(agent)
      return asked.length === 1 ? { answer: "The picture is sent.", png: Buffer.from([0x89, 0x50]) } : { answer: "No picture: no live camera share" }
    }
    const make = liveSessionFactory({ config: () => onGemini, camera, askUrl: "http://127.0.0.1:1/ask", usage: { record: () => {} } as any, log: () => {}, keyOf: () => KEY, ws: (u, h) => (made = new FakeGemini(u, h)) })
    const s = make(new FakeOrb(), { url: "/voice/live" }) as LiveSession
    expect(await s.start()).toBe(true)
    made.emit({ event_type: "function_call", call_id: "c1", name: "camera", arguments: {} })
    await wait(10)
    expect(made.of("input.video.append")).toEqual([{ event_type: "input.video.append", mime_type: "image/png", data: b64([0x89, 0x50]) }])
    expect(made.of("function_result").find((e) => e.call_id === "c1")?.result).toBe("The picture is sent.")
    made.emit({ event_type: "function_call", call_id: "c2", name: "camera", arguments: {} })
    await wait(10)
    expect(made.of("input.video.append")).toHaveLength(1)
    expect(made.of("function_result").find((e) => e.call_id === "c2")?.result).toMatch(/^No picture/)
    expect(asked).toHaveLength(2)
    s.stop("close_requested")
  })

  it("#3693: with no setting the screen is not sent, and screen commands still run", async () => {
    let made!: FakeGemini
    let feeds = 0
    expect(onGemini.voice.live.screen).toBe(false)
    const ran: string[][] = []
    const instant = async (_agent: string, words: string[]) => { ran.push(words); return { what: "minimize the window", error: null } }
    const make = liveSessionFactory({ config: () => onGemini, instant, askUrl: "http://127.0.0.1:1/ask", usage: { record: () => {} } as any, log: () => {}, keyOf: () => KEY, ws: (u, h) => (made = new FakeGemini(u, h)), screenFeed: () => { feeds++; return { start() {}, stop() {} } } })
    const s = make(new FakeOrb(), { url: "/voice/live" }) as LiveSession
    expect(await s.start()).toBe(true)
    expect(made.sent[0].system_instruction).not.toContain(GEMINI_SCREEN_RULE)
    expect(feeds).toBe(0)
    made.emit({ event_type: "function_call", call_id: "s1", name: "screen", arguments: { command: "minimize the window" } })
    await wait(10)
    expect(ran).toEqual([["minimize the window"]])
    expect(made.of("function_result").find((e) => e.call_id === "s1")?.result).toBe("Done: minimize the window.")
    expect(made.of("input.video.append")).toEqual([])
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

  // #3533: the live run's event shapes, with no `source` on the deltas.
  const says = (made: FakeGemini, id: string, source: "user" | "model", text: string) => {
    made.emit({ event_type: "output.transcript.start", transcript_id: id, source })
    made.emit({ event_type: "output.transcript.delta", transcript_id: id, transcription_type: "final", text })
  }

  it("#3533: each spoken line is its own turn, and a claim with nothing handed over is flagged", async () => {
    let made!: FakeGemini
    const logs: string[] = []
    const s = new LiveSession(new FakeOrb(), {
      gemini: GCFG, agent: "coder", usage: { record: () => {} } as any, log: (l) => logs.push(l),
      ask: async () => "Done: right-clicked cherry.", claimGuardMs: 10,
      ws: (u, h) => (made = new FakeGemini(u, h)),
    })
    expect(await s.start()).toBe(true)
    says(made, "u1", "user", "In TextEdit, right-click the word cherry.")
    made.emit({ event_type: "function_call", call_id: "c1", name: "hand_over", arguments: { task: "In TextEdit, right-click the word cherry." } })
    says(made, "m1", "model", "On it.")
    await wait(30)
    says(made, "u2", "user", "Now open the Format menu.")
    says(made, "m2", "model", "I'm tracking down TextEdit right now. Still working on bringing that up.")
    says(made, "u3", "user", "Thanks.")
    const text = logs.join("\n")
    expect(text).toMatch(/turn 1: heard "In TextEdit, right-click the word cherry\.", said "On it\.", 1 handed over/)
    expect(text).toMatch(/turn 2: heard "Now open the Format menu\."/)
    expect(text).not.toContain("turn 1: unconfirmed claim")
    expect(text).toContain("turn 2: unconfirmed claim")
    s.stop("close_requested")
  })

  it("#3533: narrating a step counts as a claim; an answer with a result does not", () => {
    expect(onlyClaims("Okay, double-clicking banana... Right, selecting that word... Still clicking on that word...")).toBe(true)
    expect(onlyClaims("Bringing up TextEdit now.")).toBe(true)
    expect(onlyClaims("Nothing new yet.")).toBe(false)
    expect(onlyClaims("Clicking it gave 3 results.")).toBe(false)
    expect(onlyClaims("Double-clicked banana. It is selected.")).toBe(false)
    expect(onlyClaims("Something went wrong with TextEdit.")).toBe(false)
    expect(onlyClaims("Scrolling is done.")).toBe(false)
    expect(onlyClaims("Saving worked.")).toBe(false)  })

  it("#3533: a first line the voice only narrates (\"Okay, double-clicking banana...\") is handed over by the session", async () => {
    let made!: FakeGemini
    const logs: string[] = [], asked: string[] = []
    const s = new LiveSession(new FakeOrb(), {
      gemini: GCFG, agent: "coder", usage: { record: () => {} } as any, log: (l) => logs.push(l),
      ask: async (_a, m) => { asked.push(m); return "Done." }, claimGuardMs: 10,
      ws: (u, h) => (made = new FakeGemini(u, h)),
    })
    expect(await s.start()).toBe(true)
    says(made, "u1", "user", "In TextEdit, double-click the word banana.")
    says(made, "m1", "model", "Okay, double-clicking banana... Right, selecting that word... Still clicking on that word...")
    await wait(40)
    expect(logs.some((l) => /handed nothing over: task guard-1 handed over by the session: In TextEdit, double-click the word banana\./.test(l))).toBe(true)
    expect(asked.some((m) => m.includes("double-click the word banana"))).toBe(true)
    s.stop("close_requested")
  })

  // live-4f376ecc turn 3 (pm-agent, 12-18): a status told with no step behind it.
  const TURN3 = "Okay, looking into that recent update... I'm digging into the latest status details. And I'm getting those numbers checked right now... So no, nothing went through to the live server yet."

  it("#3533: a stated result with no claim-only line, no hand-over and nothing told is found", () => {
    expect(answersUnchecked(TURN3)).toBe(true)
    expect(answersUnchecked("No, nothing went through yet.")).toBe(true)
    expect(answersUnchecked("Two PRs are merged.")).toBe(true)
    expect(answersUnchecked("3 issues are open.")).toBe(true)
    expect(answersUnchecked("On it, checking now.")).toBe(false)
    expect(answersUnchecked("Hi, good to hear you.")).toBe(false)
    expect(answersUnchecked("I don't know yet. I'll hand it over.")).toBe(false)
    // Small talk without a status word passes.
    expect(answersUnchecked("I haven't heard that song yet.")).toBe(false)
    // Known false positive, kept on purpose: "not yet" in small talk is read
    // as a status. It costs one extra agent run, never an invented result.
    expect(answersUnchecked("Not yet, I'm still picking a song.")).toBe(true)
  })

  it("#3533: the voice answers a status itself: the session hands the words over and flags it", async () => {
    let made!: FakeGemini
    const logs: string[] = [], asked: string[] = []
    const s = new LiveSession(new FakeOrb(), {
      gemini: GCFG, agent: "coder", usage: { record: () => {} } as any, log: (l) => logs.push(l),
      ask: async (_a, m) => { asked.push(m); return "It arrived at 19:20." }, claimGuardMs: 10,
      ws: (u, h) => (made = new FakeGemini(u, h)),
    })
    expect(await s.start()).toBe(true)
    says(made, "u1", "user", "Did my earlier message arrive?")
    says(made, "m1", "model", TURN3)
    await wait(40)
    expect(logs.some((l) => /unconfirmed claim: the voice stated "Okay, looking into.*" with nothing handed over or told: task guard-1 handed over by the session: Did my earlier message arrive\?/.test(l))).toBe(true)
    expect(asked.some((m) => m.includes("Did my earlier message arrive?"))).toBe(true)
    s.stop("close_requested")
  })

  it("#3533: a result told after a hand-over is not flagged", async () => {
    let made!: FakeGemini
    const logs: string[] = []
    const s = new LiveSession(new FakeOrb(), {
      gemini: GCFG, agent: "coder", usage: { record: () => {} } as any, log: (l) => logs.push(l),
      ask: async () => "Nothing went through yet.", claimGuardMs: 10,
      ws: (u, h) => (made = new FakeGemini(u, h)),
    })
    expect(await s.start()).toBe(true)
    says(made, "u1", "user", "Did my earlier message arrive?")
    made.emit({ event_type: "function_call", call_id: "c1", name: "hand_over", arguments: { task: "Did my earlier message arrive?" } })
    await wait(30)
    says(made, "m1", "model", "No, nothing went through yet.")
    await wait(30)
    says(made, "u2", "user", "Thanks.")
    s.stop("close_requested")
    const text = logs.join("\n")
    expect(text).toMatch(/turn 1: .*1 handed over/)
    expect(text).not.toContain("unconfirmed claim")
    expect(text).not.toContain("handed over by the session")
  })

  // live-e80f766e (12-19): guard-1 took the words, then Gemini's own
  // function_call for them came 44 s later and the work ran twice.
  describe("#3568: a hand-over of words the guard already took runs once", () => {
    const ASK = "Please look up the five most recent commits on the main branch on GitHub, and tell me what each one changed"
    const talk = (ask: (m: string) => Promise<string>) => {
      const t = { made: undefined as unknown as FakeGemini, logs: [] as string[], asked: [] as string[], s: undefined as unknown as LiveSession }
      t.s = new LiveSession(new FakeOrb(), {
        gemini: GCFG, agent: "coder", usage: { record: () => {} } as any, log: (l) => t.logs.push(l),
        ask: async (_a, m) => { t.asked.push(m); return ask(m) }, claimGuardMs: 10,
        ws: (u, h) => (t.made = new FakeGemini(u, h)),
      })
      return t
    }
    const result = (made: FakeGemini, id: string) => made.of("function_result").find((e) => e.call_id === id)?.result as string | undefined

    it("answered: the call gets the guard's answer, no second run", async () => {
      const t = talk(async () => "Two releases and three features.")
      expect(await t.s.start()).toBe(true)
      says(t.made, "u1", "user", ASK)
      says(t.made, "m1", "model", "Sure, pulling up those latest GitHub commits...")
      await wait(40)
      expect(t.asked).toEqual([ASK])
      t.made.emit({ event_type: "function_call", call_id: "c1", name: "hand_over", arguments: { task: "Look up the five most recent commits on the agentx main branch" } })
      await wait(20)
      expect(t.asked).toEqual([ASK])
      // The answer still waited as news: the call takes it, so it is not told twice (#3476).
      expect(result(t.made, "c1")).toBe(GUARD_RESULT_PREFIX + "Two releases and three features.")
      t.made.emit({ event_type: "function_call", call_id: "c2", name: "hand_over", arguments: { task: "five latest commits" } })
      await wait(20)
      expect(result(t.made, "c2")).toBe(ALREADY_ANSWERED + "Two releases and three features.")
      expect(t.logs.some((l) => /task c1 not run: task guard-1 already took the same words \(answered\)/.test(l))).toBe(true)
      t.s.stop("close_requested")
      expect(t.logs.join("\n")).toMatch(/turn 1: .*1 handed over/)
    })

    it("still running: the call stays open for the answer, no second run", async () => {
      let finish!: (v: string) => void
      const t = talk(() => new Promise((r) => { finish = r }))
      expect(await t.s.start()).toBe(true)
      says(t.made, "u1", "user", ASK)
      says(t.made, "m1", "model", "Sure, pulling up those latest GitHub commits...")
      await wait(40)
      t.made.emit({ event_type: "function_call", call_id: "c1", name: "hand_over", arguments: { task: "five latest commits" } })
      await wait(20)
      expect(t.asked).toEqual([ASK])
      expect(result(t.made, "c1")).toBeUndefined()
      // A second run would start at once, or once guard-1 ends.
      finish("Done.")
      await wait(20)
      expect(result(t.made, "c1")).toBe("Done.")
      expect(t.asked).toEqual([ASK])
      t.s.stop("close_requested")
    })

    it("new words from the person, or a failed guard task: the call runs", async () => {
      const t = talk(async (m) => { if (m === ASK) throw new Error("boom"); return "ok" })
      expect(await t.s.start()).toBe(true)
      says(t.made, "u1", "user", ASK)
      says(t.made, "m1", "model", "Sure, pulling up those latest GitHub commits...")
      await wait(40)
      t.made.emit({ event_type: "function_call", call_id: "c1", name: "hand_over", arguments: { task: "five latest commits again" } })
      await wait(20)
      expect(t.asked).toEqual([ASK, "five latest commits again"])

      const u = talk(async () => "x")
      expect(await u.s.start()).toBe(true)
      says(u.made, "u1", "user", ASK)
      says(u.made, "m1", "model", "Sure, pulling up those latest GitHub commits...")
      await wait(40)
      says(u.made, "u2", "user", "And open the latest pull request too.")
      u.made.emit({ event_type: "function_call", call_id: "c2", name: "hand_over", arguments: { task: "Open the latest pull request" } })
      await wait(20)
      expect(u.asked).toEqual([ASK, "Open the latest pull request"])
      t.s.stop("close_requested"); u.s.stop("close_requested")
    })
  })

  // live-75e994f9 turn 2 → 3 (12-18): the told result was still open when the
  // person spoke again, was read as unchecked and joined the next answer.
  it("#3533: a told result still open when the person speaks again is not carried into the next answer", async () => {
    let made!: FakeGemini
    const logs: string[] = []
    const s = new LiveSession(new FakeOrb(), {
      gemini: GCFG, agent: "coder", usage: { record: () => {} } as any, log: (l) => logs.push(l),
      ask: async () => { await wait(40); return "It is merged." }, claimGuardMs: 10,
      ws: (u, h) => (made = new FakeGemini(u, h)),
    })
    expect(await s.start()).toBe(true)
    says(made, "u1", "user", "Is the pull request merged yet?")
    made.emit({ event_type: "function_call", call_id: "c1", name: "hand_over", arguments: { task: "Is the pull request merged yet?" } })
    says(made, "m0", "model", "I don't have that in front of me.")
    await wait(80)
    says(made, "m1", "model", "Yes, it is merged.")
    says(made, "u2", "user", "Thanks for checking that.")
    says(made, "m2", "model", "You're welcome.")
    await wait(40)
    s.stop("close_requested")
    const text = logs.join("\n")
    expect(text).not.toContain("unconfirmed claim")
    expect(text).not.toContain("handed over by the session")
  })

  it("#3476 live-4713c99f: a claim with nothing handed over goes to the agent 1 s after it, however long the voice talks on", async () => {
    let made!: FakeGemini
    const asked: string[] = [], logs: string[] = []
    const s = new LiveSession(new FakeOrb(), {
      gemini: GCFG, agent: "coder", usage: { record: () => {} } as any, log: (l) => logs.push(l),
      ask: async (_a, m) => { asked.push(m); return "Done." }, claimEarlyMs: 60,
      ws: (u, h) => (made = new FakeGemini(u, h)),
    })
    expect(await s.start()).toBe(true)
    says(made, "u1", "user", "What is the build status on main?")
    says(made, "m1", "model", "Sure... I'll pass that request along.")
    // The voice talks on: each line re-arms the 4 s quiet guard, not this one.
    for (let i = 0; i < 4; i++) { await wait(30); says(made, `m${i + 2}`, "model", "Still keeping an eye on that for you.") }
    await wait(30)
    expect(asked).toEqual(["What is the build status on main?"])
    expect(logs.join("\n")).toMatch(/handed over by the session: What is the build status on main\?/)
    // Gemini hands the same words over late: not run again.
    made.emit({ event_type: "function_call", call_id: "c1", name: "hand_over", arguments: { task: "build status on main" } })
    await wait(30)
    expect(asked).toHaveLength(1)
    s.stop("close_requested")
  })

  it("#3533: a stated result kept as a turn with nothing handed over is flagged in the turn log", async () => {
    let made!: FakeGemini
    const logs: string[] = []
    const s = new LiveSession(new FakeOrb(), {
      gemini: GCFG, agent: "coder", usage: { record: () => {} } as any, log: (l) => logs.push(l),
      ask: async () => "x", claimGuardMs: 60_000,
      ws: (u, h) => (made = new FakeGemini(u, h)),
    })
    expect(await s.start()).toBe(true)
    says(made, "u1", "user", "Is it live?")
    says(made, "m1", "model", "No, it is not live yet, still pending.")
    says(made, "u2", "user", "Thanks.")
    s.stop("close_requested")
    expect(logs.join("\n")).toContain("turn 1: unconfirmed claim: the voice stated a result with nothing handed over or told")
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

  describe("#3476 live-8837b613: a screen command in the person's words is done at once", () => {
    const talk = async () => {
      let made!: FakeGemini
      const asked: string[] = [], seen: string[][] = [], logs: string[] = []
      const orb = new FakeOrb()
      const s = new LiveSession(orb, {
        gemini: GCFG, agent: "coder", usage: { record: () => {} } as any, log: (l) => logs.push(l),
        ask: async (_a, m) => { asked.push(m); return "Agent answer." },
        instant: async (words) => { seen.push(words); return words.some((w) => /minimi[sz]e|close/i.test(w)) ? "Done: minimize the window." : null },
        ws: (u, h) => (made = new FakeGemini(u, h)),
      })
      expect(await s.start()).toBe(true)
      const user = (text: string) => made.emit({ event_type: "output.transcript.delta", source: "user", transcription_type: "final", text })
      return { s, orb, made: () => made, asked, seen, logs, user }
    }

    it("is done 0.5 s after the last words with no hand-over; the open task_news call gets the result", async () => {
      const t = await talk()
      // Gemini is waiting on task_news while the person speaks (held).
      t.made().emit({ event_type: "function_call", call_id: "n1", name: "task_news", arguments: {} })
      for (const w of ["Now, I want you to", " just uh uh minimize", " the current window", " I have open in front of me."]) t.user(w)
      await wait(650)
      expect(t.seen).toEqual([["Now, I want you to just uh uh minimize the current window I have open in front of me."]])
      expect(t.made().of("function_result").find((e) => e.call_id === "n1")?.result).toContain("Done: minimize the window.")
      expect(t.logs.join("\n")).toMatch(/heard a screen command: task guard-1 handed over by the session \d+ms after the last words/)
      // Gemini hands the same words over late: answered from the done task, not run again.
      t.made().emit({ event_type: "function_call", call_id: "c1", name: "hand_over", arguments: { task: "Minimize the current window" } })
      await wait(30)
      expect(t.made().of("function_result").find((e) => e.call_id === "c1")?.result).toContain(ALREADY_ANSWERED)
      expect(t.seen).toHaveLength(1)
      expect(t.asked).toEqual([])
      t.s.stop("close_requested")
    })

    it("runs once when Gemini hands it over before the person's quiet", async () => {
      const t = await talk()
      t.user("minimize this window")
      t.made().emit({ event_type: "function_call", call_id: "c1", name: "hand_over", arguments: { task: "Minimize this window" } })
      await wait(650)
      expect(t.seen).toHaveLength(1)
      expect(t.made().of("function_result").find((e) => e.call_id === "c1")?.result).toContain("Done: minimize the window.")
      t.s.stop("close_requested")
    })

    it("cuts the voice's filler talk once it is done (Hakim's 2 s target)", async () => {
      const t = await talk()
      t.user("close this window")
      // Gemini starts its filler: 10 s of audio queued on the orb.
      t.made().emit({ event_type: "output.audio.append", data: Buffer.alloc(48 * 10_000).toString("base64") })
      await wait(1_100)
      expect(t.seen).toEqual([["close this window"]])
      expect(t.orb.events).toContainEqual({ type: "flush" })
      expect(t.logs.join("\n")).toMatch(/task guard-1 done: the voice's filler cut, \d+ms of it queued/)
      t.s.stop("close_requested")
    })

    it("live-4713c99f: \"Okay, great. Okay, let's minimize this window probably.\" is done at once, the voice talking over it", async () => {
      const t = await talk()
      t.user("Okay, great.")
      t.user(" Okay, let's")
      t.user(" minimize")
      // The voice's earlier answer is still being told while the person speaks.
      says(t.made(), "m1", "model", "Yeah, the newest version is already running.")
      t.user(" this window")
      await wait(650)
      t.user(" probably.")
      await wait(650)
      expect(t.seen).toEqual([["Okay, great. Okay, let's minimize this window"]])
      expect(t.asked).toEqual([])
      expect(t.logs.join("\n")).toMatch(/heard a screen command: task guard-1/)
      t.s.stop("close_requested")
    })

    it("waits 1 s of quiet before closing a window, so a pause mid-sentence does not close it (#3584 review)", async () => {
      const t = await talk()
      t.user("close the window")
      await wait(700)
      expect(t.seen).toEqual([])
      t.user(" on the left")
      await wait(1_100)
      expect(t.seen).toEqual([])
      t.s.stop("close_requested")
      const u = await talk()
      u.user("close this window")
      await wait(700)
      expect(u.seen).toEqual([])
      await wait(400)
      expect(u.seen).toEqual([["close this window"]])
      u.s.stop("close_requested")
    })

    it("leaves other words to the voice", async () => {
      const t = await talk()
      t.user("what's going on with the build?")
      await wait(650)
      expect(t.seen).toEqual([])
      expect(t.logs.join("\n")).not.toContain("heard a screen command")
      t.s.stop("close_requested")
    })
  })

  describe("#3590: the screen tool runs a screen command with no agent run", () => {
    const talk = async (act: (words: string[]) => Promise<string | null>) => {
      let made!: FakeGemini
      const asked: string[] = [], logs: string[] = []
      const s = new LiveSession(new FakeOrb(), {
        gemini: GCFG, agent: "coder", usage: { record: () => {} } as any, log: (l) => logs.push(l),
        ask: async (_a, m) => { asked.push(m); return "Agent answer." },
        instant: act,
        ws: (u, h) => (made = new FakeGemini(u, h)),
      })
      expect(await s.start()).toBe(true)
      const result = (id: string) => made.of("function_result").find((e) => e.call_id === id)
      return { s, made: () => made, asked, logs, result }
    }

    it("answers only once the action returned, then a hand_over of the same words is not run again", async () => {
      let press!: (said: string) => void
      const seen: string[][] = []
      const t = await talk((words) => { seen.push(words); return new Promise((r) => { press = r }) })
      t.made().emit({ event_type: "function_call", call_id: "s1", name: "screen", arguments: { command: "minimize this window" } })
      await wait(10)
      expect(seen).toEqual([["minimize this window"]])
      // The action has not come back: no answer yet, so the voice cannot say it is done.
      expect(t.result("s1")).toBeUndefined()
      press("Done: minimize the window.")
      await wait(10)
      expect(t.result("s1")).toMatchObject({ name: "screen", result: "Done: minimize the window." })
      expect(t.logs.join("\n")).toMatch(/screen call: task screen-\d+ run on the Mac/)
      t.made().emit({ event_type: "function_call", call_id: "c1", name: "hand_over", arguments: { task: "Minimize this window" } })
      await wait(10)
      expect(t.result("c1")?.result).toContain(ALREADY_ANSWERED)
      expect(seen).toHaveLength(1)
      expect(t.asked).toEqual([])
      t.s.stop("close_requested")
    })

    it("says it is no quick screen action for other words, and runs nothing", async () => {
      const seen: string[][] = []
      const t = await talk(async (words) => { seen.push(words); return null })
      t.made().emit({ event_type: "function_call", call_id: "s1", name: "screen", arguments: { command: "fix the build" } })
      await wait(10)
      expect(t.result("s1")?.result).toBe(NOT_A_SCREEN_ACTION)
      expect(seen).toEqual([])
      expect(t.asked).toEqual([])
      t.s.stop("close_requested")
    })

    it("a screen call after the quick path already ran it gets that answer, no second press", async () => {
      const seen: string[][] = []
      const t = await talk(async (words) => { seen.push(words); return "Done: minimize the window." })
      t.made().emit({ event_type: "output.transcript.delta", source: "user", transcription_type: "final", text: "minimize this window" })
      await wait(650)
      expect(seen).toHaveLength(1)
      t.made().emit({ event_type: "function_call", call_id: "s1", name: "screen", arguments: { command: "minimize this window" } })
      await wait(10)
      // The waiting update is that same result: told once.
      expect(t.result("s1")?.result.split("Done: minimize the window.")).toHaveLength(2)
      expect(seen).toHaveLength(1)
      t.s.stop("close_requested")
    })

    it("#3756: a call that comes late for a command already done does not do it again; asked again, it does", async () => {
      const seen: string[] = []
      const t = await talk(async (words) => { seen.push(words[0]!); return `Done: ${words[0]}.` })
      const heard = (text: string) => t.made().emit({ event_type: "output.transcript.delta", source: "user", transcription_type: "final", text })
      const call = (id: string, command: string) => t.made().emit({ event_type: "function_call", call_id: id, name: "screen", arguments: { command } })
      heard("click the Name field")
      // A click waits longer: a name can go on.
      await wait(1_300)
      expect(seen).toEqual(["click the Name field"])
      // The person has gone on, and only now Gemini calls for the first words.
      heard("Okay, let's give it a")
      call("s1", "click the Name field")
      await wait(10)
      expect(seen).toHaveLength(1)
      expect(t.result("s1")?.result).toBe(ALREADY_ANSWERED + "Done: click the Name field.")
      expect(t.logs.join("\n")).toMatch(/screen call not run: already done \d+ms ago/)
      heard(" try. Click the Name field")
      call("s2", "click the Name field")
      await wait(10)
      expect(seen).toHaveLength(2)
      t.s.stop("close_requested")
    })

    describe("#3756: a wanted repeat is done, not taken for a late call", () => {
      const start = async () => {
        const seen: string[] = []
        const t = await talk(async (words) => { seen.push(words[0]!); return `Done: ${words[0]}.` })
        return {
          t, seen,
          heard: (text: string) => t.made().emit({ event_type: "output.transcript.delta", source: "user", transcription_type: "final", text }),
          call: async (id: string, command: string) => { t.made().emit({ event_type: "function_call", call_id: id, name: "screen", arguments: { command } }); await wait(10) },
        }
      }

      it.each(["Once more.", "Keep going.", "And again, please.", "Encore une fois.", "مرة أخرى"])("after a screen call, \"%s\"", async (words) => {
        const x = await start()
        x.heard("could you scroll down for me on this page here"); await x.call("s1", "scroll down")
        x.heard(words); await x.call("s2", "scroll down")
        expect(x.seen).toEqual(["scroll down", "scroll down"])
        expect(x.t.result("s2")?.result).toBe("Done: scroll down.")
        x.t.s.stop("close_requested")
      })

      it.each(["Once more.", "Keep going.", "Encore une fois.", "مرة أخرى"])("after the words were done with no call, \"%s\"", async (words) => {
        const x = await start()
        x.heard("scroll down"); await wait(700)
        expect(x.seen).toHaveLength(1)
        x.heard(words); await x.call("s1", "scroll down")
        expect(x.seen).toHaveLength(2)
        x.t.s.stop("close_requested")
      })

      it("\"left, up, left\" as three calls is three presses", async () => {
        const x = await start()
        x.heard("Left, up, left.")
        await x.call("s1", "left"); await x.call("s2", "up"); await x.call("s3", "left")
        expect(x.seen).toEqual(["left", "up", "left"])
        x.t.s.stop("close_requested")
      })

      it("a late call is still not run when the person only talks on", async () => {
        const x = await start()
        x.heard("scroll down"); await wait(700)
        x.heard("Okay, tell me more about this page."); await x.call("s1", "scroll down")
        expect(x.seen).toHaveLength(1)
        expect(x.t.result("s1")?.result).toBe(ALREADY_ANSWERED + "Done: scroll down.")
        x.t.s.stop("close_requested")
      })
    })

    it("#3756: a late call's answer and the same waiting result are said once", async () => {
      let made!: FakeGemini
      const g = new GeminiLive(GCFG, { screen: async () => ALREADY_ANSWERED + "Done: scroll down." }, (u, h) => (made = new FakeGemini(u, h)))
      await g.open()
      g.sendResult("guard-1", "Done: scroll down.")
      made.emit({ event_type: "function_call", call_id: "s1", name: "screen", arguments: { command: "scroll down" } })
      await wait(10)
      const result = made.of("function_result").find((e) => e.call_id === "s1")!.result
      expect(result.split("Done: scroll down")).toHaveLength(2)
      g.close()
    })

    it("offers the screen tool with a command, and tells the voice to use it for short screen commands", () => {
      expect(GEMINI_TOOL_RULES).toContain("call screen with the user's words")
      expect(GEMINI_TOOL_RULES).toMatch(/click a control by its name/)
      expect(GEMINI_TOOL_RULES).toMatch(/type exact words/)
    })

    it("#3756: screen claims a simple click and typing, and hand_over leaves those to it", async () => {
      const t = await talk(async () => null)
      const tools = t.made().sent.find((e) => e.event_type === "interaction.create").tools as { name: string; description: string }[]
      const of = (name: string) => tools.find((x) => x.name === name)!.description
      expect(of("screen")).toMatch(/click a button, link or field by its name/)
      expect(of("screen")).toMatch(/type exact words where the cursor is/)
      expect(of("screen")).toMatch(/For anything else on the screen, use hand_over/)
      expect(of("hand_over")).toMatch(/except one quick screen command \(such as 'click Submit' or 'type hello'\), which goes to screen/)
      t.s.stop("close_requested")
    })
  })

  describe("#3476 live-25cfd3e1: \"stop\" cancels the running work at once", () => {
    const talk = async () => {
      let made!: FakeGemini
      const asked: string[] = [], aborted: string[] = [], logs: string[] = []
      const orb = new FakeOrb()
      const s = new LiveSession(orb, {
        gemini: GCFG, agent: "coder", usage: { record: () => {} } as any, log: (l) => logs.push(l),
        // The work runs until it is aborted, as a long scroll does.
        ask: (_a, m, signal) => new Promise<string>((_r, reject) => {
          asked.push(m)
          signal?.addEventListener("abort", () => { aborted.push(m); reject(new Error("aborted")) })
        }),
        instant: async () => null,
        ws: (u, h) => (made = new FakeGemini(u, h)),
      })
      expect(await s.start()).toBe(true)
      const result = (id: string) => made.of("function_result").find((e) => e.call_id === id)
      const user = (text: string) => made.emit({ event_type: "output.transcript.delta", source: "user", transcription_type: "final", text })
      made.emit({ event_type: "function_call", call_id: "c1", name: "hand_over", arguments: { task: "Scroll slowly through the feed" } })
      made.emit({ event_type: "function_call", call_id: "c2", name: "hand_over", arguments: { task: "Then read the top post" } })
      await wait(20)
      return { s, orb, made: () => made, asked, aborted, logs, result, user }
    }

    it("spoken: both tasks going side by side are aborted, both calls are answered", async () => {
      const t = await talk()
      expect(t.asked).toHaveLength(2)
      t.user("Stop, stop, stop.")
      await wait(650)
      expect(t.aborted).toEqual(["Scroll slowly through the feed", "Then read the top post"])
      expect(t.asked).toHaveLength(2)
      expect(t.result("c1")?.result).toContain(STOPPED_RESULT)
      expect(t.result("c2")?.result).toContain(STOPPED_RESULT)
      expect(t.orb.events).toContainEqual({ type: "flush" })
      expect(t.logs.join("\n")).toMatch(/stop heard: task guard-\d+ by the short path stopped 2 task\(s\) \(c1, c2\) \d+ms after the last words/)
      expect(t.logs.join("\n")).toMatch(/task c1 stopped by the person after \d+ms/)
      // "Stopped" goes along on an open call, once: no task_news needed.
      expect(`${t.result("c1")?.result}${t.result("c2")?.result}`.split(STOPPED_SAID)).toHaveLength(2)
      t.s.stop("close_requested")
    })

    it("by Gemini's screen tool: answered at once, not after the task it stops", async () => {
      const t = await talk()
      t.made().emit({ event_type: "function_call", call_id: "s1", name: "screen", arguments: { command: "stop" } })
      await wait(20)
      expect(t.result("s1")?.result).toBe(STOPPED_SAID)
      expect(t.aborted).toEqual(["Scroll slowly through the feed", "Then read the top post"])
      expect(t.result("c1")?.result).toBe(STOPPED_RESULT)
      t.s.stop("close_requested")
    })
  })

  it("#3476: of each task's held steps only the newest goes on release; a stopped task's untold steps are dropped", async () => {
    let made!: FakeGemini
    const g = new GeminiLive(GCFG, {}, (u, h) => (made = new FakeGemini(u, h)))
    await g.open()
    g.hold(true)
    for (const n of [1, 2, 3]) g.sendProgress(`Scroll step ${n}.`, "t1")
    g.sendProgress("Read step 1.", "t2")
    g.sendCommentary("Other news.")
    expect(g.hold(false)).toEqual({ steps: 2, other: 1, dropped: 2 })
    made.emit({ event_type: "function_call", call_id: "n1", name: "task_news", arguments: {} })
    const said = made.of("function_result").find((e) => e.call_id === "n1")?.result
    expect(said).toContain("Scroll step 3.")
    expect(said).toContain("Read step 1.")
    expect(said).toContain("Other news.")
    expect(said).not.toContain("Scroll step 1.")
    g.sendProgress("Read step 2.", "t2")
    g.sendProgress("Scroll step 4.", "t1")
    expect(g.dropSteps("t2")).toBe(1)
    made.emit({ event_type: "function_call", call_id: "n2", name: "task_news", arguments: {} })
    expect(made.of("function_result").find((e) => e.call_id === "n2")?.result).not.toContain("Read step 2.")
    g.close()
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

// #3666: Gemini spoke first ("Looking into that agent delay...") and handed
// nothing over; the agent only started once the claim guard fired after its
// speech (live-fa51d209). The session now hands the words over as the voice
// starts answering, in parallel with it.
describe("#3666: the person's words go to the agent as Gemini's voice starts answering", () => {
  const ASK = "Look into why the background agent starts late in the live talk"
  const says = (made: FakeGemini, id: string, source: "user" | "model", text: string) => {
    made.emit({ event_type: "output.transcript.start", transcript_id: id, source })
    made.emit({ event_type: "output.transcript.delta", transcript_id: id, transcription_type: "final", text })
  }
  const voiceStarts = (made: FakeGemini) => made.emit({ event_type: "output.audio.append", data: b64(new Array(480).fill(1)) })
  const talk = (ask: (m: string) => Promise<string>, opts: Partial<ConstructorParameters<typeof LiveSession>[1]> = {}) => {
    const t = { made: undefined as unknown as FakeGemini, logs: [] as string[], asked: [] as string[], s: undefined as unknown as LiveSession }
    t.s = new LiveSession(new FakeOrb(), {
      gemini: GCFG, agent: "coder", name: "Sam", usage: { record: () => {} } as any, log: (l) => t.logs.push(l),
      ask: async (_a, m) => { t.asked.push(m); return ask(m) }, claimGuardMs: 10, claimEarlyMs: 10, earlyHandOverMs: 20,
      ws: (u, h) => (t.made = new FakeGemini(u, h)),
      ...opts,
    })
    return t
  }
  const result = (made: FakeGemini, id: string) => made.of("function_result").find((e) => e.call_id === id)?.result as string | undefined

  it("hands the words over before the voice says a word, once, and a later hand_over is answered from that task", async () => {
    let finish!: (v: string) => void
    const t = talk(() => new Promise((r) => { finish = r }))
    expect(await t.s.start()).toBe(true)
    says(t.made, "u1", "user", ASK)
    voiceStarts(t.made)
    await wait(40)
    // No words from the voice yet: the agent already runs.
    expect(t.asked).toEqual([ASK])
    expect(t.logs.some((l) => /task guard-1 handed over by the session as the voice answers, \d+ms after the last words: Look into why/.test(l))).toBe(true)
    // The voice's "checking" line does not hand the words over again.
    says(t.made, "m1", "model", "Looking into that agent delay...")
    await wait(40)
    expect(t.asked).toEqual([ASK])
    expect(t.logs.join("\n")).not.toMatch(/handed nothing over/)
    // #3568: Gemini's own hand_over for the same turn runs nothing more.
    t.made.emit({ event_type: "function_call", call_id: "c1", name: "hand_over", arguments: { task: "Find why the agent starts late" } })
    await wait(20)
    expect(result(t.made, "c1")).toBeUndefined()
    finish("The hand-over waited for the claim guard.")
    await wait(20)
    expect(result(t.made, "c1")).toBe("The hand-over waited for the claim guard.")
    expect(t.asked).toEqual([ASK])
    t.made.emit({ event_type: "function_call", call_id: "c2", name: "hand_over", arguments: { task: "Find why the agent starts late" } })
    await wait(20)
    expect(result(t.made, "c2")).toBe(ALREADY_ANSWERED + "The hand-over waited for the claim guard.")
    t.s.stop("close_requested")
    expect(t.logs.join("\n")).toMatch(/turn 1: .*1 handed over/)
  })

  it("the result is told to the voice as the answer to the person's words", async () => {
    const t = talk(async () => "The guard waited four seconds after the voice.")
    expect(await t.s.start()).toBe(true)
    says(t.made, "u1", "user", ASK)
    voiceStarts(t.made)
    says(t.made, "m1", "model", "Right, checking.")
    // The person's floor ends once the voice is quiet; then the news call takes it.
    let told: string | undefined
    for (let i = 0; i < 40 && !told; i++) {
      await wait(50)
      t.made.emit({ event_type: "function_call", call_id: `n${i}`, name: "task_news", arguments: {} })
      await wait(5)
      const r = result(t.made, `n${i}`)
      if (r?.includes("four seconds")) told = r
    }
    expect(told).toContain(GUARD_RESULT_PREFIX + "The guard waited four seconds after the voice.")
    t.s.stop("close_requested")
  })

  it("Gemini's own hand_over before the voice starts runs once, as Gemini worded it", async () => {
    const t = talk(async () => "ok")
    expect(await t.s.start()).toBe(true)
    says(t.made, "u1", "user", ASK)
    t.made.emit({ event_type: "function_call", call_id: "c1", name: "hand_over", arguments: { task: "Find why the agent starts late" } })
    voiceStarts(t.made)
    says(t.made, "m1", "model", "On it.")
    await wait(60)
    expect(t.asked).toEqual(["Find why the agent starts late"])
    t.s.stop("close_requested")
  })

  it("the previous answer goes with words that need it (\"yes, go ahead and do that\")", async () => {
    const t = talk(async () => "Done.")
    expect(await t.s.start()).toBe(true)
    says(t.made, "u1", "user", "Hi Sam.")
    says(t.made, "m1", "model", "Hi! Shall I restart the build on main?")
    says(t.made, "u2", "user", "Yes, go ahead and restart it.")
    voiceStarts(t.made)
    await wait(40)
    expect(t.asked).toEqual([`Yes, go ahead and restart it.\n\nWhat you said just before these words: "Hi! Shall I restart the build on main?"`])
    t.s.stop("close_requested")
  })

  it("small talk and a question about the running work stay with the voice", async () => {
    let finish!: (v: string) => void
    const t = talk(() => new Promise((r) => { finish = r }))
    expect(await t.s.start()).toBe(true)
    says(t.made, "u1", "user", "Okay, Sam, good morning.")
    voiceStarts(t.made)
    says(t.made, "m1", "model", "Morning! What can I do?")
    await wait(40)
    expect(t.asked).toEqual([])
    t.made.emit({ event_type: "function_call", call_id: "c1", name: "hand_over", arguments: { task: "Check the deploy" } })
    await wait(20)
    expect(t.asked).toEqual(["Check the deploy"])
    await wait(800)
    says(t.made, "u2", "user", "Which step is it on now?")
    await wait(800)
    voiceStarts(t.made)
    await wait(40)
    expect(t.asked).toEqual(["Check the deploy"])
    finish("Deployed.")
    t.s.stop("close_requested")
  })

  it("a screen command is the short path's, done with no agent run", async () => {
    const t = talk(async () => "x", { instant: async (w) => /scroll down/i.test(w.join(" ")) ? "Scrolled down." : null })
    expect(await t.s.start()).toBe(true)
    says(t.made, "u1", "user", "scroll down a bit please")
    await wait(600)
    voiceStarts(t.made)
    await wait(40)
    expect(t.asked).toEqual([])
    expect(t.logs.some((l) => /heard a screen command: task guard-1 handed over by the session/.test(l))).toBe(true)
    expect(t.logs.join("\n")).not.toMatch(/as the voice answers/)
    t.s.stop("close_requested")
  })

  it("review 1: a cut-in and the tail of the cut answer do not split the person's words into two runs", async () => {
    // The quiet guard is out of the way: this is about the early hand-over only.
    const t = talk(async () => "ok", { claimGuardMs: 5_000 })
    expect(await t.s.start()).toBe(true)
    says(t.made, "u1", "user", ASK)
    voiceStarts(t.made)
    // The person speaks on over the voice: their words are not whole yet.
    t.made.emit({ event_type: "output.transcript.start", transcript_id: "u2", source: "user" })
    t.made.emit({ event_type: "output.transcript.delta", transcript_id: "u2", transcription_type: "interim", text: "and on the" })
    // The tail of the answer they cut into still comes in.
    says(t.made, "m1", "model", "So the background")
    await wait(40)
    expect(t.asked).toEqual([])
    t.made.emit({ event_type: "output.transcript.delta", transcript_id: "u2", transcription_type: "final", text: " and on the phone too." })
    await wait(750)
    voiceStarts(t.made)
    await wait(40)
    // One run, once their words are whole (the voice's real answer ended the first exchange).
    expect(t.asked).toHaveLength(1)
    expect(t.asked[0]).toMatch(/phone too/)
    t.s.stop("close_requested")
  })

  // #3410, live-e243f695: "Right." came in the middle of the sentence, and
  // its two halves ran as two tasks on the same screen.
  const half = "Can you open up the Google Map and show me the"
  const rest = " drive from Tunis to Tozeur?"
  const hangs = () => {
    const stopped: string[] = []
    const t = talk(async () => "", {
      claimGuardMs: 5_000,
      askStream: (_a, m, _on, signal) => new Promise((_r, no) => { t.asked.push(m); signal.addEventListener("abort", () => { stopped.push(m); no(new Error("cancelled")) }) }),
    })
    return Object.assign(t, { stopped })
  }

  it("#3410: a sentence that goes on after the hand-over is one run with all its words", async () => {
    const t = hangs()
    expect(await t.s.start()).toBe(true)
    says(t.made, "u1", "user", half)
    voiceStarts(t.made)
    says(t.made, "m1", "model", "Right.")
    await wait(60)
    expect(t.asked).toEqual([half])
    // The rest comes in pieces, with the voice's tail between them.
    says(t.made, "u2", "user", " drive from")
    says(t.made, "m2", "model", " Sure.")
    await wait(60)
    expect(t.stopped).toEqual([half])
    expect(t.asked).toHaveLength(1)
    says(t.made, "u3", "user", " Tunis to Tozeur?")
    // No sound from the voice: it goes all the same.
    await wait(60)
    expect(t.asked).toHaveLength(2)
    expect(t.asked[1].split("\n")[0]).toBe(half + rest)
    expect(t.asked[1]).toContain("a run may have begun on the first part")
    // Gemini's own call for it runs nothing more.
    t.made.emit({ event_type: "function_call", call_id: "c1", name: "hand_over", arguments: { task: "Show the drive from Tunis to Tozeur in Google Maps" } })
    await wait(30)
    expect(t.asked).toHaveLength(2)
    // The person is not told that the first half was stopped or failed.
    expect(JSON.stringify(t.made.sent)).not.toMatch(/stopped|did not work/i)
    t.s.stop("close_requested")
  })

  it("#3410: words that come one by one, with pauses, still end in one run of them all", async () => {
    const t = hangs()
    expect(await t.s.start()).toBe(true)
    for (const w of half.split(" ")) says(t.made, "u1", "user", ` ${w}`)
    voiceStarts(t.made)
    await wait(60)
    for (const w of rest.trim().split(" ")) { says(t.made, "u1", "user", ` ${w}`); await wait(w === "from" ? 1_100 : 5) }
    await wait(60)
    expect(t.asked.length - t.stopped.length).toBe(1)
    expect(t.asked.at(-1)!.split("\n")[0]).toBe(half + rest)
    t.s.stop("close_requested")
  })

  it("#3410: another sentence after a whole one leaves the work running", async () => {
    const t = hangs()
    expect(await t.s.start()).toBe(true)
    says(t.made, "u1", "user", "Open the release notes for the phone app.")
    voiceStarts(t.made)
    await wait(60)
    says(t.made, "u2", "user", " I never touched the keyboard for any of this.")
    await wait(100)
    expect(t.stopped).toEqual([])
    t.s.stop("close_requested")
  })

  it("#3410: a second sentence right after the first goes with it; thanks and a later request do not", async () => {
    const t = hangs()
    expect(await t.s.start()).toBe(true)
    says(t.made, "u1", "user", "Type the title A Weekend in Tozeur.")
    voiceStarts(t.made)
    await wait(60)
    says(t.made, "u2", "user", " And make it a heading.")
    await wait(60)
    expect(t.asked.map((m) => m.split("\n")[0])).toEqual(["Type the title A Weekend in Tozeur.", "Type the title A Weekend in Tozeur. And make it a heading."])
    says(t.made, "u3", "user", " Thank you.")
    await wait(60)
    expect(t.stopped).toHaveLength(1)
    await wait(3_100)
    says(t.made, "u4", "user", " Open the release notes for the phone app.")
    await wait(700)
    voiceStarts(t.made)
    await wait(60)
    expect(t.stopped).toHaveLength(1)
    expect(t.asked).toHaveLength(3)
    t.s.stop("close_requested")
  })

  it("#3410: joined words go when the voice speaks after them, then falls silent", async () => {
    const t = hangs()
    expect(await t.s.start()).toBe(true)
    says(t.made, "u1", "user", half)
    voiceStarts(t.made)
    await wait(60)
    says(t.made, "u2", "user", rest)
    voiceStarts(t.made)
    says(t.made, "m2", "model", "Sure.")
    await wait(100)
    expect(t.asked.map((m) => m.split("\n")[0])).toEqual([half, half + rest])
    t.s.stop("close_requested")
  })

  it("#3410: joined words go when a sound after them brings no final words", async () => {
    const t = hangs()
    expect(await t.s.start()).toBe(true)
    says(t.made, "u1", "user", half)
    voiceStarts(t.made)
    await wait(60)
    says(t.made, "u2", "user", rest)
    // The microphone picks up a sound: interim words, and nothing after them.
    t.made.emit({ event_type: "output.transcript.start", transcript_id: "u3", source: "user" })
    t.made.emit({ event_type: "output.transcript.delta", transcript_id: "u3", transcription_type: "interim", text: "uh" })
    await wait(300)
    expect(t.asked).toHaveLength(1)
    await wait(900)
    expect(t.asked.map((m) => m.split("\n")[0])).toEqual([half, half + rest])
    t.s.stop("close_requested")
  })

  it("#3410: \"stop\" in the middle of a joined sentence starts nothing", async () => {
    const t = hangs()
    expect(await t.s.start()).toBe(true)
    says(t.made, "u1", "user", half)
    voiceStarts(t.made)
    await wait(60)
    says(t.made, "u2", "user", " drive from")
    says(t.made, "u3", "user", " Stop.")
    await wait(1_200)
    expect(t.asked).toHaveLength(1)
    expect(t.stopped).toHaveLength(1)
    t.s.stop("close_requested")
  })

  it("review 2: a claim consumed for Gemini's hand_over does not stop the guard for the next words", async () => {
    const t = talk(() => new Promise(() => {}))
    expect(await t.s.start()).toBe(true)
    says(t.made, "u1", "user", ASK)
    t.made.emit({ event_type: "function_call", call_id: "c1", name: "hand_over", arguments: { task: "Find why the agent starts late" } })
    says(t.made, "m1", "model", "Checking that now.")
    await wait(40)
    expect(t.asked).toEqual(["Find why the agent starts late"])
    // Next words, not handed over early (no voice audio): the claim guard takes them.
    says(t.made, "u2", "user", "Also open the release notes for the phone app")
    says(t.made, "m2", "model", "Let me check on that.")
    await wait(60)
    // Queued behind the first task, which is still running.
    expect(t.logs.join("\n")).toMatch(/handed nothing over: task guard-1 handed over by the session: Also open the release notes for the phone app/)
    t.s.stop("close_requested")
  })

  it("review 3: a result held while the person speaks does not stop their words from going early", async () => {
    const finish: Array<(v: string) => void> = []
    const t = talk(() => new Promise((r) => { finish.push(r) }))
    expect(await t.s.start()).toBe(true)
    says(t.made, "u1", "user", "Check the deploy on the staging host")
    t.made.emit({ event_type: "function_call", call_id: "c1", name: "hand_over", arguments: { task: "Check the deploy" } })
    // The first hold ends (800 ms); its call is still open.
    await wait(850)
    // The person speaks again; the first result lands while it is held for them.
    says(t.made, "u2", "user", ASK)
    finish[0]("Deployed.")
    await wait(20)
    expect(t.made.of("function_result")).toEqual([])
    voiceStarts(t.made)
    await wait(40)
    expect(t.asked).toHaveLength(2)
    expect(t.asked[1]).toMatch(new RegExp(`^${ASK}`))
    t.s.stop("close_requested")
  })

  it("smallTalk: greetings, thanks and the voice's name only", () => {
    expect(smallTalk("Okay, Sam, good morning.", "Sam")).toBe(true)
    expect(smallTalk("Thank you so much!", "Sam")).toBe(false)
    expect(smallTalk("Thank you, that's", "Sam")).toBe(false)
    expect(smallTalk("Yes, thanks, bye", "Sam")).toBe(true)
    expect(smallTalk("Hi Sam, open the latest pull request", "Sam")).toBe(false)
  })
})
