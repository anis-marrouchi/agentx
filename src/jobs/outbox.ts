import type Database from "better-sqlite3"
import { ensureColumns } from "@/storage/sqlite"

// --- The job event outbox (#3194 section 10.3, blocker B9) ---
//
// Every change of a job's state is logged in `job_events`, in the same
// SQLite transaction as the change itself, so a crash between the write
// and the publish can delay the event but never lose it. A publisher
// (src/jobs/publisher.ts) puts each unpublished row on the bus as a
// `job.state` event and stamps `published_at`.
//
// Why its own table and not `request_plan_events` (B9): that table has a
// foreign key to `request_plans` with ON DELETE CASCADE, so a job with no
// plan (most jobs) could not write a row, and deleting a plan would
// delete its history. `job_events` is keyed by the job id and has no
// foreign key: the log belongs to the job.
//
// Why a trigger: a dozen statements write `job_state` today (the job
// store, the request store, the CLI). The trigger logs every one of
// them, from any process that opens the database, with no call site
// left out. The next step replaces those statements with one guarded
// `transition()`; the trigger stays as the net under it.
//
// Each row of `requests` also gets `state_version`, bumped on every
// move: a `job.state` event is `<job>@v<version>`, so an event repeated
// after a restart is the same event, and a job that goes waiting →
// continue → waiting gets two distinct ones (S2).

/** Columns the outbox adds to `requests`. */
export const JOB_EVENT_COLUMNS: Array<[string, string]> = [["state_version", "INTEGER"]]

/** Now as epoch ms, in SQL (SQLite has no ms clock of its own). */
const NOW_MS = "CAST(ROUND((julianday('now') - 2440587.5) * 86400000) AS INTEGER)"

/** Who made the move, as far as the row tells: whoever closed it, else
 *  the run that declared it. Null when neither changed (the daemon's own
 *  moves: stalled, woken, dropped as a system message). */
const BY_SQL = `CASE
  WHEN NEW.closed_by IS NOT OLD.closed_by THEN NEW.closed_by
  WHEN NEW.declared_at IS NOT OLD.declared_at AND NEW.declared_run IS NOT NULL THEN 'run:' || NEW.declared_run
  ELSE NULL END`

/** Creates `job_events`, its indexes, `requests.state_version` and the
 *  triggers. Safe on every start; the triggers are rebuilt each time so a
 *  new release's version of them replaces the old one. */
export function ensureJobEvents(db: Database.Database): void {
  ensureColumns(db, "requests", JOB_EVENT_COLUMNS)
  db.transaction(() => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS job_events (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        job_id TEXT NOT NULL,
        version INTEGER NOT NULL,
        from_state TEXT,
        to_state TEXT,
        by TEXT,
        note TEXT,
        at INTEGER NOT NULL,
        published_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS idx_job_events_job ON job_events(job_id, seq);
      CREATE INDEX IF NOT EXISTS idx_job_events_unpublished ON job_events(seq) WHERE published_at IS NULL;

      -- Moves the state table refused (#3194 PR 1c): kept through restarts
      -- and not pruned with job_events, so the enforcement decision reads
      -- a count over the whole shadow week (src/jobs/transition.ts).
      CREATE TABLE IF NOT EXISTS job_refused_moves (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        job_id TEXT NOT NULL,
        from_state TEXT,
        to_state TEXT,
        by TEXT NOT NULL,
        why TEXT NOT NULL,
        at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_job_refused_moves_at ON job_refused_moves(at);

      DROP TRIGGER IF EXISTS trg_job_state_outbox;
      CREATE TRIGGER trg_job_state_outbox AFTER UPDATE OF job_state ON requests
      WHEN OLD.job_state IS NOT NEW.job_state
      BEGIN
        UPDATE requests SET state_version = COALESCE(state_version, 0) + 1 WHERE rowid = NEW.rowid;
        INSERT INTO job_events (job_id, version, from_state, to_state, by, note, at)
        VALUES (NEW.id, (SELECT state_version FROM requests WHERE rowid = NEW.rowid), OLD.job_state, NEW.job_state,
                ${BY_SQL}, substr(NEW.job_note, 1, 280), ${NOW_MS});
      END;

      DROP TRIGGER IF EXISTS trg_job_state_outbox_open;
      CREATE TRIGGER trg_job_state_outbox_open AFTER INSERT ON requests
      WHEN NEW.job_state IS NOT NULL
      BEGIN
        UPDATE requests SET state_version = 1 WHERE rowid = NEW.rowid;
        INSERT INTO job_events (job_id, version, from_state, to_state, by, note, at)
        VALUES (NEW.id, 1, NULL, NEW.job_state, NEW.requester, substr(NEW.job_note, 1, 280), ${NOW_MS});
      END;
    `)
  })()
}

export interface JobEventRow {
  seq: number
  jobId: string
  version: number
  from: string | null
  to: string | null
  by: string | null
  note: string | null
  at: number
  publishedAt: number | null
}

function toRow(r: any): JobEventRow {
  return {
    seq: r.seq, jobId: r.job_id, version: r.version, from: r.from_state ?? null, to: r.to_state ?? null,
    by: r.by ?? null, note: r.note ?? null, at: r.at, publishedAt: r.published_at ?? null,
  }
}

/** Reads and stamps the outbox. */
export class JobEventLog {
  constructor(private db: Database.Database) {
    ensureJobEvents(db)
  }

  /** Rows not yet on the bus, oldest first. */
  unpublished(limit = 200): JobEventRow[] {
    return (this.db.prepare("SELECT * FROM job_events WHERE published_at IS NULL ORDER BY seq LIMIT ?").all(limit) as any[]).map(toRow)
  }

  markPublished(seq: number, now: number): boolean {
    return this.db.prepare("UPDATE job_events SET published_at = ? WHERE seq = ? AND published_at IS NULL").run(now, seq).changes > 0
  }

  /** A job's moves, oldest first. */
  forJob(jobId: string, limit = 200): JobEventRow[] {
    return (this.db.prepare("SELECT * FROM job_events WHERE job_id = ? ORDER BY seq LIMIT ?").all(jobId, limit) as any[]).map(toRow)
  }

  /** Delete published rows older than `before`. An unpublished row is
   *  kept whatever its age: it has not reached the bus yet. */
  prune(before: number): number {
    return this.db.prepare("DELETE FROM job_events WHERE published_at IS NOT NULL AND at < ?").run(before).changes
  }
}
