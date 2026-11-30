// retro:01M8K2QRYHGX0V5MD4QKZTPAM7 (#2712): one alert per plan-hold window
// that blocks open requests. Remove with src/agents/plan-hold-alert.ts.
import { describe, it, expect, beforeEach } from "vitest"
import { PlanHoldAlerts, MIN_WINDOW_MS, UNKNOWN_WINDOW_MS, type PlanHoldSeen } from "../src/agents/plan-hold-alert"
import { clearDispatchHistory, preflightQuotaGate, recordClaudeCodeDispatch, recordRateLimitEvent, setDispatchBudget } from "../src/agents/claude-code-quota"
import { setPlanPriority } from "../src/agents/plan-priority"
import { daemonConfigSchema } from "../src/daemon/config"

const T0 = Date.UTC(2026, 10, 30, 8, 0, 0)
const RESET = T0 + 3 * 3600_000
const hold = (over: Partial<PlanHoldSeen> = {}): PlanHoldSeen => ({
  account: "default", reason: "plan_priority", resetsAt: RESET,
  thresholdKey: "session.planPriority.background.fiveHour", openHeld: 3, now: T0, ...over,
})

describe("PlanHoldAlerts", () => {
  it("sends exactly one alert for 3 open requests and 3 held dispatches in one window", () => {
    const alerts = new PlanHoldAlerts()
    const sent = [0, 1, 2].map((i) => alerts.take(hold({ now: T0 + i * 60_000 }))).filter(Boolean)
    expect(sent).toHaveLength(1)
  })

  it("sends one new alert in a second hold window after the reset", () => {
    const alerts = new PlanHoldAlerts()
    expect(alerts.take(hold())).not.toBeNull()
    expect(alerts.take(hold({ now: RESET - 1 }))).toBeNull()
    const next = RESET + 3600_000
    const second = [0, 1, 2].map((i) => alerts.take(hold({ now: next + i, resetsAt: next + 5 * 3600_000 }))).filter(Boolean)
    expect(second).toHaveLength(1)
  })

  it("sends nothing for a hold with 0 open requests, and still tells a request that opens later in the window", () => {
    const alerts = new PlanHoldAlerts()
    expect(alerts.take(hold({ openHeld: 0 }))).toBeNull()
    expect(alerts.take(hold({ openHeld: 0, now: T0 + 60_000 }))).toBeNull()
    expect(alerts.take(hold({ openHeld: 1, now: T0 + 120_000 }))).not.toBeNull()
  })

  it("names the held count, the reset time in UTC and the agentx.json key", () => {
    const a = new PlanHoldAlerts().take(hold())!
    expect(a.title).toBe("Claude plan hold blocks 3 open requests")
    expect(a.text).toContain("3 open requests are held")
    expect(a.text).toContain("2026-11-30 11:00 UTC")
    expect(a.text).toContain("session.planPriority.background.fiveHour in agentx.json")
    expect(a.text).toContain("session.planHoldAlert: false")
  })

  it("says when Claude itself rejected the window and no key sets it", () => {
    const a = new PlanHoldAlerts().take(hold({ reason: "provider_rate_limit", thresholdKey: undefined, openHeld: 1 }))!
    expect(a.title).toBe("Claude plan hold blocks 1 open request")
    expect(a.text).toContain("No agentx.json threshold")
    expect(a.text).toContain("agentx usage plan --lift --account default")
  })

  it("keeps a window of an hour when the reset is not known, and at least the minimum", () => {
    const alerts = new PlanHoldAlerts()
    expect(alerts.take(hold({ resetsAt: undefined }))!.text).toContain("reset time not known")
    expect(alerts.take(hold({ resetsAt: undefined, now: T0 + UNKNOWN_WINDOW_MS - 1 }))).toBeNull()
    expect(alerts.take(hold({ resetsAt: undefined, now: T0 + UNKNOWN_WINDOW_MS }))).not.toBeNull()
    const caps = new PlanHoldAlerts()
    expect(caps.take(hold({ resetsAt: T0 + 60_000 }))).not.toBeNull()
    expect(caps.take(hold({ resetsAt: T0 + 5 * 60_000, now: T0 + 2 * 60_000 }))).toBeNull()
    expect(caps.take(hold({ now: T0 + MIN_WINDOW_MS }))).not.toBeNull()
  })

  it("tells each Claude account's window on its own", () => {
    const alerts = new PlanHoldAlerts()
    expect(alerts.take(hold())).not.toBeNull()
    expect(alerts.take(hold({ account: "second" }))).not.toBeNull()
  })
})

describe("preflightQuotaGate names the reset and the threshold key", () => {
  beforeEach(() => {
    clearDispatchHistory()
    setDispatchBudget(undefined)
    setPlanPriority(undefined)
  })

  it("gives the plan-priority key and the window's real reset, not the re-check time", () => {
    recordRateLimitEvent({
      type: "rate_limit_event",
      rate_limit_info: { status: "allowed", rateLimitType: "five_hour", utilization: 0.9, resetsAt: Math.floor(RESET / 1000) },
    }, T0)
    const abort = preflightQuotaGate(false, T0 + 1, undefined, "background")
    expect(abort?.thresholdKey).toBe("session.planPriority.background.fiveHour")
    expect(abort?.resetsAt).toBe(RESET)
    expect(abort?.retryAt).toBeLessThan(RESET)
  })

  it("gives the local cap's key", () => {
    setDispatchBudget({ maxPerHour: 1 })
    recordClaudeCodeDispatch(T0)
    expect(preflightQuotaGate(false, T0 + 1)?.thresholdKey).toBe("session.maxClaudeCodeDispatchesPerHour")
  })
})

describe("session.planHoldAlert", () => {
  it("is on by default", () => {
    expect(daemonConfigSchema.parse({ node: { id: "n", name: "n" } }).session.planHoldAlert).toBe(true)
    expect(daemonConfigSchema.parse({ node: { id: "n", name: "n" }, session: { planHoldAlert: false } }).session.planHoldAlert).toBe(false)
  })
})
