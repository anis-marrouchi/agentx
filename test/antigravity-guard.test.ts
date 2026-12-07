import { describe, expect, it } from "vitest"
import { agyHold, agyModelProblem, agyMovesNow, AGY_READING_MAX_AGE_MS } from "../src/agents/antigravity-guard"
import type { AgyPlanUsage } from "../src/agents/antigravity-plan-usage"

// #3071: move off Antigravity before either Gemini limit runs out.
const NOW = 1_800_000_000_000
const H = 3_600_000
function usage(gemini5h: number | null, geminiWeek: number, readAt = NOW): AgyPlanUsage {
  const windows = [
    { window: "gemini_seven_day", utilization: 1 - geminiWeek, resetsAt: NOW + 72 * H },
    { window: "other_seven_day", utilization: 1, resetsAt: NOW + 11 * H },
  ]
  if (gemini5h !== null) windows.push({ window: "gemini_five_hour", utilization: 1 - gemini5h, resetsAt: NOW + 4 * H })
  return { windows, readAt, source: "asked" }
}
const GEM = "gemini-4-neon-high"

describe("agyHold", () => {
  it("room on both Gemini limits: not held, even with the Claude and GPT group at 0%", () => {
    expect(agyHold(usage(1, 0.25), GEM, NOW)).toBeNull()
  })

  it("holds at 5% or less left on the five-hour limit", () => {
    expect(agyHold(usage(0.06, 0.9), GEM, NOW)).toBeNull()
    expect(agyHold(usage(0.05, 0.9), GEM, NOW)).toMatchObject({ window: "gemini_five_hour", why: expect.stringContaining("5% left") })
  })

  it("holds at 2% or less left on the weekly limit, so 10% left still runs on Gemini (req-01M994FXNAGWKSZZSWQ5N4YSXM)", () => {
    expect(agyHold(usage(1, 0.1), GEM, NOW)).toBeNull()
    expect(agyHold(usage(1, 0.03), GEM, NOW)).toBeNull()
    expect(agyHold(usage(1, 0.02), GEM, NOW)).toMatchObject({ window: "gemini_seven_day" })
  })

  it("the weekly limit used up holds, with agy's five-hour bucket disabled (left out)", () => {
    expect(agyHold(usage(null, 0), GEM, NOW)).toMatchObject({ window: "gemini_seven_day" })
  })

  it("no reading, an old one, or none for the group counts as no room", () => {
    expect(agyHold(null, GEM, NOW)?.why).toMatch(/no Antigravity usage reading/)
    expect(agyHold(usage(1, 1, NOW - AGY_READING_MAX_AGE_MS - 1), GEM, NOW)?.why).toMatch(/min old/)
    expect(agyHold(usage(1, 1, NOW - AGY_READING_MAX_AGE_MS), GEM, NOW)).toBeNull()
    expect(agyHold({ windows: [], readAt: NOW, source: "asked" }, GEM, NOW)?.why).toMatch(/no weekly reading for the gemini group/)
  })

  it("a window whose reset time has passed since the reading counts as full again", () => {
    const u = usage(0.01, 0.5)
    u.windows.find((w) => w.window === "gemini_five_hour")!.resetsAt = NOW - 1
    expect(agyHold(u, GEM, NOW)).toBeNull()
  })

  it("coming back needs 5 points more than moving away", () => {
    expect(agyHold(usage(0.08, 0.9), GEM, NOW)).toBeNull()
    expect(agyHold(usage(0.08, 0.9), GEM, NOW, true)).toMatchObject({ window: "gemini_five_hour" })
    expect(agyHold(usage(0.11, 0.08), GEM, NOW, true)).toBeNull()
  })
})

describe("agyModelProblem", () => {
  it("only a named gemini-* model may run on Antigravity", () => {
    expect(agyModelProblem("gemini-4-carbon-medium")).toBeNull()
    expect(agyModelProblem("claude-opus-5-5-high")).toMatch(/not a gemini-\* model/)
    expect(agyModelProblem(undefined)).toMatch(/needs a gemini-\* model/)
    expect(agyModelProblem("  ")).toMatch(/needs a gemini-\* model/)
  })
})

describe("agyMovesNow", () => {
  const agents = [
    { id: "coder-agent", tier: "antigravity-cli", model: GEM },
    { id: "pm-agent", tier: "antigravity-cli", model: GEM },
    { id: "ops", tier: "claude-code", model: "claude-opus-5-5" },
  ]
  const o = { allowed: (id: string) => id !== "pm-agent", full: false, lastTo: (id: string) => (id === "coder-agent" ? "claude" : undefined) }

  it("lists an allowed Antigravity agent the guard holds, with the CLI its runs went to", () => {
    expect(agyMovesNow(agents, usage(1, 0.01), NOW, o)).toEqual([
      { agent: "coder-agent", window: "gemini_seven_day", why: expect.stringContaining("1% left"), to: "claude" },
    ])
  })

  it("lists none while Gemini has room, and every allowed one when agy hit its limit mid-turn", () => {
    expect(agyMovesNow(agents, usage(1, 0.1), NOW, o)).toEqual([])
    expect(agyMovesNow(agents, usage(1, 0.1), NOW, { ...o, full: true })).toEqual([{ agent: "coder-agent", why: "Antigravity hit its limit mid-turn", to: "claude" }])
  })
})
