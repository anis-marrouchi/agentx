import { describe, expect, it, beforeEach, afterEach } from "vitest"
import { mkdtempSync, rmSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import type Database from "better-sqlite3"
import { openDb, closeDb } from "../src/storage/sqlite"
import { tokensByAgentSince } from "../src/storage/traces"
import { hubSpendToday, resetHubSpendCache } from "../src/daemon/hub-usage-api"
import { hubEngineChipHtml, hubEnginePopHtml, hubEnginesInUse, hubSpendView, hubTokens } from "../src/daemon/ui/pages/hub-status-usage"
import { renderWallPage } from "../src/daemon/ui/pages/wall"

// #2348 box 2: the Antigravity CLI (agy) shows on the bottom bar with what
// its agents' runs used today. agy has no plan reading and its models have
// no price, so the item shows tokens, never a guessed % or $.
const now = Date.UTC(2026, 10, 29, 12)
const esc = (s: unknown) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/"/g, "&quot;")
const icon = (k: string) => '<i data-e="' + k + '"></i>'

describe("Antigravity item on the bar (#2348)", () => {
  it("is listed for an agent on antigravity-cli, after the plan and API engines", () => {
    const nodes = [{ name: "Mac", agents: [{ id: "g", name: "Gem", tier: "antigravity-cli" }, { id: "c", name: "Coder", tier: "claude-code" }, { id: "o", name: "Ops", tier: "sdk" }] }]
    expect(hubEnginesInUse(nodes).map((e) => e.engine)).toEqual(["claude-code", "sdk", "antigravity-cli"])
    // No agent on it: no item, even when asked to keep read plans.
    expect(hubEnginesInUse([], ["antigravity-cli"])).toEqual([])
  })

  it("sums its agents' tokens and runs here; an agent on another machine is counted as elsewhere", () => {
    const spend = { since: 0, byAgent: {}, unpriced: { g: 2 }, tokens: { g: { runs: 2, input: 9000, output: 3400 }, x: { runs: 5, input: 1, output: 1 } }, agentIds: ["g"] }
    const v = hubSpendView([{ id: "g", name: "Gem" }, { id: "far", name: "Far" }], spend)
    expect(v).toMatchObject({ usd: 0, unpriced: 2, runs: 2, input: 9000, output: 3400, elsewhere: 1 })
  })

  it("chip shows tokens today, not $0, when its runs have no price; a known price wins", () => {
    const unpricedView = { usd: 0, unpriced: 2, byAgent: { g: 0 }, elsewhere: 0, runs: 2, input: 9000, output: 3400 }
    const chip = hubEngineChipHtml("antigravity-cli", [], esc, icon, unpricedView, now)
    expect(chip).toContain('data-e="antigravity-cli"')
    expect(chip).toContain(">Antigravity<")
    expect(chip).toContain("12.4K</b>")
    expect(chip).toContain("tokens today")
    expect(chip).not.toContain("$")
    expect(hubEngineChipHtml("antigravity-cli", [], esc, icon, { ...unpricedView, usd: 0.42 }, now)).toContain("$0.42")
    // No run today: the name only.
    expect(hubEngineChipHtml("antigravity-cli", [], esc, icon, { usd: 0, unpriced: 0, byAgent: {}, elsewhere: 0 }, now)).not.toContain("hsu__usd")
  })

  it("drop-down gives tokens, runs, why there is no limit bar, and no Add account", () => {
    const v = { usd: 0, unpriced: 1, byAgent: {}, elsewhere: 1, runs: 1, input: 850, output: 150 }
    const html = hubEnginePopHtml("antigravity-cli", null, [], [{ id: "g", name: "Gem" }], now, esc, icon, true, v)
    expect(html).toContain("Antigravity CLI")
    expect(html).toContain("Google account")
    expect(html).toContain("Used today <b>1K tokens</b>")
    expect(html).toContain("1 run · 850 in · 150 out")
    expect(html).toContain("no reading of its plan limit")
    expect(html).toContain("1 agent runs on another machine")
    expect(html).not.toContain("data-hsu-add")
    expect(html).not.toMatch(/\d+%/)
  })

  it("writes token counts short", () => {
    expect([hubTokens(0), hubTokens(850), hubTokens(1000), hubTokens(12_400), hubTokens(2_000_000), hubTokens(NaN)]).toEqual(["0", "850", "1K", "12.4K", "2M", "0"])
  })

  it("ships the token helpers to the browser", () => {
    const html = renderWallPage({ owner: true })
    expect(html).toContain("function hubTokenEngines")
    expect(html).toContain("function hubTokens")
  })
})

describe("tokens today from the run records (#2348)", () => {
  let dir: string
  let db: Database.Database
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "agentx-2348-tok-"))
    db = openDb({ path: join(dir, "db.sqlite"), quiet: true })!
    resetHubSpendCache()
  })
  afterEach(() => {
    closeDb()
    rmSync(dir, { recursive: true, force: true })
  })
  const insert = (agent: string, startedAt: number, cost: number | null, i: number, o: number) =>
    db.prepare(`INSERT INTO task_traces (task_id, agent_id, channel, chat_id, status, started_at, cost_usd, input_tokens, output_tokens)
      VALUES (?, ?, 'a2a', 'c', 'done', ?, ?, ?, ?)`).run(`t${Math.random()}`, agent, startedAt, cost, i, o)

  it("counts priced and unpriced runs since the given time, skips runs with no tokens", () => {
    const midnight = Date.UTC(2026, 10, 29)
    insert("gem", midnight + 1000, null, 100, 20)
    insert("gem", midnight + 2000, null, 300, 80)
    insert("gem", midnight - 1000, null, 9999, 9999)
    insert("ops", midnight + 3000, 0.5, 10, 5)
    insert("idle", midnight + 4000, null, 0, 0)
    expect(tokensByAgentSince(db, midnight)).toEqual({ gem: { runs: 2, input: 400, output: 100 }, ops: { runs: 1, input: 10, output: 5 } })
    expect(hubSpendToday(db, ["gem"], now).tokens).toEqual({ gem: { runs: 2, input: 400, output: 100 }, ops: { runs: 1, input: 10, output: 5 } })
  })
})
