// #3122 AC1: a hand-off to a busy agent waits in the hand-off queue and
// runs once the agent has a free slot. It is never ended as an error only
// because the agent was busy; past its due time, its sender is woken.
import { describe, it, expect, onTestFinished, vi, afterEach } from "vitest"
import Database from "better-sqlite3"
import { BUSY_NOTE, DelegationManager, type CalleeRun, type CallerTurn, type DelegationDeps, type InjectedTurn } from "../src/a2a/delegation"
import { HandoffStore } from "../src/a2a/handoff-store"

const HUMAN_TURN: CallerTurn = {
  agentId: "front",
  taskId: "run-1",
  context: { channel: "telegram", chatId: "chat-1", sender: "Sam" },
}

const NOW = Date.parse("2026-12-07T13:00:00.000Z")
const MIN = 60_000
const BUSY: CalleeRun = { content: "", error: 'Agent "worker" busy — slot wait timed out after 25m', errorKind: "agent_busy" }

function database() {
  const db = new Database(":memory:")
  onTestFinished(() => db.close())
  return db
}

function proc(db: Database.Database, over: Partial<DelegationDeps> = {}, answers: CalleeRun[] = []) {
  const injected: InjectedTurn[] = []
  const notices: Array<{ caller: string; text: string }> = []
  const runs: Array<{ callee: string; message: string; context: Record<string, unknown> }> = []
  const free = { now: false }
  const mgr = new DelegationManager({
    timeoutMs: 30 * MIN,
    pollMs: 1,
    store: new HandoffStore(db),
    resendAfterRestart: true,
    holdWhenBusy: true,
    busyDueMs: 60 * MIN,
    busyHoldMaxMs: 24 * 60 * MIN,
    busyRecheckMs: MIN,
    calleeFree: () => free.now,
    now: () => Date.now(),
    holdNotice: (rec, text) => notices.push({ caller: rec.caller, text }),
    runLocal: (callee, message, context, opts) => {
      runs.push({ callee, message, context })
      opts.onStart(`run-${runs.length}`)
      const next = answers.shift()
      return next ? Promise.resolve(next) : new Promise<CalleeRun>(() => {})
    },
    runPeer: () => new Promise<string>(() => {}),
    injectTurn: async (turn) => { injected.push(turn); return { content: "ok" } },
    isChatBusy: () => false,
    canDeliver: (channel) => channel === "telegram",
    deliver: async () => {},
    log: () => {},
    ...over,
  })
  onTestFinished(() => mgr.stop())
  return { mgr, injected, runs, notices, free }
}

describe("a hand-off to a busy agent (#3122 AC1)", () => {
  afterEach(() => { vi.useRealTimers() })

  it("waits in the queue past the time limit, then runs once the agent is free", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"], now: NOW })
    const db = database()
    const p = proc(db, {}, [BUSY, { content: "Reviewed it." }])
    const { taskId } = p.mgr.start({ caller: HUMAN_TURN, callee: "worker", message: "Review !100" })
    await vi.advanceTimersByTimeAsync(10)
    // The registry is told not to keep it as a notice too.
    expect(p.runs[0].context.handoffQueue).toBe(true)
    // Busy: open, not an error, and nobody called back.
    expect(new HandoffStore(db).statusOf(taskId)).toBeNull()
    expect(p.injected).toHaveLength(0)
    expect(p.mgr.heldForBusy()).toBe(1)
    // Still busy past the 30 min time limit: still queued, not timed out.
    await vi.advanceTimersByTimeAsync(40 * MIN)
    expect(p.runs).toHaveLength(1)
    expect(new HandoffStore(db).statusOf(taskId)).toBeNull()
    // Free: the next check sends it with its full message.
    p.free.now = true
    await vi.advanceTimersByTimeAsync(MIN + 10)
    expect(p.runs).toHaveLength(2)
    expect(p.runs[1].message).toBe(BUSY_NOTE + "Review !100")
    expect(new HandoffStore(db).statusOf(taskId)).toBe("done")
    expect(p.injected).toHaveLength(1)
    expect(p.injected[0].message).toContain("Reviewed it.")
    // Started before its due time: the sender was never woken.
    expect(p.notices).toHaveLength(0)
  })

  it("keeps the alert mark when it is held and sent again (#3901)", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"], now: NOW })
    const marks: unknown[] = []
    const asked: unknown[] = []
    const p = proc(database(), {
      calleeFree: (_callee, alert) => { asked.push(alert); return true },
      runLocal: async (_callee, _message, _context, opts) => {
        marks.push(opts.alert)
        opts.onStart("run-1")
        return marks.length === 1 ? BUSY : { content: "Cleaned it." }
      },
    })
    p.mgr.start({ caller: HUMAN_TURN, callee: "worker", message: "disk 9 GB", alert: "disk" })
    await vi.advanceTimersByTimeAsync(MIN + 10)
    expect(marks).toEqual(["disk", "disk"])
    expect(asked).toEqual([true])
  })

  it("wakes its sender once when it has not started by its due time, and keeps waiting", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"], now: NOW })
    const db = database()
    const p = proc(db, {}, [BUSY, { content: "Done." }])
    const { taskId } = p.mgr.start({ caller: HUMAN_TURN, callee: "worker", message: "Deploy !100" })
    await vi.advanceTimersByTimeAsync(59 * MIN)
    expect(p.notices).toHaveLength(0)
    await vi.advanceTimersByTimeAsync(3 * MIN)
    expect(p.notices).toHaveLength(1)
    expect(p.notices[0].caller).toBe("front")
    expect(p.notices[0].text).toContain(`${taskId} to worker has not started by its due time (2026-12-07 14:00 UTC)`)
    await vi.advanceTimersByTimeAsync(60 * MIN)
    expect(p.notices).toHaveLength(1)
    expect(new HandoffStore(db).statusOf(taskId)).toBeNull()
    p.free.now = true
    await vi.advanceTimersByTimeAsync(MIN + 10)
    expect(new HandoffStore(db).statusOf(taskId)).toBe("done")
  })

  it("is queued again when the agent is taken again before it starts", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"], now: NOW })
    const db = database()
    const p = proc(db, {}, [BUSY, BUSY, { content: "Done." }])
    p.free.now = true
    const { taskId } = p.mgr.start({ caller: HUMAN_TURN, callee: "worker", message: "Job" })
    await vi.advanceTimersByTimeAsync(MIN + 10)
    expect(p.runs).toHaveLength(2)
    expect(new HandoffStore(db).statusOf(taskId)).toBeNull()
    await vi.advanceTimersByTimeAsync(MIN + 10)
    expect(p.runs).toHaveLength(3)
    expect(new HandoffStore(db).statusOf(taskId)).toBe("done")
    expect(p.mgr.heldForBusy()).toBe(1)
  })

  it("ends as an error only after the longest wait", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"], now: NOW })
    const db = database()
    const p = proc(db, { busyHoldMaxMs: 3 * 60 * MIN }, [BUSY])
    const { taskId } = p.mgr.start({ caller: HUMAN_TURN, callee: "worker", message: "Job" })
    await vi.advanceTimersByTimeAsync(3 * 60 * MIN - 2 * MIN)
    expect(new HandoffStore(db).statusOf(taskId)).toBeNull()
    await vi.advanceTimersByTimeAsync(3 * MIN)
    expect(new HandoffStore(db).statusOf(taskId)).toBe("error")
    expect(p.injected[0].message).toContain("stayed busy for 180 min")
  })

  it("off: a busy refusal ends as an error, as before, and the registry keeps its notice", async () => {
    const db = database()
    const p = proc(db, { holdWhenBusy: false }, [BUSY])
    const { taskId } = p.mgr.start({ caller: HUMAN_TURN, callee: "worker", message: "Job" })
    await new Promise((r) => setTimeout(r, 20))
    expect(p.runs[0].context.handoffQueue).toBeUndefined()
    expect(new HandoffStore(db).statusOf(taskId)).toBe("error")
  })

  it("another error is not queued", async () => {
    const db = database()
    const p = proc(db, {}, [{ content: "", error: "API Error: Can't reach the API server" }])
    const { taskId } = p.mgr.start({ caller: HUMAN_TURN, callee: "worker", message: "Job" })
    await new Promise((r) => setTimeout(r, 20))
    expect(new HandoffStore(db).statusOf(taskId)).toBe("error")
    expect(p.mgr.heldForBusy()).toBe(0)
  })
})
