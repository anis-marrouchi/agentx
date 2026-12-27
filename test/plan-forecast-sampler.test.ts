import { describe, it, expect, beforeEach, afterEach } from "vitest"
import Database from "better-sqlite3"
import { clearPlanForecast, lastPlanForecast, planForecastTick, runwayOf, type Reading } from "../src/agents/plan-forecast-sampler"
import type { CliAccounts } from "../src/agents/cli-accounts"

const NOW = Date.parse("2026-12-09T20:00:00Z")
const MIN = 60_000
const HOUR = 60 * MIN
const reset = NOW + 2 * HOUR
const state = { claude: { active: "default", profiles: [{ name: "second" }] } } as unknown as CliAccounts

const reading = (cli: string, account: string, used: number, at: number, window = "five_hour"): Reading =>
  ({ cli, account, windows: [{ window, utilization: used, resetsAt: reset }], readAt: at })

describe("planForecastTick", () => {
  let db: Database.Database
  const told: { to: string; text: string }[] = []
  beforeEach(() => { db = new Database(":memory:"); told.length = 0; clearPlanForecast() })
  afterEach(() => db.close())

  const tick = (now: number, readings: Reading[], held: (r: Reading) => string | null = () => null) => planForecastTick({
    db, node: "mac", lead: "pm-agent", now, state: () => state,
    running: () => [{ id: "coder-agent", tier: "claude-code" }, { id: "idle-on-api", tier: "openai-api" }],
    readings: async () => readings,
    held: (r) => held(r),
    notify: (to, text) => { told.push({ to, text }) },
  })

  it("stores readings across ticks and warns once when the forecast crosses before the reset", async () => {
    // First tick: one reading per account, not enough for a burn.
    await tick(NOW - HOUR, [reading("claude-code", "default", 0.4, NOW - HOUR), reading("claude-code", "second", 0.1, NOW - HOUR)])
    expect(told).toHaveLength(0)
    expect(runwayOf("claude-code", "default", "five_hour")?.status).toBe("insufficient")

    // An hour later: 30 points an hour, 30 left, resets in 2 h.
    const r = await tick(NOW, [reading("claude-code", "default", 0.7, NOW), reading("claude-code", "second", 0.1, NOW)])
    expect(r.sent).toHaveLength(1)
    expect(told.map((t) => t.to)).toEqual(["coder-agent", "pm-agent"])
    expect(told[0].text).toContain('claude-code account "second"')
    expect(runwayOf("claude-code", "default", "five_hour")).toMatchObject({ status: "ok", runsOutBeforeReset: true })
    expect(lastPlanForecast()?.node).toBe("mac")

    // Five minutes later, still at risk: no second notice.
    await tick(NOW + 5 * MIN, [reading("claude-code", "default", 0.73, NOW + 5 * MIN), reading("claude-code", "second", 0.1, NOW + 5 * MIN)])
    expect(told).toHaveLength(2)
  })

  it("does not recommend an account the gate holds", async () => {
    const held = (r: Reading) => (r.account === "second" ? "plan gate: plan_priority" : null)
    await tick(NOW - HOUR, [reading("claude-code", "default", 0.4, NOW - HOUR), reading("claude-code", "second", 0.1, NOW - HOUR)], held)
    const r = await tick(NOW, [reading("claude-code", "default", 0.7, NOW), reading("claude-code", "second", 0.1, NOW)], held)
    expect(r.accounts.find((a) => a.account === "second")?.held).toContain("plan gate")
    expect(r.sent[0].fallback).toBeNull()
    expect(told[0].text).toContain("No safe fallback")
  })

  it("only the Gemini windows bind an Antigravity account", async () => {
    const agy = (used: number, at: number): Reading => ({ cli: "antigravity-cli", account: "default", readAt: at,
      windows: [{ window: "gemini_five_hour", utilization: used, resetsAt: reset }, { window: "other_five_hour", utilization: 0.99, resetsAt: reset }] })
    const r = await tick(NOW, [agy(0.2, NOW)])
    expect(Object.keys(r.accounts[0].windows)).toEqual(["gemini_five_hour"])
  })
})
