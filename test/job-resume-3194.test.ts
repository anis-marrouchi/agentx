import { describe, it, expect, beforeEach, afterEach, vi } from "vitest"
import { mkdtempSync, rmSync } from "fs"
import { tmpdir } from "os"
import path from "path"
import Database from "better-sqlite3"
import { RequestStore } from "../src/requests/store"
import { JobStore } from "../src/jobs/store"
import { DEFAULT_WAKE_SETTINGS, JobWake, type JobWakeSettings } from "../src/jobs/wake"
import { recordRunState, toDeclaration } from "../src/jobs/run-state-ledger"
import { JobResume } from "../src/events/job-resume"
import { daemonConfigSchema } from "../src/daemon/config"
import type { EventEnvelope } from "../src/events/envelope"

const HOUR = 3_600_000
const T0 = Date.UTC(2026, 11, 10, 20, 0, 0)

const ev = (type = "job.state"): EventEnvelope =>
  ({ id: "e1", rootId: "e1", node: "mac", kind: "fact", type, at: new Date(T0).toISOString(), summary: "s" })

describe("when a continue is due (#3194 B5)", () => {
  const wakeAt = (when?: string, opts?: { resumeNow?: boolean }, left = "the rest") =>
    (toDeclaration({ state: "continue", left, ...(when ? { when } : {}) }, T0, opts) as { wakeAt: number }).wakeAt

  it("is due at once when it names no time", () => {
    expect(wakeAt()).toBe(T0)
    expect(wakeAt("now")).toBe(T0)
    expect(wakeAt("Immediately.")).toBe(T0)
  })

  it("keeps a time it names, and waits the default on words that name a later one", () => {
    const at = new Date(T0 + 5 * HOUR).toISOString()
    expect(wakeAt(at)).toBe(T0 + 5 * HOUR)
    expect(wakeAt("tonight")).toBe(T0 + HOUR)
    expect(wakeAt("not now")).toBe(T0 + HOUR)
  })

  it("waits the default with resumeNow off, except for a full-run hand-over", () => {
    expect(wakeAt(undefined, { resumeNow: false })).toBe(T0 + HOUR)
    expect(wakeAt(undefined, { resumeNow: false }, "the build [full run]")).toBe(T0)
  })
})

describe("JobResume", () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it("wakes once for moves to continue that come close together", () => {
    const wake = vi.fn()
    const resume = new JobResume({ wake, log: () => {} })
    resume.handle(ev(), { to: "continue" })
    resume.handle(ev(), { to: "continue" })
    expect(wake).not.toHaveBeenCalled()
    vi.advanceTimersByTime(2_000)
    expect(wake).toHaveBeenCalledTimes(1)
    resume.handle(ev(), { to: "continue" })
    vi.advanceTimersByTime(2_000)
    expect(wake).toHaveBeenCalledTimes(2)
  })

  it("ignores other events, other moves, other nodes, and everything when off", () => {
    const wake = vi.fn()
    const resume = new JobResume({ wake, log: () => {} })
    resume.handle(ev("task:completed"), { to: "continue" })
    resume.handle(ev(), { to: "waiting" })
    resume.handle(ev(), undefined)
    new JobResume({ wake, log: () => {}, isLocal: () => false }).handle(ev(), { to: "continue" })
    new JobResume({ wake, log: () => {}, enabled: () => false }).handle(ev(), { to: "continue" })
    vi.advanceTimersByTime(10_000)
    expect(wake).not.toHaveBeenCalled()
  })

  it("logs a wake that fails, and stops on unsubscribe", () => {
    const logs: string[] = []
    let listener: ((e: EventEnvelope, data?: unknown) => void) | null = null
    const wake = vi.fn(() => { throw new Error("db is closed") })
    const stop = new JobResume({ wake, log: (m) => logs.push(m) })
      .attach({ subscribe: (fn) => { listener = fn; return () => { listener = null } } })
    listener!(ev(), { to: "continue" })
    vi.advanceTimersByTime(2_000)
    expect(logs).toEqual(["[events] job resume failed: db is closed"])
    listener!(ev(), { to: "continue" })
    stop()
    vi.advanceTimersByTime(10_000)
    expect(wake).toHaveBeenCalledTimes(1)
    expect(listener).toBeNull()
  })
})

describe("JobWake.wakeNow", () => {
  let tmp: string
  let db: Database.Database
  let jobs: JobStore
  let wake: JobWake
  let settings: JobWakeSettings
  let started: string[]

  beforeEach(() => {
    tmp = mkdtempSync(path.join(tmpdir(), "agentx-resume-"))
    db = new Database(path.join(tmp, "db.sqlite"))
    db.exec("CREATE TABLE task_traces (task_id TEXT PRIMARY KEY, status TEXT, started_at INTEGER, finished_at INTEGER, cost_usd REAL, error TEXT)")
    new RequestStore(db)
    jobs = new JobStore(db)
    settings = { ...DEFAULT_WAKE_SETTINGS }
    started = []
    wake = new JobWake({
      jobs, settings: () => settings, log: () => {}, now: () => T0,
      facts: () => ({ lastRunEndedAt: T0 - HOUR }),
      start: async (job) => { started.push(job.id); return {} },
      hasAgent: () => true,
    })
  })

  afterEach(() => {
    db.close()
    rmSync(tmp, { recursive: true, force: true })
  })

  const open = (id: string) => jobs.open({
    id, door: "a2a", requester: "pm", assignee: "coder", channel: "a2a", chatId: "pm", text: "build it", runId: `run-${id}`, now: T0,
  })
  const stated = (id: string, when?: string) =>
    recordRunState(jobs, [`run-${id}`], { kind: "stated", state: { state: "continue", left: "the rest", ...(when ? { when } : {}) } } as any, T0)

  it("starts a continue with no time at once", async () => {
    open("job-1")
    stated("job-1")
    expect(wake.wakeNow()).toBe(1)
    // The start is called on the next turn of the event loop.
    await new Promise((r) => setTimeout(r, 0))
    expect(started).toEqual(["job-1"])
    expect(wake.wakeNow()).toBe(0)
  })

  it("leaves a continue with a later time asleep", () => {
    open("job-1")
    stated("job-1", new Date(T0 + HOUR).toISOString())
    expect(wake.wakeNow()).toBe(0)
  })

  it("holds the next job for the agent's batch window", () => {
    open("job-1")
    stated("job-1")
    expect(wake.wakeNow()).toBe(1)
    open("job-2")
    stated("job-2")
    expect(wake.wakeNow()).toBe(0)
    expect(jobs.get("job-2")!.wakeAt).toBeGreaterThan(T0)
  })

  it("starts nothing when job wakes are off", () => {
    open("job-1")
    stated("job-1")
    settings.enabled = false
    expect(wake.wakeNow()).toBe(0)
  })
})

describe("events.jobResume", () => {
  it("is on unless turned off", () => {
    expect(daemonConfigSchema.shape.events.parse(undefined).jobResume).toBe(true)
    expect(daemonConfigSchema.shape.events.parse({ jobResume: false }).jobResume).toBe(false)
  })
})
