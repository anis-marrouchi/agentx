import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { mkdtempSync, rmSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"

// #2891 cut 2: a job wake the job → model table moves to a smaller model
// gets the lean line; the hand-over (job-full) runs on the agent's model.

const calls = vi.hoisted(() => [] as Array<{ model?: string; turnNote?: string }>)
// A run that states its job with the tool, while it runs (cut 2b).
const during = vi.hoisted(() => ({ fn: undefined as undefined | ((task: any) => void) }))
vi.mock("../src/agents/runtime", async (importOriginal) => {
  const real: any = await importOriginal()
  return {
    ...real,
    executeTask: (_def: any, task: any) => {
      calls.push({ model: task.model, turnNote: task.turnNote })
      during.fn?.(task)
      return Promise.resolve({ content: "ok", duration: 1, claudeSessionId: `native-${calls.length}` })
    },
  }
})
vi.mock("../src/agents/edge-routing", async (importOriginal) => {
  const real: any = await importOriginal()
  return { ...real, edgeSeatOn: () => false }
})
vi.mock("../src/agents/rotation-memo", () => ({
  extractRotationMemo: async () => ({ memo: undefined, reason: "test", durationMs: 0 }),
}))

import { AgentRegistry } from "../src/agents/registry"
import { daemonConfigSchema } from "../src/daemon/config"
import { markWake, markWakeKind, type WakeKind } from "../src/jobs/wake"
import { pickupContext } from "../src/requests/tracker"

const AGENT = "claude-opus-5-5"
const ROW = "claude-sonnet-5-5"

let dir: string
const prevCwd = process.cwd()
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "agentx-lean-wake-"))
  process.chdir(dir)
  calls.length = 0
  during.fn = undefined
})
afterEach(() => {
  process.chdir(prevCwd)
  rmSync(dir, { recursive: true, force: true })
})

function registry(rows: unknown[]): AgentRegistry {
  const config = daemonConfigSchema.parse({
    jobState: { enabled: false },
    node: { id: "test", name: "test" },
    agents: { coder: { name: "Coder", tier: "claude-code", workspace: dir, model: AGENT } },
    decisions: { routing: { jobModels: rows } },
  })
  return new AgentRegistry(config, () => {})
}

const wakeRun = (r: AgentRegistry, kind: WakeKind) =>
  r.execute({
    message: "[agentx:job-wake id=job-1] continue",
    agentId: "coder",
    context: markWakeKind(markWake({ channel: "a2a", chatId: "pm", sender: "system:job-wake" }, "job-1"), kind),
  } as any)

const ROWS = [{ channel: "a2a", job: "wake:job", model: ROW }]

describe("lean job wakes through the registry (#2891 cut 2)", () => {
  it("a job wake on a wake:job row runs on the row's model with the lean line", async () => {
    await wakeRun(registry(ROWS), "job")
    expect(calls[0].model).toBe(ROW)
    expect(calls[0].turnNote).toContain("[Lean wake]")
    expect(calls[0].turnNote).toContain("[full run]")
  })

  it("the hand-over (job-full) runs on the agent's own model, with no lean line", async () => {
    await wakeRun(registry(ROWS), "job-full")
    expect(calls[0].model).toBe(AGENT)
    expect(calls[0].turnNote ?? "").not.toContain("[Lean wake]")
  })

  it("with no row, a job wake is as before: the agent's model, no lean line", async () => {
    await wakeRun(registry([]), "job")
    expect(calls[0].model).toBe(AGENT)
    expect(calls[0].turnNote ?? "").not.toContain("[Lean wake]")
  })
})

// #2891 cut 2b: the same for the request wakes a row moves.
const requestWake = (r: AgentRegistry, kind: WakeKind) =>
  r.execute({
    message: "[agentx:plan-nudge id=prm-1 step=2] Step 2 has been quiet.",
    agentId: "coder",
    context: markWakeKind(pickupContext("prm-1"), kind),
  } as any)

const REQUEST_ROWS = [{ channel: "requests", job: "wake:plan-nudge", model: ROW }]

describe("lean request wakes through the registry (#2891 cut 2b)", () => {
  it("a plan-nudge on a wake:plan-nudge row runs on the row's model with the lean line", async () => {
    await requestWake(registry(REQUEST_ROWS), "plan-nudge")
    expect(calls[0].model).toBe(ROW)
    expect(calls[0].turnNote).toContain("[Lean wake]")
  })

  it("its hand-over (plan-nudge-full) runs on the agent's own model, with no lean line", async () => {
    await requestWake(registry(REQUEST_ROWS), "plan-nudge-full")
    expect(calls[0].model).toBe(AGENT)
    expect(calls[0].turnNote ?? "").not.toContain("[Lean wake]")
  })

  it("a state given with the tool in a chat the registry does not check comes back with the answer", async () => {
    const r = registry(REQUEST_ROWS)
    during.fn = (task) => { r.recordJobState(task.runningTaskId, { state: "continue", left: "fix the test [full run]" }) }
    const res = await requestWake(r, "plan-nudge")
    expect(res.jobState).toEqual({ state: "continue", left: "fix the test [full run]" })
  })
})
