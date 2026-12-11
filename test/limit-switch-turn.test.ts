import { beforeEach, describe, expect, it, vi } from "vitest"
import { roomOf, turnEngine, type TurnEngineDeps } from "../src/agents/limit-switch-turn"
import { markCliFull, resetFullMarks } from "../src/agents/limit-switch"
import { MIN_STAY_MS } from "../src/agents/account-auto-switch"
import type { LimitSwitch } from "../src/agents/limit-switch-store"
import type { EngineMove } from "../src/agents/sessions"

// #2351 PR 3: keep, end or make a chat's CLI move once per turn.
const NOW = 1_800_000_000_000
const args = { agentId: "ops", tier: "claude-code", model: "claude-opus-5-5", channel: "telegram", chatId: "c1", guarded: false }
const codexUse = { engine: "codex-cli", label: "Codex", account: "default", installed: true, signedIn: true, reading: "ok" as const, windows: [{ window: "primary", usedPercent: 20, resetsAt: null }], readAt: null, model: "gpt-6.2-astra" }
const on: LimitSwitch = { cli: true, mayDropModel: false, order: ["codex"], agents: { ops: { clis: ["codex"], accepted: [] } } }

function deps(over: Partial<TurnEngineDeps> = {}, state: { move?: EngineMove; ls?: LimitSwitch } = {}) {
  const s = { move: state.move, ls: structuredClone(state.ls ?? on), log: [] as string[], rotated: [] as string[] }
  const sensor = vi.fn(async () => ({ agent: "ops", checkedAt: "", current: {} as any, others: [codexUse], switch: { accounts: {}, cli: "off" as const } }))
  const d: TurnEngineDeps = {
    now: NOW,
    settings: () => s.ls,
    getMove: () => s.move,
    setMove: (m) => { s.move = m },
    endMove: () => { s.move = undefined },
    resumeId: () => undefined,
    ownHold: () => ({ window: "five_hour" }),
    holdWindow: () => undefined,
    sensor,
    losses: () => [],
    record: (fn) => fn(s.ls),
    rotated: (r) => { s.rotated.push(r) },
    log: (m) => { s.log.push(m) },
    ...over,
  }
  return { d, s, sensor }
}

describe("turnEngine", () => {
  beforeEach(() => resetFullMarks())

  it("a held cold start moves to Codex, records the last move per agent, no token or folder in it", async () => {
    const { d, s } = deps()
    const r = await turnEngine(args, d)
    expect(r.move).toMatchObject({ tier: "codex-cli", model: "gpt-6.2-astra", at: NOW })
    expect(s.move).toEqual(r.move)
    expect(s.rotated).toEqual(["engine-move"])
    expect(s.ls.lastMove?.ops).toMatchObject({ from: "claude", to: "codex", at: NOW })
    expect(JSON.stringify([s.ls, s.log])).not.toMatch(/token|\/Users|\/home/i)
  })

  it("costs nothing when the switch is off or the agent is not ticked: no gate, no sensor", async () => {
    for (const ls of [{ ...on, cli: false }, { ...on, agents: {} }]) {
      const ownHold = vi.fn(() => ({}))
      const { d, sensor } = deps({ ownHold }, { ls })
      expect(await turnEngine(args, d)).toEqual({})
      expect(ownHold).not.toHaveBeenCalled()
      expect(sensor).not.toHaveBeenCalled()
    }
  })

  it("a resumable Claude session or a gate that passes does not move", async () => {
    expect((await turnEngine(args, deps({ resumeId: () => "claude-1" }).d)).move).toBeUndefined()
    expect((await turnEngine(args, deps({ ownHold: () => null }).d)).move).toBeUndefined()
  })

  it("a moved chat stays while it resumes its CLI, or within the stay", async () => {
    const move = { tier: "codex-cli", model: "gpt-6.2-astra", why: "x", at: NOW - 60_000 }
    expect((await turnEngine(args, deps({ resumeId: () => "codex-1" }, { move }).d)).move).toEqual(move)
    expect((await turnEngine(args, deps({ ownHold: () => null }, { move }).d)).move).toEqual(move)
  })

  it("returns to Claude on a new session after the stay when Claude has room (engine-return)", async () => {
    const move = { tier: "codex-cli", model: "gpt-6.2-astra", why: "x", at: NOW - MIN_STAY_MS }
    const { d, s } = deps({ ownHold: () => null }, { move })
    expect(await turnEngine(args, d)).toEqual({})
    expect(s.move).toBeUndefined()
    expect(s.rotated).toEqual(["engine-return"])
  })

  it("a moved-to CLI marked full by a rate_limit ends the move and the rule runs again (C4, S4)", async () => {
    markCliFull("codex", NOW)
    const move = { tier: "codex-cli", model: "gpt-6.2-astra", why: "x", at: NOW - 60_000 }
    const { d, s } = deps({ resumeId: (t) => (t === "codex-cli" ? "codex-1" : undefined) }, { move })
    const r = await turnEngine(args, d)
    expect(r.move).toBeUndefined()
    expect(s.rotated).toEqual(["engine-return"])
    expect(s.log.some((l) => l.includes("codex: hit its own limit lately"))).toBe(true)
  })

  it("switch turned off: back at the next new session, kept while it resumes", async () => {
    const move = { tier: "codex-cli", model: "gpt-6.2-astra", why: "x", at: NOW - 60_000 }
    const off = { ...on, cli: false }
    expect((await turnEngine(args, deps({ resumeId: (t) => (t === "codex-cli" ? "codex-1" : undefined) }, { move, ls: off }).d)).move).toEqual(move)
    const { d, s } = deps({}, { move, ls: off })
    expect(await turnEngine(args, d)).toEqual({})
    expect(s.rotated).toEqual(["engine-return"])
  })

  it("a guarded turn changes nothing", async () => {
    const move = { tier: "codex-cli", model: "gpt-6.2-astra", why: "x", at: NOW - MIN_STAY_MS * 2 }
    const { d, s } = deps({ ownHold: () => null }, { move })
    expect((await turnEngine({ ...args, guarded: true }, d)).move).toEqual(move)
    expect(s.move).toEqual(move)
    expect(s.rotated).toEqual([])
  })

  it("a used pending move is cleared; S2 drop comes back when no CLI has room", async () => {
    const withPending = { ...on, pending: { ops: { cli: "codex" as const, reason: "owner", at: NOW - 1000 } } }
    const a = deps({}, { ls: withPending })
    await turnEngine(args, a.d)
    expect(a.s.ls.pending?.ops).toBeUndefined()
    const full = { ...codexUse, windows: [{ window: "primary", usedPercent: 100, resetsAt: null }] }
    const b = deps({ ownHold: () => ({ window: "seven_day_opus" }), sensor: async () => ({ others: [full] } as any) }, { ls: { ...on, mayDropModel: true } })
    expect(await turnEngine(args, b.d)).toEqual({ dropModel: "claude-sonnet-5-5" })
  })
})

describe("pending agentx_node move without a hold (#2351 review B1)", () => {
  beforeEach(() => resetFullMarks())
  const pendingAt = (at: number) => ({ ...on, mayDropModel: true, pending: { ops: { cli: "codex" as const, reason: "owner asked", at } } })

  it("the next new run uses it up even when Claude has room", async () => {
    const { d, s } = deps({ ownHold: () => null }, { ls: pendingAt(NOW - 1000) })
    const r = await turnEngine(args, d)
    expect(r.move).toMatchObject({ tier: "codex-cli", why: "agentx_node move: owner asked" })
    expect(s.ls.pending?.ops).toBeUndefined()
    expect(s.rotated).toEqual(["engine-move"])
  })

  it("an expired one is cleared on a new run that is not held, with a log line", async () => {
    const { d, s } = deps({ ownHold: () => null }, { ls: pendingAt(NOW - 61 * 60_000) })
    expect(await turnEngine(args, d)).toEqual({})
    expect(s.ls.pending?.ops).toBeUndefined()
    expect(s.log.join("\n")).toMatch(/expired/)
  })

  it("refused without a hold: no move to another CLI and no model drop", async () => {
    const full = { ...codexUse, windows: [{ window: "primary", usedPercent: 100, resetsAt: null }] }
    const { d, s } = deps({ ownHold: () => null, sensor: async () => ({ others: [full] } as any) }, { ls: pendingAt(NOW - 1000) })
    expect(await turnEngine(args, d)).toEqual({})
    expect(s.ls.pending?.ops).toBeUndefined()
    expect(s.log.join("\n")).toMatch(/refused/)
  })

  it("a resumed run leaves a pending move for the next new run", async () => {
    const { d, s } = deps({ ownHold: () => null, resumeId: () => "claude-1" }, { ls: pendingAt(NOW - 1000) })
    expect(await turnEngine(args, d)).toEqual({})
    expect(s.ls.pending?.ops).toBeDefined()
  })
})

describe("S2 drop on resumed turns (#2351 review B2)", () => {
  it("kept while the model's own window is held, gone when it ends; read only, no gate", async () => {
    const ownHold = vi.fn(() => null)
    const ls = { ...on, mayDropModel: true }
    const a = deps({ resumeId: () => "claude-1", ownHold, holdWindow: () => "seven_day_opus" }, { ls })
    expect(await turnEngine(args, a.d)).toEqual({ dropModel: "claude-sonnet-5-5" })
    const b = deps({ resumeId: () => "claude-1", ownHold, holdWindow: () => undefined }, { ls })
    expect(await turnEngine(args, b.d)).toEqual({})
    const c = deps({ resumeId: () => "claude-1", ownHold, holdWindow: () => "five_hour" }, { ls })
    expect(await turnEngine(args, c.d)).toEqual({})
    expect(ownHold).not.toHaveBeenCalled()
  })
})

describe("roomOf", () => {
  it("room only with a reading and every window under 100%", () => {
    expect(roomOf(codexUse as any).room).toBe(true)
    expect(roomOf({ ...codexUse, windows: [{ window: "w", usedPercent: 100, resetsAt: null }] } as any).room).toBe(false)
    expect(roomOf({ ...codexUse, reading: "none" } as any).room).toBe(false)
    expect(roomOf(undefined).reading).toBe("unread")
  })
})

describe("an agent on Antigravity (#3071 guard)", () => {
  const agyArgs = { ...args, tier: "antigravity-cli", model: "gemini-4-neon-high" }
  const claudeUse = { engine: "claude-code", label: "Claude", account: "default", installed: true, signedIn: true, reading: "ok" as const, windows: [{ window: "five_hour", usedPercent: 30, resetsAt: null }], readAt: null, model: "claude-opus-5-5" }
  const toClaude: LimitSwitch = { cli: true, mayDropModel: false, order: ["claude"], agents: { ops: { clis: ["claude"], accepted: [] } } }
  const sensor = async () => ({ agent: "ops", checkedAt: "", current: {} as any, others: [claudeUse], switch: { accounts: {}, cli: "off" as const } })

  it("near a Gemini limit, a resumed turn moves to Claude on the same class, and the log says why", async () => {
    const { d, s } = deps({ sensor, resumeId: () => "agy-1", ownHold: async () => ({ window: "gemini_five_hour", why: "gemini_five_hour has 18% left" }) }, { ls: toClaude })
    const r = await turnEngine(agyArgs, d)
    expect(r.move).toMatchObject({ tier: "claude-code", model: "claude-opus-5-5" })
    expect(s.ls.lastMove?.ops).toMatchObject({ from: "antigravity", to: "claude" })
    expect(s.log.join("\n")).toMatch(/antigravity-cli held: gemini_five_hour has 18% left/)
  })

  it("with room, it stays; with the switch off it is not even read", async () => {
    expect((await turnEngine(agyArgs, deps({ sensor, ownHold: async () => null }, { ls: toClaude }).d)).move).toBeUndefined()
    const ownHold = vi.fn(async () => ({ why: "x" }))
    expect(await turnEngine(agyArgs, deps({ sensor, ownHold }, { ls: { ...toClaude, cli: false } }).d)).toEqual({})
    expect(ownHold).not.toHaveBeenCalled()
  })

  it("a moved chat comes back only when the stricter back check passes", async () => {
    const move = { tier: "claude-code", model: "claude-opus-5-5", why: "x", at: NOW - MIN_STAY_MS }
    const ownHold = vi.fn(async (back?: boolean) => (back ? { why: "not enough room to come back" } : null))
    const { d, s } = deps({ sensor, ownHold }, { move, ls: toClaude })
    expect((await turnEngine(agyArgs, d)).move).toEqual(move)
    expect(ownHold).toHaveBeenCalledWith(true)
    expect(s.rotated).toEqual([])
  })
})

// #2891: the Codex trial gate, asked on a cold start on claude-code.
describe("turnEngine codex trial", () => {
  beforeEach(() => resetFullMarks())
  const free = { ownHold: () => null }
  const pick = (codex: boolean, move: boolean) => async () => ({ codex, move, why: codex ? "not UI work" : "the message names \"ui\"" })

  it("active and not UI: moves to Codex for this session, even with the switch off", async () => {
    const { d, s } = deps({ ...free, codexTrial: pick(true, true) }, { ls: { ...on, cli: false } })
    const r = await turnEngine(args, d)
    expect(r.move).toMatchObject({ tier: "codex-cli", model: "gpt-6.2-astra", why: "codex trial: not UI work" })
    expect(s.rotated).toEqual(["engine-move"])
  })

  it("shadow only logs; UI work stays on Claude; a resumed session is not asked", async () => {
    const a = deps({ ...free, codexTrial: pick(true, false) })
    expect(await turnEngine(args, a.d)).toEqual({})
    expect(a.s.log.join("\n")).toMatch(/shadow\): would move to codex/)
    const b = deps({ ...free, codexTrial: pick(false, false) })
    expect(await turnEngine(args, b.d)).toEqual({})
    expect(b.s.log.join("\n")).toMatch(/stays on claude/)
    const codexTrial = vi.fn(pick(true, true))
    expect(await turnEngine(args, deps({ ...free, resumeId: () => "claude-1", codexTrial }).d)).toEqual({})
    expect(codexTrial).not.toHaveBeenCalled()
  })

  it("Codex at its limit or a failing gate keeps the run on Claude", async () => {
    markCliFull("codex", NOW)
    expect((await turnEngine(args, deps({ ...free, codexTrial: pick(true, true) }).d)).move).toBeUndefined()
    resetFullMarks()
    const boom = async () => { throw new Error("x") }
    expect((await turnEngine(args, deps({ ...free, codexTrial: boom }).d)).move).toBeUndefined()
  })

  it("a trial move stays while its session resumes and ends at the next new session", async () => {
    const move = { tier: "codex-cli", model: "gpt-6.2-astra", why: "codex trial: not UI work", at: NOW - 60_000 }
    expect((await turnEngine(args, deps({ ...free, resumeId: (t) => t === "codex-cli" ? "codex-1" : undefined }, { move }).d)).move).toEqual(move)
    const { d, s } = deps({ ...free, codexTrial: pick(false, false) }, { move })
    expect(await turnEngine(args, d)).toEqual({})
    expect(s.move).toBeUndefined()
    expect(s.rotated).toEqual(["engine-return"])
  })
})
