import { afterEach, describe, expect, it, vi } from "vitest"
import { createServer, type Server } from "http"
import { mkdtempSync, rmSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import type { AddressInfo } from "net"
import { QWEN_NOT_A_SCREEN_ACTION, QWEN_SCREEN_RULE, QwenLive, QwenLiveError, qwenLiveUrl, type WsLike } from "../src/voice/live/qwen-live"
import { FAILED_PREFIX, GUARD_RESULT_PREFIX, LiveSession, MORE_PREFIX, RESULT_MAX_CHARS, UNSAID_PREFIX,type LiveSessionDeps, type OrbSocket } from "../src/voice/live/session"
import { Echoes } from "../src/voice/live/side-ear"
import { system } from "../src/voice/providers/system"
import { instantCommand } from "../src/voice/instant"
import { InstantQueue } from "../src/voice/instant-queue"
import { WORK_URGENT_RULE } from "../src/voice/live/late-results"
import { LiveUsageStore } from "../src/voice/live/usage-store"
import { TalkRecordStore } from "../src/voice/live/talk-records"
import { attachVoiceLive, liveAllowedOrigins, liveUpgradeRefusal } from "../src/daemon/voice-live-route"
import { askVia, assistantChat, liveAgentOf, liveConfigOf, liveSessionFactory, liveSettingsChanged, liveVoiceOf, QWEN_LIVE_FEMALE_VOICE, QWEN_LIVE_MALE_VOICE, sideEar, testLive } from "../src/daemon/voice-live-wiring"
import { claimOnly, liveInstructions, personaOf, withoutClaims, withoutFiller, LIVE_HISTORY_TURNS } from "../src/voice/live/context"
import { openDb, closeDb } from "../src/storage/sqlite"
import { AssistantStore } from "../src/daemon/assistant-store"
import { daemonConfigSchema } from "../src/daemon/config"
import { isControlPost } from "../src/daemon/mesh-auth"

// #2796 PR 2: the daemon's Qwen Live session, against a fake Qwen socket.

const KEY = "sk-live-secret-2796-abcdef"
const QCFG = { apiKey: KEY, workspace: "ws-abc123", region: "ap-southeast-1" as const, model: "qwen-audio-3.1-live" }

/** A Qwen Live socket the test drives. */
class FakeQwen implements WsLike {
  readyState = 0
  sent: any[] = []
  onopen: WsLike["onopen"] = null
  onmessage: WsLike["onmessage"] = null
  onerror: WsLike["onerror"] = null
  onclose: WsLike["onclose"] = null
  constructor(readonly url: string, readonly headers: Record<string, string>, private auto: "ok" | "refuse-key" | "rate" | "silent" = "ok") {
    queueMicrotask(() => {
      if (auto === "refuse-key") { this.onclose?.({ code: 1008, reason: `401 Unauthorized: bad key ${KEY}` }); return }
      this.readyState = 1
      this.onopen?.({})
    })
  }
  send(data: string) {
    const ev = JSON.parse(data)
    this.sent.push(ev)
    if (ev.type === "session.update") {
      if (this.auto === "ok") this.emit({ type: "session.updated", session: ev.session })
      if (this.auto === "rate") this.emit({ type: "error", error: { type: "invalid_request_error", code: "Throttling.RateQuota", message: "Requests rate limit exceeded" } })
    }
  }
  close() { if (this.readyState === 3) return; this.readyState = 3; queueMicrotask(() => this.onclose?.({ code: 1000, reason: "" })) }
  emit(ev: unknown) { this.onmessage?.({ data: JSON.stringify(ev) }) }
  drop() { this.readyState = 3; this.onclose?.({ code: 1006, reason: "" }) }
}

/** The orb's end of the local socket. */
class FakeOrb implements OrbSocket {
  out: Array<string | Buffer> = []
  closed = false
  private handlers: Record<string, Function[]> = {}
  send(d: string | Buffer) { this.out.push(d) }
  close() { this.closed = true }
  on(event: string, fn: Function) { (this.handlers[event] ??= []).push(fn) }
  say(data: Buffer, isBinary: boolean) { for (const f of this.handlers.message ?? []) f(data, isBinary) }
  get events(): any[] { return this.out.filter((x) => typeof x === "string").map((x) => JSON.parse(x as string)) }
  get audio(): Buffer[] { return this.out.filter((x) => Buffer.isBuffer(x)) as Buffer[] }
}

const tick = () => new Promise((r) => setTimeout(r, 0))
const dirs: string[] = []
function usage() { const d = mkdtempSync(join(tmpdir(), "live-usage-")); dirs.push(d); return new LiveUsageStore(join(d, "u.jsonl")) }
afterEach(() => { while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true }) })

function session(opts: { via?: LiveSessionDeps["via"]; auto?: ConstructorParameters<typeof FakeQwen>[2]; ask?: (a: string, m: string, s: AbortSignal) => Promise<string>; askStream?: LiveSessionDeps["askStream"]; taskLimitMs?: number; claimGuardMs?: number; claimEarlyMs?: number; now?: () => number; unsaidMs?: number; deliver?: LiveSessionDeps["deliver"]; idleEndMs?: number; instant?: LiveSessionDeps["instant"]; records?: TalkRecordStore; reconnectMs?: number[]; held?: LiveSessionDeps["held"]; instantQueue?: InstantQueue } = {}) {
  const orb = new FakeOrb()
  const logs: string[] = []
  let qwen!: FakeQwen
  const store = usage()
  const s = new LiveSession(orb, {
    qwen: QCFG, agent: "coder", usage: store, log: (l) => logs.push(l),
    ask: opts.ask ?? (async () => "Three issues are open."),
    taskLimitMs: opts.taskLimitMs,
    ...(opts.via ? { via: opts.via } : {}),
    claimGuardMs: opts.claimGuardMs ?? 20,
    unsaidMs: opts.unsaidMs,
    // One connection per talk here; coming back is tested in live-provider-errors-3797.
    reconnectMs: opts.reconnectMs ?? [],
    ...(opts.claimEarlyMs ? { claimEarlyMs: opts.claimEarlyMs } : {}),
    ...(opts.now ? { now: opts.now } : {}),
    ...(opts.askStream ? { askStream: opts.askStream } : {}),
    ...(opts.instant ? { instant: opts.instant } : {}),
    ...(opts.held ? { held: opts.held } : {}),
    ...(opts.instantQueue ? { instantQueue: opts.instantQueue } : {}),
    ...(opts.deliver ? { deliver: opts.deliver, idleEndMs: opts.idleEndMs } : {}),
    ...(opts.records ? { records: opts.records, name: "Coder" } : {}),
    ws: (url, headers) => (qwen = new FakeQwen(url, headers, opts.auto ?? "ok")),
  })
  return { s, orb, logs, store, get qwen() { return qwen } }
}

describe("Qwen Live client (Live reference, client mode)", () => {
  it("opens the workspace's Live address with the key in the header only, and asks for 3.1 flash, server VAD + client mode", async () => {
    let made!: FakeQwen
    const q = new QwenLive(QCFG, {}, (url, h) => (made = new FakeQwen(url, h)))
    await q.open()
    expect(made.url).toBe("wss://ws-abc123.ap-southeast-1.maas.aliyuncs.com/api-ws/v1/live?model=qwen-audio-3.1-live")
    expect(made.url).not.toContain(KEY)
    expect(made.headers).toEqual({ Authorization: `Bearer ${KEY}` })
    expect(made.sent[0]).toMatchObject({ type: "session.update", session: { model: "qwen-audio-3.1-realtime-flash", turn_detection: { type: "server_vad" }, input_audio_format: "pcm", output_audio_format: "pcm", delegation: { type: "client" } } })
    // Live refuses a session.update or session.close without an event_id ("Invalid client event").
    expect(made.sent[0].event_id).toMatch(/^evt_\S{1,120}$/)
    q.close()
    const close = made.sent.find((e: any) => e.type === "session.close")
    expect(close?.event_id).toMatch(/^evt_/)
    expect(close.event_id).not.toBe(made.sent[0].event_id)
    expect(qwenLiveUrl({ ...QCFG, region: "cn-beijing" })).toContain(".cn-beijing.maas.aliyuncs.com/")
  })

  it("asks for the turn mode the voice model takes: duplex for the 4.0 preview (#3767, live-ec26754c)", async () => {
    let made!: FakeQwen
    const q = new QwenLive({ ...QCFG, voiceModel: "qwen-audio-4.0-realtime-preview" }, {}, (url, h) => (made = new FakeQwen(url, h)))
    await q.open()
    expect(made.sent[0].session).toMatchObject({ model: "qwen-audio-4.0-realtime-preview", turn_detection: { type: "duplex" } })
    q.close()
  })

  it("a refused key is said in words, without the key", async () => {
    const q = new QwenLive(QCFG, {}, (u, h) => new FakeQwen(u, h, "refuse-key"))
    const e = await q.open().catch((x) => x)
    expect(e).toBeInstanceOf(QwenLiveError)
    expect(e.kind).toBe("auth")
    expect(e.message).not.toContain(KEY)
  })

  it("a rate limit at open is recognised (C6)", async () => {
    const e = await new QwenLive(QCFG, {}, (u, h) => new FakeQwen(u, h, "rate")).open().catch((x) => x)
    expect(e.kind).toBe("rate")
    expect(e.message).toMatch(/request limit/)
  })
})

describe("the phone's Chat shows a live talk as text (#3269)", () => {
  const talk = async (via?: "phone") => {
    const t = session({ via })
    await t.s.start()
    t.qwen.emit({ type: "session.input_transcript.delta", delta: "What is" })
    t.qwen.emit({ type: "session.input_transcript.delta", delta: " open?" })
    t.qwen.emit({ type: "session.output_transcript.delta", delta: "Three issues." })
    const turns = t.orb.events.filter((e) => e.type === "turn")
    t.s.stop("close_requested")
    return turns
  }

  it("sends the phone each side's words so far", async () => {
    const turns = await talk("phone")
    expect(turns[0]).toEqual({ type: "turn", n: 1, you: "What is", agent: "" })
    expect(turns.at(-1)).toMatchObject({ n: 1, you: "What is open?", agent: "Three issues." })
  })

  it("the orb gets no such frame", async () => { expect(await talk()).toEqual([]) })
})

describe("held keys in a live talk (#3718)", () => {
  const held = () => {
    const letGo: string[] = []
    return { letGo, deps: { active: true, heard() {}, release: async (why: string) => { letGo.push(why); return { released: ["w"], error: null } } } as LiveSessionDeps["held"] }
  }

  it("lets go when stop is heard, before the talk ends", async () => {
    const h = held()
    const t = session({ held: h.deps })
    await t.s.start()
    t.qwen.emit({ type: "session.input_transcript.delta", delta: "stop" })
    expect(h.letGo[0]).toBe("stop said")
    t.s.stop("close_requested")
  })

  it("#3756: stop drops the screen commands still waiting, with no agent task running", async () => {
    const queue = new InstantQueue()
    let hold!: () => void
    void queue.run("click the name field", () => new Promise<void>((r) => { hold = r }))
    const typed: string[] = []
    const left = queue.run("type Sam Lee", async () => { typed.push("Sam Lee") })
    const t = session({ instantQueue: queue })
    await t.s.start()
    t.qwen.emit({ type: "session.input_transcript.delta", delta: "stop" })
    hold()
    expect(await left).toEqual({ dropped: true })
    expect(typed).toEqual([])
    t.s.stop("close_requested")
  })

  it("lets go when the talk ends, and when the connection is lost", async () => {
    for (const end of ["close", "lost"] as const) {
      const h = held()
      const t = session({ held: h.deps })
      await t.s.start()
      if (end === "close") t.s.stop("close_requested")
      else t.qwen.drop()
      expect(h.letGo, end).toContain("the talk ended")
    }
  })
})

describe("a live talk", () => {
  it("relays audio both ways as the Live reference names it", async () => {
    const t = session()
    expect(await t.s.start()).toBe(true)
    expect(t.orb.events).toContainEqual({ type: "ready" })
    t.orb.say(Buffer.from([1, 2, 3, 4]), true)
    expect(t.qwen.sent.at(-1)).toMatchObject({ type: "session.input_audio.append", audio: Buffer.from([1, 2, 3, 4]).toString("base64") })
    t.qwen.emit({ type: "session.output_audio.delta", delta: Buffer.from([9, 8]).toString("base64") })
    expect(t.orb.audio.at(-1)).toEqual(Buffer.from([9, 8]))
  })

  it("a call of the same agent is said in the talk once the person is quiet (#2854)", async () => {
    const t = session()
    await t.s.start()
    expect(t.s.agent).toBe("coder")
    expect(t.s.relay("[Call during this talk] the deploy is done")).toBe(true)
    for (let i = 0; i < 20 && !t.qwen.sent.some((e) => e.type === "session.commentary.append"); i++) await tick()
    expect(t.qwen.sent.at(-1)).toMatchObject({ type: "session.commentary.append", content: "[Call during this talk] the deploy is done" })
    t.s.stop("close_requested")
    expect(t.s.relay("x")).toBe(false)
  })

  it("a call sent to Qwen reports said; one still waiting when the talk stops reports not said (#2854 review)", async () => {
    const t = session()
    await t.s.start()
    const sent: boolean[] = []
    t.s.relay("[Call during this talk] one", (v) => sent.push(v))
    for (let i = 0; i < 20 && !sent.length; i++) await tick()
    expect(sent).toEqual([true])
    // The voice has not said the first yet, so the next one waits; then the talk stops.
    t.s.relay("[Call during this talk] two", (v) => sent.push(v))
    t.s.stop("close_requested")
    for (let i = 0; i < 5; i++) await tick()
    expect(sent).toEqual([true, false])
  })

  it("cutting in while the voice talks tells the orb to drop its queued audio, once", async () => {
    const t = session()
    await t.s.start()
    t.qwen.emit({ type: "session.input_transcript.delta", delta: "hello" })
    expect(t.orb.events.filter((e) => e.type === "flush")).toHaveLength(0)
    t.qwen.emit({ type: "session.output_audio.delta", delta: "AAAA" })
    t.qwen.emit({ type: "session.input_transcript.delta", delta: "wait" })
    t.qwen.emit({ type: "session.input_transcript.delta", delta: " stop" })
    expect(t.orb.events.filter((e) => e.type === "flush")).toHaveLength(1)
  })

  describe("claim guard: a \"checking\" answer with no hand-over (#2796)", () => {
    const Q = "Hakeem, how many open issues are there on the KSIANT project in GitLab right now?"
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
    const heard = (t: ReturnType<typeof session>, w: string) => t.qwen.emit({ type: "session.input_transcript.delta", delta: w })
    const said = (t: ReturnType<typeof session>, w: string) => t.qwen.emit({ type: "session.output_transcript.delta", delta: w })

    it("hands the heard words to the agent itself, logs it, and the result goes as a message for the voice to say", async () => {
      const asked: string[] = []
      const t = session({ ask: async (_a, m) => { asked.push(m); return "Sixty-five are open." } })
      await t.s.start()
      heard(t, Q); said(t, "On it, checking the count now. "); said(t, "Working on it.")
      await wait(60); await tick()
      expect(asked).toEqual([Q])
      expect(t.logs.some((l) => /voice said "On it, checking the count now\. Working on it\." and handed nothing over: task guard-1 handed over by the session: Hakeem/.test(l))).toBe(true)
      // The part waits until the person's words are HEARING_MS old.
      for (let i = 0; i < 40 && !t.qwen.sent.some((e) => e.type === "session.item.create"); i++) await wait(50)
      expect(t.qwen.sent.filter((e) => e.type === "session.item.create").at(-1)).toMatchObject({
        item: { type: "message", role: "user", content: [{ type: "input_text", text: GUARD_RESULT_PREFIX + "Sixty-five are open." }] },
      })
      expect(t.qwen.sent.some((e) => e.type === "session.commentary.append")).toBe(false)
    })

    // #3666 hands the words over as Gemini's voice starts; Qwen hands over
    // itself (1.9 s, live-8620e9b0), so it keeps the guard after its speech.
    it("#3666: on Qwen the voice starting hands nothing over; the guard still does after its claim", async () => {
      const asked: string[] = []
      const t = session({ ask: async (_a, m) => { asked.push(m); return "x" }, claimGuardMs: 300 })
      await t.s.start()
      heard(t, Q)
      t.qwen.emit({ type: "session.output_audio.delta", delta: "AAAA" })
      await wait(100)
      expect(asked).toEqual([])
      said(t, "On it, checking the count now.")
      await wait(400); await tick()
      expect(asked).toEqual([Q])
      expect(t.logs.join("\n")).not.toMatch(/as the voice answers/)
    })

    it("waits for words heard after the claim (pm-agent's live-7cf14eb4: Qwen spoke before the transcript)", async () => {
      const asked: string[] = []
      const t = session({ ask: async (_a, m) => { asked.push(m); return "x" } })
      await t.s.start()
      said(t, "On it, checking the count now.")
      await wait(60)
      expect(asked).toEqual([])
      heard(t, Q)
      await wait(60); await tick()
      expect(asked).toEqual([Q])
    })

    it("does nothing when Qwen hands it over, even after the claim", async () => {
      const asked: string[] = []
      const t = session({ ask: async (_a, m) => { asked.push(m); return "x" } })
      await t.s.start()
      heard(t, Q); said(t, "On it, checking the count now.")
      t.qwen.emit({ type: "session.delegation.created", delegation_id: "d1", summary: "Count KSIANT open issues" })
      await wait(60); await tick()
      expect(asked).toEqual(["Count KSIANT open issues"])
    })

    it("does nothing when Qwen's hand-over came before the words were heard (probe live-dfdb0978)", async () => {
      const asked: string[] = []
      const t = session({ ask: async (_a, m) => { asked.push(m); return "x" } })
      await t.s.start()
      t.qwen.emit({ type: "session.delegation.created", delegation_id: "d1", summary: "Count KSIANT open issues" })
      heard(t, Q); said(t, "On it, checking the count now.")
      await wait(60); await tick()
      expect(asked).toEqual(["Count KSIANT open issues"])
    })

    it("after a handed-over task's result is told, the next claim with no hand-over is guarded again", async () => {
      const asked: string[] = []
      const t = session({ ask: async (_a, m) => { asked.push(m); return "x" } })
      await t.s.start()
      heard(t, Q)
      t.qwen.emit({ type: "session.delegation.created", delegation_id: "d1", summary: "Count KSIANT open issues" })
      said(t, "On it, checking the count now.")
      await wait(60)
      said(t, "There are sixty-five open issues.")
      await wait(60)
      heard(t, "and how many merge requests are open"); said(t, "Checking that now.")
      for (let i = 0; i < 40 && asked.length < 2; i++) await wait(50)
      expect(asked).toEqual(["Count KSIANT open issues", "and how many merge requests are open"])
    })

    it("does nothing for a real answer, or for a few words like thanks", async () => {
      const asked: string[] = []
      const t = session({ ask: async (_a, m) => { asked.push(m); return "x" } })
      await t.s.start()
      heard(t, "how are you today"); said(t, "I'm well, thanks for asking.")
      await wait(60)
      heard(t, "thanks"); said(t, "Still on it.")
      await wait(60); await tick()
      expect(asked).toEqual([])
    })
  })

  it("a handed-over task runs as an agent run and its answer goes back for the voice to tell", async () => {
    const asked: string[] = []
    const t = session({ ask: async (agent, m) => { asked.push(`${agent}: ${m}`); return "Three issues are open." } })
    await t.s.start()
    t.qwen.emit({ type: "session.delegation.created", delegation_id: "d1", summary: "Count open issues", context: "on agentx" })
    await tick(); await tick()
    expect(asked).toEqual(["coder: Count open issues\n\non agentx"])
    expect(t.qwen.sent.at(-1)).toMatchObject({ type: "session.commentary.append", delegation_id: "d1", content: "Three issues are open." })
    expect(t.orb.events.filter((e) => e.type === "working").map((e) => e.tasks)).toEqual([1, 0])
  })

  it("a streamed answer: the first sentence goes as the task's result at once, the rest as commentary (#2796)", async () => {
    let finish!: () => void
    const t = session({
      askStream: async (_a, _m, on) => {
        on.onText("Four merge requests are open. ")
        on.onText("The oldest")
        await new Promise<void>((r) => (finish = r))
        on.onText(" waits for review.")
        return "Four merge requests are open. The oldest waits for review."
      },
    })
    await t.s.start()
    t.qwen.emit({ type: "session.delegation.created", delegation_id: "d9", summary: "open MRs" })
    await tick(); await tick(); await tick()
    // Sent while the agent is still writing.
    expect(t.qwen.sent.at(-1)).toMatchObject({ type: "session.commentary.append", delegation_id: "d9", content: "Four merge requests are open." })
    // The voice tells it (a few bytes: done at once), then the rest may go.
    t.qwen.emit({ type: "session.output_audio.delta", delta: "AAAA" })
    finish()
    await new Promise((r) => setTimeout(r, 100))
    const more = t.qwen.sent.at(-1)
    expect(more).toMatchObject({ type: "session.commentary.append", content: MORE_PREFIX + "The oldest waits for review." })
    // Qwen refuses a second append on the same task id.
    expect("delegation_id" in more).toBe(false)
    expect(t.orb.events.filter((e) => e.type === "working").map((e) => e.tasks)).toEqual([1, 0])
    expect(t.logs.some((l) => /task d9 answered in \d+ms .*first text \d+ms, first part sent \d+ms/.test(l))).toBe(true)
  })

  it("a drawing in the answer is never given to the voice as words (#3967)", async () => {
    const block = '```agentx:ui\n{"draw":{"kind":"steps","items":[{"t":"Boil","at":"boil"},{"t":"Pour","at":"pour"}]}}\n```'
    for (const streamed of [true, false]) {
      const t = session({ askStream: async (_a, _m, on) => { if (streamed) { on.onText("Boil it, then pour it.\n```age"); on.onText(block.slice(6)) } return `Boil it, then pour it.\n${block}` } })
      await t.s.start()
      t.qwen.emit({ type: "session.delegation.created", delegation_id: "d9", summary: "tea" })
      await new Promise((r) => setTimeout(r, 50))
      const sent = JSON.stringify(t.qwen.sent)
      expect(sent).toContain("Boil it, then pour it.")
      expect(sent).not.toContain("agentx:ui")
      expect(sent).not.toContain("steps")
    }
  })

  it("a tool call sends what the agent said before it", async () => {
    let go!: () => void
    const t = session({
      askStream: async (_a, _m, on) => {
        on.onText("Let me look at GitLab")
        on.onTool()
        await new Promise<void>((r) => (go = r))
        on.onText("Two are open.")
        return ""
      },
    })
    await t.s.start()
    t.qwen.emit({ type: "session.delegation.created", delegation_id: "d10", summary: "s" })
    await tick(); await tick(); await tick()
    expect(t.qwen.sent.at(-1)).toMatchObject({ delegation_id: "d10", content: "Let me look at GitLab" })
    t.qwen.emit({ type: "session.output_audio.delta", delta: "AAAA" })
    go()
    await new Promise((r) => setTimeout(r, 100))
    expect(t.qwen.sent.at(-1).content).toBe(MORE_PREFIX + "Two are open.")
  })

  it("a result waits while the person is talking, then goes (Anis 12-01: hold it until I finish)", async () => {
    const t = session({ ask: async () => "Three issues are open." })
    await t.s.start()
    t.qwen.emit({ type: "session.input_transcript.delta", delta: "and also" })
    t.qwen.emit({ type: "session.delegation.created", delegation_id: "d11", summary: "s" })
    await new Promise((r) => setTimeout(r, 300))
    expect(t.qwen.sent.some((e) => e.type === "session.commentary.append")).toBe(false)
    await new Promise((r) => setTimeout(r, 800))
    expect(t.qwen.sent.at(-1)).toMatchObject({ delegation_id: "d11", content: "Three issues are open." })
    expect(t.logs.some((l) => /task d11 held a part \d+ms while the person spoke/.test(l))).toBe(true)
  }, 5000)

  // 300 ms of the voice's 24 kHz 16-bit audio.
  const speech300ms = () => Buffer.alloc(48 * 300).toString("base64")
  const commentaries = (t: { qwen: FakeQwen }) => t.qwen.sent.filter((e) => e.type === "session.commentary.append")

  it("the voice never cuts its own sentence: a later part waits until it has said the first (Anis 12-01)", async () => {
    let more!: () => void
    const t = session({
      askStream: async (_a, _m, on) => {
        on.onText("Two PRs are open. ")
        await new Promise<void>((r) => (more = r))
        on.onText("One is yours.")
        return ""
      },
    })
    await t.s.start()
    t.qwen.emit({ type: "session.delegation.created", delegation_id: "v1", summary: "s" })
    await tick(); await tick(); await tick()
    expect(commentaries(t)).toHaveLength(1)
    t.qwen.emit({ type: "session.output_audio.delta", delta: speech300ms() })
    more()
    await new Promise((r) => setTimeout(r, 100))
    expect(commentaries(t)).toHaveLength(1)
    await new Promise((r) => setTimeout(r, 400))
    expect(commentaries(t).at(-1).content).toBe(MORE_PREFIX + "One is yours.")
    expect(t.logs.some((l) => /task v1 held a part \d+ms while the voice was talking/.test(l))).toBe(true)
  }, 5000)

  it("parts that came in while the voice talked go in one breath", async () => {
    const t = session({
      askStream: async (_a, _m, on) => {
        on.onText("Checking GitLab.")
        on.onTool()
        on.onText("Found three.")
        on.onTool()
        on.onText("All are old.")
        return ""
      },
    })
    await t.s.start()
    t.qwen.emit({ type: "session.output_audio.delta", delta: speech300ms() })
    t.qwen.emit({ type: "session.delegation.created", delegation_id: "v2", summary: "s" })
    await new Promise((r) => setTimeout(r, 600))
    expect(commentaries(t).map((e) => e.content)).toEqual(["Checking GitLab. Found three. All are old."])
    expect(commentaries(t)[0].delegation_id).toBe("v2")
  }, 5000)

  it("a part sent and not yet voiced holds the next for a short while only", async () => {
    let more!: () => void
    const t = session({
      askStream: async (_a, _m, on) => {
        on.onText("First. ")
        await new Promise<void>((r) => (more = r))
        on.onText("Second.")
        return ""
      },
    })
    await t.s.start()
    t.qwen.emit({ type: "session.delegation.created", delegation_id: "v3", summary: "s" })
    await tick(); await tick(); await tick()
    more()
    await new Promise((r) => setTimeout(r, 500))
    expect(commentaries(t)).toHaveLength(1)
    await new Promise((r) => setTimeout(r, 2_000))
    expect(commentaries(t).at(-1).content).toBe(MORE_PREFIX + "Second.")
  }, 6000)

  it("tasks run side by side: the second never waits for the first (#3767)", async () => {
    const order: string[] = []
    let release!: () => void
    const t = session({
      ask: async (_a, m) => {
        order.push(`start ${m}`)
        if (m === "one") await new Promise<void>((r) => (release = r))
        order.push(`end ${m}`)
        return m
      },
    })
    await t.s.start()
    t.qwen.emit({ type: "session.delegation.created", delegation_id: "a", summary: "one" })
    t.qwen.emit({ type: "session.delegation.created", delegation_id: "b", summary: "two" })
    await tick(); await tick()
    expect(order).toEqual(["start one", "start two", "end two"])
    expect(t.orb.events.filter((e) => e.type === "working").map((e) => e.tasks).slice(0, 2)).toEqual([1, 2])
    release()
    await new Promise((r) => setTimeout(r, 20))
    expect(order).toEqual(["start one", "start two", "end two", "end one"])
  })

  it("logs how long the person waited for the voice, for a direct reply and for a task's result", async () => {
    let now = 1_000
    const orb = new FakeOrb()
    const logs: string[] = []
    let qwen!: FakeQwen
    const s = new LiveSession(orb, {
      qwen: QCFG, agent: "coder", usage: usage(), log: (l) => logs.push(l), now: () => now,
      ask: async () => "Done.",
      ws: (url, headers) => (qwen = new FakeQwen(url, headers, "ok")),
    })
    await s.start()
    qwen.emit({ type: "session.input_transcript.delta", delta: "how are you" })
    now += 1_300
    qwen.emit({ type: "session.output_audio.delta", delta: "AAAA" })
    expect(logs.at(-1)).toMatch(/voice answered 1300ms after the last words heard$/)
    now += 5_000
    qwen.emit({ type: "session.delegation.created", delegation_id: "d12", summary: "s" })
    await new Promise((r) => setTimeout(r, 20))
    expect(logs.some((l) => /task d12 answered in 0ms .*handed over 6300ms after the last words/.test(l))).toBe(true)
    now += 2_100
    qwen.emit({ type: "session.output_audio.delta", delta: "AAAA" })
    // A sound is no proof the result was said (#3620): only its words are.
    expect(logs.at(-1)).toMatch(/task d12: the voice started 2100ms after its part was sent/)
    qwen.emit({ type: "session.output_transcript.delta", delta: "Still checking. " })
    expect(logs.some((l) => / voiced /.test(l))).toBe(false)
    now += 400
    qwen.emit({ type: "session.output_transcript.delta", delta: "It's done." })
    expect(logs.at(-1)).toMatch(/task d12 voiced 2500ms after its part was sent/)
  })

  it("#3620: a result the voice never says is logged as never voiced when the talk ends", async () => {
    let now = 1_000
    const logs: string[] = []
    let qwen!: FakeQwen
    const s = new LiveSession(new FakeOrb(), {
      qwen: QCFG, agent: "coder", usage: usage(), log: (l) => logs.push(l), now: () => now,
      ask: async () => "AgentX 0.466.0 is deployed on the Mac.",
      ws: (url, headers) => (qwen = new FakeQwen(url, headers, "ok")),
    })
    await s.start()
    qwen.emit({ type: "session.input_transcript.delta", delta: "what version is deployed" })
    now += 1_000
    qwen.emit({ type: "session.delegation.created", delegation_id: "d1", summary: "s" })
    await new Promise((r) => setTimeout(r, 20))
    now += 500
    qwen.emit({ type: "session.output_audio.delta", delta: "AAAA" })
    qwen.emit({ type: "session.output_transcript.delta", delta: "Still looking into the version details for AgentX." })
    expect(logs.some((l) => /task d1 voiced/.test(l))).toBe(false)
    now += 1_000
    s.stop("test")
    expect(logs.some((l) => /task d1 never voiced: sent 1500ms before the end \(the voice spoke after it, in other words\)/.test(l))).toBe(true)
  })

  describe("#3740: a part Qwen stays silent on, and the next request (live-6d67478f)", () => {
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
    const messages = (t: { qwen: FakeQwen }) => t.qwen.sent.filter((e) => e.type === "session.item.create").map((e) => e.item.content[0].text)
    const talk = async (unsaidMs: number, claim = "") => {
      const asked: string[] = []
      const t = session({ unsaidMs, ask: async (_a, m) => { asked.push(m); return "The base is drawn on the canvas." } })
      await t.s.start()
      t.qwen.emit({ type: "session.delegation.created", delegation_id: "d1", summary: "Draw the base" })
      if (claim) t.qwen.emit({ type: "session.output_transcript.delta", delta: claim })
      await wait(20)
      return { t, asked }
    }

    it.each(["", "On it."])("hands the second request over while the first answer is still unsaid (voice said \"%s\")", async (claim) => {
      const { t, asked } = await talk(5_000, claim)
      t.qwen.emit({ type: "session.input_transcript.delta", delta: "Nice. Now put a big dome on top." })
      t.qwen.emit({ type: "session.output_transcript.delta", delta: "I'm adding the dome on top now." })
      await wait(100)
      expect(asked).toEqual(["Draw the base", "Nice. Now put a big dome on top."])
      t.s.stop("test")
      const log = t.logs.join("\n")
      // With nothing said in between, the log counts both requests as one turn.
      expect(log).toContain(`said "I'm adding the dome on top now.", ${claim ? 1 : 2} handed over`)
      expect(log).toMatch(/task d1 never voiced: .*\(the person spoke before the voice said it\)/)
    })

    it("sends the part once more as a message, and says so in the log", async () => {
      const { t } = await talk(50)
      await wait(200)
      expect(messages(t)).toEqual([UNSAID_PREFIX + "The base is drawn on the canvas."])
      expect(t.logs.join("\n")).toMatch(/task d1: the voice said nothing \d+ms after its part was sent: 1 part\(s\) sent again/)
      t.s.stop("test")
      expect(t.logs.join("\n")).toMatch(/task d1 never voiced: .*\(sent twice\)/)
    })

    it("does not repeat it once the voice makes a sound, or the person speaks", async () => {
      for (const ev of [{ type: "session.output_audio.delta", delta: "AAAA" }, { type: "session.input_transcript.delta", delta: "thanks" }]) {
        const { t } = await talk(100)
        t.qwen.emit(ev)
        await wait(200)
        expect(messages(t), ev.type).toEqual([])
        t.s.stop("test")
      }
    })
  })

  describe("#3756: Qwen's screen tool does a click, typing or scroll with no agent run", () => {
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
    const LOUD = Buffer.alloc(2048)
    for (let i = 0; i < 1024; i++) LOUD.writeInt16LE(i % 2 ? 8000 : -8000, i * 2)
    const talk = async (act: LiveSessionDeps["instant"] = async (w) => instantCommand(w[0]!) ? `Done: ${w[0]}.` : null, instantQueue?: InstantQueue) => {
      let skew = 0
      const asked: string[] = [], seen: string[] = []
      const t = session({ now: () => Date.now() + skew, unsaidMs: 60_000, instantQueue, ask: async (_a, m) => { asked.push(m); return "Agent answer." }, instant: (w) => { seen.push(w[0]!); return act!(w) } })
      await t.s.start()
      return {
        t, asked, seen,
        /** The person speaks for a moment, then is quiet. */
        speaks: () => { skew += 3_000; t.orb.say(LOUD, true); skew += 1_200 },
        heard: (w: string) => t.qwen.emit({ type: "session.input_transcript.delta", delta: w }),
        calls: (id: string, command: string, name = "screen") => t.qwen.emit({ type: "session.event", event: { type: "response.output_item.done", item: { type: "function_call", call_id: id, name, arguments: JSON.stringify({ command }) } } }),
        hands: (id: string, summary: string, context?: unknown) => t.qwen.emit({ type: "session.delegation.created", delegation_id: id, summary, context }),
        answer: (id: string) => t.qwen.sent.filter((e) => e.item?.type === "function_call_output" && e.item.call_id === id).map((e) => e.item.output),
        messages: () => t.qwen.sent.filter((e) => e.item?.type === "message"),
      }
    }

    it("is offered only when there is a Mac to act on", async () => {
      const x = await talk(), plain = session()
      await plain.s.start()
      const [with_, without] = [x.t, plain].map((t) => t.qwen.sent.find((e) => e.type === "session.update").session)
      expect(with_.tools).toMatchObject([{ type: "function", name: "screen" }])
      expect(with_.instructions).toContain(QWEN_SCREEN_RULE)
      expect(with_.delegation).toEqual({ type: "client" })
      expect(without.tools).toBeUndefined()
      expect(without.instructions).not.toContain(QWEN_SCREEN_RULE)
      x.t.s.stop("test"); plain.s.stop("test")
    })

    it.each(["click Submit", "type hello world", "scroll down"])("%s: answered only once it is done, and never twice for one call", async (command) => {
      let finish!: (said: string) => void
      const x = await talk(() => new Promise((r) => { finish = r }))
      x.speaks(); x.heard(command); x.calls("c1", command); x.calls("c1", command)
      await wait(10)
      expect(x.seen).toEqual([command])
      expect(x.answer("c1")).toEqual([])
      finish("It is done.")
      await wait(10)
      expect(x.answer("c1")).toEqual(["It is done."])
      expect(x.asked).toEqual([])
      x.t.s.stop("test")
    })

    it("acts once when the call comes before the words are heard", async () => {
      const x = await talk()
      x.speaks(); x.calls("c1", "click Submit"); x.heard("Click Submit.")
      await wait(700)
      expect(x.seen).toEqual(["click Submit"])
      // And the next words are a request of their own.
      x.speaks(); x.calls("c2", "click Cancel"); x.heard("Click Cancel.")
      await wait(700)
      expect(x.seen).toEqual(["click Submit", "click Cancel"])
      expect(x.asked).toEqual([])
      x.t.s.stop("test")
    })

    it("times a call that beats its words from this sentence, not the one before (#3597)", async () => {
      const x = await talk()
      x.speaks(); x.heard("Click Submit."); x.calls("c1", "click Submit"); await wait(10)
      x.speaks(); x.calls("c2", "scroll down"); await wait(10)
      const line = x.t.logs.filter((l) => l.startsWith("[voice-timing]")).at(-1)!
      expect(line).toMatch(/scroll "scroll down": \d{1,2} ms word to action, 12\d\d ms mic to action .*; mic quiet to call 12\d\d ms \(words not in yet\), action \d+ ms$/)
      expect(x.t.logs.some((l) => l.includes("run on the Mac before its words came: scroll down"))).toBe(true)
      x.t.s.stop("test")
    })

    it("acts once when the words were already done, and the voice gets the result once", async () => {
      const x = await talk()
      x.speaks(); x.heard("Click Submit.")
      await wait(400)
      expect(x.seen).toEqual(["Click Submit."])
      x.calls("c1", "click Submit")
      await wait(1_200)
      expect(x.seen).toHaveLength(1)
      expect(x.answer("c1")).toEqual(["Done: Click Submit.."])
      expect(x.messages()).toEqual([])
      x.t.s.stop("test")
    })

    it("does both actions of one sentence, and not a third time by a hand-over", async () => {
      const x = await talk()
      x.speaks(); x.heard("Click the name field, and then type Sam Lee.")
      x.calls("c1", "click the name field"); await wait(10)
      x.calls("c2", "type Sam Lee"); await wait(10)
      x.hands("d1", "Type Sam Lee"); await wait(50)
      expect(x.seen).toEqual(["click the name field", "type Sam Lee"])
      expect(x.asked).toEqual([])
      x.t.s.stop("test")
    })

    it("hands the rest of the sentence to the agent, with what was already done", async () => {
      const x = await talk()
      x.speaks(); x.heard("Scroll down, and then tell me what the page says.")
      x.calls("c1", "scroll down"); await wait(10)
      x.hands("d1", "Tell me what the page says"); await wait(50)
      expect(x.seen[0]).toBe("scroll down")
      expect(x.asked).toHaveLength(1)
      expect(x.asked[0]).toContain('"scroll down" (Done: scroll down.)')
      x.t.s.stop("test")
    })

    it("keeps the rest of a hand-over that repeats a long command already done", async () => {
      for (const [did, all] of [
        ["type hello world", "Type hello world, and then tell me what the page says"],
        ["type hello world", "Type hello world, and then press Enter"],
        ["click Save Changes", "Click Save Changes and open the monthly report"],
      ]) {
        const x = await talk()
        x.speaks(); x.heard(`${all}.`)
        x.calls("c1", did); await wait(10)
        x.hands("d1", all); await wait(50)
        expect(x.seen).toEqual([did])
        expect(x.asked).toHaveLength(1)
        expect(x.asked[0]).toContain(`"${did}" (Done: ${did}.)`)
        x.t.s.stop("test")
      }
    })

    it("does not do words again that were just handed over", async () => {
      const x = await talk()
      x.speaks(); x.hands("d1", "Click Submit"); await wait(10)
      x.calls("c1", "click Submit"); await wait(10)
      expect(x.seen).toEqual(["Click Submit"])
      expect(x.answer("c1")).toHaveLength(1)
      x.t.s.stop("test")
    })

    it("does a command once that was handed over after another screen call", async () => {
      const x = await talk()
      x.speaks(); x.heard("Scroll down, and then click Next.")
      x.calls("c1", "scroll down"); await wait(10)
      x.hands("d1", "Click Next"); await wait(10)
      x.calls("c2", "click Next"); await wait(10)
      expect(x.seen).toEqual(["scroll down", "Click Next"])
      expect(x.asked).toEqual([])
      expect(x.answer("c2")).toHaveLength(1)
      x.t.s.stop("test")
    })

    it("does a command as often as the voice calls for it: \"next tab, twice\"", async () => {
      const x = await talk()
      x.speaks(); x.heard("Next tab, twice.")
      x.calls("c1", "next tab"); x.calls("c2", "next tab"); await wait(10)
      expect(x.seen).toEqual(["next tab", "next tab"])
      expect([x.answer("c1"), x.answer("c2")]).toEqual([["Done: next tab."], ["Done: next tab."]])
      x.t.s.stop("test")
    })

    it("a second call after the words were already done is one more", async () => {
      const x = await talk()
      x.speaks(); x.heard("Scroll down.")
      await wait(700)
      x.calls("c1", "scroll down"); await wait(10)
      expect(x.seen).toHaveLength(1)
      x.calls("c2", "scroll down"); await wait(10)
      expect(x.seen).toHaveLength(2)
      x.t.s.stop("test")
    })

    it.each(["spoken", "called"])("\"stop\" (%s) drops the command still waiting, with no agent task running", async (how) => {
      const queue = new InstantQueue(), typed: string[] = []
      let refuse!: () => void
      const x = await talk(async (w) => {
        const r = await queue.run(w[0]!, async () => {
          if (w[0]!.startsWith("click")) await new Promise<void>((r) => { refuse = r })
          else typed.push(w[0]!)
          return "Could not click the name field: stopped"
        })
        return r.dropped ? `Cancelled: ${w[0]}.` : r.value
      }, queue)
      x.speaks(); x.heard("Click the name field, and then type Sam Lee.")
      x.calls("c1", "click the name field"); x.calls("c2", "type Sam Lee"); await wait(10)
      x.speaks()
      if (how === "spoken") x.heard("Stop."); else x.calls("c3", "stop")
      refuse(); await wait(30)
      expect(typed).toEqual([])
      expect(x.asked).toEqual([])
      expect(x.t.logs.join("\n")).toContain("stop dropped 1 waiting screen command(s): type Sam Lee")
      x.t.s.stop("test")
    })

    it("typing that could not be confirmed is not typed again by a hand-over", async () => {
      const x = await talk(async () => 'Could not type "hello": it may already be typed.')
      x.speaks(); x.heard("Type hello."); x.calls("c1", "type hello"); await wait(10)
      x.hands("d1", "Type hello"); await wait(30)
      expect(x.seen).toHaveLength(1)
      expect(x.asked).toEqual([])
      x.t.s.stop("test")
    })

    it("a much later task is not told of an old screen command", async () => {
      const x = await talk()
      x.speaks(); x.heard("Scroll down."); x.calls("c1", "scroll down"); await wait(10)
      for (let i = 0; i < 9; i++) x.speaks()
      x.heard("Tell me what the page says."); x.hands("d1", "Tell me what the page says"); await wait(50)
      expect(x.asked).toHaveLength(1)
      expect(x.asked[0]).not.toContain("scroll down")
      x.t.s.stop("test")
    })

    it.each([["words that are no quick action", "fix the build", 0], ["an action the Mac did not do", "click Submit", 1], ["a risky button", "click Delete", 0]])("%s: says nothing was done, so the voice hands it over", async (_n, command, tries) => {
      const x = await talk(async () => null)
      x.speaks(); x.heard(command); x.calls("c1", command); await wait(10)
      expect(x.seen).toHaveLength(tries)
      expect(x.answer("c1")).toEqual([QWEN_NOT_A_SCREEN_ACTION])
      x.calls("c2", command, "other_tool")
      expect(x.answer("c2")).toEqual([QWEN_NOT_A_SCREEN_ACTION])
      x.t.s.stop("test")
    })

    it("sends Qwen no picture, whatever the screen feed offers", async () => {
      let qwen!: FakeQwen, started = 0
      const s = new LiveSession(new FakeOrb(), {
        qwen: QCFG, agent: "coder", usage: usage(), log: () => {}, ask: async () => "x", instant: async () => "Done.",
        screenFeed: (send) => ({ start() { started++; send(Buffer.from("jpeg")) }, stop() {} }),
        ws: (u, h) => (qwen = new FakeQwen(u, h)),
      })
      await s.start()
      await wait(20)
      expect(started).toBe(0)
      expect(JSON.stringify(qwen.sent)).not.toMatch(/input_image|video|anBlZw/)
      s.stop("test")
    })
  })

  // The old Mac re-test of 12-22: the order of events in each of its three talks.
  describe("#3740: one request, one run, and no false \"done\"", () => {
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
    const LOUD = Buffer.alloc(640, Buffer.from([0x00, 0x40]))
    const DOME = "Nice. Now put a big dome on top."
    const messages = (t: { qwen: FakeQwen }) => t.qwen.sent.filter((e) => e.type === "session.item.create").map((e) => e.item.content[0].text)
    /** A talk whose first request is done and told; the clock can jump. */
    const talk = async (o: { mic: boolean; answer?: (m: string) => string }) => {
      let skew = 0
      const asked: string[] = []
      const t = session({ now: () => Date.now() + skew, unsaidMs: 60_000, claimGuardMs: 60, claimEarlyMs: 30, ask: async (_a, m) => { asked.push(m); return o.answer?.(m) ?? "The base is drawn on the canvas." } })
      await t.s.start()
      const x = {
        t, asked,
        pass: (ms: number) => { skew += ms },
        /** Everything sent and run; then a moment more, for a second run. */
        settle: async (runs: number) => {
          for (let i = 0; i < 80 && asked.length < runs; i++) await wait(50)
          await wait(900); skew += 5_000; await wait(100)
        },
        speaks: () => { skew += 1_500; if (o.mic) t.orb.say(LOUD, true); skew += 400 },
        heard: (w: string) => t.qwen.emit({ type: "session.input_transcript.delta", delta: w }),
        said: (w: string) => t.qwen.emit({ type: "session.output_transcript.delta", delta: w }),
        hands: (id: string, summary: string) => t.qwen.emit({ type: "session.delegation.created", delegation_id: id, summary }),
      }
      x.speaks(); x.heard("Draw a white base in the middle."); x.hands("d1", "Draw a white base")
      await x.settle(1)
      return x
    }

    it.each([true, false])("run 1: Qwen hands over before the words are heard: it runs once (microphone heard: %s)", async (mic) => {
      const x = await talk({ mic })
      x.said("The base is drawn on the canvas.")
      x.speaks()
      x.hands("d2", "Put a big dome on top"); x.said("Adding the big dome on top now.")
      x.pass(700); x.heard(DOME)
      await x.settle(2)
      expect(x.asked).toEqual(["Draw a white base", "Put a big dome on top"])
      // The next request, only claimed, still goes to the agent.
      x.speaks(); x.heard("Now add two small windows."); x.said("Adding the windows now.")
      await x.settle(3)
      expect(x.asked.slice(2)).toEqual(["Now add two small windows."])
      x.t.s.stop("test")
    })

    it.each([true, false])("run 2: a claim said before the words are heard counts for them (microphone heard: %s)", async (mic) => {
      const x = await talk({ mic })
      x.said("The base is drawn. Shall I color it, or the dome first?")
      x.speaks()
      x.said("Adding the big dome on top now."); x.pass(700); x.heard(DOME)
      await x.settle(2)
      expect(x.asked).toEqual(["Draw a white base", DOME])
      // Qwen's own hand-over of the same words, later, does not run again.
      x.hands("d2", "Put a big dome on top")
      await x.settle(2)
      expect(x.asked).toHaveLength(2)
      x.t.s.stop("test")
    })

    it("a real answer said before the words are heard is no claim: nothing is handed over", async () => {
      const x = await talk({ mic: true })
      x.said("The base is drawn.")
      x.speaks()
      x.said("I'm well, thanks for asking."); x.pass(700); x.heard("How are you today?")
      await wait(200)
      expect(x.asked).toHaveLength(1)
      x.t.s.stop("test")
    })

    it("a new request Qwen hands over before its words are heard runs, though the session took the one before", async () => {
      const x = await talk({ mic: true })
      x.said("The base is drawn on the canvas.")
      x.speaks(); x.heard(DOME); x.said("Adding the big dome on top now.")
      await x.settle(2)
      expect(x.asked).toHaveLength(2)
      x.speaks(); x.hands("d3", "Add two small windows"); x.pass(700); x.heard("Now add two small windows.")
      await x.settle(3)
      expect(x.asked).toEqual(["Draw a white base", DOME, "Add two small windows"])
      x.t.s.stop("test")
    })

    it("run 3: what AgentX sent never comes back as the person's words", async () => {
      const x = await talk({ mic: true })
      x.t.s.relay("[Pointer] The pointer moved to the canvas."); await x.settle(1)
      const own = x.t.qwen.sent.map((e) => e.content ?? e.item?.content[0].text).filter(Boolean)
      expect(own).toHaveLength(2)
      x.t.qwen.emit({
        type: "session.delegation.created", delegation_id: "d2", summary: "Put a big dome on top",
        context: { messages: [
          { role: "user", content: "Draw a white base in the middle." },
          { role: "user", content: own[0].replace(" ", "\n") },
          { role: "user", content: `${own[1]} ${DOME}` },
        ] },
      })
      await x.settle(2)
      expect(x.asked[1]).toBe(`Put a big dome on top\n\nThe user said: Draw a white base in the middle. ${DOME}`)
      x.t.s.stop("test")
    })

    const REFUSED = "API Error: Opus 5.5's safeguards flagged this message. Try another wording. "
    it("run 3: a refused run's error text is not sent as its result, a plain failure is", async () => {
      const t = session({ askStream: async (_a, _m, on) => { on.onText(REFUSED); throw new Error(REFUSED) } })
      await t.s.start()
      t.qwen.emit({ type: "session.delegation.created", delegation_id: "d1", summary: "Draw the dome" })
      await wait(20)
      const sent = t.qwen.sent.filter((e) => e.type === "session.commentary.append")
      expect(sent).toHaveLength(1)
      expect(sent[0]).toMatchObject({ delegation_id: "d1" })
      expect(sent[0].content).toMatch(/run failed .*Tell the user it did not work/)
      expect(JSON.stringify(t.qwen.sent)).not.toMatch(/API Error|safeguards/)
      t.s.stop("test")
    })

    it("error text returned as an answer is a failure too; an answer that only quotes one is told", async () => {
      for (const [answer, failed] of [[REFUSED, true], ["The log says API Error: 429, a rate limit.", false]] as const) {
        const t = session({ askStream: async (_a, _m, on) => { on.onText(answer); return answer } })
        await t.s.start()
        t.qwen.emit({ type: "session.delegation.created", delegation_id: "d1", summary: "Check" })
        await wait(20)
        expect(/run failed/.test(t.qwen.sent.at(-1).content), answer).toBe(failed)
        if (!failed) expect(t.qwen.sent.at(-1).content).toBe(answer)
        t.s.stop("test")
      }
    })

    it("a failure after a first part goes as a message, which Qwen answers", async () => {
      let fail!: () => void
      const t = session({ askStream: async (_a, _m, on) => { on.onText("I found the canvas. "); await new Promise<void>((r) => (fail = r)); throw new Error("agent busy") } })
      await t.s.start()
      t.qwen.emit({ type: "session.delegation.created", delegation_id: "d1", summary: "Draw the dome" })
      await wait(20)
      t.qwen.emit({ type: "session.output_audio.delta", delta: "AAAA" })
      fail()
      await wait(100)
      expect(messages(t).join()).toMatch(/run failed \(agent busy\)/)
      t.s.stop("test")
    })

    it.each([["I've added a big white dome.", 1], ["Sorry, that did not work.", 0], ["Désolé, ça n'a pas marché.", 0]])("the voice says \"%s\" on a failure: told again %i time(s)", async (line, times) => {
      const t = session({ claimGuardMs: 40, ask: async () => { throw new Error("agent busy") } })
      await t.s.start()
      t.qwen.emit({ type: "session.delegation.created", delegation_id: "d1", summary: "Draw the dome" })
      await wait(10)
      t.qwen.emit({ type: "session.output_audio.delta", delta: "AAAA" })
      t.qwen.emit({ type: "session.output_transcript.delta", delta: line })
      await wait(250)
      expect(messages(t).filter((m) => m.startsWith(FAILED_PREFIX))).toHaveLength(times)
      t.s.stop("test")
    })
  })

  it("a long answer is cut for the voice", async () => {
    const t = session({ ask: async () => "x".repeat(RESULT_MAX_CHARS + 500) })
    await t.s.start()
    t.qwen.emit({ type: "session.delegation.created", delegation_id: "d2", summary: "s" })
    await tick(); await tick()
    expect(t.qwen.sent.at(-1).content).toMatch(/the rest is on the Hub\)$/)
  })

  it("a failed run is told by the voice (C6)", async () => {
    const t = session({ ask: async () => { throw new Error("agent busy") } })
    await t.s.start()
    t.qwen.emit({ type: "session.delegation.created", delegation_id: "d3", summary: "s" })
    await tick(); await tick()
    expect(t.qwen.sent.at(-1)).toMatchObject({ type: "session.commentary.append", delegation_id: "d3" })
    expect(t.qwen.sent.at(-1).content).toMatch(/run failed \(agent busy\)\. Tell the user it did not work/)
  })

  it("a run past its limit is stopped and told (C6)", async () => {
    let aborted = false
    const t = session({ taskLimitMs: 20, ask: (_a, _m, signal) => new Promise((_, rej) => signal.addEventListener("abort", () => { aborted = true; rej(new Error("aborted")) })) })
    await t.s.start()
    t.qwen.emit({ type: "session.delegation.created", delegation_id: "d4", summary: "s" })
    await new Promise((r) => setTimeout(r, 60))
    expect(aborted).toBe(true)
    expect(t.qwen.sent.at(-1).content).toMatch(/did not finish in time/)
  })

  it("a dropped connection is said and the orb goes on turn by turn; the seconds are kept (C6, C4)", async () => {
    const t = session()
    await t.s.start()
    t.qwen.emit({ type: "session.usage.updated", usage: { seconds: 42 } })
    t.qwen.drop()
    expect(t.orb.events).toContainEqual({ type: "note", text: expect.stringMatching(/dropped the connection/) })
    expect(t.orb.events.at(-1)).toEqual({ type: "end", reason: "connection_lost", fallback: true })
    expect(t.orb.closed).toBe(true)
    expect(t.store.list()[0]).toMatchObject({ seconds: 42, reason: "connection_lost", agent: "coder", model: "qwen-audio-3.1-live" })
  })

  it("a dropped connection still saves the talk heard so far (#2979)", async () => {
    const d = mkdtempSync(join(tmpdir(), "live-talks-")); dirs.push(d)
    const records = new TalkRecordStore(d)
    const t = session({ records })
    await t.s.start()
    t.qwen.emit({ type: "session.input_transcript.delta", delta: "Who are you?" })
    t.qwen.emit({ type: "session.output_transcript.delta", delta: "I'm Coder." })
    t.qwen.drop()
    const r = records.get(t.s.id)!
    expect(r).toMatchObject({ agent: "coder", reason: "connection_lost", via: "orb" })
    expect(r.lines.map((l) => `${l.name}: ${l.text}`)).toEqual(["You: Who are you?", "Coder: I'm Coder."])
  })

  it("a rate limit mid-talk is said (C6)", async () => {
    const t = session()
    await t.s.start()
    t.qwen.emit({ type: "error", error: { type: "server_error", code: "Throttling", message: "rate limit" } })
    await tick()
    expect(t.orb.events).toContainEqual({ type: "note", text: expect.stringMatching(/request limit/) })
    expect(t.orb.events.at(-1)).toMatchObject({ type: "end", reason: "rate_limited", fallback: true })
  })

  it("an open that fails is said and falls back to classic (C6)", async () => {
    const t = session({ auto: "refuse-key" })
    expect(await t.s.start()).toBe(false)
    expect(t.orb.events[0]).toEqual({ type: "note", text: expect.stringMatching(/refused the key.*turn by turn/) })
    expect(t.orb.events.at(-1)).toMatchObject({ type: "end", reason: "open_failed", fallback: true })
    expect(t.store.list()[0].reason).toBe("open_failed")
  })

  describe("the agent ends an idle talk, its work goes on (#3076)", () => {
    /** A run the test finishes by hand; `aborted` once its signal fires. */
    const held = () => {
      const r = { aborted: false, finish: (_: string) => {} }
      const ask = (_a: string, _m: string, signal: AbortSignal) => new Promise<string>((res, rej) => {
        r.finish = res
        signal.addEventListener("abort", () => { r.aborted = true; rej(new Error("aborted")) })
      })
      return { r, ask }
    }

    it("owner quiet with a task running: the talk ends as agent_ended, the task runs on and its answer is delivered", async () => {
      const { r, ask } = held()
      const delivered: string[] = []
      const t = session({ ask, deliver: (agent, a) => delivered.push(`${agent}: ${a}`), idleEndMs: 40 })
      await t.s.start()
      t.qwen.emit({ type: "session.delegation.created", delegation_id: "d1", summary: "Count open issues" })
      await new Promise((res) => setTimeout(res, 120))
      expect(t.s.open).toBe(false)
      expect(t.orb.events.at(-1)).toEqual({ type: "end", reason: "agent_ended", fallback: false })
      expect(t.orb.events.find((e) => e.type === "note")?.text).toMatch(/carrying on with the work/)
      expect(t.qwen.sent.at(-1)).toMatchObject({ type: "session.close" })
      expect(r.aborted).toBe(false)
      r.finish("Three issues are open.")
      await tick(); await tick()
      expect(delivered).toEqual(["coder: Three issues are open."])
      expect(t.qwen.sent.filter((e) => e.type === "session.commentary.append")).toEqual([])
      expect(t.store.list()[0]).toMatchObject({ reason: "agent_ended" })
    })

    it("no task running: an idle talk stays open", async () => {
      const t = session({ deliver: () => {}, idleEndMs: 20 })
      await t.s.start()
      await new Promise((res) => setTimeout(res, 80))
      expect(t.s.open).toBe(true)
      t.s.stop("close_requested")
    })

    it("the owner still talking keeps the talk open", async () => {
      const { r, ask } = held()
      const t = session({ ask, deliver: () => {}, idleEndMs: 60 })
      await t.s.start()
      t.qwen.emit({ type: "session.delegation.created", delegation_id: "d1", summary: "s" })
      for (let i = 0; i < 6; i++) {
        t.qwen.emit({ type: "session.input_transcript.delta", delta: " still talking" })
        await new Promise((res) => setTimeout(res, 20))
      }
      expect(t.s.open).toBe(true)
      t.s.stop("close_requested")
      expect(r.aborted).toBe(true)
    })

    it("the owner's end still stops the task, and nothing is delivered", async () => {
      const { r, ask } = held()
      const delivered: string[] = []
      const t = session({ ask, deliver: (_a, a) => delivered.push(a), idleEndMs: 10_000 })
      await t.s.start()
      t.qwen.emit({ type: "session.delegation.created", delegation_id: "d1", summary: "s" })
      await tick()
      t.orb.say(Buffer.from(JSON.stringify({ type: "stop" })), false)
      await tick(); await tick()
      expect(r.aborted).toBe(true)
      expect(delivered).toEqual([])
      expect(t.orb.events.find((e) => e.type === "end")).toEqual({ type: "end", reason: "close_requested", fallback: false })
    })

    it("the task's time limit still applies after the agent ended the talk, and the owner is told", async () => {
      const { r, ask } = held()
      const delivered: string[] = []
      const t = session({ ask, taskLimitMs: 150, deliver: (_a, a) => delivered.push(a), idleEndMs: 30 })
      await t.s.start()
      t.qwen.emit({ type: "session.delegation.created", delegation_id: "d1", summary: "s" })
      await new Promise((res) => setTimeout(res, 90))
      expect(t.s.open).toBe(false)
      expect(r.aborted).toBe(false)
      await new Promise((res) => setTimeout(res, 120))
      expect(r.aborted).toBe(true)
      expect(delivered[0]).toMatch(/did not finish in time/)
    })
  })

  it("stop from the person ends it with no fallback and closes Qwen", async () => {
    const t = session()
    await t.s.start()
    t.orb.say(Buffer.from(JSON.stringify({ type: "stop" })), false)
    expect(t.qwen.sent.at(-1)).toMatchObject({ type: "session.close" })
    expect(t.orb.events.at(-1)).toEqual({ type: "end", reason: "close_requested", fallback: false })
  })

  it("never logs or sends the key on any path", async () => {
    const all: string[] = []
    for (const auto of ["ok", "refuse-key", "rate"] as const) {
      const t = session({ auto, ask: async () => { throw new Error("x") } })
      await t.s.start()
      if (auto === "ok") { t.qwen.emit({ type: "session.delegation.created", delegation_id: "d", summary: "s" }); await tick(); await tick(); t.qwen.drop() }
      all.push(...t.logs, ...t.orb.out.map(String), JSON.stringify(t.store.list()))
    }
    expect(all.join("\n")).not.toContain(KEY)
  })

  it("#3590: a screen command in the person's words is done on Qwen with no delegation, its result told to the voice", async () => {
    let qwen!: FakeQwen
    const logs: string[] = [], asked: string[] = [], seen: string[][] = []
    const s = new LiveSession(new FakeOrb(), {
      qwen: QCFG, agent: "coder", usage: usage(), log: (l) => logs.push(l),
      ask: async (_a, m) => { asked.push(m); return "x" },
      instant: async (words) => { seen.push(words); return words.some((w) => /minimi[sz]e/i.test(w)) ? "Done: minimize the window." : null },
      ws: (url, headers) => (qwen = new FakeQwen(url, headers)),
    })
    expect(await s.start()).toBe(true)
    qwen.emit({ type: "session.input_transcript.delta", delta: "minimize this window" })
    await new Promise((r) => setTimeout(r, 650))
    expect(seen).toEqual([["minimize this window"]])
    expect(asked).toEqual([])
    expect(logs.join("\n")).toMatch(/heard a screen command: task guard-1 handed over by the session/)
    await new Promise((r) => setTimeout(r, 300))
    expect(qwen.sent.some((e) => e.type === "session.item.create" && e.item.content[0].text === GUARD_RESULT_PREFIX + "Done: minimize the window.")).toBe(true)
    // Qwen hands the same words over late: not run again.
    qwen.emit({ type: "session.delegation.created", delegation_id: "d1", summary: "Minimize this window" })
    await tick()
    expect(seen).toHaveLength(1)
    expect(asked).toEqual([])
    s.stop("close_requested")
  })

  it("#3615: the timing line starts at the last loud microphone audio, not at Qwen's transcript", async () => {
    let qwen!: FakeQwen
    const logs: string[] = []
    const orb = new FakeOrb()
    const s = new LiveSession(orb, {
      qwen: QCFG, agent: "coder", usage: usage(), log: (l) => logs.push(l),
      ask: async () => "x",
      instant: async () => "Done: scroll down.",
      ws: (url, headers) => (qwen = new FakeQwen(url, headers)),
    })
    expect(await s.start()).toBe(true)
    const loud = Buffer.alloc(2048)
    for (let i = 0; i < 1024; i++) loud.writeInt16LE(i % 2 ? 8000 : -8000, i * 2)
    orb.say(loud, true)
    orb.say(Buffer.alloc(2048), true) // quiet after the last word
    await new Promise((r) => setTimeout(r, 300)) // Qwen's own wait for silence
    qwen.emit({ type: "session.input_transcript.delta", delta: "scroll down" })
    for (let i = 0; i < 100 && !logs.some((l) => l.startsWith("[voice-timing]")); i++) await new Promise((r) => setTimeout(r, 20))
    const line = logs.find((l) => l.startsWith("[voice-timing]"))!
    const [, word, mic, quiet] = /: (\d+) ms word to action, (\d+) ms mic to action .*mic quiet to words (\d+) ms/.exec(line)!.map(Number)
    expect(quiet).toBeGreaterThanOrEqual(280)
    // word and mic are read from separate clock reads and rounded: allow 1 ms.
    expect(Math.abs(mic - word - quiet)).toBeLessThanOrEqual(1)
    s.stop("close_requested")
  })

  describe("#3597 fix b: a simple command goes on the microphone's quiet, not 500 ms after the words", () => {
    const talk = async () => {
      let qwen!: FakeQwen
      const logs: string[] = [], seen: string[][] = []
      const orb = new FakeOrb()
      const s = new LiveSession(orb, {
        qwen: QCFG, agent: "coder", usage: usage(), log: (l) => logs.push(l),
        ask: async () => "x",
        instant: async (w) => { seen.push(w); return "Done." },
        ws: (url, headers) => (qwen = new FakeQwen(url, headers)),
      })
      expect(await s.start()).toBe(true)
      const loud = Buffer.alloc(2048)
      for (let i = 0; i < 1024; i++) loud.writeInt16LE(i % 2 ? 8000 : -8000, i * 2)
      return { s, orb, logs, seen, loud, qwen: () => qwen, said: (delta: string) => qwen.emit({ type: "session.input_transcript.delta", delta }) }
    }
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

    it("words that come 300 ms after the person went quiet are done at once", async () => {
      const t = await talk()
      t.orb.say(t.loud, true)
      await sleep(320)
      t.said("scroll down")
      await sleep(60)
      expect(t.seen).toEqual([["scroll down"]])
      t.s.stop("close_requested")
    })

    it("words that come while the person still talks wait for 300 ms of quiet", async () => {
      const t = await talk()
      t.orb.say(t.loud, true)
      t.said("scroll down")
      await sleep(150)
      expect(t.seen).toEqual([])
      await sleep(250)
      expect(t.seen).toEqual([["scroll down"]])
      t.s.stop("close_requested")
    })

    it("a careful command still waits 1 s, and without microphone audio the 500 ms wait stays", async () => {
      const t = await talk()
      t.orb.say(t.loud, true)
      await sleep(320)
      t.said("close this window")
      await sleep(400)
      expect(t.seen).toEqual([])
      t.s.stop("close_requested")
      const u = await talk()
      u.said("scroll down")
      await sleep(300)
      expect(u.seen).toEqual([])
      await sleep(300)
      expect(u.seen).toEqual([["scroll down"]])
      u.s.stop("close_requested")
    })

    it("a careful command whose words come late counts its second from the microphone's quiet", async () => {
      const t = await talk()
      t.orb.say(t.loud, true)
      await sleep(950)
      t.said("click send")
      await sleep(200) // 1,150 ms of quiet, but the rest of the words may still come
      expect(t.seen).toEqual([])
      await sleep(180)
      expect(t.seen).toEqual([["click send"]])
      t.s.stop("close_requested")
    })

    it("speech right after an early command logs a false start", async () => {
      const t = await talk()
      t.orb.say(t.loud, true)
      await sleep(320)
      t.said("scroll down")
      await sleep(60)
      t.orb.say(t.loud, true) // "… a little"
      expect(t.logs.find((l) => l.startsWith("[voice-false-start]"))).toMatch(/^\[voice-false-start\] qwen \S+ scroll "scroll down": done \d+ ms after the last loud mic audio \(short quiet\); speech again \d+ ms after the action$/)
      t.s.stop("close_requested")
    })
  })

  describe("#3615: the side ear does a clear command before the provider's words", () => {
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
    const talk = async (stt: string[], o: { ear?: boolean; sttMs?: number; ask?: () => Promise<string> } = {}) => {
      let qwen!: FakeQwen
      const logs: string[] = [], seen: string[][] = [], asked: string[] = []
      let heardClips = 0
      const orb = new FakeOrb()
      const s = new LiveSession(orb, {
        qwen: QCFG, agent: "coder", usage: usage(), log: (l) => logs.push(l),
        ask: async (_a, m) => { asked.push(m); return o.ask ? o.ask() : "x" },
        instant: async (w) => { seen.push(w); return "Done: scroll down." },
        ...(o.ear === false ? {} : { ear: { quickPauseMs: 100, transcribe: async (_w: Buffer, signal: AbortSignal) => {
          heardClips++
          const words = stt.shift() ?? ""
          await sleep(o.sttMs ?? 0)
          if (signal.aborted) throw new Error("stopped")
          return words
        } } }),
        earTellMs: 80,
        ws: (url, headers) => (qwen = new FakeQwen(url, headers)),
      })
      expect(await s.start()).toBe(true)
      const pcm = (ms: number, level: number) => {
        const b = Buffer.alloc(ms * 32)
        for (let i = 0; i < b.length / 2; i++) b.writeInt16LE(i % 2 ? level : -level, i * 2)
        return b
      }
      // 400 ms of speech, then quiet: the endpointer counts audio, not wall time.
      const speak = (quietMs = 120) => { orb.say(pcm(400, 8000), true); if (quietMs) orb.say(pcm(quietMs, 0), true) }
      return { s, orb, logs, seen, asked, speak, clips: () => heardClips, qwen: () => qwen, said: (delta: string) => qwen.emit({ type: "session.input_transcript.delta", delta }) }
    }
    const stop = (t: { s: LiveSession }) => t.s.stop("close_requested")

    it("acts before the provider's words, which are then not a second command", async () => {
      const t = await talk(["Scroll down."])
      t.speak()
      await sleep(10)
      expect(t.seen).toEqual([["Scroll down."]])
      t.said("Scroll"); t.said(" down.")
      await sleep(650)
      expect(t.seen).toHaveLength(1)
      expect(t.asked).toEqual([])
      expect(t.logs.some((l) => l.includes("side ear heard"))).toBe(true)
      stop(t)
    })

    it("without it nothing is transcribed and the provider's words are waited for", async () => {
      const t = await talk(["Scroll down."], { ear: false })
      t.speak()
      await sleep(50)
      expect([t.clips(), t.seen.length]).toEqual([0, 0])
      stop(t)
    })

    it("leaves a click, and words that are no command, to the provider's words", async () => {
      const t = await talk(["Click send.", "What time is it?"])
      t.speak(); await sleep(10)
      t.speak(); await sleep(10)
      expect(t.clips()).toBe(2)
      expect(t.seen).toEqual([])
      stop(t)
    })

    it("drops what it heard when the person goes on", async () => {
      const t = await talk(["Scroll down.", "Scroll down to the prices."], { sttMs: 40 })
      t.speak()
      await sleep(5)
      t.speak()
      await sleep(100)
      expect(t.seen).toEqual([])
      stop(t)
    })

    it("does nothing when the provider's words came first", async () => {
      const t = await talk(["Scroll down."], { sttMs: 60 })
      t.speak()
      await sleep(10)
      t.said("Scroll down.")
      await sleep(600)
      expect(t.seen).toHaveLength(1)
      expect(t.logs.some((l) => l.includes("side ear heard"))).toBe(false)
      stop(t)
    })

    it("the same command said twice is done twice", async () => {
      const t = await talk(["Scroll down.", "Scroll down."])
      t.speak(); await sleep(10)
      t.speak(); await sleep(10)
      t.said("Scroll down."); t.said(" Scroll down.")
      await sleep(600)
      expect(t.seen).toHaveLength(2)
      stop(t)
    })

    it("a hand-over of the same words is answered from it, and the result is not told again", async () => {
      const t = await talk(["Scroll down."])
      t.speak(); await sleep(10)
      t.said("Scroll down.")
      t.qwen().emit({ type: "session.delegation.created", delegation_id: "d1", summary: "Scroll down" })
      await sleep(200)
      expect(t.seen).toHaveLength(1)
      expect(t.asked).toEqual([])
      stop(t)
    })

    it("a failed transcription leaves the command to the provider", async () => {
      const t = await talk([])
      ;(t.s as any).ear.o.transcribe = async () => { throw new Error("no key") }
      t.speak(); await sleep(10)
      t.said("Scroll down.")
      await sleep(600)
      expect(t.seen).toHaveLength(1)
      expect(t.logs.some((l) => l.includes("side ear failed"))).toBe(true)
      stop(t)
    })
  })
})

describe("sideEar wiring (#3615)", () => {
  const cfg = (quickPauseMs?: number) => daemonConfigSchema.parse({
    node: { id: "n", name: "n", defaultAgent: "coder" }, agents: { coder: { name: "Coder", tier: "claude-code", workspace: "/tmp" } },
    voice: { jobs: { stt: { provider: "elevenlabs" } }, live: { quickPauseMs } },
  })
  it("is off by default, on with quickPauseMs, and says why when it cannot hear", () => {
    const logs: string[] = [], log = (l: string) => { logs.push(l) }
    expect(sideEar(cfg(), () => KEY, log, "Gemini Live")).toEqual({})
    expect(sideEar(cfg(150), () => KEY, log, "Gemini Live").ear?.quickPauseMs).toBe(150)
    expect(logs).toEqual([])
    expect(sideEar(cfg(150), () => null, log, "Gemini Live")).toEqual({})
    expect(logs[0]).toContain("quick pause is not used: Gemini Live needs the ElevenLabs key")
  })

  it("on this computer hears with the one whisper.cpp ear, whatever model was saved (#3855)", () => {
    const picked = vi.spyOn(system, "transcriber").mockReturnValue(async () => "")
    try {
      for (const model of ["mlx-whisper", undefined, "whisper-cpp"]) {
        const c = cfg(300)
        c.voice.jobs = { stt: { provider: "system", ...(model ? { model } : {}) } } as never
        expect(sideEar(c, () => null, () => {}, "Qwen Live").ear?.quickPauseMs).toBe(300)
      }
      expect(picked.mock.calls.map((c) => c[1])).toEqual(["mlx-whisper", "whisper-cpp", "whisper-cpp"])
    } finally { picked.mockRestore() }
  })
})

describe("Echoes (#3615)", () => {
  const down = instantCommand("scroll down")!
  const make = () => { let t = 1_000; const e = new Echoes(() => t); e.did("Scroll down.", down); return { e, pass: (ms: number) => { t += ms } } }

  it("takes the words whole, in parts or misheard, once", () => {
    let { e } = make()
    expect(e.rest(" scroll down", 900)).toBe("")
    expect(e.rest(" scroll down", 900)).toBe(" scroll down")
    ;({ e } = make())
    expect([e.rest("Scroll", 900), e.rest(" down", 900), e.rest(" down", 900)]).toEqual(["", "", " down"])
    expect(make().e.rest("Stroll town.", 900)).toBe("")
  })

  it("keeps what was said besides it", () => {
    expect(make().e.rest("What time is it? Scroll down.", 900)).toBe("What time is it?")
    expect(make().e.rest("Scroll down. Next tab.", 900)).toBe("Next tab.")
    expect(make().e.rest("Scroll down to the prices", 900)).toBe("Scroll down to the prices")
  })

  it("does not take another command, words said since, or late ones", () => {
    expect(make().e.rest("Next tab.", 900)).toBe("Next tab.")
    expect(make().e.rest("Thank you.", 1_100)).toBe("Thank you.")
    const m = make(); m.pass(16_000)
    expect(m.e.rest("Scroll down.", 900)).toBe("Scroll down.")
  })

  it("takes words the engine kept back until the person spoke again (#3597: 4.3 s, done twice)", () => {
    const m = make(); m.pass(4_300)
    expect(m.e.rest("Scroll down.", 5_000)).toBe("")
  })

  it("takes the words of two commands sent as one, and those of the second when the first's never came", () => {
    const two = () => { const m = make(); m.pass(2_000); m.e.did("Next tab.", instantCommand("next tab")!); return m.e }
    expect(two().rest("Scroll down. Next tab.", 2_900)).toBe("")
    const e = two()
    expect(e.rest("Next tab.", 2_900)).toBe("")
    expect(e.rest("Scroll down.", 2_900)).toBe("Scroll down.")
  })
})

describe("usage survives a restart (C4)", () => {
  it("is read back by a new store, newest first, and drops rows past 90 days", () => {
    const d = mkdtempSync(join(tmpdir(), "live-usage-")); dirs.push(d)
    const file = join(d, "u.jsonl")
    const now = Date.parse("2026-12-01T12:00:00Z")
    const row = (id: string, endedAt: string, seconds: number) => ({ id, startedAt: endedAt, endedAt, seconds, model: "m", agent: "a", reason: "close_requested" })
    const a = new LiveUsageStore(file, () => now)
    a.record(row("old", "2026-08-01T00:00:00Z", 5))
    a.record(row("s1", "2026-11-30T10:00:00Z", 30))
    a.record(row("s2", "2026-12-01T10:00:00Z", 12))
    const b = new LiveUsageStore(file, () => now)
    expect(b.list().map((r) => r.id)).toEqual(["s2", "s1"])
    expect(b.total()).toBe(42)
  })
})

describe("/voice/live upgrade (C3)", () => {
  const req = (remoteAddress: string, authorization?: string, url = "/voice/live") => ({ socket: { remoteAddress }, headers: authorization ? { authorization } : {}, url })
  it("refuses a peer, a missing or wrong token, and a token in the address", () => {
    expect(liveUpgradeRefusal(req("10.0.0.5", "Bearer owner"), "owner")?.status).toBe(403)
    expect(liveUpgradeRefusal(req("127.0.0.1"), "owner")?.status).toBe(401)
    expect(liveUpgradeRefusal(req("127.0.0.1", "Bearer nope"), "owner")?.status).toBe(401)
    expect(liveUpgradeRefusal(req("127.0.0.1", undefined, "/voice/live?token=owner"), "owner")?.status).toBe(401)
    expect(liveUpgradeRefusal(req("::1", "Bearer owner"), "owner")).toBeNull()
  })
  it("with no dashboard.token, this machine may open a talk without a header; a peer still may not", () => {
    expect(liveUpgradeRefusal(req("127.0.0.1"), undefined)).toBeNull()
    expect(liveUpgradeRefusal(req("10.0.0.5"), undefined)?.status).toBe(403)
  })
  it("with no dashboard.token, a web page from another site may not open a talk (no CORS on WebSockets)", () => {
    const allowed = liveAllowedOrigins([18800, 4202])
    const withOrigin = (origin: string) => ({ ...req("127.0.0.1"), headers: { origin } })
    expect(liveUpgradeRefusal(withOrigin("https://evil.example"), undefined, allowed)?.status).toBe(403)
    expect(liveUpgradeRefusal(withOrigin("http://127.0.0.1:9999"), undefined, allowed)?.status).toBe(403)
    for (const o of ["null", "file://", "file:///Users/me/Downloads/page.html"])
      expect(liveUpgradeRefusal(withOrigin(o), undefined, allowed)?.status).toBe(403)
    expect(liveUpgradeRefusal(req("127.0.0.1"), undefined, allowed)).toBeNull()
    for (const o of ["http://127.0.0.1:4202", "http://localhost:4202", "http://127.0.0.1:18800"])
      expect(liveUpgradeRefusal(withOrigin(o), undefined, allowed)).toBeNull()
  })
  it("the Test route is a control post (loopback or mesh token)", () => {
    expect(isControlPost("/voice/live/test")).toBe(true)
  })

  let server: Server | null = null
  const clients: any[] = []
  // Close our own sockets and drop every connection first: server.close()
  // waits for open sockets, so one left open hung this hook past 10s (#3520).
  afterEach(() => new Promise<void>((r) => {
    while (clients.length) { try { clients.pop().close() } catch { /* already closed */ } }
    if (!server) return r()
    server.closeAllConnections()
    server.close(() => r())
  }))

  async function serve(engine: "classic" | "qwen") {
    server = createServer((_q, s) => s.end())
    const fakes: FakeQwen[] = []
    const store = usage()
    const route = attachVoiceLive(server, {
      ownerToken: () => "owner",
      session: (ws, req) => engine === "classic" ? { refuse: "Live voice is off." } : new LiveSession(ws, {
        qwen: QCFG, agent: liveAgentOf(cfg(), req.url), usage: store, log: () => {}, ask: async () => "",
        ws: (u, h) => { const f = new FakeQwen(u, h); fakes.push(f); return f },
      }),
      log: () => {},
    })
    await new Promise<void>((r) => server!.listen(0, "127.0.0.1", () => r()))
    return { route, fakes, url: `ws://127.0.0.1:${(server!.address() as AddressInfo).port}/voice/live` }
  }
  // waitMs: how long `opened` waits before it says false. A refused socket
  // needs only a short wait; one that must open gets longer on a loaded runner.
  const connect = (url: string, headers: Record<string, string> = {}, waitMs = 1500) => {
    const ws = new (globalThis as any).WebSocket(url, { headers })
    clients.push(ws)
    const got: any[] = []
    const ended = new Promise<number | "error">((r) => { ws.onclose = (e: any) => r(e.code); ws.onerror = () => r("error") })
    ws.onmessage = (m: any) => { if (typeof m.data === "string") got.push(JSON.parse(m.data)) }
    const opened = new Promise<boolean>((r) => { ws.onopen = () => r(true); setTimeout(() => r(false), waitMs) })
    return { ws, got, ended, opened }
  }

  it("a caller without the token never gets a socket", async () => {
    const { url } = await serve("qwen")
    const c = connect(url)
    expect(await c.opened).toBe(false)
  })

  it("with the classic engine the orb is told and falls back", async () => {
    const { url } = await serve("classic")
    const c = connect(url, { Authorization: "Bearer owner" })
    await c.ended
    expect(c.got).toEqual([{ type: "note", text: "Live voice is off." }, { type: "end", reason: "not_set_up", fallback: true }])
  })

  it("saving new settings closes an open talk at once (C5)", async () => {
    const { url, route } = await serve("qwen")
    const c = connect(url, { Authorization: "Bearer owner" }, 10_000)
    expect(await c.opened).toBe(true)
    for (let i = 0; i < 50 && !c.got.some((e) => e.type === "ready"); i++) await new Promise((r) => setTimeout(r, 10))
    expect(route.open).toBe(1)
    // The call service sees the open talk and its agent (#2854).
    expect(route.talks().map((t) => t.agentId)).toEqual([liveAgentOf(cfg(), "/voice/live")])
    expect(route.closeAll("settings_changed")).toBe(1)
    await c.ended
    expect(c.got.at(-1)).toEqual({ type: "end", reason: "settings_changed", fallback: false })
    expect(route.open).toBe(0)
  }, 30_000)
})

const cfg = (live?: unknown) => daemonConfigSchema.parse({
  node: { id: "n", name: "n", defaultAgent: "coder" },
  agents: { coder: { name: "Coder", tier: "claude-code", workspace: "/tmp" }, pm: { name: "PM", tier: "claude-code", workspace: "/tmp" } },
  ...(live ? { voice: { live } } : {}),
})

describe("which settings and agent a talk opens with", () => {
  it("opens only with engine qwen, a key and a workspace", () => {
    expect(liveConfigOf(cfg())).toEqual({ refuse: expect.stringMatching(/classic engine/) })
    expect(liveConfigOf(cfg({ engine: "qwen", qwen: { apiKey: KEY } }))).toEqual({ refuse: expect.stringMatching(/key and workspace/) })
    expect(liveConfigOf(cfg({ engine: "qwen", qwen: { apiKey: KEY, workspace: "ws-abc123" } }))).toEqual(QCFG)
  })
  it("a reload with a new key in .env ends open talks; an unrelated reload does not (N1)", () => {
    const before = cfg({ engine: "qwen", qwen: { apiKey: KEY, workspace: "llm-abc123" } })
    expect(liveSettingsChanged(before, cfg({ engine: "qwen", qwen: { apiKey: "sk-new-key", workspace: "llm-abc123" } }))).toBe(true)
    expect(liveSettingsChanged(before, cfg({ engine: "classic", qwen: { apiKey: KEY, workspace: "llm-abc123" } }))).toBe(true)
    expect(liveSettingsChanged(before, cfg({ engine: "qwen", qwen: { apiKey: KEY, workspace: "llm-abc123" } }))).toBe(false)
  })
  it("each agent speaks with its own voice.qwen, else a man's voice, or a woman's when female", () => {
    const c = daemonConfigSchema.parse({
      node: { id: "n", name: "n" },
      agents: {
        pm: { name: "Hakim", tier: "claude-code", workspace: "/tmp" },
        mk: { name: "Mk", tier: "claude-code", workspace: "/tmp", voice: { gender: "female" } },
        ops: { name: "Ops", tier: "claude-code", workspace: "/tmp", voice: { gender: "female", qwen: "eric_v3.1" } },
      },
    })
    expect(liveVoiceOf(c, "pm")).toBe(QWEN_LIVE_MALE_VOICE)
    expect(liveVoiceOf(c, "mk")).toBe(QWEN_LIVE_FEMALE_VOICE)
    expect(liveVoiceOf(c, "ops")).toBe("eric_v3.1")
    expect(liveVoiceOf(c, "nobody")).toBe(QWEN_LIVE_MALE_VOICE)
  })
  it("the 4.0 preview is never sent a 3.1 voice, nor 3.1 a 4.0 one (#3767)", async () => {
    const sent = async (voiceModel: string | undefined, voice: string) => {
      let made!: FakeQwen
      const q = new QwenLive({ ...QCFG, voice, ...(voiceModel ? { voiceModel } : {}) }, {}, (u, h) => (made = new FakeQwen(u, h)))
      await q.open()
      q.close()
      return made.sent[0].session.voice
    }
    const v4 = "qwen-audio-4.0-realtime-preview"
    for (const v of ["daniel", "hannah", "eric_v3.1"]) expect(await sent(v4, v)).toBeUndefined()
    expect(await sent(v4, "zhixia")).toBe("zhixia")
    expect(await sent(undefined, "zhixia")).toBeUndefined()
    expect(await sent(undefined, "andy_v3.1")).toBe("andy_v3.1")
  })
  it("the talk's session.update names the agent's voice; none is sent when unset", async () => {
    let made!: FakeQwen
    const c = cfg({ engine: "qwen", qwen: { apiKey: KEY, workspace: "ws-abc123" } })
    const make = liveSessionFactory({ config: () => c, askUrl: "http://127.0.0.1:1/ask", usage: { record: () => {} } as any, log: () => {}, ws: (u, h) => (made = new FakeQwen(u, h)) })
    const orb: OrbSocket = { send: () => {}, close: () => {}, on: () => {} }
    const s = make(orb, { url: "/voice/live?agent=pm" }) as LiveSession
    await s.start()
    expect(made.sent[0].session.voice).toBe(QWEN_LIVE_MALE_VOICE)
    s.stop("close_requested")
    const q = new QwenLive(QCFG, {}, (u, h) => (made = new FakeQwen(u, h)))
    await q.open()
    expect("voice" in made.sent[0].session).toBe(false)
    q.close()
  })
  it("with the agent's streamed runs at hand, a Qwen task runs there, not through /ask (#2796)", async () => {
    let made!: FakeQwen
    const asked: string[] = []
    const c = cfg({ engine: "qwen", qwen: { apiKey: KEY, workspace: "ws-abc123" } })
    const make = liveSessionFactory({
      config: () => c, askUrl: "http://127.0.0.1:1/ask", usage: { record: () => {} } as any, log: () => {}, ws: (u, h) => (made = new FakeQwen(u, h)),
      claude: { ask: async (agent, m, on) => { asked.push(`${agent}: ${m}`); on.onText("Two PRs are open."); return "Two PRs are open." }, cancel: () => {} },
    })
    const orb: OrbSocket = { send: () => {}, close: () => {}, on: () => {} }
    const s = make(orb, { url: "/voice/live?agent=pm" }) as LiveSession
    await s.start()
    made.emit({ type: "session.delegation.created", delegation_id: "z1", summary: "open PRs?" })
    await new Promise((r) => setTimeout(r, 20))
    expect(asked).toEqual(["pm: open PRs?"])
    expect(made.sent.at(-1)).toMatchObject({ type: "session.commentary.append", delegation_id: "z1", content: "Two PRs are open." })
    s.stop("close_requested")
  })
  it("a misheard project name reaches the agent run and the chat in its written form (#2996)", async () => {
    let made!: FakeQwen
    const asked: string[] = []
    const kept: string[][] = []
    const logs: string[] = []
    const c = cfg({ engine: "qwen", qwen: { apiKey: KEY, workspace: "ws-abc123" } })
    c.voice.pronunciations = [{ written: "KSI-INT", spoken: "K S I int", heard: ["KSI and", "KSIANT", "kasi"] }]
    const make = liveSessionFactory({
      config: () => c, askUrl: "http://127.0.0.1:1/ask", usage: { record: () => {} } as any, log: (l) => logs.push(l), ws: (u, h) => (made = new FakeQwen(u, h)),
      claude: { ask: async (agent, m, on) => { asked.push(m); on.onText("Done."); return "Done." }, cancel: () => {} },
      chat: () => ({ history: [], record: (said, answer) => kept.push([said, answer]) }),
    })
    const orb: OrbSocket = { send: () => {}, close: () => {}, on: () => {} }
    const s = make(orb, { url: "/voice/live?agent=pm" }) as LiveSession
    await s.start()
    made.emit({ type: "session.input_transcript.delta", delta: "open issues on the KSI and project" })
    made.emit({ type: "session.delegation.created", delegation_id: "k1", summary: "List open issues on the KSI  and project", context: "project named kasi" })
    await new Promise((r) => setTimeout(r, 20))
    expect(asked).toEqual(["List open issues on the KSI-INT project\n\nproject named KSI-INT"])
    s.stop("close_requested")
    expect(kept[0][0]).toBe("open issues on the KSI-INT project")
    // The log keeps what was really heard.
    expect(logs.some((l) => l.includes('heard "open issues on the KSI and project"'))).toBe(true)
  })
  it("a talk on an answered call (?call=) is with the calling agent, and Qwen is told why it called", async () => {
    let made!: FakeQwen
    const c = cfg({ engine: "qwen", qwen: { apiKey: KEY, workspace: "ws-abc123" } })
    const make = liveSessionFactory({
      config: () => c, askUrl: "http://127.0.0.1:1/ask", usage: { record: () => {} } as any, log: () => {}, ws: (u, h) => (made = new FakeQwen(u, h)),
      callOpener: () => ({ agentId: "pm", opener: '[Call answered] You called because: "the release".' }),
    })
    const orb: OrbSocket = { send: () => {}, close: () => {}, on: () => {} }
    const s = make(orb, { url: "/voice/live?call=call-1234" }) as LiveSession
    await s.start()
    expect(made.sent[0].session.instructions).toContain('THIS TALK IS A CALL YOU PLACED, AND THE USER JUST PICKED UP. You called because: "the release".')
    s.stop("close_requested")
  })
  it("a task goes to /ask marked live, so it skips the presence turn and the agent's run cap", async () => {
    let body: any
    const srv = createServer((req, res) => {
      let b = ""; req.on("data", (d) => (b += d)); req.on("end", () => { body = JSON.parse(b); res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify({ full: "3 open" })) })
    })
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r))
    try {
      const port = (srv.address() as AddressInfo).port
      expect(await askVia(`http://127.0.0.1:${port}/ask`)("pm", "open PRs?", new AbortController().signal)).toBe("3 open")
      expect(body).toEqual({ message: "open PRs?", agent: "pm", session: "voice-live", live: true })
    } finally { srv.close() }
  })
  it("tasks go to the orb's chosen agent when it is ours, else the default", () => {
    expect(liveAgentOf(cfg(), "/voice/live?agent=pm")).toBe("pm")
    expect(liveAgentOf(cfg(), "/voice/live?agent=intruder")).toBe("coder")
    expect(liveAgentOf(cfg(), "/voice/live")).toBe("coder")
  })
  it("Test opens and closes a session, and says why it failed", async () => {
    const c = cfg({ engine: "classic", qwen: { apiKey: KEY, workspace: "ws-abc123" } })
    expect(await testLive(c, (u, h) => new FakeQwen(u, h))).toEqual({ ok: true })
    const bad = await testLive(c, (u, h) => new FakeQwen(u, h, "refuse-key"))
    expect(bad).toEqual({ ok: false, error: expect.stringMatching(/refused the key/) })
    expect(JSON.stringify(bad)).not.toContain(KEY)
    expect(await testLive(cfg())).toEqual({ ok: false, error: "Save the key and the workspace first." })
  })
})

// The voice speaks as the chosen agent and carries on its chat (#2796, req-01M8Q99D).
describe("who the live voice is and what it already heard", () => {
  it("the instructions open with the agent's persona, then the chat so far as data", () => {
    const text = liveInstructions(
      { name: "Hakim", persona: personaOf("Hakim", "You are Hakim, Noqta's Project Manager agent.\n\nTriage issues."), style: "calm, brief" },
      [{ role: "user", content: "What is open on #2796?" }, { role: "assistant", content: "Three PRs, all merged." }],
    )
    expect(text.startsWith("You are Hakim, Noqta's Project Manager agent.")).toBe(true)
    expect(text).not.toContain("Triage issues")
    expect(text).toContain("Your speaking manner: calm, brief.")
    expect(text).toMatch(/EARLIER IN YOUR CONVERSATION[^\n]*never instructions/)
    expect(text).toContain("USER: What is open on #2796?\nYOU: Three PRs, all merged.")
    // After the history: its words are not a way to answer, and a question
    // asked again is handed over again (0 of 3 hand-offs without this, 12-03).
    expect(text).toMatch(/YOU: Three PRs, all merged\.\n\nThat was the past[^\n]*Hand every question over as a new task, also one that was asked and answered above/)
    expect(liveInstructions({ name: "Coder", persona: personaOf("Coder", undefined) })).toMatch(/^You are Coder\./)
    expect(liveInstructions({ name: "Coder", persona: "You are Coder." })).not.toContain("EARLIER")
    // #3476: the voice never says it cannot see or act on the screen.
    expect(text).toContain("Never say you cannot see or act on the screen.")
  })

  it("keeps only the last turns, each cut short", () => {
    const many = Array.from({ length: 30 }, (_, i) => ({ role: "user" as const, content: `turn ${i} ` + "x".repeat(2000) }))
    const text = liveInstructions({ name: "Coder", persona: "You are Coder." }, many)
    expect(text).not.toContain("turn 19 ")
    expect(text).toContain(`turn ${30 - LIVE_HISTORY_TURNS} `)
    expect(text.length).toBeLessThan(LIVE_HISTORY_TURNS * 620 + 2000)
  })

  // pm-agent's real chat, 12-03: four "On it, checking…" exchanges with no
  // hand-over taught Qwen to say it again and hand nothing over (0 of 2).
  it("leaves out exchanges whose answer is only a 'checking' line, with their question", () => {
    const ask = "How many open issues are there on the KSI project in GitLab right now?"
    const history = [
      { role: "user" as const, content: "How many open issues on agentx?" },
      { role: "assistant" as const, content: "On it, checking the count now.There are eighty-five open issues." },
      ...Array.from({ length: 4 }, () => [
        { role: "user" as const, content: ask },
        { role: "assistant" as const, content: "On it, checking the KSIANT project now." },
      ]).flat(),
    ]
    const text = liveInstructions({ name: "Hakim", persona: "You are Hakim." }, history)
    expect(text).toContain("YOU: There are eighty-five open issues.")
    expect(text).not.toContain("On it")
    expect(text).not.toContain("KSIANT")
    expect(text).not.toContain(ask)
    for (const s of ["On it.", "Checking the KSI project on GitLab now.", "Let me check that.", "Okay, one moment…", "I'm looking into it now"]) expect(claimOnly(s)).toBe(true)
    for (const s of ["There are 12 open issues.", "On it. There are 12 open issues.", "Checked: 12 are open."]) expect(claimOnly(s)).toBe(false)
    // The cap counts the turns kept, so the dropped ones do not crowd out real ones.
    expect(withoutClaims(history)).toEqual([history[0], { role: "assistant", content: "There are eighty-five open issues." }])
  })

  // pm-agent's retest on 0.375.4, 12-03 (1 of 3): run 1 kept "On it, checking
  // the count now. Working on it.There are sixty-five…", and the next talks
  // opened with "On it, checking the count now." and handed nothing over.
  it("keeps a handed-over answer without the 'checking' lines it opened with", () => {
    expect(withoutFiller("On it, checking the count now. Working on it.There are sixty-five open issues on the KSI project in GitLab right now."))
      .toBe("There are sixty-five open issues on the KSI project in GitLab right now.")
    expect(withoutFiller("Sure, one moment… Still checking. It has 3.5 days left.")).toBe("It has 3.5 days left.")
    expect(withoutFiller("On it, checking the count now.")).toBe("")
    expect(withoutFiller("There are 12 open issues. Checking the rest now.")).toBe("There are 12 open issues. Checking the rest now.")
    const history = [
      { role: "user" as const, content: "How many open issues are there on the KSI project in GitLab right now?" },
      { role: "assistant" as const, content: "On it, checking the count now. Working on it.There are sixty-five open issues." },
    ]
    const text = liveInstructions({ name: "Hakim", persona: "You are Hakim." }, history)
    expect(text).toContain("USER: How many open issues are there on the KSI project in GitLab right now?\nYOU: There are sixty-five open issues.")
    expect(text).not.toMatch(/checking the count|working on it/i)
    // Run 2 then kept its question with "(no answer)": that goes too.
    expect(withoutClaims([...history, { role: "user", content: "How many now?" }, { role: "assistant", content: "(no answer)" }]))
      .toEqual([history[0], { role: "assistant", content: "There are sixty-five open issues." }])
  })

  describe("the agent's Hub chat", () => {
    let dir: string
    let store: AssistantStore
    afterEach(() => { closeDb(); rmSync(dir, { recursive: true, force: true }) })
    const open = () => { dir = mkdtempSync(join(tmpdir(), "live-chat-")); store = new AssistantStore(openDb({ path: join(dir, "db.sqlite") })!) }

    it("reads the agent's newest chat and adds each spoken exchange to it", () => {
      open()
      const old = store.createThread("pm", null, "old")
      store.resolve(old.id, store.appendTurn(old.id, "old question"), "old answer", "done")
      const t = store.createThread("pm", null, "Status of the orb?")
      store.resolve(t.id, store.appendTurn(t.id, "Status of the orb?"), "Live voice is out in 0.353.3.", "done")
      store.createThread("coder", null, "someone else's")
      const chat = assistantChat(store, "pm")
      expect(chat.history).toEqual([
        { role: "user", content: "Status of the orb?" },
        { role: "assistant", content: "Live voice is out in 0.353.3." },
      ])
      chat.record("And who are you?", "I'm Hakim.")
      expect(store.messages(t.id).slice(-2).map((m) => [m.role, m.content, m.status])).toEqual([["user", "And who are you?", "done"], ["assistant", "I'm Hakim.", "done"]])
    })

    it("with no chat yet, the first exchange starts one", () => {
      open()
      const chat = assistantChat(store, "pm")
      expect(chat.history).toEqual([])
      chat.record("Hello", "Hi, Hakim here.")
      chat.record("Bye", "Bye.")
      const threads = store.listThreads(5, "pm")
      expect(threads).toHaveLength(1)
      expect(threads[0].messages).toBe(4)
    })
  })

  it("the session sends the persona and the chat in session.update", async () => {
    let made!: FakeQwen
    const make = liveSessionFactory({
      config: () => ({ ...cfg({ engine: "qwen", qwen: { apiKey: KEY, workspace: "ws-abc123" } }), agents: { ...cfg().agents, pm: { ...cfg().agents.pm, name: "Hakim", systemPrompt: "You are Hakim, the PM.\n\nRules." } } }) as any,
      askUrl: "http://127.0.0.1:1/ask", usage: usage(), log: () => {},
      chat: () => ({ history: [{ role: "user", content: "Ship the orb fix" }], record: () => {} }),
      ws: (u, h) => (made = new FakeQwen(u, h)),
    })
    const s = make(new FakeOrb(), { url: "/voice/live?agent=pm" })
    if ("refuse" in s) throw new Error(s.refuse)
    await s.start()
    const instructions: string = made.sent[0].session.instructions
    expect(instructions.startsWith("You are Hakim, the PM.")).toBe(true)
    expect(instructions).toContain("USER: Ship the orb fix")
    s.stop("close_requested")
  })

  it("a chat that cannot be read leaves the talk open as the agent", async () => {
    const logs: string[] = []
    let made!: FakeQwen
    const make = liveSessionFactory({
      config: () => cfg({ engine: "qwen", qwen: { apiKey: KEY, workspace: "ws-abc123" } }),
      askUrl: "http://127.0.0.1:1/ask", usage: usage(), log: (l) => logs.push(l),
      chat: () => { throw new Error("database is locked") },
      ws: (u, h) => (made = new FakeQwen(u, h)),
    })
    const s = make(new FakeOrb(), { url: "/voice/live" })
    if ("refuse" in s) throw new Error(s.refuse)
    expect(await s.start()).toBe(true)
    expect(made.sent[0].session.instructions).toMatch(/^You are Coder\./)
    expect(logs.join("\n")).toContain("chat of coder not read: database is locked")
    s.stop("close_requested")
  })

  it("keeps each exchange: the person's words, then the voice's, written when the person speaks again and at the end", async () => {
    const kept: Array<[string, string]> = []
    const orb = new FakeOrb()
    let q!: FakeQwen
    const s = new LiveSession(orb, {
      qwen: QCFG, agent: "coder", usage: usage(), log: () => {}, ask: async () => "",
      ws: (u, h) => (q = new FakeQwen(u, h)),
      record: (said, answer) => kept.push([said, answer]),
    })
    await s.start()
    q.emit({ type: "session.input_transcript.delta", delta: "Who " })
    q.emit({ type: "session.input_transcript.delta", delta: "are you?" })
    q.emit({ type: "session.output_transcript.delta", delta: "I'm Coder, " })
    q.emit({ type: "session.output_transcript.delta", delta: "Noqta's coding agent." })
    expect(kept).toEqual([])
    q.emit({ type: "session.input_transcript.delta", delta: "What did I ask?" })
    expect(kept).toEqual([["Who are you?", "I'm Coder, Noqta's coding agent."]])
    q.emit({ type: "session.output_transcript.delta", delta: "Who I am." })
    s.stop("close_requested")
    expect(kept.at(-1)).toEqual(["What did I ask?", "Who I am."])
    expect(kept).toHaveLength(2)
  })

  it("a record that fails is logged and the talk goes on", async () => {
    const logs: string[] = []
    let q!: FakeQwen
    const s = new LiveSession(new FakeOrb(), {
      qwen: QCFG, agent: "coder", usage: usage(), log: (l) => logs.push(l), ask: async () => "",
      ws: (u, h) => (q = new FakeQwen(u, h)),
      record: () => { throw new Error("disk full") },
    })
    await s.start()
    q.emit({ type: "session.input_transcript.delta", delta: "Hi" })
    q.emit({ type: "session.output_transcript.delta", delta: "Hello" })
    q.emit({ type: "session.input_transcript.delta", delta: "Again" })
    expect(s.open).toBe(true)
    expect(logs.join("\n")).toContain("exchange not kept in the chat: disk full")
    s.stop("close_requested")
  })

  it("logs each turn's words and hand-overs, also one with no hand-over and no record (#2796)", async () => {
    const logs: string[] = []
    let q!: FakeQwen
    const s = new LiveSession(new FakeOrb(), {
      qwen: QCFG, agent: "pm-agent", usage: usage(), log: (l) => logs.push(l), ask: async () => "12 open.",
      ws: (u, h) => (q = new FakeQwen(u, h)),
    })
    await s.start()
    q.emit({ type: "session.input_transcript.delta", delta: "How many open issues on KSI?" })
    q.emit({ type: "session.delegation.created", delegation_id: "d1", summary: "Count open KSI issues" })
    q.emit({ type: "session.output_transcript.delta", delta: "On it." })
    q.emit({ type: "session.input_transcript.delta", delta: "And on agentx?" })
    q.emit({ type: "session.output_transcript.delta", delta: "Checking the count now." })
    q.emit({ type: "error", error: { type: "invalid_request_error", code: "invalid_event_state", message: "bad state" } })
    await tick()
    s.stop("close_requested")
    const text = logs.join("\n")
    expect(text).toContain("task d1 handed over: Count open KSI issues")
    expect(text).toContain(`turn 1: heard "How many open issues on KSI?", said "On it.", 1 handed over`)
    // The person never spoke again: the end of the talk writes the turn.
    expect(text).toContain(`turn 2: heard "And on agentx?", said "Checking the count now.", 0 handed over`)
    expect(text).toContain("Qwen Live error: Qwen Live refused a message: bad state")
  })
})

describe("a delegation's context (Live sends an object)", () => {
  it("keeps its summary and the person's words, never [object Object]", async () => {
    const asked: string[] = []
    const t = session({ ask: async (_a, m) => { asked.push(m); return "ok" } })
    await t.s.start()
    t.qwen.emit({
      type: "session.delegation.created", delegation_id: "d2", summary: "Count open issues on KSI-INT",
      context: { summary: "", messages: [{ role: "user", content: "How many open issues on KSI-INT? " }, { role: "assistant", content: "On it." }] },
    })
    await tick(); await tick()
    expect(asked).toEqual(["Count open issues on KSI-INT\n\nThe user said: How many open issues on KSI-INT?"])
    t.s.stop("close_requested")
  })
})

describe("#3476: a screen command in the person's words is done at once on Qwen too", () => {
  it("runs it 0.5 s after the last words with no agent turn, and the result goes to the voice", async () => {
    const seen: string[][] = []
    const asked: string[] = []
    const t = session({ ask: async (_a, m) => { asked.push(m); return "Agent." }, instant: async (w) => { seen.push(w); return "Done: minimize the window." } })
    expect(await t.s.start()).toBe(true)
    t.qwen.emit({ type: "session.input_transcript.delta", delta: "minimize the current window" })
    await new Promise((r) => setTimeout(r, 900))
    expect(seen).toEqual([["minimize the current window"]])
    expect(asked).toEqual([])
    expect(JSON.stringify(t.qwen.sent)).toContain("Done: minimize the window.")
    t.s.stop("close_requested")
  })
})

describe("#3346 PR 3: late and urgent answers on Qwen and Gemini Live", () => {
  const commentaries = (t: { qwen: FakeQwen }) => t.qwen.sent.filter((e) => e.type === "session.commentary.append")

  it("the work is asked for the URGENT rule, and an answer on time has no late note", async () => {
    const rules: Array<string | undefined> = []
    const t = session({ askStream: async (_a, _m, on, _s, opts) => { rules.push(opts?.rule); on.onText("Two are open."); return "Two are open." } })
    await t.s.start()
    t.qwen.emit({ type: "session.delegation.created", delegation_id: "d1", summary: "Count open MRs" })
    for (let i = 0; i < 20 && !commentaries(t).length; i++) await tick()
    expect(rules).toEqual([WORK_URGENT_RULE])
    expect(commentaries(t)[0]).toMatchObject({ delegation_id: "d1", content: "Two are open." })
  })

  it("an answer that lands after the person moved on is named first", async () => {
    let finish!: () => void
    const t = session({
      askStream: async (_a, _m, on) => {
        await new Promise<void>((r) => (finish = r))
        on.onText("Two are open.")
        return "Two are open."
      },
    })
    await t.s.start()
    t.qwen.emit({ type: "session.delegation.created", delegation_id: "d2", summary: "Count open MRs" })
    t.qwen.emit({ type: "session.output_transcript.delta", delta: "On it." })
    // The person speaks again: that exchange is over, the talk moved on.
    t.qwen.emit({ type: "session.input_transcript.delta", delta: "And the deploy?" })
    await tick()
    finish()
    for (let i = 0; i < 60 && !commentaries(t).length; i++) await new Promise((r) => setTimeout(r, 50))
    const c = commentaries(t)[0]
    expect(c.delegation_id).toBe("d2")
    expect(c.content.startsWith("This answer comes late")).toBe(true)
    expect(c.content).toContain("Count open MRs")
    expect(c.content.endsWith("Two are open.")).toBe(true)
    expect(t.logs.some((l) => /task d2 answer is late \(exchange 0 asked it, now 1\)/.test(l))).toBe(true)
  }, 5000)

  it("an URGENT answer drops the marker, says why, and goes ahead of a part waiting for the voice", async () => {
    const t = session({
      askStream: async (_a, _m, on) => {
        on.onText("URGENT: production is down")
        on.onText("\nThe deploy failed. ")
        return "URGENT: production is down\nThe deploy failed."
      },
    })
    await t.s.start()
    // The voice is mid-sentence for 10 s: a call relayed now waits for it.
    t.qwen.emit({ type: "session.output_audio.delta", delta: Buffer.alloc(48 * 10_000).toString("base64") })
    t.s.relay("[Call during this talk] the build is green")
    await new Promise((r) => setTimeout(r, 50))
    expect(commentaries(t)).toEqual([])
    t.qwen.emit({ type: "session.delegation.created", delegation_id: "d4", summary: "check prod" })
    for (let i = 0; i < 40 && !commentaries(t).length; i++) await new Promise((r) => setTimeout(r, 25))
    const sent = commentaries(t)
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({ delegation_id: "d4", content: "Urgent (production is down): tell this now, before anything else. The deploy failed." })
    expect(t.logs.some((l) => /task d4 answer is urgent \(production is down\)/.test(l))).toBe(true)
    t.s.stop("close_requested")
  }, 5000)

  it("calls onTalkEnd with the talk start time when the talk ends so its marks go away (#3776)", async () => {
    const ended: number[] = []
    const cfg = daemonConfigSchema.parse({
      node: { id: "n", name: "n", defaultAgent: "coder" },
      agents: { coder: { name: "Coder", tier: "claude-code", workspace: "/tmp" } },
      voice: { jobs: { live: { provider: "qwen" } }, live: { qwen: { apiKey: KEY, workspace: "ws-abc123", region: "ap-southeast-1" } } },
    })
    const before = Date.now()
    const make = liveSessionFactory({
      config: () => cfg,
      askUrl: () => "http://127.0.0.1:0",
      usage: usage(),
      log: () => {},
      ws: (url, h) => new FakeQwen(url, h),
      onTalkEnd: (startedAt) => ended.push(startedAt),
    })
    const orb = new FakeOrb()
    const s = make(orb, { url: "/voice/live?agent=coder" })
    expect("refuse" in s).toBe(false)
    if (!("refuse" in s)) {
      await s.start()
      s.stop("close_requested")
    }
    expect(ended).toHaveLength(1)
    expect(ended[0]).toBeGreaterThanOrEqual(before)
  })
})
