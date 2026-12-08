import { beforeEach, describe, expect, it, vi } from "vitest"
import { decideMove, resetFullMarks, type CliRoom, type MoveDeps } from "../src/agents/limit-switch"
import { turnEngine, type TurnEngineDeps } from "../src/agents/limit-switch-turn"
import { codexAccountsWithRoom, markCodexAccountFull, resetCodexFullMarks, SPREAD_ACCOUNT_MARGIN } from "../src/agents/codex-account-switch"
import { readLimitSwitch, type LimitSwitch } from "../src/agents/limit-switch-store"
import { engineNowOf } from "../src/agents/registry"
import { ltEngineOf } from "../src/daemon/ui/pages/wall-tree"
import type { EngineMove } from "../src/agents/sessions"

// Anis 2026-12-07: when Gemini is out, Coder spreads its work over the two
// Codex accounts and Claude, and the Hub shows the engine a run really used.
const NOW = 1_800_000_000_000
const room = (fullest: number): CliRoom => ({ installed: true, signedIn: true, reading: "ok", room: fullest < 1, fullest })
const base: LimitSwitch = { cli: true, mayDropModel: false, order: ["claude", "codex"], agents: { coder: { clis: ["claude", "codex"], accepted: [] } } }
const input = (ls: LimitSwitch) => ({ agentId: "coder", tier: "antigravity-cli", model: "gemini-4-neon-high", guarded: false, holdWindow: "gemini_seven_day", settings: ls, now: NOW })
const deps = (use: Record<string, number>): MoveDeps => ({ room: (c) => room(use[c] ?? 1), losses: () => [], full: () => false })

describe("decideMove with spread", () => {
  beforeEach(() => resetFullMarks())

  it("off: the first CLI in the owner's order with room, as before", () => {
    expect(decideMove(input(base), deps({ claude: 0.6, codex: 0.2 }))).toMatchObject({ kind: "move", cli: "claude" })
  })

  it("on: the least used CLI with room, and the log says so", () => {
    const d = decideMove(input({ ...base, spread: true }), deps({ claude: 0.6, codex: 0.2 }))
    expect(d).toMatchObject({ kind: "move", cli: "codex", move: { tier: "codex-cli", why: expect.stringContaining("spread: least used of claude, codex") } })
  })

  it("on: a tie keeps the owner's order; a CLI with no room is never picked", () => {
    expect(decideMove(input({ ...base, spread: true }), deps({ claude: 0.3, codex: 0.3 }))).toMatchObject({ cli: "claude" })
    expect(decideMove(input({ ...base, spread: true }), deps({ claude: 0.9, codex: 1 }))).toMatchObject({ cli: "claude" })
  })

  it("on: a pending agentx_node move is still used as asked", () => {
    const ls = { ...base, spread: true, pending: { coder: { cli: "claude" as const, reason: "asked", at: NOW } } }
    expect(decideMove(input(ls), deps({ claude: 0.8, codex: 0.1 }))).toMatchObject({ cli: "claude", pending: "used" })
  })

  it("the setting is read from cli-accounts.json only when true", () => {
    const isCli = (p: unknown): p is any => p === "claude" || p === "codex"
    expect(readLimitSwitch({ ...base, spread: true }, isCli)?.spread).toBe(true)
    expect(readLimitSwitch({ ...base, spread: "yes" }, isCli)?.spread).toBeUndefined()
  })
})

describe("turnEngine with spread (an Antigravity agent held on Gemini)", () => {
  beforeEach(() => resetFullMarks())
  const args = { agentId: "coder", tier: "antigravity-cli", model: "gemini-4-neon-high", channel: "a2a", chatId: "c1", guarded: false }
  const use = (engine: string, pct: number) => ({ engine, label: engine, account: "default", installed: true, signedIn: true, reading: "ok" as const, windows: [{ window: "seven_day", usedPercent: pct, resetsAt: null }], readAt: null, model: null })

  function make(over: Partial<TurnEngineDeps> = {}, move?: EngineMove, ls: LimitSwitch = { ...base, spread: true }) {
    const s = { move, ls: structuredClone(ls), log: [] as string[], used: [] as string[] }
    const d: TurnEngineDeps = {
      now: NOW,
      settings: () => s.ls,
      getMove: () => s.move,
      setMove: (m) => { s.move = m },
      endMove: () => { s.move = undefined },
      resumeId: () => undefined,
      ownHold: () => ({ window: "gemini_seven_day", why: "gemini_seven_day has 2% left" }),
      holdWindow: () => undefined,
      // The active Codex account is full; Claude at 60%.
      sensor: async () => ({ agent: "coder", checkedAt: "", current: {} as any, others: [use("claude-code", 60), use("codex-cli", 100)], switch: { accounts: {}, cli: "off" as const } }),
      losses: () => [],
      record: (fn) => fn(s.ls),
      rotated: () => {},
      log: (m) => { s.log.push(m) },
      codexAccounts: async () => [{ name: "codex-3", fullest: 0.15 }],
      useCodexAccount: (name) => { s.used.push(name) },
      ...over,
    }
    return { d, s }
  }

  it("Codex counts its least used account: the run goes there and that account is made active", async () => {
    const { d, s } = make()
    const r = await turnEngine(args, d)
    expect(r.move).toMatchObject({ tier: "codex-cli" })
    expect(s.used).toEqual(["codex-3"])
  })

  it("a move names every CLI it skipped and why (#3131)", async () => {
    const { d, s } = make({ losses: (t) => (t === "codex-cli" ? ["skill:wiki"] : []) })
    expect((await turnEngine(args, d)).move).toMatchObject({ tier: "claude-code" })
    expect(s.log.at(-1)).toContain("skipped codex: would lose skill:wiki (not ticked)")
  })

  it("without spread, only the active Codex account's reading counts (as before)", async () => {
    const { d, s } = make({}, undefined, base)
    expect((await turnEngine(args, d)).move).toMatchObject({ tier: "claude-code" })
    expect(s.used).toEqual([])
  })

  it("a moved chat starting a new session while still held is placed again", async () => {
    const old: EngineMove = { tier: "claude-code", model: "claude-opus-5-5", why: "antigravity held", at: NOW - 60_000 }
    const { d } = make({}, old)
    expect((await turnEngine(args, d)).move).toMatchObject({ tier: "codex-cli" })
  })

  it("a moved chat resuming its session stays where it is", async () => {
    const old: EngineMove = { tier: "claude-code", model: "claude-opus-5-5", why: "antigravity held", at: NOW - 60_000 }
    const { d } = make({ resumeId: (t) => (t === "claude-code" ? "s1" : undefined) }, old)
    expect((await turnEngine(args, d)).move).toEqual(old)
  })
})

describe("codexAccountsWithRoom", () => {
  beforeEach(() => resetCodexFullMarks())
  const state = (auto: boolean) => ({ codex: { profiles: [{ name: "codex-3", dir: "/x/c3" }], active: "default", auto } }) as any
  const reading = (u: number) => ({ windows: [{ window: "primary", utilization: u }], readAt: NOW, source: "files" }) as any

  it("least used first; the active one keeps first place within the margin", async () => {
    const read = async (dir: string) => reading(dir.endsWith("c3") ? 0.2 : 0.25)
    expect((await codexAccountsWithRoom({ now: NOW, state: state(true), read }))[0].name).toBe("default")
    const read2 = async (dir: string) => reading(dir.endsWith("c3") ? 0.2 : 0.2 + SPREAD_ACCOUNT_MARGIN + 0.05)
    expect((await codexAccountsWithRoom({ now: NOW, state: state(true), read: read2 }))[0].name).toBe("codex-3")
  })

  it("leaves out full, marked or unread accounts; with auto off only the active one counts", async () => {
    markCodexAccountFull("codex-3", NOW)
    const read = async () => reading(0.1)
    expect((await codexAccountsWithRoom({ now: NOW, state: state(true), read })).map((x) => x.name)).toEqual(["default"])
    resetCodexFullMarks()
    expect((await codexAccountsWithRoom({ now: NOW, state: state(false), read })).map((x) => x.name)).toEqual(["default"])
    expect(await codexAccountsWithRoom({ now: NOW, state: state(true), read: async () => reading(1) })).toEqual([])
    expect(await codexAccountsWithRoom({ now: NOW, state: state(true), read: async () => null })).toEqual([])
  })
})

describe("the engine a run really used", () => {
  const def = { tier: "antigravity-cli" as const, model: "gemini-4-neon-high" }
  const t = (tier: string, model: string, ms: number) => ({ startedAt: new Date(ms), engine: { tier, model, moved: "antigravity held (gemini_seven_day)" } })

  it("engineNowOf: the newest run going, else the latest run; nothing when it matches the configured one", () => {
    expect(engineNowOf(def, [t("codex-cli", "gpt-6.2-astra", 1), t("claude-code", "claude-opus-5-5", 2)]).engineNow).toMatchObject({ tier: "claude-code" })
    expect(engineNowOf(def, [], { tier: "claude-code", model: "claude-opus-5-5" }).engineNow).toMatchObject({ tier: "claude-code" })
    expect(engineNowOf(def, [], { tier: "antigravity-cli", model: "gemini-4-neon-high" })).toEqual({})
    expect(engineNowOf(def, [])).toEqual({})
  })

  it("ltEngineOf: a run's own engine first, then the agent's latest, then the configured one", () => {
    const a = { ...def, engineNow: { tier: "claude-code", model: "claude-opus-5-5" } }
    expect(ltEngineOf(a, { engine: { tier: "codex-cli", model: "gpt-6.2-astra", moved: "x" } })).toEqual({ tier: "codex-cli", model: "gpt-6.2-astra", moved: "x" })
    expect(ltEngineOf(a)).toEqual({ tier: "claude-code", model: "claude-opus-5-5" })
    expect(ltEngineOf(def)).toEqual({ tier: "antigravity-cli", model: "gemini-4-neon-high" })
  })
})

vi.restoreAllMocks()
