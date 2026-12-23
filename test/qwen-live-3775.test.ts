import { describe, expect, it } from "vitest"
import { QWEN_NO_NEW_REQUEST, QWEN_NOT_A_SCREEN_ACTION, QwenLive, type QwenLiveConfig, type QwenRefused, type WsLike } from "../src/voice/live/qwen-live"
import { LiveSession, type LiveSessionDeps, type OrbSocket } from "../src/voice/live/session"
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

function makeTalk(opts: Partial<LiveSessionDeps> & { resendMs?: number; refusedWaitMs?: number } = {}) {
  let skew = 0
  let qwen!: FakeQwen
  const orb = new FakeOrb()
  const logs: string[] = []
  const asked: string[] = []
  const seen: string[] = []
  const s = new LiveSession(orb, {
    qwen: { ...QCFG, ...(opts.resendMs !== undefined ? { resendMs: opts.resendMs } : {}) },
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

describe("#3775 fault 1: refused messages name kind and task, go back to the talk, and are not told early", () => {
  it("retries every kind (result, commentary, text, screen) and names its kind and task in the log", async () => {
    let q!: FakeQwen
    const notes: string[] = []
    const refused: QwenRefused[] = []
    const l = new QwenLive({ ...QCFG, resendMs: 10 }, {
      note: (m) => notes.push(m),
      refused: (r) => refused.push(r),
    }, () => (q = new FakeQwen()))
    await l.open()

    // 1. result
    l.sendResult("d1", "House is drawn.")
    for (let i = 0; i < 4; i++) {
      const ev = q.sent.filter((e) => e.type === "session.commentary.append" && e.delegation_id === "d1").at(-1)
      q.emit({ type: "error", error: { type: "invalid_request_error", code: "invalid_value", message: "busy", event_id: ev.event_id } })
      await wait(25)
    }
    expect(q.sent.filter((e) => e.type === "session.commentary.append" && e.delegation_id === "d1")).toHaveLength(4)
    expect(notes.some((n) => /result.*d1/i.test(n))).toBe(true)

    // 2. commentary
    l.sendCommentary("More on d1.", "d1")
    for (let i = 0; i < 4; i++) {
      const ev = q.sent.filter((e) => e.type === "session.commentary.append" && !e.delegation_id).at(-1)
      q.emit({ type: "error", error: { type: "invalid_request_error", code: "invalid_value", message: "busy", event_id: ev.event_id } })
      await wait(25)
    }
    expect(q.sent.filter((e) => e.type === "session.commentary.append" && !e.delegation_id)).toHaveLength(4)
    expect(notes.some((n) => /commentary.*d1/i.test(n))).toBe(true)

    // 3. text
    l.sendText("Guard result.", "guard-1")
    for (let i = 0; i < 4; i++) {
      const ev = q.sent.filter((e) => e.type === "session.item.create" && e.item?.type === "message").at(-1)
      q.emit({ type: "error", error: { type: "invalid_request_error", code: "invalid_value", message: "busy", event_id: ev.event_id } })
      await wait(25)
    }
    expect(q.sent.filter((e) => e.type === "session.item.create" && e.item?.type === "message")).toHaveLength(4)
    expect(notes.some((n) => /text.*guard-1/i.test(n))).toBe(true)

    // 4. screen output
    const lScreen = new QwenLive({ ...QCFG, resendMs: 10 }, {
      screen: async () => "Done: scroll down.",
      note: (m) => notes.push(m),
      refused: (r) => refused.push(r),
    }, () => (q = new FakeQwen()))
    await lScreen.open()
    q.emit({ type: "session.event", event: { type: "response.output_item.done", item: { type: "function_call", call_id: "c1", name: "screen", arguments: JSON.stringify({ command: "scroll down" }) } } })
    await wait(20)
    for (let i = 0; i < 4; i++) {
      const ev = q.sent.filter((e) => e.type === "session.item.create" && e.item?.type === "function_call_output").at(-1)
      q.emit({ type: "error", error: { type: "invalid_request_error", code: "invalid_value", message: "busy", event_id: ev.event_id } })
      await wait(25)
    }
    expect(q.sent.filter((e) => e.type === "session.item.create" && e.item?.type === "function_call_output")).toHaveLength(4)
    expect(notes.some((n) => /screen.*c1/i.test(n))).toBe(true)
    expect(refused.map((r) => [r.kind, r.task])).toEqual([
      ["result", "d1"],
      ["commentary", "d1"],
      ["text", "guard-1"],
      ["screen", "c1"],
    ])
    l.close()
    lScreen.close()
  })

  it("holds a final-refused result until Qwen finishes its reply, and does not count it as told before that", async () => {
    const t = makeTalk({ resendMs: 10, refusedWaitMs: 2_000 })
    await t.s.start()
    t.speaks()
    t.heard("Draw a white house.")
    t.pass(1_000)
    t.hands("d1", "Draw a white house")
    await wait(30)

    const results = () => t.qwen.sent.filter((e) => e.type === "session.commentary.append" && e.delegation_id === "d1")
    expect(results()).toHaveLength(1)

    // Qwen starts replying and refuses the result all 4 times (initial + 3 retries).
    t.qwen.emit({ type: "session.event", event: { type: "response.created" } })
    t.said("Hold on, talking about something else.")
    for (let i = 0; i < 4; i++) {
      t.refuse(results().at(-1).event_id)
      await wait(25)
    }
    // Refused for the last time: still 4 sends, NOT sent a 5th time while Qwen is replying.
    expect(results()).toHaveLength(4)

    // Does NOT count as told yet: verify internal told is false while queued.
    expect((t.s as any).told).toBe(false)

    // Log names both the kind and the task.
    expect(t.logs.join("\n")).toMatch(/result.*d1/i)

    // Once Qwen finishes its reply, the talk sends the result again and counts it as told.
    t.qwen.emit({ type: "session.event", event: { type: "response.done" } })
    await wait(30)
    expect(results()).toHaveLength(5)
    expect(results().at(-1).content).toBe("The white house is drawn on the canvas.")
    expect((t.s as any).told).toBe(true)
    t.s.stop("test")
  })

  it("sends a final-refused result after Qwen's audio reply finishes even without response.done", async () => {
    const t = makeTalk({ resendMs: 10, refusedWaitMs: 2_000 })
    await t.s.start()
    t.speaks()
    t.heard("Draw a white house.")
    t.pass(1_000)
    t.hands("d1", "Draw a white house")
    await wait(30)

    const results = () => t.qwen.sent.filter((e) => e.type === "session.commentary.append" && e.delegation_id === "d1")
    expect(results()).toHaveLength(1)

    // Qwen streams audio (no response.done event) and refuses all 4 attempts.
    t.qwen.emit({ type: "session.output_audio.delta", delta: Buffer.alloc(48 * 100).toString("base64") })
    for (let i = 0; i < 4; i++) {
      t.refuse(results().at(-1).event_id)
      await wait(25)
    }
    expect(results()).toHaveLength(4)
    expect((t.s as any).told).toBe(false)

    // After Qwen's audio + TALKING_MS (700 ms) passes, the talk sends it again.
    await wait(850)
    expect(results()).toHaveLength(5)
    expect((t.s as any).told).toBe(true)
    t.s.stop("test")
  })

  it("holds a final-refused screen answer until Qwen finishes its reply, then sends it again", async () => {
    const t = makeTalk({ resendMs: 10, refusedWaitMs: 2_000 })
    await t.s.start()
    t.speaks()
    t.heard("Scroll down.")
    t.pass(1_000)
    t.calls("c1", "scroll down")
    await wait(30)

    const outputs = () => t.qwen.sent.filter((e) => e.item?.type === "function_call_output" && e.item.call_id === "c1")
    expect(outputs()).toHaveLength(1)

    t.qwen.emit({ type: "session.event", event: { type: "response.created" } })
    for (let i = 0; i < 4; i++) {
      t.refuse(outputs().at(-1).event_id)
      await wait(25)
    }
    expect(outputs()).toHaveLength(4)
    expect(t.logs.join("\n")).toMatch(/screen.*c1/i)

    t.qwen.emit({ type: "session.event", event: { type: "response.done" } })
    await wait(30)
    expect(outputs()).toHaveLength(5)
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
