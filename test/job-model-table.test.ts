import { describe, expect, it } from "vitest"
import { jobIdOf, tableModelFor, type JobModelRow } from "../src/agents/routing"
import { jobTypeOf } from "../src/improve/cost"
import { daemonConfigSchema } from "../src/daemon/config"

// #2012 — job type → model table. A row moves one repeating job to its
// model; no rows change nothing (C4). C3 (reload) is in
// test/job-model-reload.test.ts.

const sonnet = "claude-sonnet-5-5"
const cronJob = jobTypeOf("ops", "cron", "cron:hourly-status", null)
const row: JobModelRow = { agent: "ops", channel: "cron", job: "hourly-status", model: sonnet }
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
    expect(`[ops] ${r.reason}`).toBe(`[ops] job cron hourly-status → ${sonnet} (row)`)
  })

  it("a row naming the agent wins over a row for every agent, in any order", () => {
    const anyAgent = { ...row, agent: undefined, model: "claude-haiku-5-5" }
    expect(tableModelFor({ ...base, rows: [anyAgent, row] }).model).toBe(sonnet)
    expect(tableModelFor({ ...base, rows: [row, anyAgent] }).model).toBe(sonnet)
  })

  it("matches workflows and wake kinds, not chat job types", () => {
    const wf = jobTypeOf("review", "workflow", "workflow:x", "deploy-review")
    expect(tableModelFor({ ...base, jobType: wf, rows: [{ channel: "workflow", job: "deploy-review", model: sonnet }] }).model).toBe(sonnet)
    const wake = jobTypeOf("dev", "requests", "prm-1", null, "job-wake")
    expect(jobIdOf(wake)).toBe("wake:job-wake")
    expect(tableModelFor({ ...base, jobType: wake, rows: [{ channel: "requests", job: "wake:job-wake", model: sonnet }] }).model).toBe(sonnet)
    const chat = jobTypeOf("dev", "requests", "prm-1", null)
    expect(tableModelFor({ ...base, jobType: chat, rows: [{ channel: "requests", job: "chat", model: sonnet }] }).downgraded).toBe(false)
  })

  it('a "*" row covers chat runs on its channel; exact rows and owner words win', () => {
    const chat = jobTypeOf("pm", "a2a", "a2a:x:pm:dlg-1", null)
    const star: JobModelRow = { agent: "pm", channel: "a2a", job: "*", model: sonnet }
    const r = tableModelFor({ ...base, jobType: chat, rows: [star] })
    expect(r.model).toBe(sonnet)
    expect(r.reason).toBe(`job a2a chat → ${sonnet} (row)`)
    // another agent, another channel, switched off: no change
    expect(tableModelFor({ ...base, jobType: jobTypeOf("dev", "a2a", "c", null), rows: [star] }).downgraded).toBe(false)
    expect(tableModelFor({ ...base, jobType: jobTypeOf("pm", "telegram", "c", null), rows: [star] }).downgraded).toBe(false)
    expect(tableModelFor({ ...base, jobType: chat, rows: [{ ...star, off: "x" }] }).downgraded).toBe(false)
    // an exact row wins over "*", for every agent too
    const wake = jobTypeOf("pm", "a2a", "c", null, "job")
    const haiku = "claude-haiku-5-5"
    expect(tableModelFor({ ...base, jobType: wake, rows: [star, { channel: "a2a", job: "wake:job", model: haiku }] }).model).toBe(haiku)
    expect(tableModelFor({ ...base, jobType: wake, rows: [star] }).model).toBe(sonnet)
    // the owner's own words keep the agent's model
    const owner = jobTypeOf("pm", "requests", "c", null, "owner-words")
    expect(tableModelFor({ ...base, jobType: owner, rows: [{ ...star, channel: "requests" }] }).downgraded).toBe(false)
    // voice never moves
    expect(tableModelFor({ ...base, jobType: jobTypeOf("pm", "voice", "c", null), rows: [{ ...star, channel: "voice" }] }).downgraded).toBe(false)
  })

  it("skips rows for another agent or channel, and rows switched off", () => {
    expect(tableModelFor({ ...base, rows: [{ ...row, agent: "review" }] }).downgraded).toBe(false)
    expect(tableModelFor({ ...base, rows: [{ ...row, channel: "a2a" }] }).downgraded).toBe(false)
    expect(tableModelFor({ ...base, rows: [{ ...row, off: "mismatch rose, 2026-12-05" }] }).downgraded).toBe(false)
    expect(tableModelFor({ ...base, rows: [{ ...row, agent: undefined }] }).model).toBe(sonnet)
  })

  it("keeps a model that does not fit the engine, owner channels and warm follow-ups", () => {
    expect(tableModelFor({ ...base, tier: "codex-cli", rows: [row] }).downgraded).toBe(false)
    const voice = jobTypeOf("ops", "voice", "cron:hourly-status", null)
    expect(tableModelFor({ ...base, jobType: voice, rows: [{ ...row, channel: "voice" }] }).downgraded).toBe(false)
    expect(tableModelFor({ ...base, rows: [row], isFollowUp: true, sessionIdleMs: 60_000 }).downgraded).toBe(false)
    expect(tableModelFor({ ...base, rows: [row], isFollowUp: true, sessionIdleMs: 2 * 3_600_000 }).model).toBe(sonnet)
  })
})
