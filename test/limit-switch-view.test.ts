import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { changeLimitSwitchFromOwner, latestMove, limitSwitchView } from "../src/agents/limit-switch-view"
import { hubAccountsHtml, hubAccountsText, hubLastMoveText } from "../src/daemon/ui/pages/hub-status"

// #2351 PR 4: the owner's Settings view and edits of limitSwitch.
let dir: string, file: string
const agents = () => ({
  ops: { name: "Ops", tier: "claude-code", workspace: dir },
  cx: { tier: "codex-cli", workspace: dir },
  coder: { tier: "claude-code", workspace: dir },
}) as any
const losses = (_w: string, tier: string) => (tier === "codex-cli" ? ["mcp:github", "skill:gitlab"] : [])
const seed = (x: unknown) => { mkdirSync(join(dir, ".agentx"), { recursive: true }); writeFileSync(file, JSON.stringify(x)) }

beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "lsv-")); file = join(dir, ".agentx", "cli-accounts.json") })
afterEach(() => rmSync(dir, { recursive: true, force: true }))

describe("limitSwitchView", () => {
  it("starts empty: every Claude Code agent is a suggestion with its losses, off", () => {
    const v = limitSwitchView(agents(), file, losses)
    expect(v).toMatchObject({ cli: false, mayDropModel: false, order: [] })
    expect(v.agents.map((a) => a.id)).toEqual(["coder", "ops"])
    expect(v.agents[1]).toMatchObject({ name: "Ops", clis: [], accepted: [], unticked: [], losses: { codex: ["mcp:github", "skill:gitlab"] } })
    expect(v.agents[1].losses).not.toHaveProperty("antigravity")
    expect(v.clis.find((c) => c.provider === "antigravity")).toMatchObject({ usable: false })
  })

  it("lists allowed agents first, with what is not ticked and the last move", () => {
    seed({ limitSwitch: { cli: true, mayDropModel: false, order: ["codex"], agents: { ops: { clis: ["codex"], accepted: ["mcp:github"] } }, lastMove: { ops: { from: "claude", to: "codex", model: "gpt-6", why: "claude held", at: 5 } } } })
    const v = limitSwitchView(agents(), file, losses)
    expect(v.agents[0]).toMatchObject({ id: "ops", unticked: ["skill:gitlab"], lastMove: { to: "codex", why: "claude held" } })
  })
})

describe("changeLimitSwitchFromOwner", () => {
  it("turns the switch on and keeps the vendor keys", () => {
    seed({ claude: { profiles: [], active: "default", auto: true } })
    changeLimitSwitchFromOwner({ cli: true, order: ["codex"] }, agents(), file, losses)
    const raw = JSON.parse(readFileSync(file, "utf-8"))
    expect(raw.claude.auto).toBe(true)
    expect(raw.limitSwitch).toMatchObject({ cli: true, order: ["codex"] })
  })

  it("allows an agent, ticks its losses, and drops it again when cleared", () => {
    changeLimitSwitchFromOwner({ agent: { id: "ops", clis: ["codex"], accepted: ["skill:gitlab", "mcp:github"] } }, agents(), file, losses)
    expect(limitSwitchView(agents(), file, losses).agents[0]).toMatchObject({ id: "ops", clis: ["codex"], accepted: ["mcp:github", "skill:gitlab"], unticked: [] })
    changeLimitSwitchFromOwner({ agent: { id: "ops", clis: [], accepted: [] } }, agents(), file, losses)
    expect(JSON.parse(readFileSync(file, "utf-8")).limitSwitch.agents).toEqual({})
  })

  it("refuses bad input with a plain reason", () => {
    const err = (b: unknown) => { try { changeLimitSwitchFromOwner(b, agents(), file, losses); return null } catch (e: any) { return [e.status, e.message] } }
    expect(err({})).toEqual([400, "nothing to change"])
    expect(err({ cli: "yes" })).toEqual([400, "cli must be true or false"])
    expect(err({ order: ["antigravity"] })?.[0]).toBe(400)
    expect(err({ agent: { id: "nope", clis: [] } })?.[0]).toBe(404)
    expect(err({ agent: { id: "cx", clis: ["claude"] } })?.[1]).toContain("never moved")
    expect(err({ agent: { id: "ops", accepted: ["hook:Stop"] } })).toEqual([409, "ops does not have hook:Stop now: read the list again"])
  })
})

describe("last move in the bottom bar and the Accounts picker", () => {
  it("latestMove picks the newest agent's move, with the CLI's label", () => {
    expect(latestMove(file)).toBeUndefined()
    seed({ limitSwitch: { cli: true, mayDropModel: false, order: [], agents: {}, lastMove: {
      ops: { from: "claude", to: "codex", model: "gpt-6", why: "claude held", at: 5 },
      coder: { from: "claude", to: "codex", model: "gpt-6", why: "claude held (seven_day)", at: 9 },
    } } })
    expect(latestMove(file)).toMatchObject({ agent: "coder", to: "codex", label: "Codex", at: 9 })
  })

  it("the bar says who moved where and when; the tooltip and picker say why", () => {
    const now = 1_800_000_000_000
    const move = { agent: "coder", to: "codex", label: "Codex", model: "gpt-6", why: "claude held (five_hour)", at: now - 2 * 3600_000 }
    const view = [{ provider: "claude", label: "Claude Code", envVar: "CLAUDE_CONFIG_DIR", signIn: "", active: "default", profiles: [] }] as any
    expect(hubLastMoveText(move, false, now)).toBe("coder on Codex (auto), 2h ago")
    expect(hubAccountsText(view, move)).toMatch(/^Claude Code: default · coder on Codex \(auto\), /)
    expect(hubAccountsText(view)).toBe("Claude Code: default")
    expect(hubLastMoveText(move, true)).toMatch(/^Moved coder to Codex \(gpt-6\) at .+: claude held \(five_hour\)\. It goes back on its next new chat\.$/)
    expect(hubAccountsHtml(view, (s) => s, {}, move)).toContain("Moved coder to Codex (gpt-6)")
    expect(hubAccountsHtml(view, (s) => s)).not.toContain("Moved ")
  })
})
