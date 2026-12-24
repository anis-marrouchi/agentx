import { afterEach, describe, expect, it, vi } from "vitest"
import { liveErrorKind } from "../src/voice/live/provider-error"
import { QwenLive, type QwenLiveConfig, type WsLike } from "../src/voice/live/qwen-live"
import { GEMINI_LIVE_DUPLEX_MODEL, GeminiLive } from "../src/voice/live/gemini-live"
import { CLOSED_PREFIX, LiveSession, RESUMED_PREFIX, type LiveSessionDeps, type OrbSocket } from "../src/voice/live/session"
import { talkEnd } from "../src/hub/talks"

// #3797: what a provider's error means, its own words in the log, and a talk
// that comes back by itself with the answer that was cut off.

const KEY = "sk-test-secret-3797"
const QCFG: QwenLiveConfig = { apiKey: KEY, workspace: "ws-1", region: "intl", model: "qwen-audio-3.1-live", instructions: "You are Coder." }

type Open = "ok" | { error: unknown }

class FakeWs implements WsLike {
  readyState = 1
  sent: any[] = []
  onopen: WsLike["onopen"] = null
  onmessage: WsLike["onmessage"] = null
  onerror: WsLike["onerror"] = null
  onclose: WsLike["onclose"] = null
  constructor(private open: Open) { queueMicrotask(() => this.onopen?.({})) }
  send(data: string) {
    const ev = JSON.parse(data)
    this.sent.push(ev)
    const qwen = ev.type === "session.update", gemini = ev.event_type === "interaction.create"
    if (!qwen && !gemini) return
    queueMicrotask(() => this.emit(this.open !== "ok" ? { type: "error", event_type: "error", error: this.open.error }
      : qwen ? { type: "session.updated" } : { event_type: "interaction.created", interaction: { id: "i" } }))
  }
  // As a real socket: the close event comes later.
  close(code = 1000, reason = "") { if (this.readyState === 3) return; this.readyState = 3; setTimeout(() => this.onclose?.({ code, reason }), 5) }
  emit(ev: unknown) { this.onmessage?.({ data: JSON.stringify(ev) }) }
  drop(code = 1006, reason = "") { this.readyState = 3; this.onclose?.({ code, reason }) }
}

class FakeOrb implements OrbSocket {
  events: any[] = []
  private on_: Record<string, Array<(d: Buffer, b: boolean) => void>> = {}
  send(d: string | Buffer) { if (typeof d === "string") this.events.push(JSON.parse(d)) }
  close() {}
  on(event: "message" | "close", fn: any) { (this.on_[event] ??= []).push(fn) }
  say(d: string) { for (const fn of this.on_.message ?? []) fn(Buffer.from(d), false) }
  get end() { return this.events.find((e) => e.type === "end") }
}

const LIMIT = { type: "invalid_request_error", code: "Throttling.RateQuota", message: "Requests rate limit exceeded." }
const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms)

function makeTalk(engine: "qwen" | "gemini" = "qwen", o: { opens?: Open[] } & Partial<LiveSessionDeps> = {}) {
  vi.useFakeTimers()
  const { opens = [], ...deps } = o
  const socks: FakeWs[] = [], logs: string[] = [], rows: any[] = [], delivered: string[] = []
  const orb = new FakeOrb()
  const s = new LiveSession(orb, {
    ...(engine === "qwen" ? { qwen: QCFG } : { gemini: { apiKey: KEY, model: GEMINI_LIVE_DUPLEX_MODEL, instructions: "You are Coder." } }),
    agent: "coder", usage: { record: (r: any) => rows.push(r), list: () => [], totalSeconds: () => 0 } as any,
    log: (l) => logs.push(l), ask: async () => "The house is blue.",
    unsaidMs: 60_000, claimGuardMs: 60_000, reconnectMs: [100, 200, 300],
    deliver: (_a: string, text: string) => { delivered.push(text) },
    ws: () => { const w = new FakeWs(opens[socks.length] ?? "ok"); socks.push(w); return w },
    ...deps,
  } as LiveSessionDeps)
  return {
    s, orb, socks, logs, rows, delivered,
    get ws() { return socks.at(-1)! },
    log: () => logs.join("\n"),
    start: async () => { const p = s.start(); await tick(); await p },
    heard: (w: string) => socks.at(-1)!.emit({ type: "session.input_transcript.delta", delta: w }),
    says: (w: string, ms = 1_000) => {
      socks.at(-1)!.emit({ type: "session.event", event: { type: "response.created" } })
      socks.at(-1)!.emit({ type: "session.output_audio.delta", delta: Buffer.alloc(48 * ms).toString("base64") })
      socks.at(-1)!.emit({ type: "session.output_transcript.delta", delta: w })
    },
    done: () => socks.at(-1)!.emit({ type: "session.event", event: { type: "response.done" } }),
    hands: (id: string, summary: string) => socks.at(-1)!.emit({ type: "session.delegation.created", delegation_id: id, summary }),
  }
}
const textsOf = (w: FakeWs) => w.sent.filter((e) => e.item?.type === "message").map((e) => e.item.content[0].text as string)

afterEach(() => { vi.useRealTimers() })

describe("what an error means (#3797)", () => {
  it.each([
    ["rate", "Throttling"], ["rate", "Throttling.RateQuota"], ["rate", "Throttling.AllocationQuota"], ["rate", "Throttling.ConcurrentConnectionQuota"],
    ["rate", "insufficient_quota"], ["rate", "limit_requests"], ["rate", "RESOURCE_EXHAUSTED"], ["rate", 429],
    ["billing", "Arrearage"], ["billing", "PrepaidBillOverdue"], ["billing", "AllocationQuota.FreeTierOnly"], ["billing", "payment_required"], ["billing", 402],
    ["auth", "InvalidApiKey"], ["auth", "invalid_api_key"], ["auth", "PERMISSION_DENIED"], ["auth", "AccessDenied"],
    ["config", "invalid_value"], ["config", "ModelNotFound"], ["config", "INVALID_ARGUMENT"],
    ["server", "internal_error"], ["server", "InternalError"], ["server", "SomethingNew"],
  ])("%s: %s", (kind, code) => { expect(liveErrorKind({ code, message: "x" })).toBe(kind) })

  it.each([
    "Failed to generate the audio.", "The operation timed out.", "The text is over the length limit.", "Unknown keyword in the request.",
  ])("never by a word of the message: %s", (message) => {
    expect(liveErrorKind({ type: "server_error", code: "internal_error", message })).toBe("server")
    expect(liveErrorKind({ type: "invalid_request_error", code: "unsupported_event", message })).toBe("config")
  })

  it("an unpaid account is not a refused key, though its message says access denied", () => {
    expect(liveErrorKind({ code: "Arrearage", message: "Access denied, please make sure your account is in good standing." })).toBe("billing")
  })

  it.each([
    ["Qwen", () => new QwenLive(QCFG, {}, () => new FakeWs({ error: { code: "Arrearage", message: "Access denied" } }))],
    ["Gemini", () => new GeminiLive({ apiKey: KEY }, {}, () => new FakeWs({ error: { code: "payment_required", message: "Your Prepay credit balance is depleted." } }))],
  ])("%s says at the open that billing stops it", async (_n, make) => {
    await expect(make().open()).rejects.toMatchObject({ kind: "billing", message: expect.stringMatching(/stopped by billing/) })
  })
})

describe("the provider's own words are in the log (#3797)", () => {
  it.each(["qwen", "gemini"] as const)("%s: type, code and message, with no key", async (engine) => {
    const t = makeTalk(engine, { reconnectMs: [] })
    await t.start()
    t.ws.emit({ type: "error", event_type: "error", error: { type: "server_error", code: "internal_error", message: `It broke\nfor ${KEY} and sk-another-key-99` } })
    await tick()
    expect(t.log()).toContain("provider error: type server_error, code internal_error, message: It broke for [key] and [key]")
    expect(t.log()).not.toMatch(/sk-test|sk-another/)
    expect(t.orb.end).toMatchObject({ reason: "server_error" })
  })

  it("an error at the open, and the code a connection closed with", async () => {
    const a = makeTalk("qwen", { opens: [{ error: LIMIT }] })
    await a.start()
    expect(a.log()).toContain("code Throttling.RateQuota, message: Requests rate limit exceeded.")
    expect(a.orb.end).toMatchObject({ reason: "open_failed" })
    const b = makeTalk("qwen", { reconnectMs: [] })
    await b.start()
    b.ws.drop(1011, "upstream gone")
    expect(b.log()).toContain("provider closed the connection: code 1011, reason: upstream gone")
  })
})

describe("a talk that lost its connection comes back (#3797)", () => {
  it("a client error whose message has a limit word in it does not end the talk", async () => {
    const t = makeTalk()
    await t.start()
    t.ws.emit({ type: "error", error: { type: "invalid_request_error", code: "unsupported_event", message: "Cannot generate: over the length limit" } })
    await tick(1_000)
    expect(t.socks).toHaveLength(1)
    expect(t.s.open).toBe(true)
  })

  it.each([
    ["a request limit", (w: FakeWs) => w.emit({ type: "error", error: LIMIT })],
    ["a dropped line", (w: FakeWs) => w.drop()],
    ["a server error", (w: FakeWs) => w.emit({ type: "error", error: { type: "server_error", code: "internal_error", message: "x" } })],
  ])("after %s, the answer that broke off is said again and the orb never sees an end", async (_n, lose) => {
    const t = makeTalk()
    await t.start()
    t.heard("What is a mutex?")
    t.says("A mutex is a lock that")
    lose(t.socks[0]!)
    await tick(5_000)
    expect(t.socks).toHaveLength(2)
    expect(t.orb.end).toBeUndefined()
    expect(textsOf(t.ws)).toEqual([expect.stringMatching(/I had said: "What is a mutex\?".*broke off after: "A mutex is a lock that"/)])
    expect(textsOf(t.ws)[0]!.startsWith(RESUMED_PREFIX)).toBe(true)
    const told = t.ws.sent[0].session.instructions
    expect(told).toMatch(/^You are Coder\./)
    expect(told).toContain("YOU: What is a mutex?")
  })

  it("a question not answered yet is asked again; a finished answer is not said twice", async () => {
    const t = makeTalk()
    await t.start()
    t.heard("What is a mutex?")
    t.ws.drop()
    await tick(3_000)
    expect(textsOf(t.ws)).toEqual([expect.stringMatching(/What is a mutex\?.*not answered yet/)])
    const u = makeTalk()
    await u.start()
    u.heard("What is a mutex?")
    u.says("A mutex is a lock.")
    u.done()
    u.ws.drop()
    await tick(3_000)
    expect(u.socks).toHaveLength(2)
    expect(textsOf(u.ws)).toEqual([])
  })

  it("a task's result cut off in the middle is told again in full", async () => {
    const t = makeTalk()
    await t.start()
    t.heard("What colour is the house?")
    await tick(1_000)
    t.hands("d1", "Find the colour of the house")
    await tick(3_000)
    expect(t.ws.sent.some((e) => e.delegation_id === "d1")).toBe(true)
    t.says("The house is")
    t.ws.emit({ type: "error", error: LIMIT })
    await tick(5_000)
    expect(textsOf(t.ws)).toEqual([`${RESUMED_PREFIX}The house is blue.`])
  })

  it("a task that ran on while the line was down is told without its old id", async () => {
    let answer!: (s: string) => void
    const t = makeTalk("qwen", { ask: () => new Promise<string>((r) => { answer = r }) })
    await t.start()
    t.heard("Check the deploy.")
    await tick(1_000)
    t.hands("d1", "Check the deploy")
    await tick(100)
    t.ws.drop()
    answer("The deploy is green.")
    await tick(5_000)
    expect(t.socks).toHaveLength(2)
    expect(textsOf(t.ws)).toEqual([expect.stringMatching(/The deploy is green\.$/)])
    expect(textsOf(t.ws)[0]!.startsWith(CLOSED_PREFIX)).toBe(true)
    expect(t.ws.sent.some((e) => e.delegation_id)).toBe(false)
  })

  it("three tries at most, then the talk ends as before and a waiting answer reaches the owner", async () => {
    let answer!: (s: string) => void
    const t = makeTalk("qwen", { opens: ["ok", { error: LIMIT }, { error: LIMIT }, { error: LIMIT }], ask: () => new Promise<string>((r) => { answer = r }) })
    await t.start()
    t.heard("Check the deploy.")
    await tick(1_000)
    t.hands("d1", "Check the deploy")
    await tick(100)
    t.ws.emit({ type: "error", error: LIMIT })
    answer("The deploy is green.")
    await tick(10_000)
    expect(t.socks).toHaveLength(4)
    expect(t.orb.end).toEqual({ type: "end", reason: "rate_limited", fallback: true })
    expect(t.orb.events.filter((e) => e.type === "end")).toHaveLength(1)
    expect(t.delivered).toEqual(["The deploy is green."])
    expect(t.rows).toHaveLength(1)
  })

  it("connections that open and drop again share the same three tries", async () => {
    const t = makeTalk()
    await t.start()
    for (let i = 0; i < 6; i++) { t.ws.drop(); await tick(1_000) }
    expect(t.socks).toHaveLength(4)
    expect(t.orb.end).toMatchObject({ reason: "connection_lost" })
  })

  it("a connection that held for a minute gets its tries back", async () => {
    const t = makeTalk()
    await t.start()
    for (let i = 0; i < 5; i++) { t.ws.drop(); await tick(61_000) }
    expect(t.socks).toHaveLength(6)
    expect(t.s.open).toBe(true)
  })

  it.each(["qwen", "gemini"] as const)("%s: no balance ends the talk at once, with its own words", async (engine) => {
    const t = makeTalk(engine)
    await t.start()
    t.ws.emit({ type: "error", event_type: "error", error: engine === "qwen" ? { code: "Arrearage", message: "Access denied" } : { code: "payment_required", message: "depleted" } })
    await tick(5_000)
    expect(t.socks).toHaveLength(1)
    expect(t.orb.end).toMatchObject({ reason: "no_balance", fallback: true })
    expect(t.orb.events.find((e) => e.type === "note").text).toMatch(/billing/)
    expect(talkEnd("no_balance")).toMatch(/balance/)
  })

  it("no balance found while coming back stops the tries", async () => {
    const t = makeTalk("qwen", { opens: ["ok", { error: { code: "Arrearage", message: "x" } }] })
    await t.start()
    t.ws.drop()
    await tick(5_000)
    expect(t.socks).toHaveLength(2)
    expect(t.orb.end).toMatchObject({ reason: "no_balance" })
  })

  it("the person ends the talk during the wait: nothing opens after it", async () => {
    const t = makeTalk()
    await t.start()
    t.ws.drop()
    t.orb.say(JSON.stringify({ type: "stop" }))
    await tick(5_000)
    expect(t.socks).toHaveLength(1)
    expect(t.orb.end).toMatchObject({ reason: "close_requested", fallback: false })
  })

  it("late events of the old connection count for nothing, and the audio seconds add up", async () => {
    const t = makeTalk()
    await t.start()
    t.ws.emit({ type: "session.usage.updated", usage: { seconds: 40 } })
    t.ws.drop()
    await tick(1_000)
    t.socks[0]!.emit({ type: "session.delegation.created", delegation_id: "old", summary: "Old work" })
    t.socks[0]!.onclose?.({ code: 1000, reason: "" })
    t.ws.emit({ type: "session.usage.updated", usage: { seconds: 5 } })
    await tick(1_000)
    expect(t.log()).not.toContain("Old work")
    expect(t.s.open).toBe(true)
    t.s.stop("close_requested")
    expect(t.rows[0]).toMatchObject({ seconds: 45 })
  })
})

describe("Gemini Live comes back too (#3797)", () => {
  it("an answer it had not taken yet is news on the new connection", async () => {
    let line!: (l: string) => void
    const t = makeTalk("gemini", { otherRuns: (fn: (l: string) => void) => { line = fn; return () => {} } })
    await t.start()
    line("The backup finished.")
    t.ws.emit({ event_type: "error", error: { code: "RESOURCE_EXHAUSTED", message: "Quota exceeded" } })
    await tick(3_000)
    expect(t.socks).toHaveLength(2)
    expect(t.orb.end).toBeUndefined()
    expect(t.ws.sent[0].system_instruction).toMatch(/^You are Coder\./)
    t.ws.emit({ event_type: "function_call", call_id: "n1", name: "task_news", arguments: {} })
    await tick(100)
    expect(JSON.stringify(t.ws.sent.filter((e) => e.event_type !== "input.audio.append"))).toContain("The backup finished.")
  })
})
