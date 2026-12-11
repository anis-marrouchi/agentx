import type Database from "better-sqlite3"
import { ensureColumns } from "@/storage/sqlite"
import { ensureJobEvents } from "@/jobs/outbox"
import { JOB_COLUMNS } from "@/jobs/columns"
import { requestKindSql, requestLabelSql } from "@/jobs/request-label"

// --- The request state as a projection, in shadow (#3194 v2.2, B10/B11) ---
//
// `requests.state` is read from the job state (src/jobs/request-label.ts).
// Until every writer keeps the two in step, `state` is still stored, and
// this module checks it:
//
// - `kind` says what a row is (candidate, request, job), so a NULL job
//   state left by an old writer never reads as a candidate.
// - `declined` tells a decline from a drop: both are the job state
//   `dropped`, and `close_kind` already holds "superseded".
// - `due_line` holds the "Due …, still waiting on the owner" line, which
//   lived in `attention_reason` and would read as "needs attention".
// - A one-time backfill sets the job state of every request row from the
//   stored state, so the check starts at 0.
// - A trigger logs every later write where the stored state and the label
//   differ in `request_label_drift`. The step that makes `state` read-only
//   waits until that table stays empty for a week.

/** The job columns (every request row has a job state now), then the
 *  projection's own. */
export const PROJECTION_COLUMNS: Array<[string, string]> = [
  ...JOB_COLUMNS, ["attention_reason", "TEXT"], ["notified_at", "INTEGER"], ["closed_by", "TEXT"],
  ["kind", "TEXT"], ["declined", "INTEGER"], ["due_line", "TEXT"],
]

/** The name of the one-time backfill, kept in `request_backfills`. */
export const BACKFILL_3194 = "backfill:3194"

/** Now as epoch ms, in SQL. */
const NOW_MS = "CAST(ROUND((julianday('now') - 2440587.5) * 86400000) AS INTEGER)"

/** A write that can change the label: anything else (a touch, a version
 *  bump by the outbox trigger) is not checked again. */
const LABEL_INPUT_CHANGED = ["state", "job_state", "waiting_on", "attention_reason", "declined", "kind"]
  .map((c) => `OLD.${c} IS NOT NEW.${c}`).join(" OR ")

/** Rows whose stored state is not their label. Expected 0 after the
 *  backfill; job rows have no request state. */
export const LABEL_DRIFT_SQL = `SELECT COUNT(*) AS n FROM requests WHERE COALESCE(kind, ${requestKindSql()}) != 'job' AND state IS NOT (${requestLabelSql()})`

/** The job state a request row gets from its stored state (the v2.2
 *  table): the stored state wins; a job state that already reads as it
 *  is kept. Uses the row's values before the UPDATE. */
const BACKFILL_JOB_STATE = `CASE state
  WHEN 'done' THEN 'done'
  WHEN 'declined' THEN 'dropped'
  WHEN 'dropped' THEN 'dropped'
  WHEN 'in_progress' THEN CASE WHEN job_state IN ('working', 'continue') THEN job_state ELSE 'working' END
  WHEN 'waiting_owner' THEN 'waiting'
  WHEN 'waiting_other' THEN 'waiting'
  WHEN 'needs_attention' THEN CASE
    WHEN job_state IN ('blocked', 'stalled') THEN job_state
    WHEN job_state IN ('working', 'continue', 'waiting') AND attention_reason IS NOT NULL THEN job_state
    ELSE 'blocked' END
  ELSE job_state END`

/** Columns, triggers and the one-time backfill. Safe on every start, and
 *  from two processes at once: the backfill runs inside one immediate
 *  transaction that checks its own marker first. */
export function ensureRequestProjection(db: Database.Database): void {
  ensureColumns(db, "requests", PROJECTION_COLUMNS)
  ensureJobEvents(db)
  db.transaction(() => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS request_label_drift (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        request_id TEXT NOT NULL,
        stored TEXT,
        label TEXT NOT NULL,
        job_state TEXT,
        at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_request_label_drift_at ON request_label_drift(at);
      CREATE TABLE IF NOT EXISTS request_backfills (name TEXT PRIMARY KEY, at INTEGER NOT NULL, rows INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS idx_requests_job_home_kind ON requests(agent_id, home_link) WHERE kind = 'job' AND home_link IS NOT NULL;

      -- The kind follows the stored state while that is still written:
      -- a row written without its kind (an older release) gets one, and a
      -- candidate an older writer opened by its state alone is a request.
      DROP TRIGGER IF EXISTS trg_request_kind;
      CREATE TRIGGER trg_request_kind AFTER INSERT ON requests
      WHEN NEW.kind IS NOT ${requestKindSql("NEW.")}
      BEGIN
        UPDATE requests SET kind = ${requestKindSql("NEW.")} WHERE rowid = NEW.rowid;
      END;
      DROP TRIGGER IF EXISTS trg_request_kind_follow;
      CREATE TRIGGER trg_request_kind_follow AFTER UPDATE OF state ON requests
      WHEN NEW.kind IS NOT ${requestKindSql("NEW.")}
      BEGIN
        UPDATE requests SET kind = ${requestKindSql("NEW.")} WHERE rowid = NEW.rowid;
      END;
    `)
  })()
  // Rows from before the column, or written by an older release since,
  // then the backfill: both before the drift triggers, so a first start
  // logs no drift for rows the backfill was about to set (#3194 PR 1c;
  // on the Mac's first start of 0.417.0 the kind fill logged 6,483 rows).
  db.prepare(`UPDATE requests SET kind = ${requestKindSql()} WHERE kind IS NOT ${requestKindSql()}`).run()
  backfillJobStates(db)
  db.transaction(() => {
    db.exec(`
      DROP TRIGGER IF EXISTS trg_request_label_drift;
      CREATE TRIGGER trg_request_label_drift AFTER UPDATE ON requests
      WHEN NEW.kind = 'request' AND (${LABEL_INPUT_CHANGED}) AND NEW.state IS NOT (${requestLabelSql("NEW.")})
      BEGIN
        INSERT INTO request_label_drift (request_id, stored, label, job_state, at)
        VALUES (NEW.id, NEW.state, ${requestLabelSql("NEW.")}, NEW.job_state, ${NOW_MS});
      END;

      DROP TRIGGER IF EXISTS trg_request_label_drift_open;
      CREATE TRIGGER trg_request_label_drift_open AFTER INSERT ON requests
      WHEN NEW.kind = 'request' AND NEW.state IS NOT (${requestLabelSql("NEW.")})
      BEGIN
        INSERT INTO request_label_drift (request_id, stored, label, job_state, at)
        VALUES (NEW.id, NEW.state, ${requestLabelSql("NEW.")}, NEW.job_state, ${NOW_MS});
      END;
    `)
    // Drift logged before the backfill is that start's own noise, not a
    // writer's: the store the backfill ran on had not been set yet.
    db.prepare("DELETE FROM request_label_drift WHERE at < (SELECT at FROM request_backfills WHERE name = ?)").run(BACKFILL_3194)
  })()
}

/** The one-time backfill (B11). Logged: the outbox trigger writes one
 *  `event_log` row per changed job state, which are marked as the
 *  backfill's and as published, so no `job.state` goes on the bus and no
 *  listener wakes. Returns the rows changed, or null when it already ran. */
export function backfillJobStates(db: Database.Database, now = Date.now()): number | null {
  return db.transaction((): number | null => {
    if (db.prepare("SELECT 1 FROM request_backfills WHERE name = ?").get(BACKFILL_3194)) return null
    const before = (db.prepare("SELECT COALESCE(MAX(seq), 0) AS seq FROM event_log").get() as { seq: number }).seq
    const { changes } = db.prepare(
      `UPDATE requests SET
         job_state = ${BACKFILL_JOB_STATE},
         waiting_on = CASE WHEN state = 'waiting_owner' THEN 'owner' WHEN state = 'waiting_other' AND waiting_on = 'owner' THEN NULL ELSE waiting_on END,
         wake_at = CASE WHEN state IN ('waiting_owner', 'waiting_other') THEN NULL ELSE wake_at END,
         stalled_at = CASE WHEN state = 'in_progress' THEN NULL ELSE stalled_at END,
         requester_told_at = CASE WHEN state = 'needs_attention' AND job_state IS NULL
           THEN COALESCE(requester_told_at, notified_at, ?) ELSE requester_told_at END,
         due_line = CASE WHEN state = 'waiting_owner' THEN attention_reason ELSE due_line END,
         attention_reason = CASE WHEN state = 'waiting_owner' THEN NULL ELSE attention_reason END,
         declined = CASE WHEN state = 'declined' THEN 1 ELSE 0 END
       WHERE kind = 'request' AND (job_state IS NULL OR state IS NOT (${requestLabelSql()}))`,
    ).run(now)
    db.prepare("UPDATE event_log SET by = ?, published_at = ? WHERE seq > ? AND family = 'job' AND published_at IS NULL").run(BACKFILL_3194, now, before)
    db.prepare("INSERT INTO request_backfills (name, at, rows) VALUES (?, ?, ?)").run(BACKFILL_3194, now, changes)
    return changes
  }).immediate()
}

/** How many request rows read differently from their stored state now. */
export function labelDriftCount(db: Database.Database): number {
  return (db.prepare(LABEL_DRIFT_SQL).get() as { n: number }).n
}
