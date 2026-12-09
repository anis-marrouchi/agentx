import { describe, it, expect, beforeEach, afterEach } from "vitest"
import Database from "better-sqlite3"
import { KEEP_MS, SAMPLE_MS, STALE_MS, planRunway, readPlanSamples, recordPlanSamples, type PlanSample } from "../src/agents/plan-runway"

const NOW = Date.parse("2026-12-09T20:00:00Z")
const MIN = 60_000
const HOUR = 60 * MIN
const key = { node: "mac", cli: "claude-code", account: "default", window: "five_hour" }
const reset = NOW + 2 * HOUR
const s = (minsAgo: number, used: number, resetsAt: number | null = reset): PlanSample => ({ ...key, readAt: NOW - minsAgo * MIN, utilization: used, resetsAt })

describe("plan readings store", () => {
  let db: Database.Database
  beforeEach(() => { db = new Database(":memory:") })
  afterEach(() => db.close())

  it("keeps changed readings and skips an unchanged one inside the sample time", () => {
    expect(recordPlanSamples(db, [s(30, 0.4)], NOW)).toBe(1)
    expect(recordPlanSamples(db, [s(28, 0.4)], NOW)).toBe(0) // unchanged, 2 min later
    expect(recordPlanSamples(db, [s(27, 0.41)], NOW)).toBe(1) // changed
    expect(recordPlanSamples(db, [s(27 - SAMPLE_MS / MIN, 0.41)], NOW)).toBe(1) // unchanged, but a sample time later
    expect(recordPlanSamples(db, [s(40, 0.1)], NOW)).toBe(0) // older than the last one
    expect(readPlanSamples(db, key, 0).map((r) => r.utilization)).toEqual([0.4, 0.41, 0.41])
  })

  it("keeps unknown token and session counts as null", () => {
    recordPlanSamples(db, [s(10, 0.2), { ...s(5, 0.3), window: "seven_day", tokens: 1200, sessions: 3 }], NOW)
    expect(readPlanSamples(db, key, 0)[0]).toMatchObject({ tokens: null, sessions: null })
    expect(readPlanSamples(db, { ...key, window: "seven_day" }, 0)[0]).toMatchObject({ tokens: 1200, sessions: 3 })
  })

  it("drops rows older than the keep time", () => {
    recordPlanSamples(db, [{ ...s(0, 0.1), readAt: NOW - KEEP_MS - MIN }], NOW - KEEP_MS)
    recordPlanSamples(db, [s(0, 0.2)], NOW)
    expect(readPlanSamples(db, key, 0).map((r) => r.utilization)).toEqual([0.2])
  })

  it("never throws when the store fails", () => {
    db.close()
    const logs: string[] = []
    expect(recordPlanSamples(db, [s(0, 0.2)], NOW, (m) => logs.push(m))).toBe(0)
    expect(logs[0]).toContain("[plan-runway]")
    db = new Database(":memory:")
  })
})

describe("planRunway", () => {
  it("burns 30 points an hour and runs out before the reset", () => {
    const r = planRunway([s(60, 0.4), s(30, 0.55), s(0, 0.7)], NOW)
    expect(r.status).toBe("ok")
    expect(r.burnPerHour).toBeCloseTo(30)
    expect(r.hoursToLimit).toBeCloseTo(1) // 30 points left at 30/h
    expect(r.hoursToReset).toBeCloseTo(2)
    expect(r.runsOutBeforeReset).toBe(true)
  })

  it("lasts to the reset at a slow burn", () => {
    const r = planRunway([s(60, 0.4), s(0, 0.45)], NOW)
    expect(r.burnPerHour).toBeCloseTo(5)
    expect(r.hoursToLimit).toBeCloseTo(11)
    expect(r.runsOutBeforeReset).toBe(false)
  })

  it("counts runway from now, not from the latest reading", () => {
    const r = planRunway([s(70, 0.4), s(10, 0.7)], NOW)
    expect(r.hoursToLimit).toBeCloseTo(1 - 10 / 60)
  })

  it("gives no limit time when nothing is burning", () => {
    const r = planRunway([s(60, 0.5), s(0, 0.5)], NOW)
    expect(r).toMatchObject({ status: "ok", burnPerHour: 0, hoursToLimit: null, runsOutBeforeReset: false })
  })

  it("is none with no readings", () => {
    expect(planRunway([], NOW).status).toBe("none")
  })

  it("is stale when the latest reading is too old", () => {
    const r = planRunway([s(120, 0.3), s(STALE_MS / MIN + 1, 0.6)], NOW)
    expect(r).toMatchObject({ status: "stale", burnPerHour: null, runsOutBeforeReset: false })
  })

  it("is reset once the window's reset time has passed since the reading", () => {
    const r = planRunway([s(60, 0.8, NOW - MIN), s(10, 0.95, NOW - MIN)], NOW)
    expect(r).toMatchObject({ status: "reset", usedPercent: 0, hoursToReset: 0, runsOutBeforeReset: false })
  })

  it("is insufficient with one reading or readings too close together", () => {
    expect(planRunway([s(0, 0.5)], NOW).status).toBe("insufficient")
    expect(planRunway([s(10, 0.4), s(0, 0.5)], NOW).status).toBe("insufficient")
  })

  it("says so when the provider gives no reset time", () => {
    expect(planRunway([s(60, 0.4, null), s(0, 0.5, null)], NOW).status).toBe("no-reset-time")
  })

  it("only measures readings in the current reset window", () => {
    const prev = NOW - 3 * HOUR
    // The last window burned fast; the new one has only two minutes of readings.
    const r = planRunway([s(240, 0.1, prev), s(200, 0.9, prev), s(2, 0.01), s(0, 0.02)], NOW)
    expect(r.status).toBe("insufficient")
  })

  it("tolerates a reset time that moves by a few seconds", () => {
    const r = planRunway([s(60, 0.4, reset - 30_000), s(0, 0.7, reset + 20_000)], NOW)
    expect(r.status).toBe("ok")
    expect(r.burnPerHour).toBeCloseTo(30)
  })

  it("starts again after a drop inside the same window (a provider reset)", () => {
    const r = planRunway([s(120, 0.2), s(90, 0.9), s(60, 0.05), s(0, 0.2)], NOW)
    expect(r.status).toBe("ok")
    expect(r.burnPerHour).toBeCloseTo(15)
  })

  it("measures burn over recent history only", () => {
    // Slow for hours, then fast in the last hour: the lookback is 3 h.
    const r = planRunway([s(300, 0.0), s(200, 0.1), s(60, 0.2), s(0, 0.5)], NOW)
    expect(r.burnPerHour).toBeCloseTo(30)
  })
})
