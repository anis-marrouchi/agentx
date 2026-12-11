import { describe, it, expect, beforeEach, afterEach } from "vitest"
import { mkdtempSync, rmSync } from "fs"
import { tmpdir } from "os"
import path from "path"
import Database from "better-sqlite3"
import { RequestStore } from "../src/requests/store"
import { PlanStore } from "../src/requests/plan-store"
import { JobStore, JOB_STATES } from "../src/jobs/store"
import { JobEventLog, ensureJobEvents } from "../src/jobs/outbox"
import { JobEventPublisher, JOB_STATE_EVENT } from "../src/jobs/publisher"
import { JOB_MOVES, checkMove } from "../src/jobs/machine"
import { TypedEventBus } from "../src/events/bus"
import type { EventEnvelope } from "../src/events/envelope"

const T0 = Date.UTC(2026, 11, 9, 20, 0, 0)

let tmp: string
let db: Database.Database
let jobs: JobStore
let log: JobEventLog

beforeEach(() => {
  tmp = mkdtempSync(path.join(tmpdir(), "agentx-job-events-"))
  db = new Database(path.join(tmp, "db.sqlite"))
  new RequestStore(db)
  new PlanStore(db)
  jobs = new JobStore(db)
  log = new JobEventLog(db)
})

afterEach(() => {
  db.close()
  rmSync(tmp, { recursive: true, force: true })
})

function open(id = "job-1") {
  jobs.open({ id, door: "a2a", requester: "pm", assignee: "coder", channel: "a2a", chatId: "pm", text: "build the report", runId: `run-${id}`, now: T0 })
}

const moves = (id = "job-1") => log.forJob(id).map((r) => [r.version, r.from, r.to])

describe("event_log job moves (#3194 B9)", () => {
  it("logs the opening of a job and every move, with a version per move", () => {
    open()
    jobs.declare("job-1", { state: "waiting", on: "ci", until: T0 + 3_600_000 }, { runId: "run-job-1", now: T0 + 1 })
    jobs.working("job-1", T0 + 2)
    jobs.declare("job-1", { state: "done", proof: "PR #1 merged" }, { runId: "run-2", now: T0 + 3 })
    expect(moves()).toEqual([
      [1, null, "working"],
      [2, "working", "waiting"],
      [3, "waiting", "working"],
      [4, "working", "done"],
    ])
    const row = db.prepare("SELECT state_version FROM requests WHERE id = 'job-1'").get() as { state_version: number }
    expect(row.state_version).toBe(4)
    expect(log.forJob("job-1")[3].by).toBe("run:run-2")
  })

  it("writes a row for a job that has no plan: no foreign key to request_plans", () => {
    open()
    jobs.declare("job-1", { state: "blocked", why: "needs a decision" }, { now: T0 + 1 })
    expect(moves().at(-1)).toEqual([2, "working", "blocked"])
    const fks = db.prepare("PRAGMA foreign_key_list(event_log)").all()
    expect(fks).toEqual([])
  })

  it("keeps the log when the job row is deleted", () => {
    open()
    jobs.declare("job-1", { state: "done", proof: "ok" }, { now: T0 + 1 })
    db.prepare("DELETE FROM requests WHERE id = 'job-1'").run()
    expect(moves()).toHaveLength(2)
  })

  it("logs a write that does not go through the job store", () => {
    open()
    db.prepare("UPDATE requests SET job_state = 'stalled' WHERE id = 'job-1'").run()
    expect(moves().at(-1)).toEqual([2, "working", "stalled"])
  })

  it("logs nothing when a write leaves the state as it was", () => {
    open()
    db.prepare("UPDATE requests SET job_note = 'x', job_state = 'working' WHERE id = 'job-1'").run()
    expect(moves()).toEqual([[1, null, "working"]])
  })

  it("rolls the log back with the move: the two are one transaction", () => {
    open()
    expect(() => db.transaction(() => {
      db.prepare("UPDATE requests SET job_state = 'blocked' WHERE id = 'job-1'").run()
      throw new Error("crash")
    })()).toThrow("crash")
    expect(moves()).toEqual([[1, null, "working"]])
  })

  it("is safe to set up again on every start", () => {
    open()
    ensureJobEvents(db)
    ensureJobEvents(db)
    jobs.declare("job-1", { state: "blocked", why: "x" }, { now: T0 + 1 })
    expect(moves()).toHaveLength(2)
  })
})

describe("job.state publisher", () => {
  function collect(bus: TypedEventBus) {
    const got: Array<{ e: EventEnvelope; data?: Record<string, unknown> }> = []
    bus.subscribe((e, data) => { if (e.type === JOB_STATE_EVENT) got.push({ e, data }) })
    return got
  }

  it("publishes each unpublished row once, in order, and stamps it", () => {
    const bus = new TypedEventBus()
    const got = collect(bus)
    const said: string[] = []
    const pub = new JobEventPublisher(db, bus, (m) => said.push(m))
    open()
    jobs.declare("job-1", { state: "waiting", on: "ci", until: T0 + 1 }, { now: T0 + 1 })
    expect(pub.drain()).toBe(2)
    expect(got.map((g) => g.e.id)).toEqual(["job:job-1@v1", "job:job-1@v2"])
    expect(got[1].e).toMatchObject({ kind: "job", agentId: "coder", ref: "job-1", summary: "job job-1: working → waiting" })
    expect(got[1].e.rootId).toBe(got[1].e.id)
    expect(got[1].data).toMatchObject({ jobId: "job-1", version: 2, from: "working", to: "waiting", allowed: true })
    expect(pub.drain()).toBe(0)
    expect(log.unpublished()).toEqual([])
    expect(said).toEqual([])
  })

  it("publishes rows left from before a restart", () => {
    open()
    jobs.declare("job-1", { state: "blocked", why: "x" }, { now: T0 + 1 })
    const bus = new TypedEventBus()
    const got = collect(bus)
    new JobEventPublisher(db, bus, () => {}).drain()
    expect(got).toHaveLength(2)
  })

  it("publishes a move the table would refuse, flagged, and says so (shadow)", () => {
    open()
    jobs.declare("job-1", { state: "done", proof: "ok" }, { now: T0 + 1 })
    db.prepare("UPDATE requests SET job_state = 'continue' WHERE id = 'job-1'").run()
    const bus = new TypedEventBus()
    const got = collect(bus)
    const said: string[] = []
    const pub = new JobEventPublisher(db, bus, (m) => said.push(m))
    pub.drain()
    expect(got.at(-1)!.data).toMatchObject({ from: "done", to: "continue", allowed: false })
    expect(pub.stats.wouldRefuse).toBe(1)
    expect(said[0]).toContain("done → continue")
  })

  it("keeps the note out of the summary", () => {
    open()
    jobs.declare("job-1", { state: "blocked", why: "client Acme owes the key" }, { now: T0 + 1 })
    const bus = new TypedEventBus()
    const got = collect(bus)
    new JobEventPublisher(db, bus, () => {}).drain()
    expect(got[1].e.summary).not.toContain("Acme")
    expect(got[1].data?.note).toBe("client Acme owes the key")
  })
})

describe("job state table", () => {
  it("names every state, and final states only reopen", () => {
    expect(Object.keys(JOB_MOVES).sort()).toEqual([...JOB_STATES].sort())
    // #3194 PR 1b: a reopen, the owner asked on close, the owner check failed.
    expect(JOB_MOVES.blocked).toContain("continue")
    expect(JOB_MOVES.done).toEqual(["working", "waiting", "blocked"])
    expect(JOB_MOVES.dropped).toEqual(["working", "waiting", "blocked"])
  })

  it("allows the moves of section 10.6 and refuses the rest", () => {
    expect(checkMove(null, "working").allowed).toBe(true)
    expect(checkMove("working", "continue").allowed).toBe(true)
    expect(checkMove("continue", "working").allowed).toBe(true)
    expect(checkMove("waiting", "working").allowed).toBe(true)
    expect(checkMove("done", "working").allowed).toBe(true)
    expect(checkMove("done", "waiting").allowed).toBe(true)
    expect(checkMove("done", "continue").allowed).toBe(false)
    expect(checkMove("stalled", "waiting").allowed).toBe(false)
    expect(checkMove("working", "nonsense").allowed).toBe(false)
  })
})
