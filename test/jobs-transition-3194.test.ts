import { describe, it, expect, beforeEach, afterEach } from "vitest"
import { mkdtempSync, rmSync } from "fs"
import { tmpdir } from "os"
import path from "path"
import Database from "better-sqlite3"
import { RequestStore } from "../src/requests/store"
import { JobStore } from "../src/jobs/store"
import { JobEventPublisher, JOB_STATE_EVENT } from "../src/jobs/publisher"
import { TypedEventBus } from "../src/events/bus"
import { transition, refusedMoves } from "../src/jobs/transition"
import { requestLabelSql } from "../src/jobs/request-label"
import { BACKFILL_3194, backfillJobStates, labelDriftCount } from "../src/requests/projection"

// #3194 PR 1b: one transition() for job and request state, the backfill
// of today's rows (B11), and the shadow check of the request label.

const T0 = Date.UTC(2026, 11, 10, 18, 0, 0)

let tmp: string
let db: Database.Database
let requests: RequestStore
let jobs: JobStore

beforeEach(() => {
  tmp = mkdtempSync(path.join(tmpdir(), "agentx-transition-"))
  db = new Database(path.join(tmp, "db.sqlite"))
  requests = new RequestStore(db)
  jobs = new JobStore(db)
})

afterEach(() => {
  db.close()
  rmSync(tmp, { recursive: true, force: true })
})

const row = (id: string) =>
  db.prepare(`SELECT state, kind, job_state, waiting_on, declined, due_line, attention_reason, (${requestLabelSql()}) AS label FROM requests WHERE id = ?`).get(id) as any
const drift = () => (db.prepare("SELECT COUNT(*) AS n FROM request_label_drift").get() as { n: number }).n

/** A request row as an older release wrote it: a stored state, no job state. */
function oldRow(id: string, state: string, extra: { attention?: string; jobState?: string; declaredAt?: number } = {}) {
  db.prepare(
    `INSERT INTO requests (id, state, channel, chat_id, agent_id, text, created_at, updated_at, attention_reason, job_state, declared_at)
     VALUES (?, ?, 'telegram', '42', 'coder', 'do it', ?, ?, ?, ?, ?)`,
  ).run(id, state, T0, T0, extra.attention ?? null, extra.jobState ?? null, extra.declaredAt ?? null)
}

/** Opens a request the way a person's turn does. */
function openRequest(id: string) {
  requests.addCandidate({ id, runId: `run-${id}`, channel: "telegram", chatId: "42", agentId: "coder", text: "build the report", now: T0 })
  requests.progress(id, T0 + 1)
}

describe("the backfill of today's rows (B11)", () => {
  function rerun() {
    db.prepare("DELETE FROM request_backfills WHERE name = ?").run(BACKFILL_3194)
    return backfillJobStates(db, T0 + 5)
  }

  it("gives every request row the job state its stored state means, so no row reads differently", () => {
    oldRow("r-prog", "in_progress")
    oldRow("r-own", "waiting_owner", { attention: "Due 10:00, still waiting on the owner" })
    oldRow("r-oth", "waiting_other")
    oldRow("r-att", "needs_attention", { attention: "run failed: usage limit" })
    oldRow("r-done", "done")
    oldRow("r-dec", "declined")
    oldRow("r-drop", "dropped")
    oldRow("r-closed-cont", "done", { jobState: "continue" })
    // r-att already reads needs attention through its reason, but has no
    // job state: the backfill gives it one too (C2's 415 live rows).
    expect(labelDriftCount(db)).toBe(7)
    expect(rerun()).toBe(8)
    expect(labelDriftCount(db)).toBe(0)
    expect(row("r-prog")).toMatchObject({ kind: "request", job_state: "working", label: "in_progress" })
    // The due line moves out of attention_reason (S10): it is not a flag.
    expect(row("r-own")).toMatchObject({ job_state: "waiting", waiting_on: "owner", due_line: "Due 10:00, still waiting on the owner", attention_reason: null, label: "waiting_owner" })
    expect(row("r-oth")).toMatchObject({ job_state: "waiting", label: "waiting_other" })
    expect(row("r-att")).toMatchObject({ job_state: "blocked", label: "needs_attention" })
    expect(row("r-dec")).toMatchObject({ job_state: "dropped", declined: 1, label: "declined" })
    expect(row("r-drop")).toMatchObject({ job_state: "dropped", declined: 0, label: "dropped" })
    expect(row("r-closed-cont")).toMatchObject({ job_state: "done", label: "done" })
    // Once only.
    expect(backfillJobStates(db, T0 + 6)).toBeNull()
  })

  it("logs its moves as history but puts none on the bus (S15)", () => {
    oldRow("r-own", "waiting_owner")
    oldRow("r-att", "needs_attention", { attention: "No activity for 24 h" })
    rerun()
    const logged = db.prepare("SELECT by, published_at FROM job_events WHERE job_id IN ('r-own', 'r-att') AND to_state IS NOT NULL").all() as any[]
    expect(logged.length).toBe(2)
    expect(logged.every((e) => e.by === BACKFILL_3194 && e.published_at === T0 + 5)).toBe(true)
    const bus = new TypedEventBus()
    const got: string[] = []
    bus.subscribe((e) => { if (e.type === JOB_STATE_EVENT) got.push(e.id) })
    expect(new JobEventPublisher(db, bus, () => {}).drain()).toBe(0)
    expect(got).toEqual([])
  })

  it("does not stall a backfilled row waiting on the owner", () => {
    oldRow("r-own", "waiting_owner")
    rerun()
    expect(jobs.unheldCandidates().map((j) => j.id)).not.toContain("r-own")
  })
})

describe("the request writers keep the label (no drift)", () => {
  it("progress, waitOnOwner, needs attention, pick-up and close", () => {
    openRequest("r1")
    expect(row("r1")).toMatchObject({ kind: "request", job_state: "working", label: "in_progress", state: "in_progress" })
    requests.waitOnOwner("r1", "Which branch?", T0 + 2)
    expect(row("r1")).toMatchObject({ job_state: "waiting", waiting_on: "owner", state: "waiting_owner", label: "waiting_owner" })
    requests.progress("r1", T0 + 3)
    expect(row("r1")).toMatchObject({ job_state: "working", waiting_on: null, label: "in_progress" })
    requests.close("r1", "done", "https://example.com/pull/1", T0 + 4)
    expect(row("r1")).toMatchObject({ job_state: "done", label: "done", state: "done" })
    expect(drift()).toBe(0)
  })

  it("a decline sets declined in the same write (S13)", () => {
    openRequest("r2")
    requests.close("r2", "declined", "not ours to do", T0 + 2, null, "coder")
    expect(row("r2")).toMatchObject({ state: "declined", job_state: "dropped", declined: 1, label: "declined" })
    openRequest("r3")
    requests.close("r3", "dropped", "the owner dropped it", T0 + 2, null, "owner")
    expect(row("r3")).toMatchObject({ state: "dropped", job_state: "dropped", declined: 0, label: "dropped" })
    // A reopen clears the decline.
    requests.reopen("r2", "do it after all", T0 + 3)
    expect(row("r2")).toMatchObject({ state: "in_progress", job_state: "working", declined: 0, label: "in_progress" })
    expect(drift()).toBe(0)
  })
})

describe("C1: a spent wake never leaves a request row with no job state", () => {
  it("an undeclared owner request goes back to the job state its own state means", () => {
    openRequest("r1")
    db.prepare("UPDATE requests SET job_state = 'continue', wake_at = NULL WHERE id = 'r1'").run()
    const before = drift()
    expect(jobs.ownerWakeSpent("r1")).toBe(true)
    expect(row("r1")).toMatchObject({ job_state: "working", label: "in_progress" })
    expect(drift()).toBe(before)
  })

  it("a declared one is working", () => {
    openRequest("r1")
    db.prepare("UPDATE requests SET job_state = 'continue', wake_at = NULL, declared_at = ? WHERE id = 'r1'").run(T0 + 1)
    expect(jobs.ownerWakeSpent("r1")).toBe(true)
    expect(row("r1").job_state).toBe("working")
  })
})

describe("C2: a backfilled block can still be resent", () => {
  it("the resend lifts a block no run declared", () => {
    oldRow("r-att", "needs_attention", { attention: "run failed: usage limit" })
    db.prepare("DELETE FROM request_backfills WHERE name = ?").run(BACKFILL_3194)
    backfillJobStates(db, T0 + 5)
    expect(row("r-att").job_state).toBe("blocked")
    expect(requests.requestPickup("r-att", T0 + 6, { resend: true })).toBe(true)
    expect(row("r-att")).toMatchObject({ state: "in_progress", job_state: "working", label: "in_progress" })
  })

  it("the resend leaves a block a run declared: only the owner's word lifts it", () => {
    oldRow("r-att", "needs_attention", { attention: "needs the API key", jobState: "blocked", declaredAt: T0 })
    expect(requests.requestPickup("r-att", T0 + 6, { resend: true })).toBe(true)
    expect(row("r-att").job_state).toBe("blocked")
    // The owner's own pick-up lifts it.
    db.prepare("UPDATE requests SET state = 'needs_attention' WHERE id = 'r-att'").run()
    expect(requests.requestPickup("r-att", T0 + 7)).toBe(true)
    expect(row("r-att")).toMatchObject({ job_state: "working", label: "in_progress" })
  })
})

describe("transition()", () => {
  it("writes a move the table would refuse, and counts it (shadow)", () => {
    openRequest("r1")
    requests.close("r1", "done", "https://example.com/pull/1", T0 + 2)
    const before = refusedMoves()
    const r = transition(db, { id: "r1", by: "test", sql: "UPDATE requests SET job_state = 'continue' WHERE id = ?", params: ["r1"] })
    expect(r).toMatchObject({ changed: true, from: "done", to: "continue" })
    expect(r.refused).toMatch(/done → continue/)
    expect(refusedMoves()).toBe(before + 1)
  })

  it("reports no move when the write matched nothing", () => {
    const r = transition(db, { id: "nope", by: "test", sql: "UPDATE requests SET job_state = 'working' WHERE id = ?", params: ["nope"] })
    expect(r).toEqual({ changed: false, from: null, to: null, refused: null })
  })
})

describe("the request writers make only moves the table allows", () => {
  it("a full round: open, owner asked, flagged, picked up, closed, owner check failed, asked on close", () => {
    const before = refusedMoves()
    openRequest("r1")
    db.prepare("UPDATE requests SET job_state = 'continue' WHERE id = 'r1'").run()
    requests.waitOnOwner("r1", "Which branch?", T0 + 2)
    requests.progress("r1", T0 + 3)
    requests.needsAttention("r1", "run failed: usage limit", T0 + 4)
    requests.requestPickup("r1", T0 + 5)
    requests.close("r1", "done", "https://example.com/pull/1", T0 + 6, null, "coder")
    requests.reopenForOwnerCheck("r1", "the owner asked for the report too", T0 + 7)
    expect(row("r1")).toMatchObject({ state: "needs_attention", job_state: "blocked", label: "needs_attention" })
    requests.handOff("r1", "coder", "go on", T0 + 8)
    requests.close("r1", "declined", "not ours", T0 + 9, null, "coder")
    requests.askOwnerOnClose("r1", "Does the decline stand?", "yes or no", T0 + 10)
    expect(row("r1")).toMatchObject({ state: "waiting_owner", job_state: "waiting", declined: 0, label: "waiting_owner" })
    expect(refusedMoves()).toBe(before)
    expect(drift()).toBe(0)
  })
})
