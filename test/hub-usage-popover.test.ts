import { describe, expect, it } from "vitest"
import {
  hubEnginesInUse, hubPlanEngines, hubRegistry, hubUsageChipHtml, hubUsagePopHtml, hubUsageRows, type HubEngineInfo, type HubUsageSection,
} from "../src/daemon/ui/pages/hub-status-usage"
import { HUB_USAGE_SCRIPT } from "../src/daemon/ui/pages/hub-status-usage.client"
import { hubUsageFromPlan } from "../src/daemon/hub-usage-api"
import { usageEngines } from "../src/agents/conventions"

// #2594: one usage item, one popover, a row per registered engine.
const now = Date.UTC(2026, 10, 29, 10)
const esc = (s: unknown) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;")
const icon = (k: string) => '<i data-e="' + k + '"></i>'
const reg = usageEngines()

describe("engine registry (#2594)", () => {
  it("lists every registered engine, plan then API then token engines, Antigravity with the reason its limit is not read", () => {
    expect(reg.map((e) => e.engine)).toEqual(["claude-code", "codex-cli", "opencode", "sdk", "orchestrator", "antigravity-cli"])
    const agy = reg.find((e) => e.engine === "antigravity-cli")!
    expect(agy).toMatchObject({ limit: "tokens", short: "Antigravity", full: "Antigravity CLI" })
    expect(agy.unread).toBe("The Antigravity CLI gave no limits on agy /usage (signed out, or it did not answer), so no limit bar is shown")
  })

  it("the usage API sends the registry with the readings", () => {
    expect(hubUsageFromPlan({}, now).registry).toEqual(reg)
  })

  it("the Hub's built-in list before the first read is the same registry, in the same order", () => {
    expect(hubRegistry(null)).toEqual(reg)
  })
})

describe("the one usage popover (#2594)", () => {
  const nodes = [{ name: "Mac", agents: [
    { id: "c1", name: "Coder", tier: "claude-code" },
    { id: "g1", name: "Gem", tier: "antigravity-cli" },
  ] }]

  it("an Antigravity agent puts Antigravity in the popover, with its tokens today and why there is no limit bar", () => {
    const engines = hubEnginesInUse(nodes, [], reg)
    expect(engines.map((e) => e.engine)).toEqual(["claude-code", "antigravity-cli"])
    const spend = { usd: 0, unpriced: 2, byAgent: {}, elsewhere: 0, runs: 2, input: 12000, output: 300 }
    const list: HubUsageSection[] = engines.map((e) => ({ engine: e.engine, use: null, rows: [], agents: e.agents, spend: e.engine === "antigravity-cli" ? spend : null }))
    const html = hubUsagePopHtml(list, now, esc, icon, true, reg)
    expect(html).toContain('<section class="hsu__sec" data-engine="antigravity-cli">')
    expect(html).toContain("<b>Antigravity CLI</b>")
    expect(html).toContain("Used today <b>12.3K tokens</b>")
    expect(html).toContain("The Antigravity CLI gave no limits on agy /usage (signed out, or it did not answer), so no limit bar is shown")
    // Antigravity has no accounts to add (#2348); Claude does.
    expect(html.match(/data-hsu-add=/g)).toHaveLength(1)
    expect(html).toContain('data-hsu-add="claude"')
    expect(hubUsageChipHtml(list, now, esc, icon, reg)).toContain("12.3K</b>")
  })

  it("a known reading shows its bar and reset in the popover and on the one bar item", () => {
    const rows = hubUsageRows([{ window: "five_hour", utilization: 0.42, resetsAt: now + 90 * 60_000, at: now - 60_000 }], now)
    const list: HubUsageSection[] = [{ engine: "codex-cli", use: { engine: "codex-cli", rows: [], readAt: now - 60_000, source: "session" }, rows, agents: [] }]
    const pop = hubUsagePopHtml(list, now, esc, icon, false, reg)
    expect(pop).toContain('aria-valuenow="42"')
    expect(pop).toContain("in 1h 30m")
    expect(pop).not.toContain("not known")
    const chip = hubUsageChipHtml(list, now, esc, icon, reg)
    expect(chip).toContain('<span class="hsu__part">')
    expect(chip).toContain("<b>42%</b>")
  })

  it("an engine with no reading and no reason shows no text (R28g)", () => {
    const html = hubUsagePopHtml([{ engine: "codex-cli", use: null, rows: [], agents: [] }], now, esc, icon, false, reg)
    expect(html).not.toContain("not known")
    expect(html).not.toContain("hsu__read")
  })

  it("a newly registered engine gets its row by being registered, with no popover code change", () => {
    const more: HubEngineInfo[] = [...reg, { engine: "new-cli", limit: "plan", short: "Newt", full: "Newt CLI", unread: "Newt has no usage command." }]
    expect(hubPlanEngines(more)).toContain("new-cli")
    const engines = hubEnginesInUse([{ agents: [{ id: "n", name: "N", tier: "new-cli" }] }], [], more)
    expect(engines).toEqual([{ engine: "new-cli", agents: [{ id: "n", name: "N" }] }])
    const html = hubUsagePopHtml([{ engine: "new-cli", use: null, rows: [], agents: engines[0].agents }], now, esc, icon, true, more)
    expect(html).toContain("<b>Newt CLI</b>")
    expect(html).toContain("Usage not known: Newt has no usage command.")
    expect(html).not.toContain("data-hsu-add")
    expect(hubUsageChipHtml([{ engine: "new-cli", use: null, rows: [], agents: [] }], now, esc, icon, more)).toContain('<span class="hsu__n">Newt</span>')
  })

  it("names the first 3 agents, then More for the rest; More pressed shows them all", () => {
    const agents = ["A", "B", "C", "D", "E"].map((n) => ({ id: n.toLowerCase(), name: n }))
    const list: HubUsageSection[] = [{ engine: "claude-code", use: null, rows: [], agents }]
    const html = hubUsagePopHtml(list, now, esc, icon, false, reg)
    expect(html).toContain("Used by 5 agents")
    expect(html.match(/#page=chat/g)).toHaveLength(3)
    expect(html).toContain('data-hsu-more="claude-code" aria-label="Show 2 more agents">More (2)</button>')
    const all = hubUsagePopHtml(list, now, esc, icon, false, reg, { "claude-code": true })
    expect(all.match(/#page=chat/g)).toHaveLength(5)
    expect(all).not.toContain("data-hsu-more")
    const three = hubUsagePopHtml([{ ...list[0], agents: agents.slice(0, 3) }], now, esc, icon, false, reg)
    expect(three).not.toContain("data-hsu-more")
  })

  it("the bar paints one usage item and the popover reads the daemon's registry", () => {
    expect(HUB_USAGE_SCRIPT).toContain('data-hsu-pop="usage"')
    expect(HUB_USAGE_SCRIPT).toContain("hubUsagePopHtml(list, now, esc, hsuIcon, !!window.AX_WALL_SETTINGS, hsuReg(), HSU.more)")
    expect(HUB_USAGE_SCRIPT).toContain("HSU.use.registry")
    expect(HUB_USAGE_SCRIPT).toContain("el.closest('[data-hsu-more]')")
  })

  it("an empty list says no engine is in use", () => {
    expect(hubUsagePopHtml([], now, esc, icon, false, reg)).toContain("No engine in use yet.")
  })
})

describe("Antigravity's Gemini limits on the bar (#3071)", () => {
  const agy = { readAt: now - 60_000, source: "asked", windows: [
    { window: "gemini_five_hour", utilization: 0, resetsAt: now + 2 * 3_600_000 },
    { window: "gemini_seven_day", utilization: 0.75, resetsAt: now + 72 * 3_600_000 },
    { window: "other_seven_day", utilization: 1, resetsAt: now + 11 * 3_600_000 },
  ] }

  it("/usage/plan's agy reading becomes Antigravity's 5 hours and week rows, Gemini group only", () => {
    const e = hubUsageFromPlan({ agy }, now).engines.find((x) => x.engine === "antigravity-cli")!
    expect(e.rows.map((r) => [r.window, r.utilization])).toEqual([["five_hour", 0], ["seven_day", 0.75]])
    expect(e).toMatchObject({ readAt: now - 60_000, source: "plan", plan: "Gemini" })
    expect(hubUsageFromPlan({ agy: null }, now).engines.find((x) => x.engine === "antigravity-cli")).toBeUndefined()
  })

  it("the item and popover show the bars, and no 'no limit bar' line", () => {
    const use = hubUsageFromPlan({ agy }, now).engines.find((x) => x.engine === "antigravity-cli")!
    const rows = hubUsageRows(use.rows, now)
    const list: HubUsageSection[] = [{ engine: "antigravity-cli", use, rows, agents: [{ id: "g1", name: "Gem" }] }]
    const pop = hubUsagePopHtml(list, now, esc, icon, true, reg)
    expect(pop).toContain("Gemini limits")
    expect(pop).toContain('aria-valuenow="75"')
    expect(pop).not.toContain("no limit bar is shown")
    expect(hubUsageChipHtml(list, now, esc, icon, reg)).toContain("<b>75%</b>")
  })
})
