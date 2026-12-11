import { describe, it, expect, beforeEach } from "vitest"
import Database from "better-sqlite3"
import { CallStore, type Call } from "../src/calls/store"
import { CallService, WIDGET_FRESH_MS, IN_TALK_NOTE, IN_TALK_WAIT_NOTE, IN_TALK_REPEAT_MS, IN_TALK_REPEAT_NOTE, busyText, openerPrompt, SUMMARY_PROMPT, callerHeaders, type CallDeps } from "../src/calls/service"
import { handleCalls, isCallsPath } from "../src/daemon/calls-api"
import { isMeshGatedPath } from "../src/daemon/mesh-auth"
import { callsSchema, type CallsConfig } from "../src/daemon/config"
import { setCaller } from "../src/commands/call"
import type { FocusState } from "../src/notify/focus"

// An agent rings the owner (#321): policy, lifecycle, routes and gate.

const OFF: FocusState = { active: false, mode: null, reason: "off" }
const ON: FocusState = { active: true, mode: "com.apple.focus.work", reason: "on" }

let now: number
let focus: FocusState
let cfg: CallsConfig
/** The clock here sits inside quiet hours (#3256), which have their own tests. */
const awake = (c: CallsConfig): CallsConfig => ({ ...c, quietHours: { ...c.quietHours, enabled: false } })
let notices: Array<{ title: string; message: string; urgent: boolean; from: string }>
let filed: Array<{ call: Call; summary: string }>
let summaryText: string | null
/** Notices wait on this, to hold a sweep mid-way. */
let gate: Promise<void>
let calls: CallService
/** The chat a task-proved turn runs in, when the test sets one. */
let turnChat: { channel: string; chatId: string } | null
/** The owner's open live talks (#2854) and what each was asked to say. */
let talks: Array<{ agentId: string; relay: (m: string, done: (said: boolean) => void) => boolean }>
/** What each talk took, with its report back: said, or not (the talk ended). */
let relayed: Array<{ agentId: string; message: string; done: (said: boolean) => void }>
const openTalk = (agentId: string, ok = true) => talks.push({ agentId, relay: (message, done) => { if (ok) relayed.push({ agentId, message, done }); return ok } })
/** Call-backs whose requests were marked told. */
let told: Call[]
/** Lets the async report of a talk run to its end. */
const settle = () => new Promise((r) => setTimeout(r, 0))
/** When the phone app was last used (the presence table), for #2854. */
let phoneAt: number | null
/** The daemon's own Mac idle reading, for a desk that does not send one. */
let nativeIdle: number | null

beforeEach(() => {
  now = 1_000_000
  focus = OFF
  cfg = callsSchema.parse({ allow: ["writer"] })
  notices = []
  filed = []
  summaryText = "We agreed to ship on Friday."
  gate = Promise.resolve()
  turnChat = null
  talks = []
  relayed = []
  told = []
  phoneAt = null
  nativeIdle = null
  const deps: CallDeps = {
    store: new CallStore(new Database(":memory:")),
    config: () => awake(cfg),
    agentName: (id) => ({ writer: "Writer", ops: "Ops" } as Record<string, string>)[id] ?? null,
    // Each agent has one running turn: task `task-<id>`, or chat voice:<id>.
    isRunningTurn: (id, p) => p.taskId ? p.taskId === `task-${id}` : p.channel === "voice" && p.chatId === `voice:${id}`,
    turnSession: (id, p) => p.taskId === `task-${id}` ? turnChat : null,
    alert: async (n) => { notices.push(n); await gate },
    summarize: async () => summaryText,
    file: (call, summary) => { filed.push({ call, summary }) },
    focus: () => focus,
    talks: () => talks,
    callbackAnswered: (c) => { told.push(c) },
    phoneSeenAt: () => phoneAt,
    macIdleSeconds: async () => nativeIdle,
    now: () => now,
  }
  calls = new CallService(deps)
})

/** A call placed from inside the agent's own running turn. */
const place = (input: { agentId: string; reason: string; urgency?: string }) =>
  calls.request(input, { taskId: `task-${input.agentId}` })

/** The widget polls, so it counts as running. */
async function widgetUp() { await calls.ringing() }

describe("config", () => {
  it("defaults to nobody allowed", () => {
    const d = callsSchema.parse(undefined)
    expect(d.allow).toEqual([])
    expect(d).toMatchObject({ maxPerHour: 3, ringSeconds: 45, maxCallMinutes: 30, ringSound: "Phone", summary: true })
  })

  it("setCaller adds and removes an agent in calls.allow", () => {
    const raw: any = {}
    expect(setCaller(raw, "writer", true)).toMatch(/may now call/)
    expect(raw.calls.allow).toEqual(["writer"])
    expect(setCaller(raw, "writer", true)).toMatch(/already/)
    expect(setCaller(raw, "writer", false)).toMatch(/no longer/)
    expect(raw.calls.allow).toEqual([])
  })
})

describe("request", () => {
  it("rings on the widget when it is polling", async () => {
    await widgetUp()
    const r = await place({ agentId: "writer", reason: "  The deploy\n needs you  " })
    expect(r.ok && r.rang).toBe("widget")
    if (!r.ok) return
    expect(r.call).toMatchObject({ agentId: "writer", reason: "The deploy needs you", status: "ringing", urgency: "normal" })
    // The phone rings with it (#1605, calls.phone.ring "always").
    expect(notices.map((n) => (n as any).ring?.state)).toEqual(["ringing"])
    expect((await calls.ringing()).map((c) => c.id)).toEqual([r.call.id])
  })

  it("falls back to notify when the widget is not running", async () => {
    await widgetUp()
    now += WIDGET_FRESH_MS
    const r = await place({ agentId: "writer", reason: "Need a decision" })
    expect(r.ok && r.rang).toBe("notify")
    expect(notices).toEqual([expect.objectContaining({ title: "Writer is calling", urgent: false, from: "writer" })])
    expect(notices[0].message).toMatch(/^Need a decision\n/)
  })

  it("refuses an agent the owner did not allow", async () => {
    const r = await place({ agentId: "ops", reason: "hi" })
    expect(r).toMatchObject({ ok: false, status: 403 })
    cfg = { ...cfg, allow: ["*"] }
    expect((await place({ agentId: "ops", reason: "hi" })).ok).toBe(true)
  })

  it("rejects bad input and unknown agents", async () => {
    expect(await place({ agentId: "writer", reason: " " })).toMatchObject({ status: 400 })
    expect(await place({ agentId: "writer", reason: "x".repeat(201) })).toMatchObject({ status: 413 })
    cfg = { ...cfg, allow: ["*"] }
    expect(await place({ agentId: "ghost", reason: "hi" })).toMatchObject({ status: 404 })
  })

  it("allows one call in progress per agent", async () => {
    await place({ agentId: "writer", reason: "one" })
    expect(await place({ agentId: "writer", reason: "two" })).toMatchObject({ ok: false, status: 409 })
  })

  it("rate-limits each agent per hour", async () => {
    for (let i = 0; i < 3; i++) {
      const r = await place({ agentId: "writer", reason: `call ${i}` })
      if (r.ok) calls.decline(r.call.id)
    }
    expect(await place({ agentId: "writer", reason: "fourth" })).toMatchObject({ ok: false, status: 429 })
    now += 3_600_000
    expect((await place({ agentId: "writer", reason: "next hour" })).ok).toBe(true)
  })

  it("holds a non-urgent call during Focus as missed, through notify", async () => {
    focus = ON
    await widgetUp()
    const r = await place({ agentId: "writer", reason: "Can wait" })
    expect(r.ok && r.rang).toBe(false)
    if (!r.ok) return
    expect(r.call).toMatchObject({ status: "missed", note: "in work" })
    expect(notices).toEqual([expect.objectContaining({ title: "Missed call from Writer", urgent: false })])
    expect(await calls.ringing()).toEqual([])
  })

  it("rings an urgent call through Focus", async () => {
    focus = ON
    await widgetUp()
    const r = await place({ agentId: "writer", reason: "Prod is down", urgency: "urgent" })
    expect(r.ok && r.rang).toBe("widget")
  })
})

describe("lifecycle", () => {
  async function ringingCall(): Promise<Call> {
    await widgetUp()
    const r = await place({ agentId: "writer", reason: "Pick a launch date" })
    if (!r.ok) throw new Error(r.error)
    return r.call
  }

  it("answer returns the opener with the reason", async () => {
    const call = await ringingCall()
    const r = calls.answer(call.id)
    expect(r.ok && r.call.status).toBe("answered")
    expect(r.ok && r.opener).toBe(openerPrompt(call))
    expect(r.ok && r.opener).toContain('"Pick a launch date"')
    expect(calls.answer(call.id)).toMatchObject({ ok: false, status: 409 })
  })

  it("liveOpener gives the answered call's agent and the same opener, only while it is on", async () => {
    const call = await ringingCall()
    expect(calls.liveOpener(call.id)).toBeNull() // still ringing: not answered yet
    expect(calls.liveOpener("nope-nope")).toBeNull()
    const r = calls.answer(call.id)
    expect(calls.liveOpener(call.id)).toEqual({ agentId: "writer", opener: r.ok ? r.opener : "" })
    await calls.hangup(call.id)
    expect(calls.liveOpener(call.id)).toBeNull() // ended
  })

  it("hang-up ends the call and files the agent's summary", async () => {
    const call = await ringingCall()
    calls.answer(call.id)
    const r = calls.hangup(call.id)
    expect(r.ok && r.call.status).toBe("ended")
    await (r.ok ? r.summarized : undefined)
    expect(calls.get(call.id)?.summary).toBe("We agreed to ship on Friday.")
    expect(filed).toEqual([expect.objectContaining({ summary: "We agreed to ship on Friday." })])
  })

  it("files nothing when the summary is off or empty", async () => {
    const call = await ringingCall()
    calls.answer(call.id)
    summaryText = "  "
    const r = calls.hangup(call.id)
    await (r.ok ? r.summarized : undefined)
    expect(filed).toEqual([])
    expect(SUMMARY_PROMPT).toMatch(/summarise/)
  })

  it("only an answered call hangs up", async () => {
    const call = await ringingCall()
    expect(calls.hangup(call.id)).toMatchObject({ ok: false, status: 409 })
  })

  it("an unanswered call becomes missed after ringSeconds", async () => {
    const call = await ringingCall()
    now += cfg.ringSeconds * 1000
    expect(await calls.ringing()).toEqual([])
    expect(calls.get(call.id)).toMatchObject({ status: "missed", note: "not answered" })
    expect(notices.at(-1)).toMatchObject({ title: "Missed call from Writer" })
  })

  it("a call answered while a sweep is mid-way stays answered", async () => {
    cfg = { ...cfg, allow: ["*"] }
    await widgetUp()
    const a = await place({ agentId: "writer", reason: "first" })
    const b = await place({ agentId: "ops", reason: "second" })
    if (!a.ok || !b.ok) throw new Error("not placed")
    now += cfg.ringSeconds * 1000
    let release!: () => void
    gate = new Promise((r) => { release = r })
    // The sweep read both as overdue, marked the newest missed, and now
    // waits on its notice; the owner picks up the other one meanwhile.
    const sweeping = calls.sweep()
    await new Promise((r) => setTimeout(r, 0))
    expect(calls.answer(a.call.id).ok).toBe(true)
    release()
    await sweeping
    expect(calls.get(a.call.id)?.status).toBe("answered")
    expect(calls.get(b.call.id)?.status).toBe("missed")
    expect(notices.filter((n) => n.title.startsWith("Missed"))).toHaveLength(1)
  })

  it("two sweeps at once send one missed notice", async () => {
    await ringingCall()
    now += cfg.ringSeconds * 1000
    await Promise.all([calls.sweep(), calls.sweep(), calls.ringing()])
    expect(notices.filter((n) => n.title.startsWith("Missed"))).toHaveLength(1)
  })

  it("later rings again when due", async () => {
    const call = await ringingCall()
    expect(calls.later(call.id, 0)).toMatchObject({ ok: false, status: 400 })
    expect(calls.later(call.id, 5)).toMatchObject({ ok: true, call: { status: "later" } })
    now += 4 * 60_000
    expect(await calls.ringing()).toEqual([])
    now += 60_000
    const again = await calls.ringing()
    expect(again.map((c) => c.id)).toEqual([call.id])
    expect(again[0].ringingSince).toBe(now)
  })

  it("an answered call nobody hangs up ends, and the agent can call again", async () => {
    const call = await ringingCall()
    expect(calls.answer(call.id).ok).toBe(true)
    now += (cfg.maxCallMinutes - 1) * 60_000
    await calls.sweep()
    expect(await place({ agentId: "writer", reason: "again" })).toMatchObject({ ok: false, status: 409 })
    now += 60_000
    await calls.sweep()
    expect(calls.get(call.id)).toMatchObject({ status: "ended", note: "no hang-up", endedAt: now })
    expect((await place({ agentId: "writer", reason: "again" })).ok).toBe(true)
    expect(filed).toEqual([])
  })

  it("decline ends a ringing call", async () => {
    const call = await ringingCall()
    expect(calls.decline(call.id)).toMatchObject({ ok: true, call: { status: "declined" } })
    expect(calls.decline("call-nope")).toMatchObject({ ok: false, status: 404 })
  })
})

describe("caller identity", () => {
  it("refuses an allowed agent's id with no running turn of it", async () => {
    expect(await calls.request({ agentId: "writer", reason: "hi" })).toMatchObject({ ok: false, status: 403 })
    // ops (not allowed) naming writer, with its own task id
    expect(await calls.request({ agentId: "writer", reason: "hi", urgency: "urgent" }, { taskId: "task-ops" }))
      .toMatchObject({ ok: false, status: 403 })
    expect(await calls.request({ agentId: "writer", reason: "hi" }, { channel: "voice", chatId: "voice:ops" }))
      .toMatchObject({ ok: false, status: 403 })
    expect(calls.list()).toHaveLength(0)
    expect(notices).toHaveLength(0)
  })

  it("accepts a warm process by its channel and chat", async () => {
    expect((await calls.request({ agentId: "writer", reason: "hi" }, { channel: "voice", chatId: "voice:writer" })).ok).toBe(true)
  })

  it("the route refuses a request without proof", async () => {
    const r = await handleCalls(calls, () => cfg, "POST", "/calls", new URLSearchParams(), { agentId: "writer", reason: "hi" })
    expect(r.status).toBe(403)
  })

  it("callerHeaders prefers the task id, else channel and chat", () => {
    expect(callerHeaders({ AGENTX_TASK_ID: "t1", AGENTX_CHANNEL: "voice", AGENTX_CHAT_ID: "c" })).toEqual({ "X-AgentX-Task": "t1" })
    expect(callerHeaders({ AGENTX_CHANNEL: "voice", AGENTX_CHAT_ID: "c" })).toEqual({ "X-AgentX-Channel": "voice", "X-AgentX-Chat": "c" })
    expect(callerHeaders({ AGENTX_CHANNEL: "voice" })).toEqual({})
  })
})

// A camera ask (#325 phase 3) is a call of kind "camera": the same checks,
// answered on the phone instead of the widget.
describe("camera asks", () => {
  const see = (input: { agentId: string; reason: string; urgency?: string }, proof: { taskId?: string; channel?: string; chatId?: string } = { taskId: `task-${input.agentId}` }) =>
    calls.request({ ...input, kind: "camera" }, proof)

  it("tells the phone, never the widget, and is answered on the phone", async () => {
    await widgetUp()
    const r = await see({ agentId: "writer", reason: "Show me the rack" })
    expect(r.ok && r.rang).toBe("notify")
    if (!r.ok) return
    expect(r.call).toMatchObject({ kind: "camera", status: "ringing", reason: "Show me the rack", channel: null, chatId: null })
    expect(notices).toEqual([expect.objectContaining({ title: "Writer wants to see through your camera", from: "writer", urgent: false })])
    expect(notices[0].message).toMatch(/tap Show/)
    expect(await calls.ringing()).toEqual([])                      // the widget's poll: voice only
    expect((await calls.asking()).map((c) => c.id)).toEqual([r.call.id])
    const answered = calls.answer(r.call.id)
    expect(answered.ok && answered.call.status).toBe("answered")
    expect(answered.ok && answered.opener).toBeUndefined()         // nothing to say first
  })

  it("asking() does not count as the widget being up", async () => {
    await calls.asking()
    const r = await place({ agentId: "writer", reason: "voice" })
    expect(r.ok && r.rang).toBe("notify")
  })

  it("uses the same allowlist, rate limit, one-in-progress rule and running-turn proof as calls", async () => {
    expect(await see({ agentId: "ops", reason: "hi" })).toMatchObject({ ok: false, status: 403, error: /may not ask to see/ })
    expect(await see({ agentId: "writer", reason: "hi" }, {})).toMatchObject({ ok: false, status: 403 })
    expect(await see({ agentId: "writer", reason: "hi" }, { taskId: "task-ops" })).toMatchObject({ ok: false, status: 403 })
    expect(await calls.request({ agentId: "writer", reason: "hi", kind: "video" }, { taskId: "task-writer" })).toMatchObject({ ok: false, status: 400 })
    const first = await see({ agentId: "writer", reason: "one" })
    expect(first.ok).toBe(true)
    expect(await see({ agentId: "writer", reason: "two" })).toMatchObject({ ok: false, status: 409 })
    expect(await place({ agentId: "writer", reason: "a voice call meanwhile" })).toMatchObject({ ok: false, status: 409 })
    if (first.ok) calls.decline(first.call.id)
    for (let i = 0; i < 2; i++) {
      const r = await see({ agentId: "writer", reason: `ask ${i}` })
      if (r.ok) calls.decline(r.call.id)
    }
    expect(await see({ agentId: "writer", reason: "fourth this hour" })).toMatchObject({ ok: false, status: 429 })
    expect(await place({ agentId: "writer", reason: "voice, same hour" })).toMatchObject({ ok: false, status: 429 })
  })

  it("keeps the chat the agent asked from, so the answer goes back there", async () => {
    turnChat = { channel: "telegram", chatId: "chat-9" }
    const byTask = await see({ agentId: "writer", reason: "the invoice" })
    expect(byTask.ok && byTask.call).toMatchObject({ channel: "telegram", chatId: "chat-9" })
    if (byTask.ok) calls.decline(byTask.call.id)
    const warm = await see({ agentId: "writer", reason: "the cable" }, { channel: "voice", chatId: "voice:writer" })
    expect(warm.ok && warm.call).toMatchObject({ channel: "voice", chatId: "voice:writer" })
    // A voice call keeps no chat: nothing is answered there afterwards.
    if (warm.ok) calls.decline(warm.call.id)
    const voice = await place({ agentId: "writer", reason: "talk" })
    expect(voice.ok && voice.call).toMatchObject({ kind: "voice", channel: null, chatId: null })
  })

  it("is held as missed in Focus, and missed when nobody taps Show", async () => {
    focus = ON
    const held = await see({ agentId: "writer", reason: "later" })
    expect(held.ok && held.rang).toBe(false)
    expect(held.ok && held.call).toMatchObject({ status: "missed", note: "in work" })
    expect(notices.at(-1)).toMatchObject({ title: "Writer asked to see through your camera" })
    focus = OFF
    const asked = await see({ agentId: "writer", reason: "now" })
    if (!asked.ok) throw new Error(asked.error)
    now += cfg.ringSeconds * 1000
    expect(await calls.asking()).toEqual([])
    expect(calls.get(asked.call.id)).toMatchObject({ status: "missed", note: "not answered" })
    expect(notices.at(-1)).toMatchObject({ title: "Writer asked to see through your camera" })
  })

  it("ends with the share, without a summary", async () => {
    const r = await see({ agentId: "writer", reason: "rack" })
    if (!r.ok) throw new Error(r.error)
    expect(calls.endCamera(r.call.id, "phone stopped")).toBe(false)   // not answered yet: still asking
    calls.answer(r.call.id)
    expect(calls.endCamera(r.call.id, "phone stopped")).toBe(true)
    expect(calls.get(r.call.id)).toMatchObject({ status: "ended", note: "phone stopped", summary: null })
    expect(filed).toEqual([])
    expect(calls.endCamera(r.call.id)).toBe(false)
    // hangup on an answered camera ask ends it too, and files nothing.
    const again = await see({ agentId: "writer", reason: "again" })
    if (!again.ok) throw new Error(again.error)
    calls.answer(again.call.id)
    const h = calls.hangup(again.call.id)
    expect(h.ok && h.summarized).toBeUndefined()
    expect(filed).toEqual([])
    const voice = await place({ agentId: "writer", reason: "talk" })
    expect(calls.endCamera(voice.ok ? voice.call.id : "x")).toBe(false)
  })

  it("the store migrates a table from before camera asks", () => {
    const db = new Database(":memory:")
    db.exec(`CREATE TABLE calls (id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, reason TEXT NOT NULL,
      urgency TEXT NOT NULL, status TEXT NOT NULL, created_at INTEGER NOT NULL, ringing_since INTEGER,
      answered_at INTEGER, ended_at INTEGER, ring_again_at INTEGER, note TEXT, summary TEXT)`)
    db.prepare("INSERT INTO calls VALUES ('call-old', 'writer', 'old one', 'normal', 'ended', 5, NULL, 6, 7, NULL, NULL, 'done')").run()
    const store = new CallStore(db)
    expect(store.get("call-old")).toMatchObject({ kind: "voice", channel: null, chatId: null, summary: "done" })
    expect(store.list({ kind: "camera" })).toEqual([])
    expect(store.list({ kind: "voice" }).map((c) => c.id)).toEqual(["call-old"])
    new CallStore(db)   // a second open changes nothing
    expect(store.list()).toHaveLength(1)
  })

  it("routes: kind on POST, ?kind= on GET, and the phone's /calls/asking", async () => {
    const post = (body: Record<string, unknown>) => handleCalls(calls, () => cfg, "POST", "/calls", new URLSearchParams(), body, { taskId: `task-${body.agentId}` })
    const placed = await post({ agentId: "writer", reason: "the rack", kind: "camera" })
    expect(placed.status).toBe(201)
    const id = (placed.body as any).call.id
    const asking = await handleCalls(calls, () => cfg, "GET", "/calls/asking", new URLSearchParams(), {})
    expect(asking).toMatchObject({ status: 200, body: { ringSeconds: 45 } })
    expect((asking.body as any).calls.map((c: Call) => c.id)).toEqual([id])
    const ringing = await handleCalls(calls, () => cfg, "GET", "/calls/ringing", new URLSearchParams(), {})
    expect((ringing.body as any).calls).toEqual([])
    const listed = await handleCalls(calls, () => cfg, "GET", "/calls", new URLSearchParams("kind=camera&status=ringing"), {})
    expect((listed.body as any).calls.map((c: Call) => c.id)).toEqual([id])
    const voices = await handleCalls(calls, () => cfg, "GET", "/calls", new URLSearchParams("kind=voice"), {})
    expect((voices.body as any).calls).toEqual([])
    const answered = await handleCalls(calls, () => cfg, "POST", `/calls/${id}/answer`, new URLSearchParams(), {})
    expect(answered.status).toBe(200)
    expect((answered.body as any).opener).toBeUndefined()
  })
})

describe("routes", () => {
  const get = (path: string, q = "") => handleCalls(calls, () => cfg, "GET", path, new URLSearchParams(q), {})
  const post = (path: string, body: Record<string, unknown> = {}) =>
    handleCalls(calls, () => cfg, "POST", path, new URLSearchParams(), body, { taskId: `task-${body.agentId}` })

  it("are all mesh-gated", () => {
    for (const p of ["/calls", "/calls/ringing", "/calls/call-1/answer"]) {
      expect(isCallsPath(p)).toBe(true)
      expect(isMeshGatedPath(p)).toBe(true)
    }
    expect(isCallsPath("/call")).toBe(false)
  })

  it("place, poll, answer and hang up", async () => {
    await get("/calls/ringing")
    const placed = await post("/calls", { agentId: "writer", reason: "Quick question" })
    expect(placed.status).toBe(201)
    const id = (placed.body as any).call.id

    const ringing = await get("/calls/ringing")
    expect(ringing).toMatchObject({ status: 200, body: { ringSound: "Phone", ringSeconds: 45 } })
    expect((ringing.body as any).calls.map((c: Call) => c.id)).toEqual([id])

    const answered = await post(`/calls/${id}/answer`)
    expect(answered.status).toBe(200)
    expect((answered.body as any).opener).toContain("Quick question")
    expect((await post(`/calls/${id}/hangup`)).status).toBe(200)
    expect((await get(`/calls/${id}`)).body).toMatchObject({ call: { status: "ended" } })
  })

  it("202 when held in Focus, 403 when not allowed", async () => {
    focus = ON
    expect((await post("/calls", { agentId: "writer", reason: "later" })).status).toBe(202)
    expect((await post("/calls", { agentId: "ops", reason: "hi" })).status).toBe(403)
  })

  it("lists by status and 404s the unknown", async () => {
    focus = ON
    await post("/calls", { agentId: "writer", reason: "missed one" })
    const missed = await get("/calls", "status=missed,bogus")
    expect((missed.body as any).calls).toHaveLength(1)
    expect((await get("/calls/call-nope")).status).toBe(404)
    expect((await post("/calls/call-nope/explode")).status).toBe(404)
    expect((await post("/calls/x/later", { minutes: 5 })).status).toBe(404)
  })
})

describe("inCall: the call check for notices and the popup (#394)", () => {
  it("is on while a call is answered, and not for one answered over two hours ago", async () => {
    expect(calls.inCall()).toBeNull()
    await widgetUp()
    const r = await place({ agentId: "writer", reason: "The deploy needs you" })
    calls.answer(r.call!.id)
    expect(calls.inCall()).toBe("on a call with Writer")
    now += 2 * 3_600_000 + WIDGET_FRESH_MS + 1
    expect(calls.inCall()).toBeNull()
  })

  it("is on while the live widget says it is busy", async () => {
    await calls.ringing({ busy: true })
    expect(calls.inCall()).toBe("the widget is busy")
    now += WIDGET_FRESH_MS + 1 // a widget that stopped polling says nothing
    expect(calls.inCall()).toBeNull()
  })
})

describe("the owner calls an agent (#1316)", () => {
  it("rings without calls.allow or a running turn, and the opener says the owner asked", async () => {
    await widgetUp()
    const r = await calls.ownerCall({ agentId: "ops", reason: "Wall post r1: the deploy" })
    expect(r.ok && r.call).toMatchObject({ agentId: "ops", status: "ringing", placedBy: "owner" })
    const a = r.ok ? calls.answer(r.call.id) : null
    expect(a && a.ok && a.opener).toContain("The owner called you")
  })

  it("rings through Focus, since the owner asked", async () => {
    await widgetUp()
    focus = ON
    const r = await calls.ownerCall({ agentId: "ops", reason: "hi" })
    expect(r.ok && r.call.status).toBe("ringing")
  })

  it("keeps one call per agent and the hourly limit", async () => {
    await widgetUp()
    expect((await calls.ownerCall({ agentId: "ops", reason: "one" })).ok).toBe(true)
    expect(await calls.ownerCall({ agentId: "ops", reason: "two" })).toMatchObject({ ok: false, status: 409 })
    expect(await calls.ownerCall({ agentId: "nobody", reason: "x" })).toMatchObject({ ok: false, status: 404 })
  })

  it("the route needs the operator key", async () => {
    const q = new URLSearchParams()
    const body = { agentId: "ops", reason: "hi" }
    expect((await handleCalls(calls, () => cfg, "POST", "/calls/owner", q, body)).status).toBe(403)
    expect((await handleCalls(calls, () => cfg, "POST", "/calls/owner", q, body, {}, true)).status).toBe(201)
  })
})

describe("calls ring on the desktop orb, not the old widget (#2854)", () => {
  const orbUp = () => calls.ringing({ client: "orb" })

  it("with both polling, the call rings on the orb and the old widget gets nothing", async () => {
    await widgetUp()
    await orbUp()
    const r = await place({ agentId: "writer", reason: "Your build is done" })
    expect(r.ok && r.rang).toBe("widget")
    if (!r.ok) return
    expect(r.call).toMatchObject({ ringOn: "orb", ringWhy: "the desktop orb is open; the phone rings too" })
    expect(await calls.ringing()).toEqual([])
    expect((await orbUp()).map((c) => c.id)).toEqual([r.call.id])
  })

  it("a busy old widget does not hold a call while the orb is free", async () => {
    await orbUp()
    await calls.ringing({ busy: true })
    const r = await place({ agentId: "writer", reason: "Free?" })
    expect(r.ok && r.rang).toBe("widget")
    expect(calls.inCall()).toBeNull()
  })

  it("only the old widget open: it rings there, and moves to the orb when it opens", async () => {
    await widgetUp()
    const r = await place({ agentId: "writer", reason: "Look at this" })
    if (!r.ok) throw new Error(r.error)
    expect(r.call).toMatchObject({ ringOn: "widget", ringWhy: expect.stringMatching(/orb is not open/) })
    expect((await orbUp()).map((c) => c.id)).toEqual([r.call.id])
    expect(calls.get(r.call.id)).toMatchObject({ ringOn: "orb", ringWhy: "moved to the desktop orb when it opened" })
    expect(await calls.ringing()).toEqual([])
  })

  it("the orb closed: the old widget gets calls again", async () => {
    await orbUp()
    now += WIDGET_FRESH_MS
    await widgetUp()
    const r = await place({ agentId: "writer", reason: "Back on the widget" })
    if (!r.ok) throw new Error(r.error)
    expect(r.call.ringOn).toBe("widget")
    expect((await calls.ringing()).map((c) => c.id)).toEqual([r.call.id])
  })

  it("records phone, notice and waiting in ringOn/ringWhy", async () => {
    const phone = await place({ agentId: "writer", reason: "No desk" })
    if (!phone.ok) throw new Error(phone.error)
    expect(phone.call).toMatchObject({ ringOn: "phone", ringWhy: "no desktop orb or AgentX Voice is open" })
    calls.decline(phone.call.id)

    focus = ON
    const held = await place({ agentId: "writer", reason: "Can wait" })
    if (!held.ok) throw new Error(held.error)
    expect(held.call).toMatchObject({ ringOn: "notice", ringWhy: "held: in work" })
    focus = OFF

    cfg = { ...cfg, allow: ["*"] }
    await calls.ringing({ client: "orb", busy: true })
    const waits = await place({ agentId: "ops", reason: "Busy?" })
    if (!waits.ok) throw new Error(waits.error)
    expect(waits.rang).toBe("waiting")
    expect(waits.call).toMatchObject({ ringOn: "orb", ringWhy: "the desktop orb is open; it waits until the owner is free" })
  })

  it("the route passes client=orb, and GET /calls shows ringOn", async () => {
    await handleCalls(calls, () => cfg, "GET", "/calls/ringing", new URLSearchParams("client=orb"), {})
    await widgetUp()
    await place({ agentId: "writer", reason: "Via the route" })
    const list = await handleCalls(calls, () => cfg, "GET", "/calls", new URLSearchParams(), {})
    expect((list.body as any).calls[0]).toMatchObject({ ringOn: "orb" })
  })
})

describe("before ringing: the owner is already in a live talk (#2854 PR 2)", () => {
  const orbUp = () => calls.ringing({ client: "orb" })

  it("same agent: no second ring, its reason is said in the open talk", async () => {
    await orbUp()
    openTalk("writer")
    const r = await place({ agentId: "writer", reason: "The deploy is done" })
    expect(r.ok && r.rang).toBe("in-talk")
    if (!r.ok) return
    // Taken, not said yet: it waits for the answer under way.
    expect(r.call).toMatchObject({ status: "later", note: IN_TALK_WAIT_NOTE, ringOn: "in-talk", ringWhy: expect.stringMatching(/already talking live with Writer/) })
    expect(relayed).toHaveLength(1)
    expect(relayed[0].message).toContain('"The deploy is done"')
    expect(notices).toEqual([]) // the phone does not ring either
    expect(await orbUp()).toEqual([])
    // The talk says it: only now is the call over.
    relayed[0].done(true)
    await settle()
    expect(calls.get(r.call.id)).toMatchObject({ status: "ended", note: IN_TALK_NOTE })
    // It does not count as a call in progress: the agent may call again later.
    talks = []
    expect((await place({ agentId: "writer", reason: "Next" })).ok).toBe(true)
  })

  it("another agent's talk: the call waits, and the caller is told with whom", async () => {
    await orbUp()
    openTalk("ops")
    const r = await place({ agentId: "writer", reason: "Need a yes" })
    expect(r.ok && r.rang).toBe("waiting")
    if (!r.ok) return
    expect(r.busy).toMatchObject({ why: "talk", with: "Ops" })
    expect(busyText(r.busy!, now)).toMatch(/busy in a live talk with Ops/)
    expect(relayed).toEqual([])
    expect(calls.inCall()).toBe("in a live talk with Ops")
    // The talk is on the phone, the orb is free: it still does not ring there.
    expect(await orbUp()).toEqual([])
    // The talk ends: the next poll shows it.
    talks = []
    const shown = await orbUp()
    expect(shown.map((c) => c.id)).toEqual([r.call.id])
  })

  it("the talk ends before it is said: the call rings, and a call-back's requests are not told", async () => {
    await orbUp()
    openTalk("writer")
    const placed = await calls.callback({ agentId: "writer", ref: { id: "req-1", state: "done" }, headline: "Deploy done" })
    expect(placed.placed).not.toBe("skipped")
    expect(relayed).toHaveLength(1)
    const id = calls.list({}).find((c) => c.agentId === "writer")!.id
    expect(calls.get(id)).toMatchObject({ status: "later", note: IN_TALK_WAIT_NOTE })
    talks = []
    relayed[0].done(false)
    await settle()
    expect(calls.get(id)).toMatchObject({ status: "ringing", note: null })
    expect(told).toEqual([])
    expect((await orbUp()).map((c) => c.id)).toEqual([id])
  })

  it("said in the talk: a call-back's requests are told then, not before", async () => {
    await orbUp()
    openTalk("writer")
    await calls.callback({ agentId: "writer", ref: { id: "req-2", state: "done" }, headline: "Deploy done" })
    expect(told).toEqual([])
    relayed[0].done(true)
    await settle()
    expect(told.map((c) => c.status)).toEqual(["ended"])
  })

  it("the same news again in the same talk: ended as already said, no relay turn (#2891)", async () => {
    await orbUp()
    openTalk("writer")
    const first = await place({ agentId: "writer", reason: "The deploy is done" })
    if (!first.ok) return
    relayed[0].done(true)
    await settle()
    now += 5 * 60_000
    const again = await place({ agentId: "writer", reason: "The deploy is done" })
    expect(again.ok && again.rang).toBe("in-talk")
    if (!again.ok) return
    expect(relayed).toHaveLength(1)
    expect(calls.get(again.call.id)).toMatchObject({ status: "ended", note: IN_TALK_REPEAT_NOTE })
    // Other news is still said.
    const other = await place({ agentId: "writer", reason: "CI failed on main" })
    expect(other.ok && other.rang).toBe("in-talk")
    expect(relayed).toHaveLength(2)
  })

  it("the same news after the repeat window is said again", async () => {
    await orbUp()
    openTalk("writer")
    await place({ agentId: "writer", reason: "The deploy is done" })
    relayed[0].done(true)
    await settle()
    now += IN_TALK_REPEAT_MS
    await place({ agentId: "writer", reason: "The deploy is done" })
    expect(relayed).toHaveLength(2)
  })

  it("news the talk did not say is not a repeat", async () => {
    await orbUp()
    openTalk("writer")
    const first = await place({ agentId: "writer", reason: "The deploy is done" })
    if (!first.ok) return
    talks = []
    relayed[0].done(false)
    await settle()
    calls.decline(first.call.id)
    openTalk("writer")
    await place({ agentId: "writer", reason: "The deploy is done" })
    expect(relayed).toHaveLength(2)
  })

  it("the talk never reports back: the call rings when its safety time comes", async () => {
    await orbUp()
    openTalk("writer")
    const r = await place({ agentId: "writer", reason: "Hello" })
    if (!r.ok) return
    talks = []
    now += 10 * 60_000
    await calls.sweep()
    expect(calls.get(r.call.id)?.status).toBe("ringing")
  })

  it("a talk that cannot take it (closing) leaves the call to ring as usual", async () => {
    await orbUp()
    openTalk("writer", false)
    const r = await place({ agentId: "writer", reason: "Hi" })
    // Its own talk does not count as busy for it.
    expect(r.ok && r.rang).toBe("widget")
  })

  it("a call the owner places still rings, even to the agent in the talk", async () => {
    await orbUp()
    openTalk("ops")
    const r = await calls.ownerCall({ agentId: "ops", reason: "Wall post" })
    expect(r.ok && r.rang).not.toBe("in-talk")
    expect(relayed).toEqual([])
  })

  it("a hands-free talk with another agent is not away: the call waits, the phone does not ring", async () => {
    await calls.ringing({ client: "orb", locked: true })
    phoneAt = now
    openTalk("ops")
    const r = await place({ agentId: "writer", reason: "Need a yes" })
    expect(r.ok && r.rang).toBe("waiting")
    if (!r.ok) return
    expect(r.busy).toMatchObject({ why: "talk", with: "Ops" })
    expect(notices.filter((n) => /is calling/.test(n.title ?? ""))).toEqual([])
  })
})

describe("presence picks the Mac orb or the phone (#2854)", () => {
  const orb = (state: { idleSeconds?: number; locked?: boolean } = {}) => calls.ringing({ client: "orb", ...state })
  const rings = () => notices.filter((n) => (n as any).ring?.state === "ringing")

  it("defaults: idle after 2 min, away after 10 min, phone reachable 15 min", () => {
    expect(callsSchema.parse(undefined).presence).toEqual({ idleSeconds: 120, awaySeconds: 600, phoneMinutes: 15 })
  })

  it("Mac active: the call rings on the orb", async () => {
    cfg = { ...cfg, phone: { ...cfg.phone, ring: "away" } }
    phoneAt = now
    await orb({ idleSeconds: 5 })
    const r = await place({ agentId: "writer", reason: "At your desk?" })
    if (!r.ok) throw new Error(r.error)
    expect(r.rang).toBe("widget")
    expect(r.call).toMatchObject({ ringOn: "orb", ringWhy: "the desktop orb is open" })
    expect(rings()).toEqual([])
  })

  it("Mac idle (not away): still the orb, the phone stays quiet with ring away", async () => {
    cfg = { ...cfg, phone: { ...cfg.phone, ring: "away" } }
    phoneAt = now
    await orb({ idleSeconds: 300 })
    expect((await calls.presence()).mac.state).toBe("idle")
    const r = await place({ agentId: "writer", reason: "Idle" })
    if (!r.ok) throw new Error(r.error)
    expect(r.call.ringOn).toBe("orb")
    expect(rings()).toEqual([])
  })

  it("screen locked and the phone app used lately: the phone rings, even with ring away", async () => {
    cfg = { ...cfg, phone: { ...cfg.phone, ring: "away" } }
    phoneAt = now - 2 * 60_000
    await orb({ locked: true, idleSeconds: 3 })
    const r = await place({ agentId: "writer", reason: "You there?" })
    if (!r.ok) throw new Error(r.error)
    expect(r.rang).toBe("widget")
    expect(r.call).toMatchObject({ ringOn: "phone", ringWhy: "the Mac is away (locked); the phone app was used 2 min ago; the desktop orb rings too" })
    expect(rings()).toHaveLength(1)
    // The orb still lists it, so he can answer when he is back.
    expect((await orb({ locked: true })).map((c) => c.id)).toEqual([r.call.id])
  })

  it("no input past calls.presence.awaySeconds and the phone fresh: the phone rings", async () => {
    phoneAt = now - 60_000
    await orb({ idleSeconds: 700 })
    const r = await place({ agentId: "writer", reason: "Away" })
    if (!r.ok) throw new Error(r.error)
    expect(r.call).toMatchObject({ ringOn: "phone", ringWhy: expect.stringMatching(/^the Mac is away \(no input for 12 min\)/) })
    expect(rings()).toHaveLength(1)
  })

  it("Mac away and the phone app not used lately: the phone still rings, as a locked Mac did before", async () => {
    phoneAt = now - 60 * 60_000
    await orb({ locked: true })
    const r = await place({ agentId: "writer", reason: "Stale phone" })
    if (!r.ok) throw new Error(r.error)
    expect(r.rang).toBe("widget")
    expect(r.call).toMatchObject({ ringOn: "phone", ringWhy: "the Mac is away (locked); the phone app was used 60 min ago (not lately, rung anyway); the desktop orb rings too" })
    expect(rings()).toHaveLength(1)
  })

  it("a hands-free talk on the orb (busy, no input past awaySeconds): another agent's call waits, the phone stays quiet", async () => {
    cfg = { ...cfg, phone: { ...cfg.phone, ring: "away" } }
    phoneAt = now - 30 * 60_000
    await calls.ringing({ client: "orb", busy: true, idleSeconds: 660 })
    const r = await place({ agentId: "writer", reason: "Second call" })
    if (!r.ok) throw new Error(r.error)
    expect(r.rang).toBe("waiting")
    expect(r.call).toMatchObject({ ringOn: "orb", ringWhy: "the desktop orb is open; it waits until the owner is free" })
    expect(rings()).toEqual([])
  })

  it("Mac away and no phone ever seen: the call holds, then rings when he is back at the Mac", async () => {
    await orb({ locked: true })
    const r = await place({ agentId: "writer", reason: "Later is fine" })
    if (!r.ok) throw new Error(r.error)
    expect(r.rang).toBe("waiting")
    expect(r.busy).toMatchObject({ why: "away", with: null, remindAt: null })
    expect(r.call).toMatchObject({ status: "ringing", ringingSince: null, ringOn: "notice", ringWhy: expect.stringMatching(/^held: the Mac is away \(locked\) and no phone app has been seen/) })
    expect(rings()).toEqual([])
    expect(notices.at(-1)).toMatchObject({ title: "Writer wants to talk" })
    // It does not ring on the orb, and its ring time does not run.
    expect(await orb({ locked: true })).toEqual([])
    now += 5 * 60_000
    await calls.sweep()
    expect(calls.get(r.call.id)!.status).toBe("ringing")
    // Back at the Mac: it rings on the orb, with a fresh ring time.
    const back = await orb({ idleSeconds: 1 })
    expect(back.map((c) => c.id)).toEqual([r.call.id])
    expect(calls.get(r.call.id)).toMatchObject({ ringingSince: now, ringOn: "orb", ringWhy: "the owner is back at the Mac" })
  })

  it("held while away: opening the phone app rings it on the phone", async () => {
    await orb({ locked: true })
    const r = await place({ agentId: "writer", reason: "Phone later" })
    if (!r.ok) throw new Error(r.error)
    expect(r.rang).toBe("waiting")
    now += 60_000
    phoneAt = now
    await calls.sweep()
    expect(calls.get(r.call.id)).toMatchObject({ ringingSince: now, ringOn: "phone", ringWhy: "the owner opened the phone app" })
    expect(rings()).toHaveLength(1)
  })

  it("held while away: still away after calls.busy.maxWaitMinutes, it is missed", async () => {
    await orb({ locked: true })
    const r = await place({ agentId: "writer", reason: "Nobody home" })
    if (!r.ok) throw new Error(r.error)
    now += cfg.busy.maxWaitMinutes * 60_000
    await calls.sweep()
    expect(calls.get(r.call.id)).toMatchObject({ status: "missed", note: "the owner was away" })
    expect(notices.at(-1)).toMatchObject({ title: "Missed call from Writer" })
  })

  it("the old widget sends no idle time: the daemon's own reading is used", async () => {
    phoneAt = now
    nativeIdle = 900
    await widgetUp()
    expect((await calls.presence()).mac).toMatchObject({ state: "away", idleSeconds: 900, locked: false })
    const r = await place({ agentId: "writer", reason: "Native" })
    if (!r.ok) throw new Error(r.error)
    expect(r.call.ringOn).toBe("phone")
  })

  it("no reading at all: as before, the desk rings", async () => {
    await widgetUp()
    expect((await calls.presence()).mac.state).toBe("unknown")
    const r = await place({ agentId: "writer", reason: "Unknown" })
    if (!r.ok) throw new Error(r.error)
    expect(r.call.ringOn).toBe("widget")
  })

  it("a call the owner places rings on the desk, away or not", async () => {
    await orb({ locked: true })
    const r = await calls.ownerCall({ agentId: "writer", reason: "My call" })
    if (!r.ok) throw new Error(r.error)
    expect(r.rang).toBe("widget")
    expect(r.call.ringOn).toBe("orb")
  })

  it("the phone app's own poll counts as the phone in use", async () => {
    await calls.asking()
    expect((await calls.presence()).phone).toEqual({ reachable: true, seenAt: now })
  })

  it("GET /calls/presence, and idle= on the poll", async () => {
    phoneAt = now - 20 * 60_000
    await handleCalls(calls, () => cfg, "GET", "/calls/ringing", new URLSearchParams("client=orb&idle=130.6"), {})
    const r = await handleCalls(calls, () => cfg, "GET", "/calls/presence", new URLSearchParams(), {})
    expect(r.status).toBe(200)
    expect(r.body).toEqual({
      mac: { state: "idle", idleSeconds: 130, locked: false, seenAt: now },
      phone: { reachable: false, seenAt: now - 20 * 60_000 },
      desk: "orb",
    })
    expect((await handleCalls(calls, () => cfg, "POST", "/calls/presence", new URLSearchParams(), {})).status).toBe(405)
    expect(isMeshGatedPath("/calls/presence")).toBe(true)
  })
})
