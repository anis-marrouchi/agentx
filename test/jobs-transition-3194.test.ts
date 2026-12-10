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
import { BACKFILL_3194, backfillJobStates, ensureRequestProjection, labelDriftCount } from "../src/requests/projection"
import { readQueue } from "../src/requests/slot-store"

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
    const before = refusedMoves(db)
    const r = transition(db, { id: "r1", by: "test", sql: "UPDATE requests SET job_state = 'continue' WHERE id = ?", params: ["r1"] })
    expect(r).toMatchObject({ changed: true, from: "done", to: "continue" })
    expect(r.refused).toMatch(/done → continue/)
    expect(refusedMoves(db)).toBe(before + 1)
  })

  it("reports no move when the write matched nothing", () => {
    const r = transition(db, { id: "nope", by: "test", sql: "UPDATE requests SET job_state = 'working' WHERE id = ?", params: ["nope"] })
    expect(r).toEqual({ changed: false, from: null, to: null, refused: null })
  })
})

describe("the request writers make only moves the table allows", () => {
  it("a full round: open, owner asked, flagged, picked up, closed, owner check failed, asked on close", () => {
    const before = refusedMoves(db)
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
    expect(refusedMoves(db)).toBe(before)
    expect(drift()).toBe(0)
  })
})

// --- #3194 PR 1c: the job store's own writers, and the four points from
// the PR 1b review (pm 7593550416) and the release (DevOps 7594319359).

describe("the job store writers go through transition() (PR 1c)", () => {
  it("logs a job row's whole round with no refused move", () => {
    const before = refusedMoves(db)
    jobs.open({ id: "j1", door: "a2a", requester: "pm", assignee: "coder", channel: "a2a", chatId: "c", text: "fix it", now: T0 })
    jobs.declare("j1", { state: "continue", wakeAt: T0 + 60_000, note: "CI" }, { now: T0 + 1 })
    jobs.working("j1", T0 + 2)
    jobs.declare("j1", { state: "waiting", on: "pm", until: T0 + 3_600_000 }, { now: T0 + 3 })
    jobs.markStalled("j1", "nothing came", T0 + 4)
    // A wake is never armed on a stalled job: its reason stands.
    expect(jobs.armWake("j1", T0 + 5, "resend", T0 + 5)).toBe(false)
    jobs.working("j1", T0 + 5)
    jobs.armWake("j1", T0 + 6, "resend", T0 + 6)
    jobs.working("j1", T0 + 6)
    jobs.declare("j1", { state: "blocked", why: "no access" }, { now: T0 + 7 })
    jobs.working("j1", T0 + 8)
    jobs.declare("j1", { state: "done", proof: "https://example.com/pull/2" }, { now: T0 + 9 })
    const moves = db.prepare("SELECT from_state, to_state FROM job_events WHERE job_id = 'j1' ORDER BY seq").all() as any[]
    expect(moves.map((m) => m.to_state)).toEqual(["working", "continue", "working", "waiting", "stalled", "working", "continue", "working", "blocked", "working", "done"])
    expect(refusedMoves(db)).toBe(before)
    // A job row keeps its own state.
    expect(row("j1")).toMatchObject({ state: "job", kind: "job" })
  })

  it("keeps a request row's stored state on its label: declare, stall, wake, spent wake", () => {
    openRequest("r1")
    jobs.declare("r1", { state: "waiting", on: "devops", until: T0 + 3_600_000 }, { now: T0 + 2 })
    expect(row("r1")).toMatchObject({ state: "waiting_other", job_state: "waiting", label: "waiting_other" })
    jobs.declare("r1", { state: "waiting", on: "owner", until: T0 + 3_600_000 }, { now: T0 + 3 })
    expect(row("r1")).toMatchObject({ state: "waiting_owner", waiting_on: "owner", label: "waiting_owner" })
    jobs.declare("r1", { state: "continue", wakeAt: T0 + 60_000, note: "CI" }, { now: T0 + 4 })
    expect(row("r1")).toMatchObject({ state: "in_progress", job_state: "continue" })
    jobs.markStalled("r1", "no run", T0 + 5)
    expect(row("r1")).toMatchObject({ state: "needs_attention", job_state: "stalled", label: "needs_attention" })
    jobs.working("r1", T0 + 6)
    expect(row("r1")).toMatchObject({ state: "in_progress", job_state: "working" })
    jobs.armWake("r1", T0 + 6, "resend", T0 + 6)
    expect(row("r1")).toMatchObject({ state: "in_progress", job_state: "continue" })
    jobs.declare("r1", { state: "blocked", why: "no key" }, { now: T0 + 7 })
    expect(row("r1")).toMatchObject({ state: "needs_attention", label: "needs_attention" })
    // A wake a run never handed back goes to the work's own state (working).
    db.prepare("UPDATE requests SET job_state = 'continue', wake_at = NULL WHERE id = 'r1'").run()
    expect(jobs.ownerWakeSpent("r1")).toBe(true)
    expect(row("r1")).toMatchObject({ job_state: "working", state: "in_progress", label: "in_progress" })
    expect(labelDriftCount(db)).toBe(0)
    // Every writer above kept the label: the one drift row is the raw
    // UPDATE, which is not a writer.
    expect(db.prepare("SELECT job_state FROM request_label_drift WHERE request_id = 'r1'").all()).toEqual([{ job_state: "continue" }])
  })

  it("drops daemon-message jobs through transition(), each logged", () => {
    jobs.open({ id: "j-sys", door: "a2a", requester: "pm", assignee: "coder", channel: "a2a", chatId: "c", text: "[notice] digest", now: T0 })
    jobs.open({ id: "j-real", door: "a2a", requester: "pm", assignee: "coder", channel: "a2a", chatId: "c", text: "fix it", now: T0 })
    expect(jobs.dropSystemJobs((t) => t.startsWith("[notice]"), T0 + 1)).toBe(1)
    expect(row("j-sys").job_state).toBe("dropped")
    expect(row("j-real").job_state).toBe("working")
    expect(db.prepare("SELECT to_state FROM job_events WHERE job_id = 'j-sys' ORDER BY seq DESC LIMIT 1").get()).toEqual({ to_state: "dropped" })
  })
})

describe("point 1: a due wake on a request waiting on someone else", () => {
  function waitingOther(id: string) {
    openRequest(id)
    requests.progress(id, T0 + 2, "waiting_other")
  }

  it("keeps it waiting with the due time as its check time: no drift row, and the wake still fires", () => {
    waitingOther("r1")
    expect(row("r1")).toMatchObject({ state: "waiting_other", job_state: "waiting" })
    expect(requests.armDueWake("r1", T0 + 3_600_000, "It is due now", T0 + 3)).toBe(true)
    expect(row("r1")).toMatchObject({ state: "waiting_other", job_state: "waiting", label: "waiting_other" })
    expect(drift()).toBe(0)
    expect(jobs.dueWakes(T0 + 3_600_000 - 1).map((j) => j.id)).not.toContain("r1")
    expect(jobs.dueWakes(T0 + 3_600_000).map((j) => j.id)).toContain("r1")
    // A changed due time moves it.
    expect(requests.moveDueWake("r1", T0 + 7_200_000, T0 + 3_600_000, "It is due now", T0 + 4)).toBe(true)
    expect(jobs.get("r1")!.wakeAt).toBe(T0 + 7_200_000)
  })

  it("still arms a continue on a request in progress", () => {
    openRequest("r2")
    expect(requests.armDueWake("r2", T0 + 3_600_000, "It is due now", T0 + 3)).toBe(true)
    expect(row("r2")).toMatchObject({ state: "in_progress", job_state: "continue", label: "in_progress" })
    expect(drift()).toBe(0)
  })

  it("never wakes a request waiting on the owner", () => {
    openRequest("r3")
    requests.waitOnOwner("r3", "Which branch?", T0 + 2)
    db.prepare("UPDATE requests SET wake_at = ? WHERE id = 'r3'").run(T0 + 5)
    expect(jobs.dueWakes(T0 + 10).map((j) => j.id)).not.toContain("r3")
  })
})

describe("point 2: waitOnOwner on a request a run declared working", () => {
  it("moves it to waiting, so the queue no longer counts that run as running", () => {
    openRequest("r1")
    jobs.declare("r1", { state: "continue", wakeAt: T0 + 60_000, note: "go on" }, { now: T0 + 2 })
    jobs.working("r1", T0 + 3)
    const queue = () => readQueue(db, { now: T0 + 10, staleAfterMs: 3_600_000 })
    expect(queue().find((q) => q.id === "r1")?.runningSince).not.toBeNull()
    requests.waitOnOwner("r1", "Deploy now or after review?", T0 + 4)
    expect(row("r1")).toMatchObject({ state: "waiting_owner", job_state: "waiting", waiting_on: "owner" })
    // The rest of its turn is the owner's to answer: not a run on the queue.
    expect(queue().find((q) => q.id === "r1")).toBeUndefined()
  })
})

describe("point 3: the refused-move count survives a restart", () => {
  it("is read from job_refused_moves", () => {
    openRequest("r1")
    requests.close("r1", "done", "https://example.com/pull/1", T0 + 2)
    transition(db, { id: "r1", by: "test", sql: "UPDATE requests SET job_state = 'continue' WHERE id = ?", params: ["r1"] })
    expect(refusedMoves(db)).toBe(1)
    db.close()
    db = new Database(path.join(tmp, "db.sqlite"))
    new RequestStore(db); new JobStore(db)
    expect(refusedMoves(db)).toBe(1)
    expect(db.prepare("SELECT job_id, from_state, to_state, by FROM job_refused_moves").get()).toEqual({ job_id: "r1", from_state: "done", to_state: "continue", by: "test" })
    expect(refusedMoves(db, Date.now() + 60_000)).toBe(0)
  })
})

describe("point 4: a first start logs no drift before the backfill (DevOps, 0.417.0)", () => {
  it("fills kind and backfills before the drift triggers exist", () => {
    // A store from before the projection: no kind, no job state.
    db.close()
    const fresh = path.join(tmp, "old.sqlite")
    const old = new Database(fresh)
    new RequestStore(old)
    old.exec("DROP TABLE request_label_drift; DROP TABLE request_backfills; DROP TRIGGER trg_request_label_drift; DROP TRIGGER trg_request_label_drift_open")
    old.prepare(
      `INSERT INTO requests (id, state, channel, chat_id, agent_id, text, created_at, updated_at) VALUES ('o1', 'waiting_owner', 't', '1', 'coder', 'x', ?, ?), ('o2', 'in_progress', 't', '1', 'coder', 'y', ?, ?)`,
    ).run(T0, T0, T0, T0)
    old.exec("UPDATE requests SET kind = NULL, job_state = NULL")
    ensureRequestProjection(old)
    expect((old.prepare("SELECT COUNT(*) AS n FROM request_label_drift").get() as { n: number }).n).toBe(0)
    expect(labelDriftCount(old)).toBe(0)
    old.close()
    db = new Database(path.join(tmp, "db.sqlite"))
  })

  it("clears drift rows written before the backfill ran (the 6,483 on the Mac)", () => {
    const at = (db.prepare("SELECT at FROM request_backfills WHERE name = ?").get(BACKFILL_3194) as { at: number }).at
    db.prepare("INSERT INTO request_label_drift (request_id, stored, label, job_state, at) VALUES ('x', 'in_progress', 'no_state', NULL, ?), ('y', 'done', 'in_progress', 'working', ?)")
      .run(at - 1_000, at + 1_000)
    ensureRequestProjection(db)
    expect(db.prepare("SELECT request_id FROM request_label_drift").all()).toEqual([{ request_id: "y" }])
  })
})
