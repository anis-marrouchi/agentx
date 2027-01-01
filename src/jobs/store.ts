import type Database from "better-sqlite3"
import { storedOrigin, type RootInitiator } from "@/a2a/initiator"
import { ensureColumns } from "@/storage/sqlite"
import { handoffRootReader, originViewOf, type OriginView } from "./asked-first"
import { ensureRequestTables, HOME_LINK_MAX, OWNER_ASKED, TEXT_MAX, type RequestHome } from "@/requests/store"
import { writeDue } from "@/requests/due-record"
import { labelWork } from "@/requests/label-store"
import { ensureJobEvents } from "./outbox"
import { writeOrigin } from "./origin-row"
import { followLabelSql } from "./request-label"
import { transition, transitionAll } from "./transition"

// --- The job ledger (#1861) ---
//
// One record per piece of assigned work, whatever door it came through:
// an owner turn, an agent-to-agent hand-off, an issue mention, a cron or
// a workflow step. It is not a new table: a job is a row of `requests`
// with a few more columns.
//
//   - A row the owner's turn opened (requests/tracker.ts) keeps its own
//     `state` and everything that reads it. Its job state is read from
//     that state until a run declares one.
//   - A row opened at any other door has `state = 'job'`. No reader of
//     open requests lists that state, so the Desk, the requests check
//     and the owner's notices do not see it. Its state is `job_state`.
//
// Every call is one small synchronous statement, like the request store.

/** `state` of a row that is only a job: not an owner's request. */
export const JOB_ROW_STATE = "job"

/** Where the work came in. */
export const JOB_DOORS = ["owner", "a2a", "mention", "cron", "workflow", "api"] as const
export type JobDoor = (typeof JOB_DOORS)[number]

/** What a job is doing, as its last run declared it or the daemon found it.
 *    working   a run is on it (or was, and has not said otherwise yet)
 *    continue  the run ended with work left: the daemon wakes it at `wakeAt`
 *    waiting   on someone (`waitingOn`), until `until`
 *    blocked   cannot go on: `note` says why
 *    stalled   no live run, no wake, no waiter: found by the daemon
 *    done      finished, with its proof
 *    dropped   declined or dropped (owner rows only) */
import { JOB_STATES, type JobState } from "./columns"
export { JOB_STATES, type JobState }
export const OPEN_JOB_STATES: readonly JobState[] = ["working", "continue", "waiting", "blocked", "stalled"]

export const JOB_NOTE_MAX = 1000
const WHO_MAX = 200
const HEADLINE_COL_MAX = 120
/** Why a job that was only a daemon message is dropped. */
export const SYSTEM_JOB_NOTE = "a message from the daemon, not work: not a job (#2555)"

/** What a run says about its job when it ends (design point 2). */
export type JobDeclaration =
  | { state: "done"; proof: string }
  | { state: "continue"; wakeAt: number; note: string }
  | { state: "waiting"; on: string; until: number; note?: string }
  | { state: "blocked"; why: string }

export interface JobRecord {
  id: string
  door: JobDoor
  state: JobState
  /** Who asked: "owner", an agent id, `agent@peer`, `cron:<name>`, a login. */
  requester: string | null
  /** The agent that owes the work. */
  assignee: string
  /** The chat its runs happen in. */
  channel: string
  chatId: string
  text: string
  headline: string | null
  /** Where the work lives: the issue or merge request. */
  home: RequestHome | null
  parentId: string | null
  /** Who started its chain, and the chain's root id (#3341). Null on a row
   *  written before that was kept: shown as "not recorded". */
  origin: RootInitiator | null
  /** When the daemon starts its next run (state continue). */
  wakeAt: number | null
  /** How many times the daemon has woken it. */
  wakeCount: number
  /** Who it waits on, and until when (state waiting). */
  waitingOn: string | null
  until: number | null
  /** What is left, why it is blocked, or why it stalled. */
  note: string | null
  /** The proof of a finished job. */
  proof: string | null
  /** When a run last declared the state, and which run. */
  declaredAt: number | null
  declaredRun: string | null
  /** When the daemon asked the run for a state it did not give. Once per run end. */
  stateAskedAt: number | null
  stalledAt: number | null
  /** When its requester was told it stalled. */
  requesterToldAt: number | null
  /** The node its assignee runs on, when not this one, and its id there. */
  peer: string | null
  remoteId: string | null
  createdAt: number
  updatedAt: number
  closedAt: number | null
  /** Who closed it from outside a run (#2318): its requester or assignee.
   *  Null: a run, or the daemon, closed it. */
  closedBy: string | null
  /** True for a row the owner's turn opened: `requests` machinery owns
   *  its closing. */
  ownerRequest: boolean
}

export interface JobRun {
  runId: string
  linkedAt: number
  /** From the run's trace. Null when the trace is not kept here. */
  status: string | null
  startedAt: number | null
  finishedAt: number | null
  costUsd: number | null
  error: string | null
}

// The job columns live in ./columns, which imports nothing: the request
// store adds them too (#3194), so it cannot import this file.
import { JOB_COLUMNS } from "./columns"
export { JOB_COLUMNS }

/** Adds the job columns to `requests`. By name, so it cannot clash with
 *  a migration number, and safe to run on every start. */
export function ensureJobColumns(db: Database.Database): void {
  ensureRequestTables(db)
  ensureColumns(db, "requests", JOB_COLUMNS)
  db.exec(`
    CREATE INDEX IF NOT EXISTS idx_requests_job_state ON requests(job_state) WHERE job_state IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_requests_parent ON requests(parent_id) WHERE parent_id IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_requests_wake ON requests(wake_at) WHERE wake_at IS NOT NULL;
    -- The sweep's reads: due-time gate, jobs on peers, untold stalls, prune (#3113).
    CREATE INDEX IF NOT EXISTS idx_requests_agent_wake ON requests(agent_id, wake_at) WHERE wake_at IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_requests_peer_kind ON requests(kind) WHERE peer IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_requests_job_stalled ON requests(job_state, requester_told_at, stalled_at) WHERE job_state IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_requests_job_closed ON requests(job_state, closed_at) WHERE job_state IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_requests_job_updated ON requests(job_state, updated_at) WHERE job_state IS NOT NULL;
    -- Job rows are found by kind now (#3194 S12): see idx_requests_job_home_kind (requests/projection.ts).
    DROP INDEX IF EXISTS idx_requests_job_home;
  `)
  // Each agent's last batched wake (#2891), kept through restarts (#3265).
  db.exec("CREATE TABLE IF NOT EXISTS job_wake_batches (agent_id TEXT PRIMARY KEY, at INTEGER NOT NULL, lead_id TEXT NOT NULL)")
  // Every job state move is logged in the same transaction (#3194).
  ensureJobEvents(db)
  retireWatcherTable(db)
}

/** Task watchers were a second ledger of handed-out work, removed in
 *  #1900: nothing reads `task_watchers` any more. An empty one is
 *  dropped; one that still holds rows is left as it is, so no record is
 *  lost (export it, empty it, and the next start drops it). The check
 *  and the drop are one transaction. Never throws: a database it cannot
 *  write (read-only, locked) keeps the table until a later start. */
export function retireWatcherTable(db: Database.Database): void {
  try {
    db.transaction(() => {
      const has = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'task_watchers'").get()
      if (!has || db.prepare("SELECT 1 FROM task_watchers LIMIT 1").get()) return
      db.exec("DROP TABLE task_watchers")
    })()
  } catch {
    // Left for a later start.
  }
}

/** The job state an open owner request's own state reads as (#3194): what
 *  a spent wake hands it back to. Never NULL: a request row with no job
 *  state reads as no state at all (src/jobs/request-label.ts). */
const REQUEST_JOB_STATE_SQL = `CASE state
  WHEN 'waiting_owner' THEN 'waiting'
  WHEN 'waiting_other' THEN 'waiting'
  WHEN 'needs_attention' THEN 'blocked'
  ELSE 'working' END`

/** What a spent wake hands an owner request back to (ownerWakeSpent). */
const SPENT_JOB_STATE = `CASE WHEN declared_at IS NULL THEN ${REQUEST_JOB_STATE_SQL} ELSE 'working' END`

/** The job state of any row of `requests`, in SQL. A closed owner request
 *  is closed whatever a run declared; an open one reads its declared
 *  state, else the one its request state means. */
export const JOB_STATE_SQL = `CASE
  WHEN state = 'done' THEN 'done'
  WHEN state IN ('declined', 'dropped') THEN 'dropped'
  WHEN job_state IS NOT NULL THEN job_state
  WHEN state IN ('waiting_owner', 'waiting_other') THEN 'waiting'
  WHEN state = 'needs_attention' THEN 'blocked'
  ELSE 'working' END`

function toJob(r: any): JobRecord {
  const ownerRequest = (r.kind ?? r.state) !== JOB_ROW_STATE
  const state = r.derived_state as JobState
  // An owner request no run declared a state on says what it waits on
  // itself. (Its job state is never NULL now, #3194: the backfill and the
  // request moves write it, so "no declared state" is declared_at.)
  const legacy = ownerRequest && !r.declared_at
  return {
    id: r.id,
    door: (JOB_DOORS as readonly string[]).includes(r.door) ? r.door : "owner",
    state,
    requester: r.requester ?? (ownerRequest ? r.owed_to ?? r.sender ?? "owner" : null),
    assignee: r.agent_id, channel: r.channel, chatId: r.chat_id,
    text: r.text, headline: r.headline ?? null,
    home: r.home_kind && r.home_link ? { kind: r.home_kind, link: r.home_link } : null,
    parentId: r.parent_id ?? null,
    origin: storedOrigin(r.origin_json),
    wakeAt: r.wake_at ?? null, wakeCount: r.wake_count ?? 0,
    waitingOn: r.waiting_on ?? (legacy && r.state === "waiting_owner" ? "owner" : null),
    until: state === "waiting" ? r.due_at ?? null : null,
    note: r.job_note ?? (legacy ? r.attention_reason ?? r.due_line ?? r.question ?? null : null),
    proof: r.evidence ?? null,
    declaredAt: r.declared_at ?? null, declaredRun: r.declared_run ?? null, stateAskedAt: r.state_asked_at ?? null,
    stalledAt: r.stalled_at ?? null, requesterToldAt: r.requester_told_at ?? null,
    peer: r.peer ?? null, remoteId: r.remote_id ?? null,
    createdAt: r.created_at, updatedAt: r.updated_at, closedAt: r.closed_at ?? null,
    closedBy: ownerRequest ? null : r.closed_by ?? null,
    ownerRequest,
  }
}

const SELECT = `SELECT *, ${JOB_STATE_SQL} AS derived_state FROM requests`
const placeholders = (n: number) => Array(n).fill("?").join(",")
const clip = (s: string, n: number) => s.replace(/\s+/g, " ").trim().slice(0, n)

/** WHERE clause of a row that is not closed, as a job or as a request. */
const OPEN_ROW = "state NOT IN ('done', 'declined', 'dropped') AND COALESCE(job_state, '') NOT IN ('done', 'dropped')"
/** A blocked or stalled job: its note is the reason, never written over. */
const NOT_FAILED = "COALESCE(job_state, '') NOT IN ('blocked', 'stalled')"
/** How the note of a job here starts when it stalled because its job on
 *  the other node stalled (mesh.ts): that node is still read for it. */
export const peerNotePrefix = (peer: string) => `on ${peer}: `
/** A row whose wake the daemon starts: a job that continues, or a request
 *  waiting on someone else at its check time (armDueWake, #3194 PR 1c). */
const WAKES = "(job_state = 'continue' OR (job_state = 'waiting' AND kind = 'request' AND COALESCE(waiting_on, '') != 'owner'))"
const STALLED_BY_PEER = "job_state = 'stalled' AND substr(COALESCE(job_note, ''), 1, length(peer) + 5) = 'on ' || peer || ': '"

export interface JobQuery {
  /** Only these states. Unset: every state. */
  states?: readonly JobState[]
  door?: JobDoor
  assignee?: string
  requester?: string
  /** Children of this job. */
  parentId?: string
  /** Only jobs with no parent. */
  roots?: boolean
  limit: number
  offset?: number
}

export class JobStore {
  constructor(private db: Database.Database) {
    ensureJobColumns(db)
    db.pragma("foreign_keys = ON")
  }

  /** Open a job at a door other than the owner's turn: working, linked to
   *  the run that started it when there is one. False when the id exists. */
  open(input: {
    id: string; door: Exclude<JobDoor, "owner">; requester: string | null; assignee: string
    channel: string; chatId: string; text: string
    /** What the job is called, as its sender wrote it (#2555). */
    headline?: string | null
    home?: RequestHome | null; parentId?: string | null; runId?: string | null
    /** The record of the turn that opens it (#3341); unset: its parent's. */
    origin?: RootInitiator | null
    peer?: string | null; remoteId?: string | null
    /** Unset: working. A job handed to another node starts waiting on it. */
    state?: "working" | "waiting"
    waitingOn?: string | null
    /** The workflow whose run opened it: its label for who asked (#3342). */
    workflowId?: string | null
    now: number
  }): boolean {
    const res = transition(this.db, {
      id: input.id, by: "job:open",
      sql: `INSERT OR IGNORE INTO requests (id, state, kind, channel, chat_id, sender, agent_id, text, headline, created_at, updated_at, state_changed_at,
         door, job_state, requester, parent_id, home_kind, home_link, peer, remote_id, waiting_on)
       VALUES (?, '${JOB_ROW_STATE}', '${JOB_ROW_STATE}', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      params: [
      input.id, input.channel, input.chatId, input.requester ? clip(input.requester, WHO_MAX) : null, input.assignee,
      input.text.slice(0, TEXT_MAX), input.headline ? clip(input.headline, HEADLINE_COL_MAX) : null, input.now, input.now, input.now,
      input.door, input.state ?? "working", input.requester ? clip(input.requester, WHO_MAX) : null, input.parentId ?? null,
      input.home?.kind ?? null, input.home ? input.home.link.slice(0, HOME_LINK_MAX) : null,
      input.peer ?? null, input.remoteId ?? null, input.waitingOn ? clip(input.waitingOn, WHO_MAX) : null,
      ],
    })
    if (res.changed) writeOrigin(this.db, input.id, input)
    if (res.changed && input.runId) this.linkRun(input.id, input.runId, input.now)
    if (res.changed) labelWork(this.db, input.id, input.now, { workflowId: input.workflowId ?? null })
    return res.changed
  }

  /** Mark the door of a row the owner's turn opened, and its parent. */
  tagOwnerRow(id: string, tag: { parentId?: string | null }): void {
    this.db.prepare("UPDATE requests SET door = COALESCE(door, 'owner'), parent_id = COALESCE(?, parent_id) WHERE id = ? AND kind != ?")
      .run(tag.parentId ?? null, id, JOB_ROW_STATE)
  }

  /** Who asked first and the hands a job, request or promise went through. */
  originView(id: string): OriginView | null {
    const job = this.get(id)
    return job ? originViewOf(job, { job: (i) => this.get(i), handoffRoot: handoffRootReader(this.db) }) : null
  }

  get(id: string): JobRecord | null {
    const row = this.db.prepare(`${SELECT} WHERE id = ?`).get(id)
    return row ? toJob(row) : null
  }

  /** The job a run, or a delegation, belongs to. */
  byRun(runId: string): JobRecord | null {
    return this.byLink("run", runId)
  }

  byDelegation(delegationId: string): JobRecord | null {
    return this.byLink("delegation", delegationId)
  }

  private byLink(kind: string, ref: string): JobRecord | null {
    const row = this.db.prepare(
      `SELECT r.*, ${JOB_STATE_SQL} AS derived_state
       FROM requests r JOIN request_links l ON l.request_id = r.id WHERE l.kind = ? AND l.ref = ?`,
    ).get(kind, ref)
    return row ? toJob(row) : null
  }

  /** The open mention job of this assignee at this home, newest first: a
   *  new comment on the same issue continues it. Mention jobs only: a
   *  hand-off that names the issue is its own job, and a comment must not
   *  link its run to it (or close it). Not owner rows. */
  openAtHome(assignee: string, homeLink: string): JobRecord | null {
    const row = this.db.prepare(
      `${SELECT} WHERE kind = ? AND door = 'mention' AND agent_id = ? AND home_link = ? AND job_state IN (${placeholders(OPEN_JOB_STATES.length)})
       ORDER BY created_at DESC, rowid DESC LIMIT 1`,
    ).get(JOB_ROW_STATE, assignee, homeLink.slice(0, HOME_LINK_MAX), ...OPEN_JOB_STATES)
    return row ? toJob(row) : null
  }

  /** A run of the job. A run belongs to one job: the first that linked it. */
  linkRun(id: string, runId: string, now: number): void {
    this.db.prepare("INSERT OR IGNORE INTO request_links (request_id, kind, ref, at) VALUES (?, 'run', ?, ?)").run(id, runId, now)
  }

  linkDelegation(id: string, delegationId: string, now: number, agent: string | null = null): void {
    this.db.prepare("INSERT OR IGNORE INTO request_links (request_id, kind, ref, at, agent) VALUES (?, 'delegation', ?, ?, ?)").run(id, delegationId, now, agent)
  }

  /** A run started on the job: it is working again. Clears a wake that
   *  fired, a wait and a stall. A closed job stays closed. */
  working(id: string, now: number): boolean {
    return this.move(id, "job:working",
      `UPDATE requests SET job_state = 'working', ${followLabelSql({ job_state: "'working'", waiting_on: "NULL" }, now)},
         updated_at = ?, wake_at = NULL, waiting_on = NULL, stalled_at = NULL, requester_told_at = NULL, state_asked_at = NULL
       WHERE id = ? AND ${OPEN_ROW}`,
      [now, id])
  }

  /** A run started on an owner's request whose wake the daemon took: the
   *  wake is spent. Its job state goes back to the request's own, which
   *  the request's checks follow (and a later due time can arm a wake
   *  again); once a run declared a job state on it, it is working, and
   *  the minute check follows it. A wake still armed for later stays.
   *  Not a touch: the request's quiet check still counts from its last
   *  move. False when there was no spent wake on it. */
  ownerWakeSpent(id: string): boolean {
    // Never NULL (#3194 C1): a request row with no job state reads as no
    // state at all, and would count as drift on every spent wake.
    return transition(this.db, {
      id, by: "job:ownerWakeSpent",
      sql: `UPDATE requests SET job_state = ${SPENT_JOB_STATE}, ${followLabelSql({ job_state: SPENT_JOB_STATE })},
         job_note = CASE WHEN declared_at IS NULL THEN NULL ELSE job_note END, stalled_at = NULL, requester_told_at = NULL
       WHERE id = ? AND kind != '${JOB_ROW_STATE}' AND job_state = 'continue' AND wake_at IS NULL AND ${OPEN_ROW}`,
      params: [id],
    }).changed
  }

  /** Owner's requests left in "continue" with no wake set and no run ever
   *  declared on them, last moved before `before`: a wake that fired and
   *  whose run never handed the request back (#1861). */
  spentOwnerWakes(before: number, limit = 200): JobRecord[] {
    return this.db.prepare(
      `${SELECT} WHERE kind != '${JOB_ROW_STATE}' AND job_state = 'continue' AND wake_at IS NULL AND declared_at IS NULL
         AND updated_at < ? AND ${OPEN_ROW} ORDER BY updated_at, rowid LIMIT ?`,
    ).all(before, limit).map(toJob)
  }

  /** What the run said about the job as it ended. False when the job is
   *  closed or missing. Done closes a job row with its proof. An owner's
   *  request is not closed here (false): that stays with agentx_request,
   *  which checks the proof against the owner's words. */
  declare(id: string, d: JobDeclaration, by: { runId?: string | null; now: number }): boolean {
    const { now } = by
    const run = by.runId ?? null
    if (d.state === "done") {
      const proof = clip(d.proof, JOB_NOTE_MAX)
      if (!proof) throw new Error("a finished job needs its proof")
      return this.move(id, "job:declare",
        `UPDATE requests SET job_state = 'done', updated_at = ?, state_changed_at = ?, declared_at = ?, declared_run = ?, wake_at = NULL,
           waiting_on = NULL, stalled_at = NULL, job_note = NULL, evidence = ?, closed_at = ?
         WHERE id = ? AND kind = '${JOB_ROW_STATE}' AND ${OPEN_ROW}`,
        [now, now, now, run, proof, now, id])
    }
    if (d.state === "continue") {
      return this.move(id, "job:declare",
        `UPDATE requests SET job_state = 'continue', ${followLabelSql({ job_state: "'continue'", waiting_on: "NULL" }, now)},
           updated_at = ?, declared_at = ?, declared_run = ?, wake_at = ?, job_note = ?, waiting_on = NULL, stalled_at = NULL
         WHERE id = ? AND ${OPEN_ROW}`,
        [now, now, run, d.wakeAt, clip(d.note, JOB_NOTE_MAX), id])
    }
    if (d.state === "waiting") {
      const on = clip(d.on, WHO_MAX)
      if (!on) throw new Error("a waiting job names who it waits on")
      // A quoted waiter is a parameter in the SET, so the label reads it
      // the same way: owner → waiting_owner, anyone else → waiting_other.
      // The end of the wait is its one due time, set by the agent that waits (#3340).
      return this.db.transaction(() => this.move(id, "job:declare",
        `UPDATE requests SET job_state = 'waiting', ${followLabelSql({ job_state: "'waiting'", waiting_on: on === "owner" ? "'owner'" : "NULL" }, now)},
           updated_at = ?, declared_at = ?, declared_run = ?, waiting_on = ?, job_note = ?, wake_at = NULL, stalled_at = NULL
         WHERE id = ? AND ${OPEN_ROW}`,
        [now, now, run, on, d.note ? clip(d.note, JOB_NOTE_MAX) : null, id])
        && (writeDue(this.db, id, d.until, this.get(id)?.assignee ?? null, now), true))()
    }
    const why = clip(d.why, JOB_NOTE_MAX)
    if (!why) throw new Error("a blocked job says why")
    return this.move(id, "job:declare",
      `UPDATE requests SET job_state = 'blocked', ${followLabelSql({ job_state: "'blocked'", waiting_on: "NULL" }, now)},
         updated_at = ?, declared_at = ?, declared_run = ?, job_note = ?, wake_at = NULL, waiting_on = NULL, stalled_at = NULL
       WHERE id = ? AND ${OPEN_ROW}`,
      [now, now, run, why, id])
  }

  /** Close a job from outside its runs (#2318): its chat may be gone, so
   *  no run can state it. Only its requester or its assignee may, with a
   *  proof line; a job with a run on it (working) states itself, and a
   *  row the owner's turn opened closes through `agentx requests`. The
   *  row keeps who closed it, when, and the proof. Null: closed; else why not. */
  closeFromOutside(id: string, c: { state: "done" | "dropped"; proof: string; by: string; now: number }): string | null {
    const job = this.get(id)
    if (!job) return `no job "${id}"`
    if (job.ownerRequest) return `${id} is a request: close it with agentx requests done or drop`
    if (job.closedAt !== null || !OPEN_JOB_STATES.includes(job.state)) return `${id} is already closed (${job.state})`
    const by = clip(c.by, WHO_MAX)
    if (!by || (by !== job.requester && by !== job.assignee)) {
      return `only its requester (${job.requester ?? "none"}) or its assignee (${job.assignee}) may close ${id}`
    }
    if (job.state === "working") return `${id} has a run on it: that run states its state`
    const proof = clip(c.proof, JOB_NOTE_MAX)
    if (!proof) return "a close needs its proof line"
    const changed = this.move(id, "job:closeFromOutside",
      `UPDATE requests SET job_state = ?, updated_at = ?, state_changed_at = ?, closed_at = ?, closed_by = ?, evidence = ?,
         job_note = ?, wake_at = NULL, waiting_on = NULL
       WHERE id = ? AND kind = '${JOB_ROW_STATE}' AND ${OPEN_ROW} AND COALESCE(job_state, '') != 'working'`,
      [c.state, c.now, c.now, c.now, by, proof, `closed by ${by} from outside its chat`, id])
    return changed ? null : `${id} changed while closing: read it again`
  }

  /** The daemon asked the ended run for the state it did not give. */
  markStateAsked(id: string, now: number): boolean {
    return this.db.prepare(`UPDATE requests SET state_asked_at = ? WHERE id = ? AND state_asked_at IS NULL AND ${OPEN_ROW}`).run(now, id).changes > 0
  }

  /** No live run, no wake, no waiter. True the first time; a job already
   *  stalled keeps its first reason and time. */
  markStalled(id: string, reason: string, now: number): boolean {
    return this.move(id, "job:stall",
      `UPDATE requests SET job_state = 'stalled', ${followLabelSql({ job_state: "'stalled'" }, now)},
         stalled_at = ?, updated_at = ?, job_note = ?, wake_at = NULL, requester_told_at = NULL
       WHERE id = ? AND ${OPEN_ROW} AND COALESCE(job_state, '') != 'stalled'`,
      [now, now, clip(reason, JOB_NOTE_MAX), id])
  }

  /** Stalled jobs whose requester was not told yet, oldest first. `after`
   *  pages on: only jobs that come after that one in this order. */
  stalledUntold(limit = 50, after?: { stalledAt: number; id: string }): JobRecord[] {
    const page = after ? " AND (stalled_at > ? OR (stalled_at = ? AND rowid > (SELECT rowid FROM requests WHERE id = ?)))" : ""
    const args: unknown[] = after ? [after.stalledAt, after.stalledAt, after.id, limit] : [limit]
    return this.db.prepare(
      `${SELECT} WHERE job_state = 'stalled' AND requester_told_at IS NULL AND ${OPEN_ROW}${page} ORDER BY stalled_at, rowid LIMIT ?`,
    ).all(...args).map(toJob)
  }

  /** Claims the telling: true for the one caller that may send it. */
  markRequesterTold(id: string, now: number): boolean {
    return this.db.prepare("UPDATE requests SET requester_told_at = ? WHERE id = ? AND requester_told_at IS NULL").run(now, id).changes > 0
  }

  /** Jobs whose wake time has come, oldest wake first. */
  dueWakes(now: number, limit = 20): JobRecord[] {
    return this.db.prepare(
      // Not while the owner (or the agent a promise is owed to) is asked
      // whether its close as superseded stands (#2835): nothing to do yet.
      // A request waiting on someone else wakes at its check time, the
      // due time armDueWake set (#3194 PR 1c): its job state stays waiting.
      `${SELECT} WHERE wake_at IS NOT NULL AND wake_at <= ? AND ${WAKES} AND ${OPEN_ROW}
         AND NOT (state = 'waiting_owner' AND COALESCE(owner_check, '') = '${OWNER_ASKED}') ORDER BY wake_at, rowid LIMIT ?`,
    ).all(now, limit).map(toJob)
  }

  /** Claims a due wake: clears it and counts it. True for the one caller
   *  that may start the run. */
  takeWake(id: string, now: number, dueBy = now): boolean {
    return this.db.prepare(
      `UPDATE requests SET wake_at = NULL, wake_count = COALESCE(wake_count, 0) + 1, updated_at = ?
       WHERE id = ? AND wake_at IS NOT NULL AND wake_at <= ? AND ${OPEN_ROW}`,
    ).run(now, id, dueBy).changes > 0
  }

  /** Sets the job's note and nothing else. A full run takes its
   *  `[full run]` mark off as it starts (#2891 cut 2b, jobs/lean-wake.ts). */
  setNote(id: string, note: string | null): boolean {
    return this.db.prepare(`UPDATE requests SET job_note = ? WHERE id = ? AND ${OPEN_ROW}`)
      .run(note === null ? null : clip(note, JOB_NOTE_MAX), id).changes > 0
  }

  /** The agent's last batched wake (#2891): when, and the job it ran in. */
  lastBatch(agentId: string): { at: number; leadId: string } | null {
    const r = this.db.prepare("SELECT at, lead_id FROM job_wake_batches WHERE agent_id = ?").get(agentId) as { at: number; lead_id: string } | undefined
    return r ? { at: r.at, leadId: r.lead_id } : null
  }

  setLastBatch(agentId: string, at: number, leadId: string): void {
    this.db.prepare(
      "INSERT INTO job_wake_batches (agent_id, at, lead_id) VALUES (?, ?, ?) ON CONFLICT(agent_id) DO UPDATE SET at = excluded.at, lead_id = excluded.lead_id",
    ).run(agentId, at, leadId)
  }

  /** Forget the agent's last batch, only when it is still that one. */
  clearLastBatch(agentId: string, at: number, leadId: string): void {
    this.db.prepare("DELETE FROM job_wake_batches WHERE agent_id = ? AND at = ? AND lead_id = ?").run(agentId, at, leadId)
  }

  /** Arm a wake the daemon decided on itself (background work ended, a
   *  watcher or a resend, a start that did not take): the job continues
   *  at `at`, with why. Never a blocked or stalled job: its reason stands. */
  armWake(id: string, at: number, note: string, now: number): boolean {
    return this.move(id, "job:wake",
      `UPDATE requests SET job_state = 'continue', ${followLabelSql({ job_state: "'continue'", waiting_on: "NULL" }, now)},
         wake_at = ?, job_note = ?, updated_at = ?, waiting_on = NULL, stalled_at = NULL
       WHERE id = ? AND ${OPEN_ROW} AND ${NOT_FAILED}`,
      [at, clip(note, JOB_NOTE_MAX), now, id])
  }

  /** What a waiting job waited for has happened (#3194 PR 3, a listener
   *  read from the job): it continues now, its note kept with why. Only a
   *  job still waiting, and not on the owner: anything that moved it
   *  since stands, so a second event for the same wait does nothing. */
  wakeOnEvent(id: string, why: string, now: number): boolean {
    return this.move(id, "event:wake",
      `UPDATE requests SET job_state = 'continue', ${followLabelSql({ job_state: "'continue'", waiting_on: "NULL" }, now)},
         wake_at = ?, job_note = substr(CASE WHEN COALESCE(job_note, '') = '' THEN ? ELSE ? || ' — ' || job_note END, 1, ${JOB_NOTE_MAX}),
         updated_at = ?, waiting_on = NULL, stalled_at = NULL
       WHERE id = ? AND ${OPEN_ROW} AND job_state = 'waiting' AND COALESCE(waiting_on, '') != 'owner'`,
      [now, clip(why, 300), clip(why, 300), now, id])
  }

  /** Arm again a wake that was taken and whose run never began. Only
   *  while the job is as `takeWake` left it (continue, no wake set):
   *  whatever moved it since (a stop, a declaration) stands. */
  rearmWake(id: string, at: number, note: string, now: number): boolean {
    return this.db.prepare(
      `UPDATE requests SET wake_at = ?, job_note = ?, updated_at = ?
       WHERE id = ? AND ${WAKES} AND wake_at IS NULL AND ${OPEN_ROW}`,
    ).run(at, clip(note, JOB_NOTE_MAX), now, id).changes > 0
  }

  /** Move a due wake to a later time, and nothing else: for a job the
   *  daemon does not wake itself (a schedule's). */
  deferWake(id: string, at: number): boolean {
    return this.db.prepare(
      `UPDATE requests SET wake_at = ? WHERE id = ? AND wake_at IS NOT NULL AND ${WAKES} AND ${OPEN_ROW}`,
    ).run(at, id).changes > 0
  }

  /** The job an earlier firing of this schedule left to continue, for
   *  this agent: the next firing goes on with it. */
  continuedBySchedule(assignee: string, requester: string): JobRecord | null {
    const row = this.db.prepare(
      `${SELECT} WHERE door = 'cron' AND agent_id = ? AND requester = ? AND job_state = 'continue' AND kind = '${JOB_ROW_STATE}' AND ${OPEN_ROW}
       ORDER BY created_at DESC, rowid DESC LIMIT 1`,
    ).get(assignee, requester)
    return row ? toJob(row) : null
  }

  /** How many runs began on the job so far. */
  runCount(id: string): number {
    return (this.db.prepare("SELECT COUNT(*) AS n FROM request_links WHERE request_id = ? AND kind = 'run'").get(id) as { n: number }).n
  }

  /** The open job of this agent in this chat that waits on `waiter`, the
   *  one that has waited longest first. */
  waitingInChat(assignee: string, channel: string, chatId: string, waiter: string): JobRecord | null {
    const row = this.db.prepare(
      `${SELECT} WHERE agent_id = ? AND channel = ? AND chat_id = ? AND job_state = 'waiting' AND waiting_on = ? AND ${OPEN_ROW}
       ORDER BY COALESCE(declared_at, updated_at), rowid LIMIT 1`,
    ).get(assignee, channel, chatId, waiter)
    return row ? toJob(row) : null
  }

  /** The newest open job of this agent in this chat: what takes a closing
   *  reply when no job there waits on its background work. */
  latestInChat(assignee: string, channel: string, chatId: string): JobRecord | null {
    const row = this.db.prepare(
      `${SELECT} WHERE agent_id = ? AND channel = ? AND chat_id = ? AND kind != 'candidate' AND ${OPEN_ROW}
       ORDER BY updated_at DESC, rowid DESC LIMIT 1`,
    ).get(assignee, channel, chatId)
    return row ? toJob(row) : null
  }

  /** Count a cost no run's trace carries: a turn nobody asked for, run
   *  when the job's background work ended. */
  addCost(id: string, usd: number): void {
    if (!(usd > 0)) return
    this.db.prepare("UPDATE requests SET extra_cost_usd = COALESCE(extra_cost_usd, 0) + ? WHERE id = ?").run(usd, id)
  }

  /** What the job cost so far: its runs, where the traces priced them,
   *  and the turns nobody asked for. */
  costUsd(id: string): number {
    const extra = (this.db.prepare("SELECT extra_cost_usd AS usd FROM requests WHERE id = ?").get(id) as { usd: number | null } | undefined)?.usd ?? 0
    return this.runs(id).reduce((sum, r) => sum + (r.costUsd ?? 0), extra)
  }

  /** The open jobs the minute check may stall, least recently moved
   *  first: working, continue or waiting, with no wake set, on this node;
   *  an owner's request only once a run declared a job state on it. */
  unheldCandidates(limit = 500): JobRecord[] {
    return this.db.prepare(
      `${SELECT} WHERE job_state IN ('working', 'continue', 'waiting') AND wake_at IS NULL AND peer IS NULL AND ${OPEN_ROW}
         AND (kind = '${JOB_ROW_STATE}' OR declared_at IS NOT NULL)
         AND NOT (kind = 'request' AND job_state = 'waiting' AND waiting_on = 'owner')
       ORDER BY updated_at, rowid LIMIT ?`,
    ).all(limit).map(toJob)
  }

  /** Open jobs whose agent runs on another node: the ones this node asks
   *  that node about (phase 4). Not a blocked or stalled job: its note is
   *  why, and the other node's line must not write over it. */
  openOnPeers(limit = 30): JobRecord[] {
    return this.openOnPeersPage(0, limit).jobs
  }

  /** One page of them in a fixed order (the order they were recorded),
   *  after the row `after`. `last` is the row to pass for the next page.
   *  A caller that walks the pages reads every one of them, however many
   *  there are and however old (#1888). A job stalled here because it
   *  stalled there is read too: that node may still finish it. */
  openOnPeersPage(after: number, limit = 30): { jobs: JobRecord[]; last: number } {
    const rows = this.db.prepare(
      `SELECT *, rowid AS page_row, ${JOB_STATE_SQL} AS derived_state FROM requests
       WHERE kind = ? AND peer IS NOT NULL AND ${OPEN_ROW} AND (${NOT_FAILED} OR (${STALLED_BY_PEER})) AND rowid > ?
       ORDER BY rowid LIMIT ?`,
    ).all(JOB_ROW_STATE, after, limit) as Array<{ page_row: number }>
    return { jobs: rows.map(toJob), last: rows.length ? rows[rows.length - 1].page_row : after }
  }

  /** What the other node says about a job handed to it: its id there and
   *  its status line, kept as the note. Not a touch: reading is not progress.
   *  A job blocked or stalled meanwhile keeps its reason. */
  setRemote(id: string, remoteId: string, note: string): boolean {
    return this.db.prepare(`UPDATE requests SET remote_id = ?, job_note = ? WHERE id = ? AND peer IS NOT NULL AND ${OPEN_ROW} AND ${NOT_FAILED}`)
      .run(remoteId, clip(note, JOB_NOTE_MAX), id).changes > 0
  }

  /** Open jobs that are only a daemon message (#2555): a hand-off's
   *  answer, a notice digest, a wake. Opened before the doors filtered
   *  them; dropped once, with why. Returns how many. */
  dropSystemJobs(isSystem: (text: string) => boolean, now: number): number {
    const rows = this.db.prepare(
      `SELECT id, text FROM requests WHERE kind = '${JOB_ROW_STATE}' AND job_state IN (${placeholders(OPEN_JOB_STATES.length)})`,
    ).all(...OPEN_JOB_STATES) as Array<{ id: string; text: string | null }>
    return transitionAll(this.db, rows.filter((r) => isSystem(r.text ?? "")).map((r) => ({
      id: r.id, by: "job:dropSystemJobs",
      sql: `UPDATE requests SET job_state = 'dropped', job_note = ?, updated_at = ?, state_changed_at = ?, closed_at = ?, wake_at = NULL, waiting_on = NULL
       WHERE id = ? AND kind = '${JOB_ROW_STATE}' AND ${OPEN_ROW}`,
      params: [SYSTEM_JOB_NOTE, now, now, now, r.id],
    })))
  }

  /** The other node dropped the job: it is dropped here too, with why. */
  dropPeer(id: string, note: string, now: number): boolean {
    return this.move(id, "job:dropPeer",
      `UPDATE requests SET job_state = 'dropped', job_note = ?, updated_at = ?, state_changed_at = ?, closed_at = ?, wake_at = NULL, waiting_on = NULL
       WHERE id = ? AND kind = '${JOB_ROW_STATE}' AND peer IS NOT NULL AND ${OPEN_ROW}`,
      [clip(note, JOB_NOTE_MAX), now, now, now, id])
  }

  /** A job stalled here because it stalled on the other node, which has
   *  picked it up again: it waits on that node again, quoting it. */
  peerResumed(id: string, waitingOn: string, note: string): boolean {
    return this.move(id, "job:peerResumed",
      `UPDATE requests SET job_state = 'waiting', waiting_on = COALESCE(waiting_on, ?), job_note = ?, stalled_at = NULL, requester_told_at = NULL
       WHERE id = ? AND kind = '${JOB_ROW_STATE}' AND peer IS NOT NULL AND ${OPEN_ROW} AND ${STALLED_BY_PEER}`,
      [clip(waitingOn, WHO_MAX), clip(note, JOB_NOTE_MAX), id])
  }

  /** A job waiting on another node is no longer blocked there: the next
   *  block there is told again. */
  clearPeerTold(id: string): boolean {
    return this.db.prepare(
      `UPDATE requests SET requester_told_at = NULL WHERE id = ? AND peer IS NOT NULL AND job_state = 'waiting' AND requester_told_at IS NOT NULL`,
    ).run(id).changes > 0
  }

  /** Every open job, oldest first: what the minute check walks. */
  listOpen(limit = 2000): JobRecord[] {
    return this.db.prepare(
      `${SELECT} WHERE kind != 'candidate' AND ${JOB_STATE_SQL} IN (${placeholders(OPEN_JOB_STATES.length)}) ORDER BY created_at, rowid LIMIT ?`,
    ).all(...OPEN_JOB_STATES, limit).map(toJob)
  }

  /** Jobs newest first. A turn still being answered (a candidate) is not
   *  listed: it is deleted when it just answers. */
  query(q: JobQuery): { items: JobRecord[]; total: number } {
    const where = ["kind != 'candidate'"]
    const args: unknown[] = []
    if (q.states?.length) { where.push(`${JOB_STATE_SQL} IN (${placeholders(q.states.length)})`); args.push(...q.states) }
    if (q.door === "owner") where.push("(door IS NULL OR door = 'owner')")
    else if (q.door) { where.push("door = ?"); args.push(q.door) }
    if (q.assignee) { where.push("agent_id = ?"); args.push(q.assignee) }
    if (q.requester) { where.push("COALESCE(requester, owed_to, sender) = ?"); args.push(q.requester) }
    if (q.parentId) { where.push("parent_id = ?"); args.push(q.parentId) }
    if (q.roots) where.push("parent_id IS NULL")
    const sql = where.join(" AND ")
    const total = (this.db.prepare(`SELECT COUNT(*) AS n FROM requests WHERE ${sql}`).get(...args) as { n: number }).n
    const items = this.db.prepare(`${SELECT} WHERE ${sql} ORDER BY updated_at DESC, rowid DESC LIMIT ? OFFSET ?`)
      .all(...args, q.limit, q.offset ?? 0).map(toJob)
    return { items, total }
  }

  children(id: string, limit = 200): JobRecord[] {
    return this.db.prepare(`${SELECT} WHERE parent_id = ? ORDER BY created_at, rowid LIMIT ?`).all(id, limit).map(toJob)
  }

  /** How many jobs are in each state, candidates left out. */
  counts(): Record<JobState, number> {
    const out = Object.fromEntries(JOB_STATES.map((s) => [s, 0])) as Record<JobState, number>
    const rows = this.db.prepare(`SELECT ${JOB_STATE_SQL} AS s, COUNT(*) AS n FROM requests WHERE kind != 'candidate' GROUP BY 1`).all() as Array<{ s: JobState; n: number }>
    for (const r of rows) if (r.s in out) out[r.s] = r.n
    return out
  }

  /** The job's runs, oldest first, with what their traces say. A database
   *  without the traces lists the links alone. */
  runs(id: string, limit = 200): JobRun[] {
    const links = this.db.prepare("SELECT ref, at FROM request_links WHERE request_id = ? AND kind = 'run' ORDER BY at, rowid LIMIT ?").all(id, limit) as Array<{ ref: string; at: number }>
    if (!links.length) return []
    let traces = new Map<string, any>()
    try {
      const rows = this.db.prepare(
        `SELECT task_id, status, started_at, finished_at, cost_usd, error FROM task_traces WHERE task_id IN (${placeholders(links.length)})`,
      ).all(...links.map((l) => l.ref)) as any[]
      traces = new Map(rows.map((r) => [r.task_id, r]))
    } catch {
      // No trace table here (a test database, or a reader before the first run).
    }
    return links.map((l) => {
      const t = traces.get(l.ref)
      return {
        runId: l.ref, linkedAt: l.at, status: t?.status ?? null, startedAt: t?.started_at ?? null, finishedAt: t?.finished_at ?? null,
        costUsd: t?.cost_usd ?? null, error: t?.error ?? null,
      }
    })
  }

  /** Delete job rows older than `before`: finished ones by their close,
   *  and working, blocked and stalled ones by their last move. Nothing
   *  reopens a failed cron or workflow run's job, and a job still "working"
   *  that long after its last move lost its run to a restart. A job with a
   *  wake set or a named waiter is kept: its own clock ends it. Owner
   *  requests age out with the request store's own pruning. */
  /** One move of a job's state, checked by transition() (#3194 PR 1c).
   *  True when the row changed. */
  private move(id: string, by: string, sql: string, params: unknown[]): boolean {
    return transition(this.db, { id, by, sql, params }).changed
  }

  pruneDone(before: number): number {
    return this.db.prepare(
      `DELETE FROM requests WHERE kind = ? AND ((job_state IN ('done', 'dropped') AND closed_at < ?) OR (job_state IN ('working', 'blocked', 'stalled') AND updated_at < ?))`,
    ).run(JOB_ROW_STATE, before, before).changes
  }
}
