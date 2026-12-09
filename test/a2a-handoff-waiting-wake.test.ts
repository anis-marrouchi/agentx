// #3122 AC2: a hand-off that ended waiting and is past its due time (or
// 60 min after it ended, when it named none) wakes its owner; after a
// second miss it goes to its sender.
import { describe, it, expect, onTestFinished } from "vitest"
import Database from "better-sqlite3"
import { DelegationManager, type DelegationDeps, type DelegationRecord } from "../src/a2a/delegation"
import { HandoffStore } from "../src/a2a/handoff-store"

const MIN = 60_000
const T0 = Date.parse("2026-12-07T11:09:00.000Z")

function setup(over: Partial<DelegationDeps> = {}) {
  const db = new Database(":memory:")
  onTestFinished(() => db.close())
  const store = new HandoffStore(db)
  const clock = { now: T0 }
  const wakes: Array<{ agentId: string; from: string; text: string }> = []
  const mgr = new DelegationManager({
    timeoutMs: 30 * MIN,
    store,
    now: () => clock.now,
    waitingWakeMs: 60 * MIN,
    wakeAgent: (agentId, from, text) => { wakes.push({ agentId, from, text }); return true },
    runLocal: () => new Promise(() => {}),
    runPeer: () => new Promise<string>(() => {}),
    injectTurn: async () => ({ content: "ok" }),
    isChatBusy: () => false,
    canDeliver: () => false,
    deliver: async () => {},
    log: () => {},
    ...over,
  })
  onTestFinished(() => mgr.stop())
  let n = 0
  /** A hand-off that ended waiting at `endedAt`. */
  const waiting = (o: { home?: string; dueAt?: number; endedAt?: number; kind?: "continue"; callee?: string } = {}) => {
    const id = `dlg-${++n}`
    const rec: DelegationRecord = {
      id, caller: "pm", callee: o.callee ?? "devops", request: "Merge !100", origin: { channel: "a2a", chatId: "x" },
      startedAt: (o.endedAt ?? T0) - MIN, ...(o.home ? { home: o.home } : {}),
    } as DelegationRecord
    store.insert(rec, rec.startedAt)
    store.end(id, "waiting", o.endedAt ?? T0, undefined, {
      status: "waiting", text: "waiting",
      waiting: { on: "the pipeline", ...(o.dueAt ? { dueAt: o.dueAt } : {}) },
      ...(o.kind ? { state: { state: "continue", left: "x" } as any } : {}),
    })
    return id
  }
  return { store, clock, wakes, mgr, waiting }
}

describe("a hand-off waiting past its due time (#3122 AC2)", () => {
  it("with no due time: wakes its owner 60 min after it ended, then its sender after a second miss, then nobody", () => {
    const s = setup()
    const id = s.waiting({ home: "noqta/mirage!100" })
    s.clock.now = T0 + 59 * MIN
    expect(s.mgr.sweepWaiting()).toBe(0)
    s.clock.now = T0 + 60 * MIN
    expect(s.mgr.sweepWaiting()).toBe(1)
    expect(s.wakes[0].agentId).toBe("devops")
    expect(s.wakes[0].text).toContain(`${id} from pm on noqta/mirage!100 ended waiting on "the pipeline"`)
    // The same pass again wakes nobody twice.
    expect(s.mgr.sweepWaiting()).toBe(0)
    s.clock.now = T0 + 119 * MIN
    expect(s.mgr.sweepWaiting()).toBe(0)
    s.clock.now = T0 + 120 * MIN
    expect(s.mgr.sweepWaiting()).toBe(1)
    expect(s.wakes[1].agentId).toBe("pm")
    expect(s.wakes[1].text).toContain(`${id} to devops on noqta/mirage!100 is still waiting`)
    s.clock.now = T0 + 600 * MIN
    expect(s.mgr.sweepWaiting()).toBe(0)
    expect(s.wakes).toHaveLength(2)
  })

  it("with a due time: wakes its owner only once the due time passed", () => {
    const s = setup()
    s.waiting({ dueAt: T0 + 3 * 60 * MIN })
    s.clock.now = T0 + 2 * 60 * MIN
    expect(s.mgr.sweepWaiting()).toBe(0)
    s.clock.now = T0 + 3 * 60 * MIN
    expect(s.mgr.sweepWaiting()).toBe(1)
    expect(s.wakes[0].text).toContain("due 2026-12-07 14:09 UTC")
  })

  it("leaves alone one the work moved on from: a later hand-off on the same home", () => {
    const s = setup()
    s.waiting({ home: "noqta/mirage!100" })
    s.store.insert({ id: "dlg-later", caller: "pm", callee: "devops", request: "Deploy", origin: { channel: "a2a", chatId: "y" }, startedAt: T0 + 10 * MIN, home: "noqta/mirage!100" } as DelegationRecord, T0 + 10 * MIN)
    s.clock.now = T0 + 90 * MIN
    expect(s.mgr.sweepWaiting()).toBe(0)
  })

  it("leaves a continue row to the job wake", () => {
    const s = setup()
    s.waiting({ kind: "continue" })
    s.clock.now = T0 + 90 * MIN
    expect(s.mgr.sweepWaiting()).toBe(0)
  })

  it("a second process does not wake the same miss again", () => {
    const s = setup()
    s.waiting()
    s.clock.now = T0 + 61 * MIN
    const rows = s.store.waitingRows(0)
    expect(s.store.markWoken(rows[0].id, 1, s.clock.now)).toBe(true)
    expect(s.store.markWoken(rows[0].id, 1, s.clock.now)).toBe(false)
    expect(s.mgr.sweepWaiting()).toBe(0)
  })

  it("no flood at start (#3125): 500 old rows wake nobody; a new past-due row still wakes its owner", () => {
    const s = setup()
    // Rows that ended up to 6 days before this process began.
    s.clock.now = T0 - 6 * 24 * 60 * MIN
    for (let i = 0; i < 500; i++) s.waiting({ endedAt: T0 - 6 * 24 * 60 * MIN + i * 10 * MIN, home: `noqta/old!${i}` })
    // The process began at T0 (setup).
    s.clock.now = T0
    expect(s.mgr.sweepWaiting()).toBe(0)
    // Still nobody an hour later, owner or sender.
    s.clock.now = T0 + 120 * MIN
    expect(s.mgr.sweepWaiting()).toBe(0)
    expect(s.wakes).toHaveLength(0)
    // A row that ended after the start wakes its owner as before.
    s.waiting({ endedAt: T0 + 120 * MIN, home: "noqta/new!1" })
    s.clock.now = T0 + 180 * MIN
    expect(s.mgr.sweepWaiting()).toBe(1)
    expect(s.wakes).toHaveLength(1)
    expect(s.wakes[0].text).toContain("noqta/new!1")
  })

  it("a row due within one wake period before the start still wakes (a short restart)", () => {
    const s = setup()
    s.clock.now = T0 - 100 * MIN
    s.waiting({ endedAt: T0 - 100 * MIN })
    // Due at T0 - 40 min; the process began at T0 (setup).
    s.clock.now = T0
    expect(s.mgr.sweepWaiting()).toBe(1)
  })

  it("one check wakes one agent for at most 5 rows, the rest in one summary notice", () => {
    const s = setup()
    const ids = Array.from({ length: 12 }, (_, i) => s.waiting({ home: `noqta/m!${i}` }))
    s.waiting({ callee: "coo", home: "noqta/c!1" })
    s.clock.now = T0 + 60 * MIN
    expect(s.mgr.sweepWaiting()).toBe(13)
    const devops = s.wakes.filter((w) => w.agentId === "devops")
    expect(devops).toHaveLength(6)
    expect(devops[5].text).toContain(`7 more of your hand-offs are waiting past due`)
    for (const id of ids.slice(5)) expect(devops[5].text).toContain(id)
    expect(s.wakes.filter((w) => w.agentId === "coo")).toHaveLength(1)
    // All 13 count as woken: the next check wakes nobody again.
    expect(s.mgr.sweepWaiting()).toBe(0)
  })

  it("off at 0", () => {
    const s = setup({ waitingWakeMs: 0 })
    s.waiting()
    s.clock.now = T0 + 600 * MIN
    expect(s.mgr.sweepWaiting()).toBe(0)
  })
})
