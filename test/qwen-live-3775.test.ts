import { afterEach, describe, expect, it, vi } from "vitest"
import { QWEN_NO_NEW_REQUEST, QWEN_NOT_A_SCREEN_ACTION, QwenLive, type QwenLiveConfig, type QwenRefused, type WsLike } from "../src/voice/live/qwen-live"
import { CLOSED_PREFIX, LiveSession, type LiveSessionDeps, type OrbSocket } from "../src/voice/live/session"
import { instantCommand } from "../src/voice/instant"

const QCFG: QwenLiveConfig = { apiKey: "sk-test-secret", workspace: "ws-1", region: "intl", model: "qwen-audio-3.1-live" }

class FakeQwen implements WsLike {
  readyState = 1
  sent: any[] = []
  onopen: ((e: unknown) => void) | null = null
  onmessage: ((e: { data: unknown }) => void) | null = null
  onerror: ((e: unknown) => void) | null = null
  onclose: ((e: { code: number; reason: string }) => void) | null = null
  constructor() { queueMicrotask(() => this.onopen?.({})) }
  send(data: string) {
    const ev = JSON.parse(data)
    this.sent.push(ev)
    if (ev.type === "session.update") queueMicrotask(() => this.emit({ type: "session.updated" }))
  }
  close(code = 1000, reason = "") { this.readyState = 3; this.onclose?.({ code, reason }) }
  emit(ev: unknown) { this.onmessage?.({ data: JSON.stringify(ev) }) }
}

class FakeOrb implements OrbSocket {
  private onMsg: Array<(d: Buffer, b: boolean) => void> = []
  send() {}
  close() {}
  on(event: "message" | "close", fn: any) { if (event === "message") this.onMsg.push(fn) }
  say(data: Buffer | string, isBinary = false) {
    const b = Buffer.isBuffer(data) ? data : Buffer.from(data)
    for (const fn of this.onMsg) fn(b, isBinary)
  }
}

const usage = () => ({ record() {}, list: () => [], totalSeconds: () => 0 } as any)
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
const LOUD = Buffer.alloc(2048)
for (let i = 0; i < 1024; i++) LOUD.writeInt16LE(i % 2 ? 8000 : -8000, i * 2)

function makeTalk(opts: Partial<LiveSessionDeps> = {}) {
  let skew = 0
  let qwen!: FakeQwen
  const orb = new FakeOrb()
  const logs: string[] = []
  const asked: string[] = []
  const seen: string[] = []
  const s = new LiveSession(orb, {
    qwen: QCFG,
    agent: "coder",
    usage: usage(),
    log: (l) => logs.push(l),
    now: () => Date.now() + skew,
    unsaidMs: 60_000,
    claimGuardMs: 80,
    claimEarlyMs: 40,
    ask: async (_a, m) => { asked.push(m); return "The white house is drawn on the canvas." },
    instant: async (w) => {
      if (!instantCommand(w[0]!)) return null
      seen.push(w[0]!)
      return `Done: ${w[0]}.`
    },
    ws: () => (qwen = new FakeQwen()),
    ...opts,
  })
  return {
    s, orb, logs, asked, seen,
    get qwen() { return qwen },
    pass: (ms: number) => { skew += ms },
    speaks: () => { skew += 3_000; orb.say(LOUD, true); skew += 1_200 },
    heard: (w: string) => qwen.emit({ type: "session.input_transcript.delta", delta: w }),
    said: (w: string) => qwen.emit({ type: "session.output_transcript.delta", delta: w }),
    hands: (id: string, summary: string, context?: unknown) =>
      qwen.emit({ type: "session.delegation.created", delegation_id: id, summary, context }),
    calls: (id: string, command: string, name = "screen") =>
      qwen.emit({ type: "session.event", event: { type: "response.output_item.done", item: { type: "function_call", call_id: id, name, arguments: JSON.stringify({ command }) } } }),
    refuse: (event_id: string, message = "busy replying") =>
      qwen.emit({ type: "error", error: { type: "invalid_request_error", code: "invalid_value", message, event_id } }),
    screenAnswer: (id: string) =>
      qwen.sent.filter((e) => e.item?.type === "function_call_output" && e.item.call_id === id).map((e) => e.item.output),
  }
}

const BUSY = "The request parameter is invalid, please check the request parameter."
const CLOSED = "This delegation is closed and cannot accept further replies or updates."

describe("#3775 fault 1: a message Qwen refuses is named, waits for the end of the reply, and is not told early", () => {
  const HOUSE = "The white house is drawn on the canvas."
  const results = (t: { qwen: FakeQwen }) => t.qwen.sent.filter((e) => e.type === "session.commentary.append")
  const texts = (t: { qwen: FakeQwen }) => t.qwen.sent.filter((e) => e.item?.type === "message").map((e) => e.item.content[0].text)
  const event = (t: { qwen: FakeQwen }, type: string) => t.qwen.emit({ type: "session.event", event: { type } })
  const audio = (t: { qwen: FakeQwen }, ms = 100) => t.qwen.emit({ type: "session.output_audio.delta", delta: Buffer.alloc(48 * ms).toString("base64") })
  const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
  /** A talk with one result sent to Qwen 1 s after the person's words. */
  const withResult = async (opts: Partial<LiveSessionDeps> = {}) => {
    vi.useFakeTimers()
    const t = makeTalk(opts)
    await t.s.start()
    t.speaks()
    t.heard("Draw a white house.")
    t.pass(1_000)
    t.hands("d1", "Draw a white house")
    await pass(30)
    expect(results(t)).toHaveLength(1)
    return t
  }
  afterEach(() => { vi.useRealTimers() })

  it("the engine sends nothing again by itself, and hands every kind back with its task and why", async () => {
    vi.useFakeTimers()
    let q!: FakeQwen
    const notes: string[] = []
    const errors: string[] = []
    const refused: QwenRefused[] = []
    const l = new QwenLive(QCFG, {
      screen: async () => "Done: scroll down.",
      note: (m) => notes.push(m), error: (m) => errors.push(m), refused: (r) => refused.push(r),
    }, () => (q = new FakeQwen()))
    await l.open()
    const refuse = (message: string) => q.emit({ type: "error", error: { type: "invalid_request_error", code: "invalid_value", message, event_id: q.sent.at(-1).event_id } })
    l.sendResult("d1", "House is drawn."); refuse(BUSY)
    l.sendResult("d2", "Two are open."); refuse(CLOSED)
    l.sendCommentary("More on d1.", "d1"); refuse(BUSY)
    l.sendText("Guard result.", "guard-1"); refuse(BUSY)
    q.emit({ type: "session.event", event: { type: "response.output_item.done", item: { type: "function_call", call_id: "c1", name: "screen", arguments: JSON.stringify({ command: "scroll down" }) } } })
    await pass(10); refuse(BUSY)
    const sent = q.sent.length
    await pass(60_000)
    expect(q.sent).toHaveLength(sent)
    expect(refused.map((r) => [r.kind, r.task, r.closed, r.tries])).toEqual([
      ["result", "d1", false, 1], ["result", "d2", true, 1], ["commentary", "d1", false, 1], ["text", "guard-1", false, 1], ["screen", "c1", false, 1],
    ])
    expect(notes[0]).toBe(`refused result for task d1 (1): ${BUSY}`)
    expect(errors).toEqual([])
    refused[0]!.resend(); refuse(BUSY)
    expect(refused.at(-1)).toMatchObject({ kind: "result", task: "d1", content: "House is drawn.", tries: 2 })
    l.close()
    const atClose = q.sent.length
    refused.at(-1)!.resend()
    expect(q.sent).toHaveLength(atClose)
  })

  it("busy: waits for response.done however long the reply is, then goes once and counts as told", async () => {
    const t = await withResult()
    event(t, "response.created")
    t.refuse(results(t)[0].event_id, BUSY)
    for (let i = 0; i < 30; i++) { audio(t, 1_000); await pass(1_000) }
    expect(results(t)).toHaveLength(1)
    expect((t.s as any).told).toBe(false)
    expect(t.logs.join("\n")).toMatch(/task d1 \(result\) refused 1 time/)
    event(t, "response.done")
    await pass(30)
    expect(results(t).map((e) => e.content)).toEqual([HOUSE, HOUSE])
    expect((t.s as any).told).toBe(true)
    t.s.stop("test")
  })

  it("busy: with no response.done, goes after the end of the voice's words", async () => {
    const t = await withResult()
    t.refuse(results(t)[0].event_id, BUSY)
    await pass(1_000)
    for (let i = 0; i < 5; i++) { audio(t, 1_000); await pass(1_000) }
    expect(results(t)).toHaveLength(1)
    await pass(750)
    expect(results(t)).toHaveLength(2)
    t.s.stop("test")
  })

  it("busy: new words of the person start another reply, so it waits again (live-6d3f33cd)", async () => {
    const t = await withResult()
    t.refuse(results(t)[0].event_id, BUSY)
    await pass(1_500)
    t.heard("And add a door.")
    await pass(1_500)
    expect(results(t)).toHaveLength(1)
    t.s.stop("test")
  })

  it("busy: refused over and over with no sign of a reply, it is never given up and never repeats fast", async () => {
    const t = await withResult()
    const at: number[] = []
    let seen = 0
    // Refuses each send at once, for one minute.
    for (let ms = 0; ms < 60_000; ms += 100) {
      if (results(t).length > seen) { at.push(ms); t.refuse(results(t)[seen++].event_id, BUSY) }
      await pass(100)
    }
    // 2, 4, 8, 16 s apart; the old engine alone sent about one a second.
    expect(at).toHaveLength(5)
    at.slice(1).forEach((ms, i) => expect(ms - at[i]!).toBeGreaterThanOrEqual(2_000 * 2 ** i))
    // Then Qwen speaks and ends: the result still goes.
    audio(t); await pass(900)
    expect(results(t)).toHaveLength(6)
    expect(t.logs.join("\n")).not.toMatch(/giving up/)
    t.s.stop("test")
  })

  it("busy: what is still refused when the talk ends reaches the owner, chat and push, as one message", async () => {
    const delivered: unknown[][] = []
    const t = await withResult({ deliver: (...a) => { delivered.push(a) } })
    t.refuse(results(t)[0].event_id, BUSY)
    ;(t.s as any).q.sendCommentary("The door is next.", "d1")
    t.refuse(t.qwen.sent.at(-1).event_id, BUSY)
    t.s.stop("test")
    // No "chat" or "push" limit: the daemon does both.
    expect(delivered).toEqual([["coder", `${HOUSE}\n\nThe door is next.`]])
  })

  it("closed: never sent to that delegation again; the result goes once as a message (live-ca68d407)", async () => {
    const t = await withResult()
    t.refuse(results(t)[0].event_id, CLOSED)
    await pass(100)
    expect(results(t)).toHaveLength(1)
    expect(texts(t)).toEqual([CLOSED_PREFIX + HOUSE])
    expect((t.s as any).told).toBe(true)
    audio(t); t.said("The white house is drawn on the canvas.")
    await pass(30_000)
    expect(results(t)).toHaveLength(1)
    expect(texts(t)).toHaveLength(1)
    expect(t.logs.join("\n")).toMatch(/task d1 voiced/)
    t.s.stop("test")
  })

  it("closed, then busy: the message waits for the end of the reply as any other", async () => {
    const t = await withResult()
    audio(t, 3_000)
    t.refuse(results(t)[0].event_id, CLOSED)
    await pass(1_000)
    expect(texts(t)).toEqual([])
    await pass(2_100)
    expect(texts(t)).toEqual([CLOSED_PREFIX + HOUSE])
    t.refuse(t.qwen.sent.at(-1).event_id, BUSY)
    await pass(1_000)
    expect(texts(t)).toHaveLength(1)
    event(t, "response.done")
    await pass(30)
    expect(texts(t)).toEqual([CLOSED_PREFIX + HOUSE, CLOSED_PREFIX + HOUSE])
    expect(results(t)).toHaveLength(1)
    t.s.stop("test")
  })

  it("holds a refused screen answer until Qwen finishes its reply, then sends it again", async () => {
    vi.useFakeTimers()
    const t = makeTalk()
    await t.s.start()
    t.speaks()
    t.heard("Scroll down.")
    t.pass(1_000)
    t.calls("c1", "scroll down")
    await pass(30)
    expect(t.screenAnswer("c1")).toHaveLength(1)
    event(t, "response.created")
    t.refuse(t.qwen.sent.at(-1).event_id, BUSY)
    await pass(5_000)
    expect(t.screenAnswer("c1")).toHaveLength(1)
    event(t, "response.done")
    await pass(30)
    expect(t.screenAnswer("c1")).toHaveLength(2)
    t.s.stop("test")
  })
})

describe("#3775 fault 2: no request made up without new words from the person, two requests in one sentence still run", () => {
  it("ignores a screen call and hand-over with no new words since the last hand-over (live-9f74aab9)", async () => {
    let finish!: (a: string) => void
    const t = makeTalk({
      askStream: async (_a, m, on) => {
        t.asked.push(m)
        on.onText("I started drawing the base of the white house. ")
        return new Promise((r) => { finish = r })
      },
    })
    await t.s.start()
    t.speaks()
    t.heard("draw a white house")
    t.hands("d1", "draw a white house")
    await wait(30)
    expect(t.asked).toHaveLength(1)

    // Agent's first part went to Qwen; person said NOTHING new.
    t.pass(5_000)

    // 1. Qwen makes up a non-quick screen call: must NOT tell Qwen to hand it over.
    t.calls("c1", "draw overlay marks on the canvas")
    await wait(20)
    expect(t.screenAnswer("c1")).toEqual([QWEN_NO_NEW_REQUEST])
    expect(t.screenAnswer("c1")[0]).not.toBe(QWEN_NOT_A_SCREEN_ACTION)

    // 2. Qwen makes up a quick screen call: must NOT run it on the Mac.
    t.calls("c2", "click Submit")
    await wait(20)
    expect(t.seen).toEqual([])
    expect(t.screenAnswer("c2")).toEqual([QWEN_NO_NEW_REQUEST])

    // 3. Qwen makes up a hand-over: must start NOTHING.
    t.hands("d2", "Add simple overlay marks on the drawing canvas")
    await wait(40)
    expect(t.asked).toHaveLength(1)

    finish("Done drawing the white house.")
    await wait(20)
    t.s.stop("test")
  })

  it("runs both requests when the person asks for two things in one sentence", async () => {
    const t = makeTalk()
    await t.s.start()
    t.speaks()
    t.heard("Draw a white house, and check the open PRs on agentx.")
    t.hands("d1", "Draw a white house")
    await wait(20)
    t.hands("d2", "Check the open PRs on agentx")
    await wait(30)
    expect(t.asked).toEqual(["Draw a white house", "Check the open PRs on agentx"])

    // A third made-up hand-over with no new words starts nothing.
    t.pass(5_000)
    t.hands("d3", "Add overlay marks on the canvas")
    await wait(30)
    expect(t.asked).toHaveLength(2)
    t.s.stop("test")
  })

  it("runs a hand-over and a screen call from the same sentence", async () => {
    const t = makeTalk()
    await t.s.start()
    t.speaks()
    t.heard("Draw a white house, and scroll down.")
    t.hands("d1", "Draw a white house")
    await wait(20)
    t.calls("c1", "scroll down")
    await wait(30)
    expect(t.asked).toEqual(["Draw a white house"])
    expect(t.seen).toEqual(["scroll down"])
    t.s.stop("test")
  })

  it("starts nothing on a made-up hand-over even when no microphone audio was sent", async () => {
    const t = makeTalk()
    await t.s.start()
    t.heard("draw a white house")
    t.hands("d1", "draw a white house")
    await wait(30)
    expect(t.asked).toHaveLength(1)

    t.pass(5_000)
    t.hands("d2", "Add simple overlay marks on the drawing canvas")
    await wait(60)
    expect(t.asked).toHaveLength(1)
    t.s.stop("test")
  })

  it("still runs a new request when the person speaks again and words arrive late", async () => {
    const t = makeTalk()
    await t.s.start()
    t.speaks()
    t.heard("Draw a white house.")
    t.pass(1_000)
    t.hands("d1", "Draw a white house")
    await wait(30)
    expect(t.asked).toEqual(["Draw a white house"])

    t.speaks()
    t.hands("d2", "Add two small windows")
    t.pass(700)
    t.heard("Now add two small windows.")
    await wait(30)
    expect(t.asked).toEqual(["Draw a white house", "Add two small windows"])
    t.s.stop("test")
  })
})
