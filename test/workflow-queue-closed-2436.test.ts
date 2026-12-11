import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { mkdtempSync, rmSync } from "fs"
import { tmpdir } from "os"
import { join, resolve } from "path"
import { RunStore, WorkflowDispatcher, WorkflowStore, workflowSchema, type AgentExecuteRequest, type AgentExecuteResponse } from "../src/workflows"
import { TimerService } from "../src/workflows/timers"
import { waitingOn } from "../src/workflows/follow-up"

// #2436 — an agent step still in the node queue when the daemon stops is
// refused before its turn starts. The run pauses there (not failed), and
// the next daemon's start-up recovery runs the step once more.

let dir: string
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "agentx-wf-2436-")) })
afterEach(() => { rmSync(dir, { recursive: true, force: true }) })

async function until(fn: () => boolean, ms = 3000): Promise<void> {
  const end = Date.now() + ms
  while (!fn() && Date.now() < end) await new Promise((r) => setTimeout(r, 10))
}

/** One daemon: its agents answer, or refuse every turn as a closing queue does. */
function daemon(closing: boolean, prompts: string[]) {
  const store = new WorkflowStore({ baseDir: dir })
  store.save(workflowSchema.parse({
    id: "release", title: "Release",
    nodes: [
      { id: "start", type: "trigger.manual", config: {} },
      { id: "notes", type: "agent", config: { agentId: "builder", prompt: "Write the notes" } },
      { id: "done", type: "end", config: {} },
    ],
    edges: [{ from: "start", to: "notes" }, { from: "notes", to: "done" }],
  }))
  const runs = new RunStore({ baseDir: dir, nodeId: "node-a" })
  const dispatcher = new WorkflowDispatcher({
    store, runs, nodeId: "node-a", timers: new TimerService({ baseDir: resolve(dir, "_t") }), channels: {},
    agents: {
      execute: async (req: AgentExecuteRequest): Promise<AgentExecuteResponse> => {
        prompts.push(req.message)
        if (closing) return { content: "", error: 'Agent "builder" not started: the daemon is restarting', errorKind: "interrupted", queueClosed: true }
        return { content: "fine" }
      },
    },
  })
  return { dispatcher, runs }
}

describe("a workflow step the restart refused before it started", () => {
  it("pauses the run, and the next daemon runs the step once and finishes", async () => {
    const prompts: string[] = []
    const old = daemon(true, prompts)
    const { run } = await old.dispatcher.startRun({ workflowId: "release", meta: { followUp: false } })
    await until(() => old.runs.get(run!.id)?.status !== "running")
    const paused = old.runs.get(run!.id)!
    expect(paused.status).toBe("paused")
    expect(paused.pausedAt).toEqual({ kind: "queueClosed", nodeId: "notes", agentId: "builder" })
    expect(paused.history.some((h) => h.status === "failed")).toBe(false)
    expect(waitingOn(paused)).toMatch(/next daemon start/)

    await new Promise((r) => setTimeout(r, 5))
    const next = daemon(false, prompts)
    expect(await next.dispatcher.recoverStuckRuns()).toMatchObject({ walked: 1 })
    await until(() => next.runs.get(run!.id)?.status === "completed")
    const final = next.runs.get(run!.id)!
    expect(final.status).toBe("completed")
    expect(prompts).toEqual(["Write the notes", "Write the notes"])
    // A second recovery pass finds nothing to run again.
    expect(await next.dispatcher.recoverStuckRuns()).toEqual({ walked: 0, parents: 0, held: 0 })
    expect(prompts).toHaveLength(2)
  })

  it("the owner's resume runs the step again too", async () => {
    const prompts: string[] = []
    const old = daemon(true, prompts)
    const { run } = await old.dispatcher.startRun({ workflowId: "release", meta: { followUp: false } })
    await until(() => old.runs.get(run!.id)?.status === "paused")
    const next = daemon(false, prompts)
    expect(await next.dispatcher.resumeRun(run!.id)).toMatchObject({ ok: true, action: expect.stringMatching(/runs again/) })
    await until(() => next.runs.get(run!.id)?.status === "completed")
    expect(next.runs.get(run!.id)!.status).toBe("completed")
  })
})
