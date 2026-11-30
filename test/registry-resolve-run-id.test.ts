import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { AgentRegistry } from "../src/agents/registry"
import { daemonConfigSchema } from "../src/daemon/config"
import { newEventId } from "../src/intent/ulid"

// The Hub's Task page names a run by its trace id (the request's run link);
// the node keeps it by its run id. resolveRunId turns the one into the
// other, for a run going now and for one saved (#2101 R18, live failure
// on the Mac 11-30: /api/task/history answered 404 for a trace id).

let dir: string
const prevCwd = process.cwd()
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "agentx-run-id-")); process.chdir(dir) })
afterEach(() => { process.chdir(prevCwd); rmSync(dir, { recursive: true, force: true }) })

function registry(): AgentRegistry {
  const config = daemonConfigSchema.parse({
    jobState: { enabled: false },
    node: { id: "test", name: "test" },
    agents: { "devops-agent": { name: "DevOps", tier: "claude-code", workspace: dir } },
  })
  return new AgentRegistry(config, () => {})
}

/** A saved record, filed like persistTaskRecord does: by the day it ended. */
function save(id: string, extra: Record<string, unknown> = {}): void {
  const ended = new Date(Number(id.split("-")[0]) + 30_000).toISOString()
  const day = join(dir, ".agentx", "task-history", "devops-agent", ended.slice(0, 10))
  mkdirSync(day, { recursive: true })
  writeFileSync(join(day, `${id}.json`), JSON.stringify({ id, agentId: "devops-agent", channel: "a2a", message: "hi", startedAt: "", endedAt: ended, durationMs: 1, ok: true, responseText: "done", transcript: "", ...extra }))
}

describe("AgentRegistry.resolveRunId", () => {
  const RUN_AT = Date.now() - 3_600_000
  const runId = `${RUN_AT}-o9zy5l`
  const trace = newEventId(RUN_AT + 25)

  it("finds a saved run by the trace id it keeps", () => {
    save(`${RUN_AT - 2_000}-other1`, { traceId: newEventId(RUN_AT - 1_990) })
    save(runId, { traceId: trace })
    const r = registry()
    expect(r.resolveRunId(trace, "devops-agent")).toBe(runId)
    expect(r.getTaskRecord("devops-agent", r.resolveRunId(trace, "devops-agent"))?.responseText).toBe("done")
  })

  it("finds a run saved before records kept their trace id, by time", () => {
    save(runId)
    expect(registry().resolveRunId(trace, "devops-agent")).toBe(runId)
  })

  it("finds a run going now on any agent, without its agent", () => {
    const r = registry()
    ;(r as any).agents.get("devops-agent").runningTasks.push({ id: runId, traceId: trace, messagePreview: "", message: "", channel: "a2a", startedAt: new Date(RUN_AT) })
    expect(r.resolveRunId(trace)).toBe(runId)
  })

  it("leaves a run id, or a trace id it cannot place, as it is", () => {
    const r = registry()
    expect(r.resolveRunId(runId, "devops-agent")).toBe(runId)
    expect(r.resolveRunId(trace, "devops-agent")).toBe(trace)
    expect(r.resolveRunId(trace)).toBe(trace)
  })
})
