import { describe, it, expect, beforeEach, afterEach } from "vitest"
import { mkdtempSync, rmSync } from "fs"
import { tmpdir } from "os"
import path from "path"
import Database from "better-sqlite3"
import { RequestStore } from "../src/requests/store"
import { JobStore } from "../src/jobs/store"
import { DEFAULT_STATE_WAIT_MS, recordRunState, toDeclaration } from "../src/jobs/run-state-ledger"
import { jobStateInText } from "../src/agents/run-state"

const T0 = Date.UTC(2026, 10, 14, 18, 0, 0)

let tmp: string
let db: Database.Database
let jobs: JobStore

beforeEach(() => {
  tmp = mkdtempSync(path.join(tmpdir(), "agentx-run-state-ledger-"))
  db = new Database(path.join(tmp, "db.sqlite"))
  new RequestStore(db)
  jobs = new JobStore(db)
  jobs.open({ id: "job-1", door: "a2a", requester: "pm", assignee: "coder", channel: "a2a", chatId: "pm", text: "build", runId: "trace-1", now: T0 })
})

afterEach(() => {
  db.close()
  rmSync(tmp, { recursive: true, force: true })
})

describe("a run's state as a job declaration", () => {
  it("reads the times it can, and looks again in an hour when it cannot", () => {
    expect(toDeclaration({ state: "continue", left: "docs", when: "2026-11-14T20:00:00Z" }, T0))
      .toEqual({ state: "continue", wakeAt: Date.UTC(2026, 10, 14, 20), note: "docs" })
    expect(toDeclaration({ state: "continue", left: "docs", when: "tonight" }, T0))
      .toEqual({ state: "continue", wakeAt: T0 + DEFAULT_STATE_WAIT_MS, note: "docs (tonight)" })
    expect(toDeclaration({ state: "waiting", on: "devops" }, T0))
      .toEqual({ state: "waiting", on: "devops", until: T0 + DEFAULT_STATE_WAIT_MS })
    expect(toDeclaration({ state: "done", proof: "PR #9" }, T0)).toEqual({ state: "done", proof: "PR #9" })
  })

  it("takes the ISO time out of an until with words, not now + 1 h (#2073)", () => {
    const run = jobStateInText("All sent.\nState: waiting — Anis's answer to card x, until 2026-11-23T12:00:00Z (card expiry)")
    expect(run).toMatchObject({ state: "waiting", until: "2026-11-23T12:00:00Z (card expiry)" })
    expect(toDeclaration(run!, T0)).toEqual({ state: "waiting", on: "Anis's answer to card x", until: Date.UTC(2026, 10, 23, 12) })
  })

  it("keeps the note and looks again in an hour for an until with no year (#2073)", () => {
    expect(toDeclaration({ state: "waiting", on: "devops", until: "23 Nov 12:00Z" }, T0))
      .toEqual({ state: "waiting", on: "devops", until: T0 + DEFAULT_STATE_WAIT_MS, note: "until 23 Nov 12:00Z" })
  })
})

describe("recordRunState", () => {
  it("writes the state on the job of the first run that has one", () => {
    expect(recordRunState(jobs, [undefined, "nope", "trace-1"], { kind: "stated", state: { state: "waiting", on: "devops review", until: "2026-11-14T21:00:00Z" } }, T0)).toBe("job-1")
    expect(jobs.get("job-1")).toMatchObject({ state: "waiting", waitingOn: "devops review", until: Date.UTC(2026, 10, 14, 21), declaredRun: "nope" })
  })

  it("closes a job done with its proof", () => {
    recordRunState(jobs, ["trace-1"], { kind: "stated", state: { state: "done", proof: "PR #9" } }, T0)
    expect(jobs.get("job-1")).toMatchObject({ state: "done", proof: "PR #9" })
  })

  it("records the ask, then the stall, with its requester told by the answer", () => {
    recordRunState(jobs, ["trace-1"], { kind: "asked" }, T0)
    expect(jobs.get("job-1")?.stateAskedAt).toBe(T0)
    recordRunState(jobs, ["trace-1"], { kind: "stalled", reason: "no state" }, T0 + 1)
    expect(jobs.get("job-1")).toMatchObject({ state: "stalled", note: "no state", stalledAt: T0 + 1, requesterToldAt: T0 + 1 })
    expect(jobs.stalledUntold()).toEqual([])
  })

  it("closes the job of a JSON-only agent's hand-off and schedule (#3719)", async () => {
    const { AgentRegistry } = await import("../src/agents/registry")
    const { daemonConfigSchema } = await import("../src/daemon/config")
    jobs.open({ id: "job-2", door: "cron", requester: "nightly", assignee: "coder", channel: "cron", chatId: "nightly", text: "check", runId: "trace-2", now: T0 })
    const config = daemonConfigSchema.parse({
      node: { id: "t", name: "t" },
      agents: { coder: { name: "Coder", tier: "claude-code", workspace: tmp, systemPrompt: "Respond with a single JSON object on one line — no prose, no code fences." } },
    })
    const r = new AgentRegistry(config, () => {})
    r.setJobStateInfer(async () => null)
    r.setJobStateListener((ids, ev) => { recordRunState(jobs, ids, ev, T0) })
    for (const [n, channel] of [[1, "a2a"], [2, "cron"]] as const) {
      ;(r as any).executeInternal = async (task: any) => {
        task.taskId = `trace-${n}`
        return { content: '{"decision":"keep"}' }
      }
      const res = await r.execute({ agentId: "coder", message: "build", context: { channel, chatId: "pm" } })
      expect(res.content).toBe('{"decision":"keep"}')
      expect(jobs.get(`job-${n}`)).toMatchObject({ state: "done", proof: expect.stringContaining("JSON answer") })
    }
    expect(jobs.stalledUntold()).toEqual([])
  })

  it("leaves a run with no job alone", () => {
    expect(recordRunState(jobs, ["other"], { kind: "stalled", reason: "x" }, T0)).toBeNull()
    expect(jobs.get("job-1")?.state).toBe("working")
  })
})

describe("with the doors (phase 1)", () => {
  it("a clean end on a job-state channel is left to the check, then stalls; elsewhere it closes", async () => {
    const { JobDoors } = await import("../src/jobs/doors")
    const { needsJobState } = await import("../src/agents/run-state")
    const settings = { enabled: true, channels: ["a2a", "cron", "reminder", "events"] }
    const requests = new RequestStore(db)
    const doors = new JobDoors({ jobs, requests, settings: () => ({ enabled: true }), log: () => {}, now: () => T0, onUndeclared: (_j, e) => needsJobState(settings, e.channel) })
    const run = (taskId: string, channel: string, chatId: string) => {
      doors.taskStarted({ agentId: "coder", channel, chatId, taskId, messagePreview: "build", fullMessage: "build", at: new Date(T0).toISOString(), sender: { name: "agent:pm" }, humanRoot: false } as any)
      doors.taskCompleted({ agentId: "coder", channel, chatId, taskId, durationMs: 10, at: new Date(T0).toISOString() } as any)
      return jobs.byRun(taskId)!
    }
    const a2a = run("t-a2a", "a2a", "pm-2")
    expect(a2a.state).toBe("working")
    recordRunState(jobs, ["t-a2a"], { kind: "stalled", reason: "run ended with no state, and gave none when asked" }, T0)
    expect(jobs.get(a2a.id)).toMatchObject({ state: "stalled", requesterToldAt: T0 })

    const mention = run("t-gh", "github", "o/r:issue:3")
    expect(mention.state).toBe("done")
  })
})
