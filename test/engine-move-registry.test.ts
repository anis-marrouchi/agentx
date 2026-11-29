import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { mkdtempSync, rmSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"

// #2351 PR 3: a chat moved to another CLI stays there (review 7258031528
// blocker 2), and a guarded turn inside it runs on claude-code without
// touching the moved session (C2, C7). A real AgentRegistry, the runtime
// and the edge seat mocked.

const calls = vi.hoisted(() => [] as Array<{ tier: string; model?: string; resume?: string; autonomy?: string }>)
vi.mock("../src/agents/runtime", async (importOriginal) => {
  const real: any = await importOriginal()
  return {
    ...real,
    executeTask: (def: any, task: any, _p: any, _d: any, _h: string, resumeSessionId?: string) => {
      calls.push({ tier: def.tier, model: task.model, resume: resumeSessionId, autonomy: task.autonomy })
      const n = calls.length
      return Promise.resolve(def.tier === "codex-cli"
        ? { content: "ok", duration: 1, codexSessionId: resumeSessionId ?? `codex-new-${n}`, billedModel: task.model }
        : { content: "ok", duration: 1, claudeSessionId: resumeSessionId ?? `claude-new-${n}`, billedModel: "claude-opus-5-5" })
    },
  }
})
const edge = vi.hoisted(() => ({ up: false }))
vi.mock("../src/agents/edge-routing", async (importOriginal) => {
  const real: any = await importOriginal()
  return {
    ...real, edgeSeatOn: () => true,
    routeTaskEdge: async () => edge.up
      ? { upgraded: true, model: "claude-opus-5-5", subagents: false, needsEdge: 0.9, subagentsHelp: 0.1, reason: "hard", seat: "answered" }
      : { upgraded: false, subagents: false, needsEdge: 0.1, subagentsHelp: 0.1, reason: "keep", seat: "answered" },
  }
})
vi.mock("../src/agents/rotation-memo", () => ({
  extractRotationMemo: async () => ({ memo: undefined, reason: "test", durationMs: 0 }),
}))
// The switch is on for ops; the Claude gate holds while `held.on`.
// `held.opus`: only Opus is held (seven_day_opus), Codex is full, may drop model (S2).
const held = vi.hoisted(() => ({ on: false, opus: false }))
vi.mock("../src/agents/cli-accounts", async (importOriginal) => {
  const real: any = await importOriginal()
  return {
    ...real,
    readCliAccounts: () => ({ limitSwitch: { cli: true, mayDropModel: held.opus, order: ["codex"], agents: { ops: { clis: ["codex"], accepted: [] } } } }),
    changeLimitSwitch: () => ({}),
  }
})
vi.mock("../src/agents/claude-code-quota", async (importOriginal) => {
  const real: any = await importOriginal()
  return {
    ...real,
    preflightQuotaGate: (...a: any[]) => held.on || (held.opus && /opus/.test(String(a[2])))
      ? { abort: true, reason: "provider_rate_limit", message: "held", usage: {} }
      : real.preflightQuotaGate(...a),
    activeProviderHold: (...a: any[]) => held.opus && /opus/.test(String(a[1]))
      ? { window: "seven_day_opus" }
      : real.activeProviderHold(...a),
  }
})
vi.mock("../src/node-env/run-sensor", async (importOriginal) => {
  const real: any = await importOriginal()
  return {
    ...real,
    runSensor: async () => ({ others: [{ engine: "codex-cli", installed: true, signedIn: true, reading: "ok", windows: [{ window: "primary", usedPercent: held.opus ? 100 : 5, resetsAt: null }] }] }),
  }
})

import { AgentRegistry } from "../src/agents/registry"
import { daemonConfigSchema } from "../src/daemon/config"
import { getEventBus } from "../src/events/bus"

const MIN = 60_000
const CODEX = "gpt-6.2-astra"
const move = { tier: "codex-cli", model: CODEX, why: "claude plan window used up", at: Date.now() }

let dir: string
let rotations: any[]
const prevCwd = process.cwd()
const listen = (p: any) => { rotations.push(p) }

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "agentx-engine-move-"))
  process.chdir(dir)
  calls.length = 0
  rotations = []
  held.on = false
  held.opus = false
  edge.up = false
  getEventBus().on("session:rotated", listen)
})
afterEach(() => {
  getEventBus().off("session:rotated", listen)
  process.chdir(prevCwd)
  rmSync(dir, { recursive: true, force: true })
})

function registry(): AgentRegistry {
  const config = daemonConfigSchema.parse({
    jobState: { enabled: false },
    node: { id: "test", name: "test" },
    agents: { ops: { name: "Ops", tier: "claude-code", workspace: dir, model: "claude-opus-5-5" } },
  })
  return new AgentRegistry(config, () => {})
}

/** A chat moved to Codex, with a Codex session on the Codex model, idle for `idleMs`. */
function moved(r: AgentRegistry, idleMs: number) {
  const sessions = (r as any).sessions
  sessions.addUserMessage("ops", "telegram", "chat-1", "Sam", "earlier question")
  sessions.setEngineMove("ops", "telegram", "chat-1", move)
  sessions.setCodexSessionId("ops", "telegram", "chat-1", "codex-1", CODEX)
  sessions.getSession("ops", "telegram", "chat-1").updatedAt = new Date(Date.now() - idleMs).toISOString()
  return sessions
}

const turn = (r: AgentRegistry, extra: Record<string, unknown> = {}) =>
  r.execute({ message: "hello", agentId: "ops", context: { channel: "telegram", chatId: "chat-1", sender: "Sam" }, ...extra } as any)

describe("a chat moved to another CLI (#2351)", () => {
  it("warm and cold turns run on the moved CLI and resume its session, with no model rotation", async () => {
    for (const idle of [5 * MIN, 90 * MIN]) {
      calls.length = 0
      rotations.length = 0
      const r = registry()
      const sessions = moved(r, idle)
      await turn(r)
      expect(calls[0]).toMatchObject({ tier: "codex-cli", resume: "codex-1" })
      expect(rotations.filter((p) => p.reason === "model")).toHaveLength(0)
      expect(sessions.getEngineMove("ops", "telegram", "chat-1")).toEqual(move)
    }
  })

  it("three turns in a row stay on the moved CLI", async () => {
    const r = registry()
    moved(r, 5 * MIN)
    await turn(r); await turn(r); await turn(r)
    expect(calls.map((c) => c.tier)).toEqual(["codex-cli", "codex-cli", "codex-cli"])
  })

  it("a guarded turn runs on claude-code fresh, and the next moved turn still resumes Codex (C2, C7)", async () => {
    const r = registry()
    const sessions = moved(r, 5 * MIN)
    await turn(r, { autonomy: "report" })
    expect(calls[0]).toMatchObject({ tier: "claude-code", resume: undefined, autonomy: "report" })
    expect(sessions.getClaudeSessionId("ops", "telegram", "chat-1")).toBeUndefined()
    expect(sessions.getSessionModel("ops", "telegram", "chat-1")).toBe(CODEX)
    expect(sessions.getCodexSessionId("ops", "telegram", "chat-1")).toBe("codex-1")
    await turn(r)
    expect(calls[1]).toMatchObject({ tier: "codex-cli", resume: "codex-1" })
    expect(rotations.filter((p) => p.reason === "model")).toHaveLength(0)
  })
})

describe("the move itself (#2351)", () => {
  it("a held Claude start after idle moves the chat to Codex, with no memo and no model rotation", async () => {
    held.on = true
    const r = registry()
    const sessions = (r as any).sessions
    sessions.addUserMessage("ops", "telegram", "chat-1", "Sam", "earlier question")
    sessions.setClaudeSessionId("ops", "telegram", "chat-1", "claude-1", "claude-opus-5-5")
    sessions.getSession("ops", "telegram", "chat-1").updatedAt = new Date(Date.now() - 24 * 60 * MIN).toISOString()
    await turn(r)
    expect(calls[0]).toMatchObject({ tier: "codex-cli", resume: undefined, model: CODEX })
    expect(sessions.getEngineMove("ops", "telegram", "chat-1")).toMatchObject({ tier: "codex-cli", model: CODEX })
    expect(rotations.map((p) => p.reason)).toContain("engine-move")
    expect(rotations.filter((p) => p.reason === "model")).toHaveLength(0)
    // The next turn resumes the Codex session it started.
    await turn(r)
    expect(calls[1]).toMatchObject({ tier: "codex-cli", resume: "codex-new-1" })
  })

  it("a gate that passes keeps the chat on Claude", async () => {
    const r = registry()
    await turn(r)
    expect(calls[0].tier).toBe("claude-code")
    expect((r as any).sessions.getEngineMove("ops", "telegram", "chat-1")).toBeUndefined()
  })
})

describe("S2 drop lasts while the hold lasts (#2351 review B2)", () => {
  it("warm and cold turns stay on the smaller model, an edge upgrade does not override the drop; back up when the hold ends", async () => {
    held.opus = true
    const r = registry()
    const sessions = (r as any).sessions
    await turn(r)
    expect(calls[0]).toMatchObject({ tier: "claude-code", model: "claude-sonnet-5-5", resume: undefined })
    edge.up = true
    await turn(r)
    sessions.getSession("ops", "telegram", "chat-1").updatedAt = new Date(Date.now() - 90 * MIN).toISOString()
    await turn(r)
    expect(calls.slice(1).map((c) => [c.model, c.resume])).toEqual([["claude-sonnet-5-5", "claude-new-1"], ["claude-sonnet-5-5", "claude-new-1"]])
    expect(rotations.filter((p) => p.reason === "model")).toHaveLength(0)
    // The hold ends: the next cold turn goes back to the agent's model.
    held.opus = false
    edge.up = false
    sessions.getSession("ops", "telegram", "chat-1").updatedAt = new Date(Date.now() - 90 * MIN).toISOString()
    await turn(r)
    expect(calls[3]).toMatchObject({ tier: "claude-code", model: "claude-opus-5-5", resume: undefined })
  })
})
