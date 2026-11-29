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
vi.mock("../src/agents/edge-routing", async (importOriginal) => {
  const real: any = await importOriginal()
  return {
    ...real, edgeSeatOn: () => true,
    routeTaskEdge: async () => ({ upgraded: false, subagents: false, needsEdge: 0.1, subagentsHelp: 0.1, reason: "keep", seat: "answered" }),
  }
})
vi.mock("../src/agents/rotation-memo", () => ({
  extractRotationMemo: async () => ({ memo: undefined, reason: "test", durationMs: 0 }),
}))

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
