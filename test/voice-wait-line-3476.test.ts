import { describe, expect, it } from "vitest"
import type { QwenLiveConfig, WsLike } from "../src/voice/live/qwen-live"
import { LiveSession, WAITING_PREFIX, type LiveSessionDeps, type OrbSocket } from "../src/voice/live/session"
import type { WorkProgress } from "../src/voice/live/work-progress"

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

/** A hand-over whose run the test drives: it waits, then answers. */
const job = () => {
  let on!: { onText?: (d: string) => void; onProgress?: (p: WorkProgress) => void }
  let end!: (answer: string) => void
  const askStream: LiveSessionDeps["askStream"] = (_a, _m, o) => { on = o as any; return new Promise((r) => { end = r }) }
  return { askStream, waits: () => on.onProgress!({ kind: "waiting" }), text: (d: string) => on.onText!(d), end: (a: string) => end(a) }
}
const waitLines = (sent: any[]) => sent.filter((e) => JSON.stringify(e).includes(JSON.stringify(WAITING_PREFIX).slice(1, -1).trim()))

// Talk live-5ac4ffa7 (12-24): five of its six "never voiced" lines were the
// "waiting for the agent, not started" line, not an answer.
describe("#3476: the line that a task waits is news, not an answer", () => {
  it("is not logged as never voiced, and is not sent again when the voice stays silent", async () => {
    const j = job()
    const t = makeTalk({ askStream: j.askStream, unsaidMs: 40 })
    expect(await t.s.start()).toBe(true)
    t.hands("d1", "Check the version")
    await wait(20)
    j.waits()
    await wait(120)
    expect(waitLines(t.qwen.sent)).toHaveLength(1)
    t.s.stop("close_requested")
    expect(t.logs.filter((l) => l.includes("never voiced"))).toEqual([])
  })

  it("is dropped when the answer comes while it waits for the floor", async () => {
    const j = job()
    const t = makeTalk({ askStream: j.askStream })
    expect(await t.s.start()).toBe(true)
    t.hands("d1", "Check the version")
    await wait(20)
    t.heard("And another thing")
    j.waits()
    await wait(20)
    j.text("Version 0.486.6 runs here. ")
    j.end("Version 0.486.6 runs here.")
    await wait(1_000)
    expect(JSON.stringify(t.qwen.sent)).toContain("Version 0.486.6 runs here.")
    expect(waitLines(t.qwen.sent)).toEqual([])
    t.s.stop("close_requested")
  })

  it("refused by Qwen, it is not sent again once the answer is there", async () => {
    const j = job()
    const t = makeTalk({ askStream: j.askStream, refusedWaitMs: 150 })
    expect(await t.s.start()).toBe(true)
    t.hands("d1", "Check the version")
    await wait(20)
    j.waits()
    await wait(20)
    t.refuse(waitLines(t.qwen.sent)[0].event_id)
    j.text("Version 0.486.6 runs here. ")
    j.end("Version 0.486.6 runs here.")
    t.pass(5_000)
    await wait(2_300)
    expect(JSON.stringify(t.qwen.sent)).toContain("Version 0.486.6 runs here.")
    expect(waitLines(t.qwen.sent)).toHaveLength(1)
    t.s.stop("close_requested")
  })

  it("an answer the voice never says is still logged and sent again, without the old wait line", async () => {
    const j = job()
    const t = makeTalk({ askStream: j.askStream, unsaidMs: 40 })
    expect(await t.s.start()).toBe(true)
    t.hands("d1", "Check the version")
    await wait(20)
    j.waits()
    await wait(20)
    t.pass(3_000)
    j.text("Version 0.486.6 runs here. ")
    j.end("Version 0.486.6 runs here.")
    await wait(2_200)
    const told = t.qwen.sent.filter((e) => JSON.stringify(e).includes("Version 0.486.6 runs here."))
    expect(told).toHaveLength(2)
    expect(waitLines(t.qwen.sent)).toHaveLength(1)
    t.s.stop("close_requested")
    expect(t.logs.filter((l) => l.includes("never voiced"))).toHaveLength(1)
  })
})
