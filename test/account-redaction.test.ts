import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { clearDispatchHistory, recordRateLimitEvent, setActiveAccountResolver } from "../src/agents/claude-code-quota"
import { PlanUsageReader } from "../src/agents/claude-plan-usage"
import { clearAccountsPlanUsage, readAccountsPlanUsage } from "../src/agents/plan-usage-accounts"
import { handlePlanUsageApi } from "../src/daemon/plan-usage-api"
import { accountReport } from "../src/node-env"

// #2113 C4: what leaves the accounts module names an account, never its
// folder, its login token, its login email or the home it sits in. /usage/plan is read by the
// Hub and the CLI; the node report goes to agents and mesh peers.

const T0 = Date.UTC(2026, 10, 29, 9, 0, 0)
const FOLDER = "/Users/someone/.agentx/accounts/claude-side"
const TOKEN = "sk-ant-oat01-not-a-real-token"
// The login email is owner-only (#2113 D2, condition 4): only the Hub's accounts API gives it.
const EMAIL = "side.person@example.test"
const state = { claude: { profiles: [{ name: "work", dir: "/Users/someone/work-claude" }, { name: "side", dir: FOLDER, email: EMAIL }], active: "work" } }

const reader = () => new PlanUsageReader({
  now: () => T0,
  readLogin: async () => ({ token: TOKEN, source: "keychain", renewable: true }),
  fetchUsage: async () => [{ window: "five_hour", utilization: 0.9, resetsAt: T0 + 3600_000 }],
})

beforeEach(() => {
  clearDispatchHistory()
  clearAccountsPlanUsage()
  setActiveAccountResolver(() => "work")
})
afterEach(() => {
  setActiveAccountResolver()
  clearAccountsPlanUsage()
})

function leaks(json: string): string[] {
  return [FOLDER, "/Users/someone", TOKEN, EMAIL].filter((s) => json.includes(s))
}

describe("account facts that leave the daemon (C4)", () => {
  it("GET /usage/plan names accounts and gives no folder or token", async () => {
    recordRateLimitEvent({ type: "rate_limit_event", rate_limit_info: { status: "rejected", rateLimitType: "five_hour", resetsAt: Math.floor((T0 + 40 * 60_000) / 1000) } }, T0, undefined, "side")
    const accounts = await readAccountsPlanUsage({ state, env: {}, home: "/Users/someone", now: T0, claudeReader: reader, codex: async () => null })
    const r = handlePlanUsageApi("GET", "/usage/plan", T0 + 60_000, { accounts })
    const json = JSON.stringify(r.body)
    expect((r.body as any).accounts.claude.map((a: any) => a.name)).toEqual(expect.arrayContaining(["work", "side"]))
    expect((r.body as any).accountHolds.map((a: any) => a.account)).toEqual(["work", "side"])
    expect(leaks(json)).toEqual([])
  })

  it("the node report names accounts and gives no folder or token", async () => {
    recordRateLimitEvent({ type: "rate_limit_event", rate_limit_info: { status: "rejected", rateLimitType: "five_hour", resetsAt: Math.floor((T0 + 40 * 60_000) / 1000) } }, T0, undefined, "side")
    await readAccountsPlanUsage({ state, env: {}, home: "/Users/someone", now: T0, claudeReader: reader, codex: async () => null })
    const report = accountReport({}, T0 + 60_000)
    expect(report.accounts.map((a: any) => a.account)).toEqual(["work", "side"])
    expect(leaks(JSON.stringify(report))).toEqual([])
  })
})
