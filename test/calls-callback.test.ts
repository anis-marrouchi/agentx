import { describe, it, expect, beforeEach } from "vitest"
import Database from "better-sqlite3"
import { CallStore } from "../src/calls/store"
import { CallService, NOTHING_WAITS_NOTE, WIDGET_FRESH_MS, openerPrompt, type CallDeps, type PhoneRing } from "../src/calls/service"
import { askedByOwner, attachCallbacks, callbackBrief, isCallNotice, stillNeedsOwner, wantsCallback, OWNER_CHANNELS } from "../src/calls/callback"
import { callsSchema, type CallsConfig } from "../src/daemon/config"
import { OWNER_BY, RequestStore, type RequestRecord } from "../src/requests/store"
import { handleCalls } from "../src/daemon/calls-api"

// The agent calls the owner back when a long request he asked for is
// done, waits on him or needs him (#2265).

type Notice = { title: string; message: string; urgent: boolean; from: string; ring?: PhoneRing }

const MIN = 60_000
let now: number
let cfg: CallsConfig
/** The clock here sits inside quiet hours (#3256), which have their own tests. */
const awake = (c: CallsConfig): CallsConfig => ({ ...c, quietHours: { ...c.quietHours, enabled: false } })
let notices: Notice[]
let inFocus: boolean
let logs: string[]
let callStore: CallStore
let calls: CallService
let requests: RequestStore

beforeEach(() => {
  now = 10_000_000
  cfg = callsSchema.parse({})
  notices = []
  inFocus = false
  logs = []
  const db = new Database(":memory:")
  callStore = new CallStore(db)
  requests = new RequestStore(db)
  const deps: CallDeps = {
    store: callStore,
    config: () => awake(cfg),
    agentName: (id) => ({ coder: "Coder", ops: "Ops" } as Record<string, string>)[id] ?? null,
    isRunningTurn: () => false,
    alert: async (n) => { notices.push(n) },
    focus: () => ({ active: inFocus, mode: null, reason: inFocus ? "on" : "off" }),
    callbackBrief: (ref) => {
      const r = requests.get(ref.id)
      return r ? callbackBrief(r, ref.state) : null
    },
    callbackAnswered: (call) => { for (const ref of call.about ?? []) requests.markNotified(ref.id, now) },
    now: () => now,
    log: (m) => logs.push(m),
  }
  calls = new CallService(deps)
  attachCallbacks(requests, { calls: () => calls, config: () => awake(cfg), now: () => now, log: (m) => logs.push(m) })
})

let seq = 0
/** An open request, asked `ago` minutes before now. */
function ask(opts: { channel?: string; text?: string; ago?: number; agentId?: string; sender?: string } = {}): string {
  const id = `req-${++seq}`
  const at = now - (opts.ago ?? 10) * MIN
  requests.addCandidate({
    id, runId: `run-${seq}`, channel: opts.channel ?? "voice", chatId: `chat-${seq}`, sender: opts.sender ?? "Anis",
    agentId: opts.agentId ?? "coder", text: opts.text ?? "Fix the login page", now: at,
  })
  requests.progress(id, at)
  return id
}

const askAny = (opts: Parameters<typeof ask>[0] = {}) => ask(opts)
/** Puts a request on the owner: since #3079 that rings, a done does not. */
const waitOn = (id: string, at = now) => requests.waitOnOwner(id, "Which branch should I deploy?", at)
/** Words that ask for the done call (#3079: the only done that rings). */
const CALL_ME = "Fix the login page and call me when it's done"

/** Hooks fire the call without waiting: let it settle. */
const settle = () => new Promise((r) => setTimeout(r, 0))
const callbacks = () => callStore.list({ limit: 200 }).filter((c) => c.origin === "callback")
const rings = () => notices.filter((n) => n.ring?.state === "ringing")

describe("call-back settings", () => {
  it("defaults: on, 3 minutes, quiet in Focus, a 10-minute pause after a hang-up (#3079) and after a missed call (#2854)", () => {
    expect(callsSchema.parse({}).callback).toEqual({ enabled: true, afterMinutes: 3, quietWhenFocus: true, pauseAfterHangupSeconds: 600, pauseAfterMissedSeconds: 600 })
  })
})

// #2854: pm-agent rang the phone again 2 to 8 minutes after each missed
// call-back (2026-12-08). After a ring goes unanswered, the next call-back
// of that agent waits; the ones in that time join it, so it rings once.
describe("pause after a missed call-back (#2854)", () => {
  async function missOne(): Promise<void> {
    const id = ask()
    waitOn(id)
    await settle()
    now += cfg.ringSeconds * 1000
    await calls.sweep()
  }

  it("the next call-back waits out the pause, the ones meanwhile join it, then it rings once", async () => {
    await calls.ringing()
    await missOne()
    const [first] = callbacks()
    expect(first).toMatchObject({ status: "missed", note: "not answered", endedAt: now })
    const missedAt = now
    expect(rings()).toHaveLength(1)

    now += 2 * MIN
    const a = ask(); waitOn(a); await settle()
    now += 3 * MIN
    const b = ask(); waitOn(b); await settle()
    const waiting = callbacks().filter((c) => c.id !== first.id)
    expect(waiting).toHaveLength(1)
    expect(waiting[0]).toMatchObject({ status: "later", note: "waits: the owner just missed a call from this agent", ringAgainAt: missedAt + 600_000 })
    expect(waiting[0].about!.map((r) => r.id).sort()).toEqual([a, b].sort())
    expect(rings()).toHaveLength(1)
    expect(logs.some((l) => l.includes("the owner just missed a call from this agent"))).toBe(true)

    now = missedAt + 600_000
    await calls.sweep()
    expect(calls.get(waiting[0].id)).toMatchObject({ status: "ringing", note: null })
    expect(rings()).toHaveLength(2)
  })

  it("another agent's call-back is not held by it", async () => {
    await calls.ringing()
    await missOne()
    const other = ask({ agentId: "ops" }); waitOn(other); await settle()
    expect(callbacks().find((c) => c.agentId === "ops")!.status).toBe("ringing")
  })

  it("a call-back held without ringing (Focus) starts no pause", async () => {
    await calls.ringing()
    inFocus = true
    const held = ask(); waitOn(held); await settle()
    expect(callbacks()[0]).toMatchObject({ status: "missed", ringOn: "notice" })
    inFocus = false
    now += 2 * MIN
    const next = ask(); waitOn(next); await settle()
    expect(callbacks().find((c) => c.about![0].id === next)!.status).toBe("ringing")
  })

  it("0 turns it off", async () => {
    cfg = callsSchema.parse({ callback: { pauseAfterMissedSeconds: 0 } })
    await calls.ringing()
    await missOne()
    now += 2 * MIN
    const next = ask(); waitOn(next); await settle()
    expect(callbacks().find((c) => c.about![0].id === next)!.status).toBe("ringing")
  })
})

describe("who asked (C4)", () => {
  const rec = (channel: string, extra: Partial<RequestRecord> = {}) =>
    ({ channel, sender: "Anis", promise: false, standing: null, ...extra }) as RequestRecord

  it.each(["voice", "dashboard", "app", "webrtc", "telegram", "whatsapp"])("the owner's own %s counts", (ch) => {
    expect(OWNER_CHANNELS.has(ch)).toBe(true)
    expect(askedByOwner(rec(ch))).toBe(true)
  })

  it.each(["a2a", "cron", "schedule", "github", "gitlab", "requests", "mesh"])("%s never calls back", (ch) => {
    expect(askedByOwner(rec(ch))).toBe(false)
  })

  it("an agent's promise, a standing order and the daemon's camera sender are not his asks", () => {
    expect(askedByOwner(rec("voice", { promise: true }))).toBe(false)
    expect(askedByOwner(rec("voice", { standing: { number: "n" } as any }))).toBe(false)
    expect(askedByOwner(rec("app", { sender: "camera" }))).toBe(false)
  })

  it("a channel with an account suffix still counts (telegram@work)", () => {
    expect(askedByOwner(rec("telegram@work"))).toBe(true)
  })
})

describe("when it calls back", () => {
  it("a short request does not call", async () => {
    const id = ask({ ago: 1 })
    requests.close(id, "done", "https://example.com/pr/1", now, null, "coder")
    await settle()
    expect(callbacks()).toEqual([])
  })

  it("a long request done: no call, its result stays in the chat (#3079)", async () => {
    await calls.ringing()
    const id = ask({ ago: 10 })
    requests.close(id, "done", "https://example.com/pr/1", now, null, "coder")
    await settle()
    expect(callbacks()).toEqual([])
    expect(rings()).toEqual([])
    expect(wantsCallback(requests.get(id)!, "done", cfg.callback, now)).toBe(false)
  })

  it("a long request waiting on the owner calls once, as a voice call that rings the phone", async () => {
    await calls.ringing()
    const id = ask({ ago: 10 })
    waitOn(id)
    await settle()
    const [c] = callbacks()
    expect(c).toMatchObject({ agentId: "coder", kind: "voice", status: "ringing", origin: "callback", about: [{ id, state: "waiting_owner" }] })
    expect(c.reason).toBe("Waits on you: Fix the login page")
    expect(c.placedBy ?? null).toBe(null)
    expect(rings().map((n) => n.from)).toEqual(["coder"])
    // The widget's poll lists it like any voice call (C1).
    expect((await calls.ringing()).map((x) => x.id)).toEqual([c.id])
  })

  it('"call me when it\'s done" calls even when it was short', async () => {
    const id = ask({ ago: 1, text: "Deploy CX and call me when it's done" })
    requests.close(id, "done", "https://example.com/deploy", now, null, "coder")
    await settle()
    expect(callbacks()).toHaveLength(1)
  })

  it("an agent-to-agent request never calls back", async () => {
    const id = ask({ channel: "a2a" })
    requests.close(id, "done", "https://example.com/pr/1", now, null, "coder")
    await settle()
    expect(callbacks()).toEqual([])
  })

  it("the owner closing it himself does not call", async () => {
    const id = ask()
    requests.close(id, "done", "done by me", now, null, OWNER_BY)
    await settle()
    expect(callbacks()).toEqual([])
  })

  it("calls.callback.enabled off: nothing", async () => {
    cfg = callsSchema.parse({ callback: { enabled: false } })
    const id = ask()
    requests.close(id, "done", "https://example.com/pr/1", now, null, "coder")
    await settle()
    expect(callbacks()).toEqual([])
  })

  it("is not bound by calls.allow: the owner asked for the work", async () => {
    expect(cfg.allow).toEqual([])
    const id = ask()
    waitOn(id)
    await settle()
    expect(callbacks()).toHaveLength(1)
  })

  it("a call line said in a live talk never calls back, so it cannot loop (#3087)", async () => {
    for (const text of [
      "[Call during this talk] Another run of yours tried to call the owner while they are talking with you here",
      "[Call answered] You called the owner back about work they asked you for:",
      "[Call ended] The owner hung up.",
    ]) {
      expect(isCallNotice(text)).toBe(true)
      const id = ask({ text, ago: 60 })
      waitOn(id)
      await settle()
      expect(wantsCallback(requests.get(id)!, "waiting_owner", cfg.callback, now)).toBe(false)
    }
    expect(callbacks()).toEqual([])
    // The owner's own words that mention a call still count.
    expect(isCallNotice("Call me when the deploy is done")).toBe(false)
    expect(isCallNotice("About [Call answered] lines in the log")).toBe(false)
  })

  it("the agent the owner handed it to is the one who calls", async () => {
    const id = ask()
    const r = requests.get(id)!
    expect(wantsCallback({ ...r, askedAgent: "ops" }, "waiting_owner", cfg.callback, now)).toBe(true)
  })
})

describe("every path that changes the state (C4)", () => {
  it("closeVerified (a check met) calls, when he asked for the call", async () => {
    const id = ask({ text: CALL_ME })
    requests.closeVerified(id, "the PR is merged", now)
    await settle()
    expect(callbacks().map((c) => c.about)).toEqual([[{ id, state: "done" }]])
  })

  it("settle (a hand-back closed it) calls, when he asked for the call", async () => {
    const id = ask({ text: CALL_ME })
    expect(requests.settle(id, "https://example.com/pr/2", "handed back", now)).toBe(true)
    await settle()
    expect(callbacks().map((c) => c.about)).toEqual([[{ id, state: "done" }]])
  })

  it("waiting on the owner calls once with the question; asking again does not ring again", async () => {
    const id = ask()
    requests.waitOnOwner(id, "Which branch should I deploy?", now)
    await settle()
    requests.waitOnOwner(id, "Which branch should I deploy?", now + 1)
    await settle()
    const list = callbacks()
    expect(list.map((c) => [c.reason, c.about])).toEqual([["Waits on you: Fix the login page", [{ id, state: "waiting_owner" }]]])
  })

  it("needing attention (a blocked step) calls", async () => {
    const id = ask()
    requests.needsAttention(id, "plan step 2 is blocked: no deploy key", now)
    await settle()
    expect(callbacks().map((c) => c.reason)).toEqual(["Needs you: Fix the login page"])
  })

  // B1 (Hakim, #2274): the once-per-request-and-state check must hold for
  // the states with "_" in them, after the first call has ended.
  it.each([
    { state: "waiting_owner" as const, enter: (id: string, at: number) => requests.waitOnOwner(id, "Which branch?", at) },
    { state: "needs_attention" as const, enter: (id: string, at: number) => { requests.needsAttention(id, "plan step 2 is blocked", at) } },
  ])("$state → in_progress → $state again rings once", async ({ state, enter }) => {
    const id = ask()
    enter(id, now)
    await settle()
    const first = callbacks()[0]
    expect(first.about).toEqual([{ id, state }])
    calls.answer(first.id)
    calls.hangup(first.id)
    requests.progress(id, now + 1)
    enter(id, now + 2)
    await settle()
    expect(callbacks()).toHaveLength(1)
    expect(rings()).toHaveLength(1)
    expect(callStore.hasCallback({ id, state })).toBe(true)
  })

  it("the once check matches the state exactly, not as a LIKE pattern", () => {
    callStore.insert({
      id: "call-x", agentId: "coder", kind: "voice", reason: "r", urgency: "normal", status: "ended", createdAt: now,
      ringingSince: null, answeredAt: null, endedAt: now, ringAgainAt: null, note: null, summary: null, channel: null, chatId: null,
      origin: "callback", about: [{ id: "req-a", state: "waiting_owner" }],
    })
    expect(callStore.hasCallback({ id: "req-a", state: "waiting_owner" })).toBe(true)
    expect(callStore.hasCallback({ id: "req-a", state: "needs_attention" })).toBe(false)
    expect(callStore.hasCallback({ id: "req-b", state: "waiting_owner" })).toBe(false)
  })

  // B2 (Hakim, #2274): settle closes unverified, so it fires only the
  // call-back hook, never onDone (a promise's fact).
  it("settle does not fire onDone hooks", () => {
    const done: string[] = []
    const settled: string[] = []
    requests.onDone((r) => done.push(r.id))
    requests.onSettled((r) => settled.push(r.id))
    const id = ask()
    expect(requests.settle(id, "https://example.com/pr/2", "handed back", now)).toBe(true)
    expect(done).toEqual([])
    expect(settled).toEqual([id])
  })

  it("a request that later finishes calls again, for done, when he asked for the call", async () => {
    const id = ask({ text: CALL_ME })
    requests.waitOnOwner(id, "Which branch?", now)
    await settle()
    // He answers on the first call; it ends.
    const first = callbacks()[0]
    calls.answer(first.id)
    calls.hangup(first.id)
    requests.progress(id, now)
    requests.close(id, "done", "https://example.com/pr/1", now, null, "coder")
    await settle()
    expect(callbacks().map((c) => c.about![0].state).sort()).toEqual(["done", "waiting_owner"])
  })
})

// #2281: a "Done" call-back, then the owner-words check reopens it.
describe("correction after a reopen (#2281)", () => {
  // Since #3079 only a done he asked to be called about rings.
  const ask = (opts: Parameters<typeof askAny>[0] = {}) => askAny({ text: CALL_ME, ...opts })
  const closeDone = (id: string, at = now) => requests.close(id, "done", "https://example.com/pr/1", at, null, "coder")
  const reopen = (id: string, at = now) => requests.reopenForOwnerCheck(id, "the close does not match your words", at)

  it("a reopen after a done call-back rings once with a correction", async () => {
    const id = ask()
    closeDone(id)
    await settle()
    const [done] = callbacks()
    calls.answer(done.id)
    calls.hangup(done.id)
    expect(reopen(id, now + 1)).toBe(true)
    await settle()
    // Right after the hang-up it waits for the pause, then rings.
    expect(callbacks().find((c) => c.id !== done.id)!.status).toBe("later")
    now += cfg.callback.pauseAfterHangupSeconds * 1000
    await calls.sweep()
    const correction = callbacks().find((c) => c.id !== done.id)!
    expect(correction).toMatchObject({ status: "ringing", about: [{ id, state: "reopened", round: 1 }] })
    expect(correction.reason).toBe(`Not done after all: ${CALL_ME}`)
    expect(rings()).toHaveLength(2)
    // Answered: the agent says what is still missing.
    const { opener } = calls.answer(correction.id)
    expect(opener).toContain("is not done after all")
    expect(opener).toContain("the close does not match your words")
  })

  it("no correction when there was no done call-back", async () => {
    const id = ask({ text: "Fix the login page" }) // not asked to call: the done did not ring
    closeDone(id)
    await settle()
    expect(callbacks()).toEqual([])
    expect(reopen(id)).toBe(true)
    await settle()
    expect(callbacks()).toEqual([])
    expect(logs.some((l) => l.includes("call-back for") && l.includes("reopened"))).toBe(false)
  })

  it("no correction for a request the owner did not ask himself", async () => {
    const id = ask({ channel: "a2a" })
    closeDone(id)
    expect(reopen(id)).toBe(true)
    await settle()
    expect(callbacks()).toEqual([])
  })

  it("calls.callback.enabled off: no correction", async () => {
    const id = ask()
    closeDone(id)
    await settle()
    cfg = callsSchema.parse({ callback: { enabled: false } })
    reopen(id)
    await settle()
    expect(callbacks()).toHaveLength(1)
  })

  it("one per reopen; the real done after a correction rings again", async () => {
    cfg = callsSchema.parse({ callback: { pauseAfterHangupSeconds: 0 } })
    const id = ask()
    for (let round = 1; round <= 2; round++) {
      closeDone(id, now + round * 10)
      await settle()
      for (const c of callbacks()) if (c.status === "ringing") { calls.answer(c.id); calls.hangup(c.id) }
      reopen(id, now + round * 10 + 1)
      await settle()
      for (const c of callbacks()) if (c.status === "ringing") { calls.answer(c.id); calls.hangup(c.id) }
    }
    closeDone(id, now + 100)
    await settle()
    const about = callbacks().map((c) => c.about![0]).sort((a, b) => (a.round ?? 0) - (b.round ?? 0) || a.state.localeCompare(b.state))
    expect(about).toEqual([
      { id, state: "done" },
      { id, state: "done", round: 1 },
      { id, state: "reopened", round: 1 },
      { id, state: "done", round: 2 },
      { id, state: "reopened", round: 2 },
    ])
    // The once check is per round: reopen 1's correction is not reopen 2's.
    expect(callStore.hasCallback({ id, state: "reopened", round: 1 })).toBe(true)
    expect(callStore.hasCallback({ id, state: "reopened", round: 3 })).toBe(false)
    expect(callStore.hasCallback({ id, state: "reopened" })).toBe(false)
  })

  it("the owner's own reopen does not ring: he knows", async () => {
    const id = ask()
    closeDone(id)
    await settle()
    expect(requests.reopen(id, "still broken on Safari", now + 1)).toBe(true)
    await settle()
    expect(callbacks()).toHaveLength(1)
  })

  it("in Focus the correction is kept as missed, with its notice", async () => {
    const id = ask()
    closeDone(id)
    await settle()
    const [done] = callbacks()
    calls.answer(done.id)
    calls.hangup(done.id)
    inFocus = true
    reopen(id, now + 1)
    await settle()
    // After the pause after the hang-up, Focus still holds it.
    now += cfg.callback.pauseAfterHangupSeconds * 1000
    await calls.sweep()
    const correction = callbacks().find((c) => c.id !== done.id)!
    expect(correction.status).toBe("missed")
    expect(correction.about).toEqual([{ id, state: "reopened", round: 1 }])
    expect(rings()).toHaveLength(1)
  })
})

describe("Focus (C2)", () => {
  it("in Focus it does not ring: kept as a missed call, its notice held by notify", async () => {
    inFocus = true
    await calls.ringing()
    const id = ask()
    waitOn(id)
    await settle()
    const [c] = callbacks()
    expect(c.status).toBe("missed")
    expect(rings()).toEqual([])
    expect(notices.map((n) => [n.title, n.urgent])).toEqual([["Missed call from Coder", false]])
  })

  it("quietWhenFocus off: it rings through Focus, widget and phone", async () => {
    inFocus = true
    cfg = callsSchema.parse({ callback: { quietWhenFocus: false } })
    await calls.ringing()
    const id = ask()
    waitOn(id)
    await settle()
    expect(callbacks()[0].status).toBe("ringing")
    expect(rings()).toHaveLength(1)
  })

  it("a normal agent call is still held in Focus, and an owner call still rings", async () => {
    inFocus = true
    cfg = callsSchema.parse({ allow: ["*"], callback: { quietWhenFocus: false } })
    const agentCalls = new CallService({
      store: callStore, config: () => awake(cfg), agentName: () => "Coder", isRunningTurn: () => true,
      alert: async (n) => { notices.push(n) }, focus: () => ({ active: true, mode: null, reason: "on" }), now: () => now,
    })
    const r = await agentCalls.request({ agentId: "coder", reason: "Need you" }, { taskId: "t" })
    expect(r.ok && r.call.status).toBe("missed")
  })
})

describe("never lost (C5)", () => {
  // These ring every few minutes to fill calls.maxPerHour: the pause after
  // a missed call (#2854) has its own tests below.
  const noMissedPause = (c: object = {}) => callsSchema.parse({ ...c, callback: { pauseAfterMissedSeconds: 0 } })

  it("five waiting on him in an hour from one agent: five reach the owner", async () => {
    cfg = noMissedPause()
    await calls.ringing()
    const ids = [ask(), ask(), ask(), ask(), ask()]
    for (const id of ids) {
      waitOn(id)
      await settle()
      // The owner lets each ring out before the next.
      now += cfg.ringSeconds * 1000
      await calls.sweep()
      now += 5 * MIN
    }
    const about = callbacks().flatMap((c) => c.about!.map((r) => r.id))
    expect(about.sort()).toEqual([...ids].sort())
    // Past calls.maxPerHour (3) they are kept as missed, each with its notice.
    const held = callbacks().filter((c) => c.note === "over calls.maxPerHour")
    expect(held).toHaveLength(2)
    for (const c of held) expect(notices.some((n) => n.title === "Coder: your request waits on you" && n.message === c.reason)).toBe(true)
  })

  // #2883: held call-backs never reached the owner, so they do not fill
  // calls.maxPerHour; the ones that rang still do.
  const ownCalls = () => new CallService({
    store: callStore, config: () => awake(cfg), agentName: () => "Coder", isRunningTurn: () => true,
    alert: async (n) => { notices.push(n) }, focus: () => ({ active: false, mode: null, reason: "off" }), now: () => now,
  })
  async function doneRingsOut(): Promise<void> {
    const id = ask()
    waitOn(id)
    await settle()
    now += cfg.ringSeconds * 1000
    await calls.sweep()
  }

  it("call-backs that rang count toward the agent's own calls", async () => {
    cfg = noMissedPause({ allow: ["*"] })
    await calls.ringing()
    for (let i = 0; i < cfg.maxPerHour; i++) { await doneRingsOut(); now += 5 * MIN }
    const r = await ownCalls().request({ agentId: "coder", reason: "Need you" }, { taskId: "t" })
    expect(r.ok).toBe(false)
    expect(!r.ok && r.status).toBe(429)
  })

  it("held call-backs do not keep the limit full: the agent's own call goes through", async () => {
    cfg = noMissedPause({ allow: ["*"] })
    await calls.ringing()
    const start = now
    for (let i = 0; i < cfg.maxPerHour; i++) { await doneRingsOut(); now += 5 * MIN }
    // Every few minutes another call-back arrives and is held over the limit.
    for (let i = 0; i < 8; i++) { await doneRingsOut(); now += 5 * MIN }
    expect(callbacks().filter((c) => c.note === "over calls.maxPerHour").length).toBeGreaterThanOrEqual(8)
    // The ones that rang have left the hour; only held ones are in it.
    now = start + 70 * MIN
    const r = await ownCalls().request({ agentId: "coder", reason: "Need you" }, { taskId: "t" })
    expect(r.ok).toBe(true)
  })

  it("call-backs held in Focus do not count either", async () => {
    cfg = callsSchema.parse({ allow: ["*"] })
    inFocus = true
    await calls.ringing()
    for (let i = 0; i < cfg.maxPerHour + 2; i++) { await doneRingsOut(); now += 5 * MIN }
    expect(callbacks().every((c) => c.status === "missed")).toBe(true)
    inFocus = false
    const r = await ownCalls().request({ agentId: "coder", reason: "Need you" }, { taskId: "t" })
    expect(r.ok).toBe(true)
  })

  it("while that agent's call-back still rings, the next one joins it", async () => {
    await calls.ringing()
    const a = ask()
    const b = ask({ text: "Update the docs" })
    waitOn(a)
    await settle()
    waitOn(b)
    await settle()
    const list = callbacks()
    expect(list).toHaveLength(1)
    expect(list[0].about!.map((r) => r.id)).toEqual([a, b])
    expect(list[0].reason).toBe("2 of your requests need you or are done")
  })

  it("while the agent is on another call, it is kept as missed with its notice", async () => {
    await calls.ringing()
    const a = ask()
    waitOn(a)
    await settle()
    calls.answer(callbacks()[0].id)
    const b = ask({ text: "Update the docs" })
    waitOn(b)
    await settle()
    const missed = callbacks().find((c) => c.about![0].id === b)!
    expect(missed).toMatchObject({ status: "missed", note: "the agent is on another call" })
    expect(notices.at(-1)).toMatchObject({ title: "Coder: your request waits on you", message: "Waits on you: Update the docs" })
  })

  it("an agent not on this computer: no call, nothing thrown", async () => {
    const id = ask({ agentId: "ghost" })
    waitOn(id)
    await settle()
    expect(callbacks()).toEqual([])
  })
})

// call-c7c415ba ended at 10:49:14Z on 12-01 and call-21e7e2e5 rang 4 s
// later for another request.
describe("after the owner hangs up", () => {
  /** The owner answers the first call-back and hangs up. */
  async function hungUp(): Promise<void> {
    await calls.ringing()
    const first = ask({ text: "Install the latest APK" })
    waitOn(first)
    await settle()
    calls.answer(callbacks()[0].id)
    now += 1 * MIN
    expect(calls.hangup(callbacks()[0].id).ok).toBe(true)
  }

  it("a call-back right after it does not ring: it waits for the pause, then rings", async () => {
    await hungUp()
    const ringsBefore = rings().length
    now += 4_000
    const next = ask({ text: "Stop unneeded processes" })
    waitOn(next)
    await settle()
    const waiting = callbacks().find((c) => c.about![0].id === next)!
    expect(waiting).toMatchObject({ status: "later", note: "waits: the owner just hung up", ringingSince: null })
    expect(rings()).toHaveLength(ringsBefore)
    await calls.sweep()
    expect(callStore.get(waiting.id)!.status).toBe("later")
    now += cfg.callback.pauseAfterHangupSeconds * 1000
    await calls.sweep()
    expect(callStore.get(waiting.id)).toMatchObject({ status: "ringing", note: null })
    expect(rings()).toHaveLength(ringsBefore + 1)
  })

  it("call-backs during the pause are folded into one call", async () => {
    await hungUp()
    const a = ask({ text: "Stop unneeded processes" })
    const b = ask({ text: "Update the docs" })
    waitOn(a)
    await settle()
    now += 30_000
    waitOn(b)
    await settle()
    const after = callbacks().filter((c) => c.status === "later")
    expect(after).toHaveLength(1)
    expect(after[0].about!.map((r) => r.id)).toEqual([a, b])
  })

  it("after the pause a call-back rings at once; a pause of 0 never waits", async () => {
    await hungUp()
    now += cfg.callback.pauseAfterHangupSeconds * 1000
    const a = ask()
    waitOn(a)
    await settle()
    expect(callbacks().find((c) => c.about![0].id === a)!.status).toBe("ringing")
    cfg = callsSchema.parse({ callback: { pauseAfterHangupSeconds: 0 } })
    calls.answer(callbacks().find((c) => c.about![0].id === a)!.id)
    calls.hangup(callbacks().find((c) => c.about![0].id === a)!.id)
    const b = ask()
    waitOn(b)
    await settle()
    expect(callbacks().find((c) => c.about![0].id === b)!.status).toBe("ringing")
  })
})

// #3079: live-845fdb4d ended at 08:30:28Z on 12-05 and a call-back for a
// done request rang at 08:32:43Z.
describe("only while it needs him, and not right after a talk (#3079)", () => {
  let talkEnded: number | null
  let critical: Set<string>
  beforeEach(() => {
    talkEnded = null
    critical = new Set()
    calls = new CallService({
      store: callStore, config: () => awake(cfg),
      agentName: (id) => ({ coder: "Coder" } as Record<string, string>)[id] ?? null,
      isRunningTurn: () => false, alert: async (n) => { notices.push(n) },
      focus: () => ({ active: false, mode: null, reason: "off" }),
      callbackLive: (ref) => stillNeedsOwner(requests.get(ref.id), ref.state),
      callbackCritical: (ref) => critical.has(ref.id),
      talkEndedAt: () => talkEnded,
      now: () => now, log: (m) => logs.push(m),
    })
    // The outer hook reads `calls` when it fires: it reaches this service.
  })

  it("nothing rings within the pause after the owner ends a live talk; after it, a wait still on him rings", async () => {
    await calls.ringing()
    talkEnded = now - 135_000
    const id = ask()
    waitOn(id)
    await settle()
    const c = callbacks()[0]
    expect(c).toMatchObject({ status: "later", note: "waits: the owner just hung up", ringAgainAt: talkEnded + cfg.callback.pauseAfterHangupSeconds * 1000 })
    expect(rings()).toEqual([])
    now = c.ringAgainAt!
    await calls.sweep()
    expect(callStore.get(c.id)!.status).toBe("ringing")
    expect(rings()).toHaveLength(1)
  })

  it("a wait that ended during the pause does not ring: the call ends unrung", async () => {
    await calls.ringing()
    talkEnded = now - 1_000
    const id = ask()
    waitOn(id)
    await settle()
    const c = callbacks()[0]
    expect(c.status).toBe("later")
    requests.progress(id, now + 1) // he answered in the chat
    now += cfg.callback.pauseAfterHangupSeconds * 1000
    await calls.sweep()
    expect(callStore.get(c.id)).toMatchObject({ status: "ended", note: NOTHING_WAITS_NOTE })
    expect(rings()).toEqual([])
    expect(logs.some((l) => l.includes(`${id} no longer needs the owner`))).toBe(true)
  })

  it("a call-back whose request moved on before it was placed is skipped", async () => {
    const id = ask()
    requests.progress(id, now)
    const r = await calls.callback({ agentId: "coder", ref: { id, state: "waiting_owner" }, headline: "x" })
    expect(r).toEqual({ placed: "skipped", why: "the request no longer needs the owner" })
    expect(callbacks()).toEqual([])
  })

  it("a critical request rings right after a talk", async () => {
    await calls.ringing()
    talkEnded = now - 1_000
    const id = ask()
    critical.add(id)
    waitOn(id)
    await settle()
    expect(callbacks()[0].status).toBe("ringing")
    expect(rings()).toHaveLength(1)
  })

  it("a done request still never rings, pause or not", async () => {
    await calls.ringing()
    const id = ask()
    requests.close(id, "done", "https://example.com/pr/1", now, null, "coder")
    await settle()
    expect(callbacks()).toEqual([])
    expect(rings()).toEqual([])
  })

  it("stillNeedsOwner: the state it called about, or still open after a reopen", () => {
    const r = (state: string) => ({ state }) as RequestRecord
    expect(stillNeedsOwner(r("waiting_owner"), "waiting_owner")).toBe(true)
    expect(stillNeedsOwner(r("in_progress"), "waiting_owner")).toBe(false)
    expect(stillNeedsOwner(r("done"), "needs_attention")).toBe(false)
    expect(stillNeedsOwner(r("in_progress"), "reopened")).toBe(true)
    expect(stillNeedsOwner(r("done"), "reopened")).toBe(false)
    expect(stillNeedsOwner(null, "waiting_owner")).toBe(false)
  })
})

describe("answering a call-back", () => {
  it("the opener asks the question, and the request counts as told", async () => {
    await calls.ringing()
    const id = ask()
    waitOn(id)
    await settle()
    const r = calls.answer(callbacks()[0].id)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.opener).toContain(`"Fix the login page" (${id}) waits on them: Which branch should I deploy?`)
    expect(r.opener).toContain("ask the one question")
    expect(requests.get(id)!.notifiedAt).toBe(now)
  })

  it("the opener of a plain agent call is unchanged", () => {
    expect(openerPrompt({ reason: "x", placedBy: null })).toContain("say why you called")
  })
})

describe("a locked Mac counts as away", () => {
  it('"away": a locked screen rings the phone with the widget, when the phone app was used lately (#2854)', async () => {
    cfg = callsSchema.parse({ phone: { ring: "away" } })
    await calls.asking() // the phone app polled just now
    await handleCalls(calls, () => cfg, "GET", "/calls/ringing", new URLSearchParams("locked=1"), {}, {}, false)
    const id = ask()
    waitOn(id)
    await settle()
    expect(rings()).toHaveLength(1)
    expect(rings()[0].ring?.widget).toBe(true)
  })

  it("locked and no phone app ever seen: the call-back holds until he is back (#2854)", async () => {
    cfg = callsSchema.parse({ phone: { ring: "away" } })
    await calls.ringing({ locked: true })
    const id = ask()
    waitOn(id)
    await settle()
    expect(rings()).toEqual([])
    expect(callbacks()[0]).toMatchObject({ status: "ringing", ringingSince: null, ringOn: "notice" })
    expect(await calls.ringing({ locked: true })).toEqual([])
    expect((await calls.ringing({ locked: false, idleSeconds: 2 })).map((c) => c.id)).toEqual([callbacks()[0].id])
  })

  it('"away": unlocked, only the widget rings', async () => {
    cfg = callsSchema.parse({ phone: { ring: "away" } })
    await calls.ringing({ locked: false })
    const id = ask()
    waitOn(id)
    await settle()
    expect(rings()).toEqual([])
    expect(callbacks()[0].status).toBe("ringing")
  })

  it("no widget polling: the phone rings", async () => {
    await calls.ringing()
    now += WIDGET_FRESH_MS
    const id = ask()
    waitOn(id)
    await settle()
    expect(rings().map((n) => n.ring?.widget)).toEqual([undefined])
  })
})
