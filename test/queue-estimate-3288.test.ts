// #3288: what the one queue tells the reader about a waiting run: about when
// it starts, what it waits for, and one status line per agent.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { describe, expect, it, vi } from "vitest"
import { RunTimes, estimateStarts, readPastRuns, type EstimateRunning, type EstimateWaiting } from "../src/admission/estimate"
import { formatQueue, startWords } from "../src/admission/format"
import { agentStatuses } from "../src/admission/status"
import type { AdmissionSnapshot } from "../src/admission/queue"
import { runClassOfRecord } from "../src/agents/plan-priority"
import { queueReading } from "../src/incidents/sensors"

const MIN = 60_000
const NOW = Date.parse("2026-12-10T12:00:00.000Z")

function times(ms: number[], agentId = "a", runClass: "chat" | "background" = "chat") {
  const t = new RunTimes()
  ms.forEach((m, i) => t.record(agentId, { id: `${agentId}-${runClass}-${i}`, runClass: runClass as any, ms: m }))
  return t
}
const running = (o: Partial<EstimateRunning> = {}): EstimateRunning => ({ agentId: "a", channel: "telegram", chatId: "1", runId: "r1", runClass: "chat" as any, startedAt: NOW - 2 * MIN, ...o })
const slot = { kind: "slot", text: "agent busy", behind: "r1" }
const waiting = (id: string, o: Partial<EstimateWaiting> = {}): EstimateWaiting => ({ id, agentId: "a", runClass: "chat" as any, waits: [slot], blockedBy: ["agent busy"], ...o })

describe("how long a run takes", () => {
  it("is the median of the past runs, and unknown under five", () => {
    expect(times([1, 2, 3, 4]).left("a", "chat" as any)).toBeNull()
    expect(times([1, 9, 3, 4, 5]).left("a", "chat" as any)).toBe(4)
  })
  it("keeps the classes and the agents apart", () => {
    const t = times([1, 2, 3, 4, 5])
    expect(t.left("a", "background" as any)).toBeNull()
    expect(t.left("b", "chat" as any)).toBeNull()
    expect(t.left("a", undefined)).toBeNull()
  })
  it("counts a record saved twice once", () => {
    const t = times([1, 2, 3, 4])
    t.record("a", { id: "a-chat-0", runClass: "chat" as any, ms: 1 })
    expect(t.left("a", "chat" as any)).toBeNull()
  })
  it("a run past its usual time is compared with the longer ones only", () => {
    const t = times([1, 2, 3, 10, 20].map((m) => m * MIN))
    expect(t.left("a", "chat" as any, 5 * MIN)).toBe(10 * MIN)
    expect(t.left("a", "chat" as any, 30 * MIN)).toBeNull()
  })
  it("reads the runs from before this start once, and says so when it cannot", async () => {
    const log = vi.fn()
    const t = new RunTimes(log)
    t.history = vi.fn(async () => [1, 2, 3, 4, 5].map((ms) => ({ id: `h${ms}`, runClass: "chat" as any, ms })))
    await t.want("a"); await t.want("a")
    expect(t.history).toHaveBeenCalledTimes(1)
    expect(t.left("a", "chat" as any)).toBe(3)
    t.history = async () => { throw new Error("disk gone") }
    await t.want("b")
    expect(log).toHaveBeenCalledWith(expect.stringContaining("disk gone"))
  })
})

describe("the saved runs", () => {
  it("come newest first, up to the limit, past an unreadable one", async () => {
    const dir = mkdtempSync(join(tmpdir(), "agentx-runs-"))
    try {
      for (const [day, id] of [["2026-12-09", "1"], ["2026-12-10", "2"], ["2026-12-10", "3"]]) {
        mkdirSync(join(dir, day), { recursive: true })
        writeFileSync(join(dir, day, `${id}.json`), JSON.stringify({ id, channel: "cron", durationMs: 5 }))
      }
      writeFileSync(join(dir, "2026-12-10", "9.json"), "{")
      const all = await readPastRuns(dir, runClassOfRecord)
      expect(all.map((r) => r.id)).toEqual(["3", "2", "1"])
      expect(all[0].runClass).toBe(runClassOfRecord({ channel: "cron" }))
      expect((await readPastRuns(dir, runClassOfRecord, 2)).map((r) => r.id)).toEqual(["3", "2"])
      expect(await readPastRuns(join(dir, "none"), runClassOfRecord)).toEqual([])
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})

describe("when a waiting run starts", () => {
  const t = times([10, 10, 10, 10, 10].map((m) => m * MIN))
  it("after the running one, then one after the other", () => {
    const at = estimateStarts([waiting("w1"), waiting("w2")], [running()], t, NOW)
    expect(at.get("w1")).toBe(NOW + 8 * MIN)
    expect(at.get("w2")).toBe(NOW + 18 * MIN)
  })
  it("moves up when a run ends early", () => {
    const at = estimateStarts([waiting("w2")], [running({ runId: "w1", startedAt: NOW })], t, NOW)
    expect(at.get("w2")).toBe(NOW + 10 * MIN)
  })
  it("is unknown while the machine holds it, or with too few runs to go by", () => {
    expect(estimateStarts([waiting("w", { waits: [], blockedBy: ["memory: 1 MB"] })], [running()], t, NOW).size).toBe(0)
    expect(estimateStarts([waiting("w", { blockedBy: ["agent busy", "memory: 1 MB"] })], [running()], t, NOW).size).toBe(0)
    expect(estimateStarts([waiting("w")], [running()], times([1, 2, 3, 4]), NOW).size).toBe(0)
  })
  it("waits for the run that holds its home, of another agent too", () => {
    const home = { kind: "home", text: "home x busy", behind: "r1" }
    const at = estimateStarts([waiting("w", { agentId: "b", waits: [home], blockedBy: [home.text] })], [running()], t, NOW)
    expect(at.get("w")).toBe(NOW + 8 * MIN)
  })
})

describe("one line per agent", () => {
  const run = (agentId: string, label: string) => ({ agentId, label, channel: "a2a" })
  it("working, waiting or idle", () => {
    const lines = agentStatuses(["a", "b", "c"], [run("a", "the invoice")], [
      { ...run("a", "x"), position: 1, blockedBy: ["agent busy"], waits: [slot] },
      { ...run("b", "y"), position: 2, blockedBy: ["home shop#12 busy"], waits: [{ kind: "home", text: "home shop#12 busy" }] },
    ], [{ agentId: "a", pending: 2 }])
    expect(lines.map((l) => [l.agentId, l.state, l.line])).toEqual([
      ["a", "working", "working on the invoice (+3 waiting)"],
      ["b", "waiting", "waiting for home shop#12, position 2"],
      ["c", "idle", "idle"],
    ])
  })
})

describe("the queue.held sensor", () => {
  const w = (o: object) => ({ agentId: "a", label: "x", waitingSeconds: 3600, blockedBy: ["agent busy"], ...o })
  it("leaves out a run that waits for its own busy agent", () => {
    expect(queueReading([w({ waits: [slot] })])).toEqual({ waiting: 0, oldestSeconds: 0 })
  })
  it("counts the time the machine held it, not the wait before", () => {
    const got = queueReading([w({ waits: [slot] }), w({ waits: [], heldSeconds: 30, blockedBy: ["memory: low"] })])
    expect(got).toEqual({ waiting: 1, oldestSeconds: 30, label: "a: x", blockedBy: ["memory: low"] })
  })
  it("falls back on the whole wait when only a class cap holds it", () => {
    expect(queueReading([w({ waits: [], blockedBy: ["browser 1/1"] })]).oldestSeconds).toBe(3600)
  })
})

describe("agentx queue", () => {
  it("prints the guess, the deadline, the held messages and the agents", () => {
    const row = { position: 1, id: "w", agentId: "a", channel: "a2a", chatId: null, priority: "normal", class: null, label: "x", queuedAt: new Date(NOW).toISOString(), waitingSeconds: 5, blockedBy: ["agent busy"], estimate: new Date(NOW + 5 * MIN).toISOString(), dropAt: new Date(NOW + 20 * MIN).toISOString() }
    const text = formatQueue({
      enabled: true, mode: "enforce", checkedAt: null, resources: null, limits: null, gate: { open: true, reasons: [] },
      caps: { maxSessions: 1, ownerExtraSessions: 0, delegationHeadroom: 0, classes: {} }, warmUp: { active: false, until: "", startsPerInterval: 0, intervalSeconds: 0 },
      running: [], waiting: [row], next: row,
      messages: [{ agentId: "a", channel: "telegram", chatId: "7", pending: 2, queuedAt: row.queuedAt, waitingSeconds: 9, blockedBy: [], dropAt: null }],
      agents: [{ agentId: "a", state: "waiting", waiting: 3, line: "waiting for its running work, position 1" }],
    } as unknown as AdmissionSnapshot, NOW)
    expect(text).toMatch(/starts ~\d\d:\d\d; dropped if not started by \d\d:\d\d/)
    expect(text).toMatch(/running turn \(2\)\n {2}a {2}2 in telegram:7 {2}waiting 9s/)
    expect(text).toContain("a: waiting for its running work, position 1")
  })
  it("says when there is no guess, and nothing for an older daemon", () => {
    expect(startWords({ estimate: null }, NOW)).toBe("no estimate yet")
    expect(startWords({}, NOW)).toBe("")
  })
})
