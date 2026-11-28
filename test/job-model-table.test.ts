import { describe, expect, it } from "vitest"
import { jobIdOf, tableModelFor, type JobModelRow } from "../src/agents/routing"
import { jobTypeOf } from "../src/improve/cost"
import { daemonConfigSchema } from "../src/daemon/config"

// #2012 — job type → model table. A row moves one repeating job to its
// model; no rows change nothing (C4); a deleted row applies at the next
// start, with no restart (C3).

const sonnet = "claude-sonnet-5-5"
const cronJob = jobTypeOf("devops-agent", "cron", "cron:devops-pm-status-hourly", null)
const row: JobModelRow = { agent: "devops-agent", channel: "cron", job: "devops-pm-status-hourly", model: sonnet }
const base = { tier: "claude-code", jobType: cronJob, isFollowUp: false }
const node = { id: "n", name: "N" }

describe("tableModelFor", () => {
  it("C4: an empty table changes nothing", () => {
    expect(daemonConfigSchema.parse({ node }).decisions.routing.jobModels).toEqual([])
    for (const rows of [undefined, []]) {
      const r = tableModelFor({ ...base, rows })
      expect(r.downgraded).toBe(false)
      expect(r.model).toBeUndefined()
    }
  })

  it("C4: a matching row moves the run and names itself in the log line", () => {
    const r = tableModelFor({ ...base, rows: [row] })
    expect(r.downgraded).toBe(true)
    expect(r.model).toBe(sonnet)
    expect(`[devops-agent] ${r.reason}`).toBe(`[devops-agent] job cron devops-pm-status-hourly → ${sonnet} (row)`)
  })

  it("C3: a deleted row applies at the next start, with no restart", () => {
    const config = daemonConfigSchema.parse({ node, decisions: { routing: { jobModels: [row] } } })
    const start = () => tableModelFor({ ...base, rows: config.decisions.routing.jobModels })
    expect(start().model).toBe(sonnet)
    config.decisions.routing.jobModels = []
    expect(start().downgraded).toBe(false)
  })

  it("matches workflows and wake kinds, not chat job types", () => {
    const wf = jobTypeOf("pm-agent", "workflow", "workflow:x", "crm-ship-review")
    expect(tableModelFor({ ...base, jobType: wf, rows: [{ channel: "workflow", job: "crm-ship-review", model: sonnet }] }).model).toBe(sonnet)
    const wake = jobTypeOf("coder-agent", "requests", "prm-1", null, "job-wake")
    expect(jobIdOf(wake)).toBe("wake:job-wake")
    expect(tableModelFor({ ...base, jobType: wake, rows: [{ channel: "requests", job: "wake:job-wake", model: sonnet }] }).model).toBe(sonnet)
    const chat = jobTypeOf("coder-agent", "requests", "prm-1", null)
    expect(tableModelFor({ ...base, jobType: chat, rows: [{ channel: "requests", job: "chat", model: sonnet }] }).downgraded).toBe(false)
  })

  it("skips rows for another agent or channel, and rows switched off", () => {
    expect(tableModelFor({ ...base, rows: [{ ...row, agent: "pm-agent" }] }).downgraded).toBe(false)
    expect(tableModelFor({ ...base, rows: [{ ...row, channel: "a2a" }] }).downgraded).toBe(false)
    expect(tableModelFor({ ...base, rows: [{ ...row, off: "mismatch rose, 2026-12-05" }] }).downgraded).toBe(false)
    expect(tableModelFor({ ...base, rows: [{ ...row, agent: undefined }] }).model).toBe(sonnet)
  })

  it("keeps a model that does not fit the engine, owner channels and warm follow-ups", () => {
    expect(tableModelFor({ ...base, tier: "codex-cli", rows: [row] }).downgraded).toBe(false)
    const voice = jobTypeOf("devops-agent", "voice", "cron:devops-pm-status-hourly", null)
    expect(tableModelFor({ ...base, jobType: voice, rows: [{ ...row, channel: "voice" }] }).downgraded).toBe(false)
    expect(tableModelFor({ ...base, rows: [row], isFollowUp: true, sessionIdleMs: 60_000 }).downgraded).toBe(false)
    expect(tableModelFor({ ...base, rows: [row], isFollowUp: true, sessionIdleMs: 2 * 3_600_000 }).model).toBe(sonnet)
  })
})
