import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { cliMarkedFull, decideMove, markCliFull, mostRoomFirst, resetFullMarks, smallerModel, type CliRoom, type MoveDeps, type PendingOutcome } from "../src/agents/limit-switch"
import { fitLosses } from "../src/agents/limit-switch-fit"
import { MIN_STAY_MS } from "../src/agents/account-auto-switch"
import { PENDING_MOVE_TTL_MS, type LimitSwitch } from "../src/agents/limit-switch-store"

// #2351 PR 3: the move rule, design 7257588874 + C3–C6, S2, S3, S5.
const NOW = 1_800_000_000_000
const ok: CliRoom = { installed: true, signedIn: true, reading: "ok", room: true }
const settings = (over: Partial<LimitSwitch> = {}): LimitSwitch => ({
  cli: true, mayDropModel: false, order: ["codex"], agents: { ops: { clis: ["codex"], accepted: [] } }, ...over,
})
const deps = (over: Partial<MoveDeps> = {}): MoveDeps => ({ room: () => ok, losses: () => [], full: () => false, ...over })
const input = (over: Record<string, unknown> = {}) => ({
  agentId: "ops", tier: "claude-code", model: "claude-opus-5-5", guarded: false, settings: settings(), now: NOW, ...over,
}) as any

describe("decideMove", () => {
  beforeEach(() => resetFullMarks())

  it("a held move off Antigravity goes to the CLI with the most left, Codex or Claude (req-01M994FXNAGWKSZZSWQ5N4YSXM)", () => {
    const s = settings({ order: ["claude", "codex"], agents: { ops: { clis: ["claude", "codex"], accepted: [] } } })
    const agy = { tier: "antigravity-cli", model: "gemini-4-neon-high", settings: s }
    const left = (l: Record<string, number>) => deps({ room: (c) => ({ ...ok, left: l[c] }) })
    expect(decideMove(input(agy), left({ claude: 0.3, codex: 0.8 }))).toMatchObject({ kind: "move", cli: "codex" })
    expect(decideMove(input(agy), left({ claude: 0.8, codex: 0.3 }))).toMatchObject({ kind: "move", cli: "claude" })
    // Equal room, or no share read: the owner's order.
    expect(decideMove(input(agy), left({ claude: 0.5, codex: 0.5 }))).toMatchObject({ kind: "move", cli: "claude" })
    expect(decideMove(input(agy), deps())).toMatchObject({ kind: "move", cli: "claude" })
  })

  it("mostRoomFirst puts a CLI with no share read last", () => {
    expect(mostRoomFirst(["claude", "codex"], { room: (c) => ({ ...ok, ...(c === "codex" && { left: 0.1 }) }) })).toEqual(["codex", "claude"])
  })

  it("moves to the first allowed CLI with room, on the closest model", () => {
    const d = decideMove(input({ holdWindow: "five_hour" }), deps())
    expect(d).toMatchObject({ kind: "move", cli: "codex", exact: false, move: { tier: "codex-cli", model: "gpt-6.2-astra", at: NOW } })
    expect(JSON.stringify(d)).not.toMatch(/token|\/Users|\/home/i)
  })

  it.each([
    ["switch off", { settings: settings({ cli: false }) }, "switch CLI is off"],
    ["guarded run", { guarded: true }, "never moved"],
    ["agent not ticked", { agentId: "pm" }, "not allowed to move"],
    ["no settings", { settings: undefined }, "switch CLI is off"],
  ])("holds when %s", (_n, over, why) => {
    const d = decideMove(input(over), deps())
    expect(d.kind).toBe("hold")
    expect((d as any).why).toContain(why)
  })

  it.each([
    ["not installed", { room: () => ({ ...ok, installed: false }) }],
    ["not signed in", { room: () => ({ ...ok, signedIn: false }) }],
    ["no usage reading", { room: () => ({ ...ok, reading: "unread" as const }) }],
    ["no room", { room: () => ({ ...ok, room: false }) }],
    ["hit its own limit lately", { full: () => true }],
    ["would lose mcp:github (not ticked)", { losses: () => ["mcp:github"] }],
  ])("refuses a CLI that is %s", (why, over) => {
    const d = decideMove(input(), deps(over))
    expect(d).toMatchObject({ kind: "hold", tried: [{ cli: "codex", why }] })
  })

  it("a ticked loss lets the move go; a new loss refuses it again", () => {
    const s = settings({ agents: { ops: { clis: ["codex"], accepted: ["mcp:github"] } } })
    expect(decideMove(input({ settings: s }), deps({ losses: () => ["mcp:github"] })).kind).toBe("move")
    expect(decideMove(input({ settings: s }), deps({ losses: () => ["mcp:github", "skill:gitlab"] }))).toMatchObject({ kind: "hold", tried: [{ why: "would lose skill:gitlab (not ticked)" }] })
  })

  it("never picks Antigravity or the agent's own CLI", () => {
    const s = settings({ order: ["antigravity", "claude"], agents: { ops: { clis: ["antigravity", "claude"], accepted: [] } } })
    const d = decideMove(input({ settings: s }), deps())
    expect(d).toMatchObject({ kind: "hold" })
    expect((d as any).tried.map((t: any) => t.cli)).toEqual(["antigravity", "claude"])
  })

  it("does not move back to a CLI this agent left less than MIN_STAY_MS ago (C5, per agent)", () => {
    const lastMove = { ops: { from: "codex" as const, to: "claude" as const, model: "claude-opus-5-5", why: "x", at: NOW - 60_000 } }
    expect(decideMove(input({ settings: settings({ lastMove }) }), deps())).toMatchObject({ kind: "hold", tried: [{ why: "left less than 15 min ago" }] })
    const later = { ops: { ...lastMove.ops, at: NOW - MIN_STAY_MS - 1 } }
    expect(decideMove(input({ settings: settings({ lastMove: later }) }), deps()).kind).toBe("move")
    // Another agent's move does not count for ops.
    const other = { pm: lastMove.ops }
    expect(decideMove(input({ settings: settings({ lastMove: other }) }), deps()).kind).toBe("move")
  })

  it("a pending move comes first, and is used, refused or expired with a reason (C6)", () => {
    const seen: PendingOutcome[] = []
    const two = { order: ["codex" as const], agents: { ops: { clis: ["codex" as const], accepted: [] } } }
    decideMove(input({ settings: settings({ ...two, pending: { ops: { cli: "codex", reason: "owner", at: NOW - 1000 } } }) }), deps(), (p) => seen.push(p))
    decideMove(input({ settings: settings({ ...two, pending: { ops: { cli: "codex", reason: "owner", at: NOW - 1000 } } }) }), deps({ room: () => ({ ...ok, room: false }) }), (p) => seen.push(p))
    decideMove(input({ settings: settings({ ...two, pending: { ops: { cli: "codex", reason: "owner", at: NOW - PENDING_MOVE_TTL_MS - 1 } } }) }), deps(), (p) => seen.push(p))
    expect(seen.map((s) => s.outcome)).toEqual(["used", "refused", "expired"])
    expect(seen[1].why).toContain("no room")
  })

  it("S2: drops to a smaller model only on a model's own seven-day window", () => {
    const s = settings({ mayDropModel: true })
    const full = deps({ room: () => ({ ...ok, room: false }) })
    expect(decideMove(input({ settings: s, holdWindow: "seven_day_opus" }), full)).toMatchObject({ kind: "drop", model: "claude-sonnet-5-5" })
    expect(decideMove(input({ settings: s, holdWindow: "five_hour" }), full).kind).toBe("hold")
    expect(decideMove(input({ settings: s, holdWindow: "seven_day" }), full).kind).toBe("hold")
    expect(decideMove(input({ holdWindow: "seven_day_opus" }), full).kind).toBe("hold")
  })
})

describe("smallerModel", () => {
  it("steps top → everyday → fast and stops at the smallest", () => {
    expect(smallerModel("claude-code", "claude-opus-5-5", "seven_day_opus")).toBe("claude-sonnet-5-5")
    expect(smallerModel("claude-code", "claude-sonnet-5-5", "seven_day_sonnet")).toBe("claude-haiku-5-5")
    expect(smallerModel("claude-code", "claude-haiku-5-5", "seven_day_haiku")).toBeNull()
  })
})

describe("a rate_limit on the target marks it full (C4)", () => {
  beforeEach(() => resetFullMarks())
  it("until its reset, or an hour when the reset is unknown", () => {
    markCliFull("codex", NOW, NOW + 10_000)
    expect(cliMarkedFull("codex", NOW + 9_999)).toBe(true)
    expect(cliMarkedFull("codex", NOW + 10_000)).toBe(false)
    markCliFull("codex", NOW)
    expect(cliMarkedFull("codex", NOW + 59 * 60_000)).toBe(true)
    expect(cliMarkedFull("codex", NOW + 61 * 60_000)).toBe(false)
  })
})

describe("fitLosses (C3)", () => {
  let ws: string
  beforeEach(() => { ws = mkdtempSync(join(tmpdir(), "fit-")) })
  afterEach(() => rmSync(ws, { recursive: true, force: true }))

  it("lists MCP servers, skills, hooks and plugins the target lacks, and leaves out AgentX's own", () => {
    writeFileSync(join(ws, ".mcp.json"), JSON.stringify({ mcpServers: { agentx: {}, github: {} } }))
    mkdirSync(join(ws, ".claude", "skills", "gitlab"), { recursive: true })
    writeFileSync(join(ws, ".claude", "skills", "gitlab", "SKILL.md"), "---\nname: gitlab\n---\n")
    writeFileSync(join(ws, ".claude", "settings.json"), JSON.stringify({
      hooks: {
        PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "out=$(curl -sf 'http://127.0.0.1:19900/guard/check?agent=ops')" }] }],
        PostToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "jq -r . >> /tmp/agentx-ops-commands.log" }] }],
        SessionStart: [{ matcher: "", hooks: [{ type: "command", command: "echo \"Reminder: You are Ops (ops).\"" }] }],
        Stop: [{ matcher: "", hooks: [{ type: "command", command: "./my-own-hook.sh" }] }],
      },
      enabledPlugins: { "review@market": true, "off@market": false },
    }))
    expect(fitLosses(ws, "codex-cli")).toEqual(["hook:Stop", "mcp:github", "plugin:review@market", "skill:gitlab"])
    expect(fitLosses(ws, "claude-code")).toEqual([])
  })

  it("an empty workspace loses nothing", () => {
    expect(fitLosses(ws, "codex-cli")).toEqual([])
  })
})
