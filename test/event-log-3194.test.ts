import { describe, it, expect, beforeEach, afterEach } from "vitest"
import { mkdtempSync, rmSync } from "fs"
import { tmpdir } from "os"
import path from "path"
import Database from "better-sqlite3"
import { RequestStore } from "../src/requests/store"
import { PlanStore } from "../src/requests/plan-store"
import { JobStore } from "../src/jobs/store"
import { JobEventLog, ensureJobEvents } from "../src/jobs/outbox"
import { JobEventPublisher, FACT_EVENT_KIND } from "../src/jobs/publisher"
import { ensureHandoffTable } from "../src/a2a/handoff-store"
import { signalFact, workFact } from "../src/workflows/facts"
import { TypedEventBus } from "../src/events/bus"
import { publishNamedEvent } from "../src/events/emit"
import type { EventEnvelope } from "../src/events/envelope"

const T0 = Date.UTC(2026, 11, 10, 18, 0, 0)

let tmp: string
let db: Database.Database
let jobs: JobStore

beforeEach(() => {
  tmp = mkdtempSync(path.join(tmpdir(), "agentx-event-log-"))
  db = new Database(path.join(tmp, "db.sqlite"))
  new RequestStore(db)
  new PlanStore(db)
  jobs = new JobStore(db)
})

afterEach(() => {
  db.close()
  rmSync(tmp, { recursive: true, force: true })
})

const open = (id: string) =>
  jobs.open({ id, door: "a2a", requester: "pm", assignee: "coder", channel: "a2a", chatId: "pm", text: "build it", runId: `run-${id}`, now: T0 })

const tables = () => (db.prepare("SELECT name FROM sqlite_master WHERE name IN ('job_events', 'event_log')").all() as Array<{ name: string }>).map((r) => r.name)

/** What the release before this one runs at start. */
function oldReleaseStarts() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS job_events (
      seq INTEGER PRIMARY KEY AUTOINCREMENT, job_id TEXT NOT NULL, version INTEGER NOT NULL,
      from_state TEXT, to_state TEXT, by TEXT, note TEXT, at INTEGER NOT NULL, published_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_job_events_job ON job_events(job_id, seq);
    DROP TRIGGER IF EXISTS trg_job_state_outbox_open;
    CREATE TRIGGER trg_job_state_outbox_open AFTER INSERT ON requests WHEN NEW.job_state IS NOT NULL
    BEGIN
      INSERT INTO job_events (job_id, version, from_state, to_state, by, note, at)
      VALUES (NEW.id, 1, NULL, NEW.job_state, NEW.requester, NEW.job_note, ${T0});
    END;
  `)
}

describe("event_log (#3194 PR 2)", () => {
  it("moves job_events into event_log, published stamp kept, and drops it", () => {
    oldReleaseStarts()
    db.prepare("INSERT INTO job_events (job_id, version, to_state, at, published_at) VALUES ('old-1', 1, 'working', ?, ?)").run(T0, T0)
    ensureJobEvents(db)
    expect(tables()).toEqual(["event_log"])
    expect(new JobEventLog(db).forJob("old-1")).toMatchObject([{ family: "job", type: "job.state", to: "working", publishedAt: T0 }])
    expect(new JobEventLog(db).unpublished()).toEqual([])
  })

  it("lets an older release start on the migrated database, and takes its rows back", () => {
    ensureJobEvents(db)
    oldReleaseStarts()
    open("job-rolled-back")
    expect(db.prepare("SELECT COUNT(*) AS n FROM job_events").get()).toEqual({ n: 1 })
    ensureJobEvents(db)
    expect(tables()).toEqual(["event_log"])
    expect(new JobEventLog(db).forJob("job-rolled-back")).toHaveLength(1)
    open("job-after")
    expect(new JobEventLog(db).forJob("job-after")).toHaveLength(1)
  })

  it("logs handoff.sent once and handoff.answered once", () => {
    ensureHandoffTable(db)
    db.prepare("INSERT INTO handoffs (id, caller, callee, source, started_at, updated_at) VALUES ('dlg-1', 'pm', 'coder', 'live', ?, ?)").run(T0, T0)
    db.prepare("UPDATE handoffs SET status = 'done', ended_at = ? WHERE id = 'dlg-1'").run(T0 + 1)
    db.prepare("UPDATE handoffs SET status = 'done', updated_at = ? WHERE id = 'dlg-1'").run(T0 + 2)
    const rows = new JobEventLog(db).unpublished().filter((r) => r.family === "handoff")
    expect(rows.map((r) => [r.type, r.ref, r.agentId])).toEqual([["handoff.sent", "dlg-1", "pm"], ["handoff.answered", "dlg-1", "coder"]])
    expect(rows[1].data).toMatchObject({ caller: "pm", callee: "coder", status: "done" })
  })

  it("logs nothing for a hand-off imported from the old file", () => {
    ensureHandoffTable(db)
    db.prepare("INSERT INTO handoffs (id, status, ended_at, source, updated_at) VALUES ('dlg-old', 'done', ?, 'file', ?)").run(T0, T0)
    expect(new JobEventLog(db).unpublished().filter((r) => r.family === "handoff")).toEqual([])
  })

  it("publishes a recorded fact once, with its type, ref and data", () => {
    const bus = new TypedEventBus()
    const got: Array<{ e: EventEnvelope; data?: Record<string, unknown> }> = []
    bus.subscribe((e, data) => got.push({ e, data }))
    const pub = new JobEventPublisher(db, bus, () => {})
    pub.record(workFact({ ref: "group/app!3", on: "note", selfMarked: false }))
    pub.record(signalFact({ name: "mr-ready", scope: "workflow", workflowId: "flow-1", payload: { n: 1 }, emittedAt: "x" }))
    expect(pub.drain()).toBe(2)
    expect(got.map((g) => [g.e.kind, g.e.type, g.e.ref])).toEqual([
      [FACT_EVENT_KIND, "mr.commented", "group/app!3"],
      [FACT_EVENT_KIND, "signal.mr-ready", "flow-1"],
    ])
    expect(got[1].data).toMatchObject({ payload: { n: 1 } })
    expect(pub.drain()).toBe(0)
  })

  it("keeps job moves longer than other facts, and every unpublished row", () => {
    const log = new JobEventLog(db)
    open("job-1")
    const fact = log.append({ family: "work", type: "issue.labeled", ref: "g/p#1" }, T0)
    log.append({ family: "work", type: "issue.commented", ref: "g/p#1" }, T0)
    for (const r of log.unpublished()) if (r.type !== "issue.commented") log.markPublished(r.seq, T0)
    const later = Date.now() + 60_000
    expect(log.prune(0, later)).toBe(1)
    expect(log.forJob("job-1")).toHaveLength(1)
    expect(log.unpublished().map((r) => r.seq)).toEqual([fact + 1])
  })
})

describe("reserved event names (#3194 S1)", () => {
  const send = (name: string, system?: boolean) =>
    publishNamedEvent(new TypedEventBus(), { name }, new Set(), null, T0, { system })

  it("refuses a daemon name from a caller", () => {
    for (const name of ["job.state", "handoff.answered", "issue.commented", "mr.labeled", "signal.x", "machine.disk_low", "Machine.disk_ok", "session.limit_ok", "feed:down", "pr.merge_ready"]) {
      expect(send(name).ok, name).toBe(false)
    }
  })

  it("lets the daemon send it, and anyone send the shared names", () => {
    expect(send("machine.disk_low", true).ok).toBe(true)
    for (const name of ["job.done", "job.blocked", "pr.merged", "pr.ready", "deploy.done", "incident.handled"]) expect(send(name).ok, name).toBe(true)
  })
})
