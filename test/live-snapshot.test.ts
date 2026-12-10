import { describe, it, expect, beforeEach } from "vitest"
import { applyAttachSessions, dayWithLastGood, resetLiveCaches, stillChecking, withLastGood } from "../src/daemon/board-dashboard"

// #193 — the Live page must not lose a node that is briefly slow, and must
// show which Claude Code session answers for which agent.

const URL = "http://127.0.0.1:18800"
const good = (agents = [{ id: "dev-session" }]) =>
  ({ id: "mac", name: "MacBook", url: URL, reachable: true, agents }) as any
const down = (error = "The operation was aborted.") =>
  ({ id: URL, name: URL, url: URL, reachable: false, error, agents: [] }) as any

beforeEach(() => resetLiveCaches())

describe("live snapshot: last good node", () => {
  it("shows the last good data, marked stale, when a node times out", () => {
    const t0 = 1_800_000_000_000
    withLastGood(URL, good(), t0)
    const shown = withLastGood(URL, down(), t0 + 10_000)
    expect(shown.stale).toBe(true)
    expect(shown.agents.map((a: any) => a.id)).toEqual(["dev-session"])
    expect(shown.error).toBe("The operation was aborted.")
    expect(shown.staleSince).toBe(new Date(t0).toISOString())
  })

  it("stops pretending after five minutes and when nothing was ever seen", () => {
    const t0 = 1_800_000_000_000
    expect(withLastGood(URL, down(), t0).stale).toBeUndefined()
    withLastGood(URL, good(), t0)
    expect(withLastGood(URL, down(), t0 + 6 * 60_000).stale).toBeUndefined()
  })

  it("a fresh good response replaces the stale copy", () => {
    const t0 = 1_800_000_000_000
    withLastGood(URL, good(), t0)
    withLastGood(URL, down(), t0 + 1_000)
    const back = withLastGood(URL, good([{ id: "coder-agent" }]), t0 + 2_000)
    expect(back.stale).toBeUndefined()
    expect(back.agents[0].id).toBe("coder-agent")
  })
})

describe("live snapshot: attached sessions", () => {
  it("marks the bound agent and lists every session, including saved ones waiting to return", () => {
    const node = good([{ id: "dev-session" }, { id: "coder-agent" }, { id: "cx-agent" }])
    applyAttachSessions(node, [
      { sessionId: "67d57923-aaaa", cwd: "/Users/x/Developer/mtgl-system-v2", agentIds: ["dev-session"], mode: "notify", lastSeenAt: 5, registeredAt: 2, pending: 1 },
      { sessionId: "9a0ec9b7-bbbb", cwd: "/Users/x/Developer/devops-workspace", agentIds: [], mode: "notify", lastSeenAt: 4 },
    ], {
      "c0ffee00-cccc": { agentIds: ["coder-agent"], mode: "auto", cwd: "/Users/x/Developer/coder-workspace", savedAt: 3 },
    })

    expect(node.agents[0].attached).toEqual({ session: "67d57923", project: "mtgl-system-v2", mode: "notify", lastSeenAt: 5, waiting: undefined })
    expect(node.agents[1].attached).toMatchObject({ project: "coder-workspace", waiting: true })
    expect(node.agents[2].attached).toBeUndefined()
    expect(node.attachSessions).toHaveLength(3)
    expect(node.attachSessions[1]).toMatchObject({ project: "devops-workspace", agentIds: [] })
    // #1439: Wall Live shows when each session started.
    expect(node.attachSessions[0].startedAt).toBe(2)
    expect(node.attachSessions[1].startedAt).toBeUndefined()
    // Only the project folder leaves the machine, never the full path.
    expect(JSON.stringify(node.attachSessions)).not.toContain("/Users/")
  })
})

// #2101-state: /mesh's day snapshot of a slow node used to read as
// "0 Tasks running" and the node as unreachable while the Hub listed its runs.
describe("dayWithLastGood (#2101-state)", () => {
  const U = "http://slow"
  const t0 = Date.parse("2026-11-27T08:00:00Z")
  const ok = (): any => ({ id: "mac", name: "MacBook-Local", url: U, reachable: true, agents: [{ id: "coder", runningTasks: [{ id: "c1" }] }], crons: [{ id: "daily" }] })
  const late = (): any => ({ id: U, name: "MacBook-Local", url: U, reachable: false, error: "timed out", checking: true, agents: [], crons: [] })
  beforeEach(() => resetLiveCaches())

  it("keeps the agents and runs of the last good answer, marked checking", () => {
    dayWithLastGood(U, ok(), t0)
    const shown = dayWithLastGood(U, late(), t0 + 10_000)
    expect(shown).toMatchObject({ id: "mac", reachable: true, checking: true, stale: true, error: "timed out" })
    expect(shown.agents[0].runningTasks).toHaveLength(1)
    expect(shown.crons).toEqual([]) // the day's schedules are not reused
  })

  it("uses the live view's last good answer too, and only within 5 minutes", () => {
    withLastGood(U, ok(), t0)
    expect(dayWithLastGood(U, late(), t0 + 1_000).stale).toBe(true)
    expect(dayWithLastGood(U, late(), t0 + 6 * 60_000).stale).toBeUndefined()
  })

  it("does not count a refused machine: no last good runs when it is unreachable (#2469)", () => {
    withLastGood(U, ok(), t0)
    dayWithLastGood(U, ok(), t0)
    const refused: any = { id: U, name: U, url: U, reachable: false, error: "unreachable", agents: [] }
    const shown = dayWithLastGood(U, refused, t0 + 10_000)
    expect(shown).toMatchObject({ reachable: false, error: "unreachable", agents: [] })
    expect(shown.checking).toBeUndefined()
    expect(shown.stale).toBeUndefined()
  })
})

// #3201: during a daemon stall the Hub showed a 5-minute-old run list as
// "working now": one agent at work while others ran.
describe("stale runs stop counting after 30 s (#3201)", () => {
  const U = "http://stalled"
  const t0 = Date.parse("2026-12-09T16:59:00Z")
  const ok = (): any => ({ id: "mac", name: "MacBook-Local", url: U, reachable: true, agents: [{ id: "coder-agent", active: 1, runningTasks: [{ id: "c1" }] }, { id: "pm-agent", active: 0, runningTasks: [] }] })
  const late = (): any => ({ id: U, name: "MacBook-Local", url: U, reachable: false, error: "timed out", checking: true, agents: [] })
  const target = { name: "MacBook-Local", url: U } as any
  beforeEach(() => resetLiveCaches())

  it("a quick snapshot keeps runs within 30 s, then lists the agents with no runs", () => {
    withLastGood(U, ok(), t0)
    expect(stillChecking(target, t0 + 20_000).agents[0].runningTasks).toHaveLength(1)
    const old = stillChecking(target, t0 + 60_000)
    expect(old).toMatchObject({ checking: true, stale: true })
    expect(old.agents.map((a: any) => a.id)).toEqual(["coder-agent", "pm-agent"])
    expect(old.agents.every((a: any) => a.runningTasks.length === 0 && a.active === 0)).toBe(true)
  })

  it("the full and day views drop old runs the same way", () => {
    withLastGood(U, ok(), t0)
    expect(withLastGood(U, late(), t0 + 10_000).agents[0].runningTasks).toHaveLength(1)
    expect(withLastGood(U, late(), t0 + 10_000).agents[0].active).toBe(1)
    expect(withLastGood(U, late(), t0 + 60_000).agents[0]).toMatchObject({ active: 0, runningTasks: [] })
    expect(dayWithLastGood(U, late(), t0 + 60_000).agents[0]).toMatchObject({ active: 0, runningTasks: [] })
  })

  it("never changes the stored answer", () => {
    withLastGood(U, ok(), t0)
    stillChecking(target, t0 + 60_000)
    expect(stillChecking(target, t0 + 1_000).agents[0]).toMatchObject({ active: 1, runningTasks: [{ id: "c1" }] })
  })
})
