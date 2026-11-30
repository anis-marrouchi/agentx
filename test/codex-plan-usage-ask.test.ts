import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { askCodexPlanUsage, clearCodexPlanUsageCache, CODEX_ASK_CACHE_MS, codexRateLimitsFromResult, readCodexPlanUsageCached, type CodexPlanUsage } from "../src/agents/codex-plan-usage"

// #2113 F2: an added Codex account that never ran has no session file, so
// Codex is asked directly (`account/rateLimits/read`). The result shape is
// what codex-cli 0.171.0 answered on this Mac for a Plus login.
const result = (p: number, s: number) => ({
  ordinaryUsageAllowed: true,
  rateLimits: { limitId: "codex", primary: { usedPercent: 99, windowDurationMins: 300, resetsAt: 1 }, secondary: null, planType: "plus" },
  rateLimitsByLimitId: {
    codex: {
      limitId: "codex", planType: "plus",
      primary: { usedPercent: p, windowDurationMins: 300, resetsAt: 1796076003 },
      secondary: { usedPercent: s, windowDurationMins: 10080, resetsAt: 1796147570 },
    },
  },
  accountId: null,
})

describe("codexRateLimitsFromResult", () => {
  it("reads the codex bucket's two windows, reset times and plan", () => {
    expect(codexRateLimitsFromResult(result(0, 23), 5)).toEqual({
      windows: [
        { window: "five_hour", utilization: 0, resetsAt: 1796076003000 },
        { window: "seven_day", utilization: 0.23, resetsAt: 1796147570000 },
      ],
      readAt: 5,
      source: "asked",
      plan: "plus",
    })
  })

  it("falls back to the single-bucket view when there is no codex bucket", () => {
    const r = codexRateLimitsFromResult({ ...result(0, 0), rateLimitsByLimitId: null }, 5)
    expect(r?.windows).toEqual([{ window: "five_hour", utilization: 0.99, resetsAt: 1000 }])
  })

  it("is null for a result with no window", () => {
    expect(codexRateLimitsFromResult({ rateLimits: { primary: null, secondary: null } }, 5)).toBeNull()
    expect(codexRateLimitsFromResult(null, 5)).toBeNull()
  })
})

describe("askCodexPlanUsage", () => {
  it("asks the app-server for the folder's limits, with CODEX_HOME set to it", async () => {
    const calls: Array<{ bin: string; home?: string; method: string; params: object }> = []
    const r = await askCodexPlanUsage("/accts/codex-3", {
      bin: () => "/bin/codex",
      call: async (bin, env, method, params) => { calls.push({ bin, home: env.CODEX_HOME, method, params }); return result(4, 16) },
      now: () => 7,
    })
    expect(calls).toEqual([{ bin: "/bin/codex", home: "/accts/codex-3", method: "account/rateLimits/read", params: { excludeResetCreditDetails: true } }])
    expect(r?.windows.map((w) => w.utilization)).toEqual([0.04, 0.16])
  })

  it("is null when Codex is not installed or does not answer", async () => {
    expect(await askCodexPlanUsage("/a", { bin: () => null, call: async () => result(1, 1) })).toBeNull()
    expect(await askCodexPlanUsage("/a", { bin: () => "/bin/codex", call: async () => null })).toBeNull()
  })
})

describe("readCodexPlanUsageCached with the direct ask", () => {
  let home: string
  beforeEach(() => { home = mkdtempSync(join(tmpdir(), "codex-ask-")); clearCodexPlanUsageCache() })
  afterEach(() => { rmSync(home, { recursive: true, force: true }); clearCodexPlanUsageCache() })

  const reading = (u: number, readAt: number): CodexPlanUsage => ({ windows: [{ window: "five_hour", utilization: u }], readAt, source: "asked" })

  it("gives an account with no session file the reading Codex answered", async () => {
    const r = await readCodexPlanUsageCached(home, 1_000, async () => reading(0.16, 1_000))
    expect(r).toEqual(reading(0.16, 1_000))
  })

  it("takes a run's session file over the asked reading when the file is newer", async () => {
    mkdirSync(join(home, "sessions", "2026", "11", "30"), { recursive: true })
    const rl = { primary: { used_percent: 40, window_minutes: 300 }, plan_type: "plus" }
    writeFileSync(join(home, "sessions", "2026", "11", "30", "rollout-a.jsonl"),
      JSON.stringify({ timestamp: "2026-11-30T17:00:00.000Z", type: "event_msg", payload: { type: "token_count", rate_limits: rl } }) + "\n")
    const r = await readCodexPlanUsageCached(home, 1_000, async () => reading(0.1, 1_000))
    expect(r?.source).toBe("session")
    expect(r?.windows[0].utilization).toBe(0.4)
  })

  it("asks at most every 5 minutes per folder, and keeps the last good reading when an ask fails", async () => {
    let n = 0
    const ask = async () => (++n === 2 ? null : reading(n / 10, n))
    expect((await readCodexPlanUsageCached(home, 1_000, ask))?.windows[0].utilization).toBe(0.1)
    expect((await readCodexPlanUsageCached(home, 1_000 + CODEX_ASK_CACHE_MS - 1, ask))?.windows[0].utilization).toBe(0.1)
    expect(n).toBe(1)
    expect((await readCodexPlanUsageCached(home, 1_000 + CODEX_ASK_CACHE_MS, ask))?.windows[0].utilization).toBe(0.1)
    expect(n).toBe(2)
    expect((await readCodexPlanUsageCached(home, 1_000 + 2 * CODEX_ASK_CACHE_MS, ask))?.windows[0].utilization).toBeCloseTo(0.3)
  })

  it("does not hold the caller past 2 s for a slow ask; the answer lands on the next poll", async () => {
    let release!: (v: CodexPlanUsage) => void
    const slow = () => new Promise<CodexPlanUsage>((r) => { release = r })
    const t0 = Date.now()
    expect(await readCodexPlanUsageCached(home, 1_000, slow)).toBeNull()
    expect(Date.now() - t0).toBeLessThan(3_000)
    release(reading(0.5, 1_000))
    await new Promise((r) => setTimeout(r, 0))
    expect((await readCodexPlanUsageCached(home, 1_001, slow))?.windows[0].utilization).toBe(0.5)
  })
})
