import type Database from "better-sqlite3"
import { ensureColumns } from "@/storage/sqlite"

// --- The event log (#3194 section 10.3, blocker B9; v2 B1) ---
//
// One table, `event_log`, holds every fact a listener can wake on. A row
// is written first and put on the bus after (src/jobs/publisher.ts), which
// stamps `published_at`, so a crash between the two can delay an event but
// never lose it. Its families:
//
//   job      `job.state`, one row per move of a job's state (a trigger)
//   handoff  `handoff.sent` / `handoff.answered` (triggers on `handoffs`)
//   work     `issue.commented` / `issue.labeled` / `mr.*` /
//            `pr.commented` / `pr.reviewed` / `pr.merged` (the daemon)
//   signal   `signal.<name>`, a workflow signal (the daemon)
//   machine  `machine.on_battery` / `battery_low` / `battery_ok` (the
//            battery sensor)
//
// Run telemetry stays out: it is high volume and nothing waits on it.
//
// Why its own table and not `request_plan_events` (B9): that table has a
// foreign key to `request_plans` with ON DELETE CASCADE, so a job with no
// plan (most jobs) could not write a row, and deleting a plan would
// delete its history. `event_log` has no foreign key.
//
// Why triggers: a dozen statements write `job_state` (the job store, the
// request store, the CLI), and several write `handoffs`. A trigger logs
// every one of them, from any process that opens the database, in the
// same transaction as the change.
//
// Each row of `requests` also gets `state_version`, bumped on every
// move: a `job.state` event is `<job>@v<version>`, so an event repeated
// after a restart is the same event, and a job that goes waiting →
// continue → waiting gets two distinct ones (S2).
//
// Until #3194 PR 2 the table was `job_events` and held job moves only. Its
// rows are moved into `event_log` and it is dropped. No view takes its
// name: an older release indexes `job_events` at start, which SQLite
// refuses on a view, and its jobs would stay off after a rollback. This
// way an older release makes the table again and carries on, and the next
// start of this release moves those rows over too.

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

const hasTable = (db: Database.Database, name: string): boolean =>
  !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name)

/** True when a `job_events` table is there to move: before the first start
 *  of this release, or after an older one ran on the database. */
export function hasOldJobEvents(db: Database.Database): boolean {
  return hasTable(db, "job_events")
}

function ensureEventLogTable(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS event_log (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      family TEXT NOT NULL,
      type TEXT NOT NULL,
      ref TEXT,
      agent_id TEXT,
      data TEXT,
      job_id TEXT,
      version INTEGER,
      from_state TEXT,
      to_state TEXT,
      by TEXT,
      note TEXT,
      at INTEGER NOT NULL,
      published_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_event_log_job ON event_log(job_id, seq) WHERE job_id IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_event_log_ref ON event_log(ref, seq) WHERE ref IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_event_log_unpublished ON event_log(seq) WHERE published_at IS NULL;
  `)
}

/** `handoff.sent` and `handoff.answered`, logged from the `handoffs`
 *  table. Does nothing until that table is there; its maker calls this
 *  again. A row imported from the old delegation file is history, not
 *  news, so it logs nothing. */
export function ensureHandoffEvents(db: Database.Database): void {
  if (!hasTable(db, "handoffs")) return
  db.transaction(() => {
    ensureEventLogTable(db)
    db.exec(`
      DROP TRIGGER IF EXISTS trg_handoff_sent;
      CREATE TRIGGER trg_handoff_sent AFTER INSERT ON handoffs
      WHEN NEW.status IS NULL AND NEW.source IS NOT 'file'
      BEGIN
        INSERT INTO event_log (family, type, ref, agent_id, data, at)
        VALUES ('handoff', 'handoff.sent', NEW.id, NEW.caller,
                json_object('caller', NEW.caller, 'callee', NEW.callee, 'peer', NEW.peer, 'home', NEW.home), ${NOW_MS});
      END;

      DROP TRIGGER IF EXISTS trg_handoff_answered;
      CREATE TRIGGER trg_handoff_answered AFTER UPDATE OF status ON handoffs
      WHEN OLD.status IS NULL AND NEW.status IS NOT NULL AND NEW.source IS NOT 'file'
      BEGIN
        INSERT INTO event_log (family, type, ref, agent_id, data, at)
        VALUES ('handoff', 'handoff.answered', NEW.id, NEW.callee,
                json_object('caller', NEW.caller, 'callee', NEW.callee, 'peer', NEW.peer, 'home', NEW.home, 'status', NEW.status), ${NOW_MS});
      END;
    `)
  })()
}

/** Creates `event_log`, moves an older `job_events` into it, and makes
 *  `requests.state_version` and the triggers. Safe on every start; the
 *  triggers are rebuilt each time so a new release's version of them
 *  replaces the old one. */
export function ensureJobEvents(db: Database.Database): void {
  ensureColumns(db, "requests", JOB_EVENT_COLUMNS)
  db.transaction(() => {
    ensureEventLogTable(db)
    // Triggers first: an older release's ones write into `job_events`.
    db.exec(`
      DROP TRIGGER IF EXISTS trg_job_state_outbox;
      DROP TRIGGER IF EXISTS trg_job_state_outbox_open;
    `)
    if (hasOldJobEvents(db)) {
      db.exec(`
        INSERT INTO event_log (family, type, job_id, version, from_state, to_state, by, note, at, published_at)
        SELECT 'job', 'job.state', job_id, version, from_state, to_state, by, note, at, published_at
        FROM job_events ORDER BY seq;
        DROP TABLE job_events;
      `)
    }
    db.exec(`
      -- Moves the state table refused (#3194 PR 1c): kept through restarts
      -- and not pruned with event_log, so the enforcement decision reads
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

      CREATE TRIGGER trg_job_state_outbox AFTER UPDATE OF job_state ON requests
      WHEN OLD.job_state IS NOT NEW.job_state
      BEGIN
        UPDATE requests SET state_version = COALESCE(state_version, 0) + 1 WHERE rowid = NEW.rowid;
        INSERT INTO event_log (family, type, job_id, version, from_state, to_state, by, note, at)
        VALUES ('job', 'job.state', NEW.id, (SELECT state_version FROM requests WHERE rowid = NEW.rowid), OLD.job_state, NEW.job_state,
                ${BY_SQL}, substr(NEW.job_note, 1, 280), ${NOW_MS});
      END;

      CREATE TRIGGER trg_job_state_outbox_open AFTER INSERT ON requests
      WHEN NEW.job_state IS NOT NULL
      BEGIN
        UPDATE requests SET state_version = 1 WHERE rowid = NEW.rowid;
        INSERT INTO event_log (family, type, job_id, version, from_state, to_state, by, note, at)
        VALUES ('job', 'job.state', NEW.id, 1, NULL, NEW.job_state, NEW.requester, substr(NEW.job_note, 1, 280), ${NOW_MS});
      END;
    `)
  })()
  ensureHandoffEvents(db)
}

export type EventFamily = "job" | "handoff" | "work" | "signal" | "machine"

/** A fact the daemon writes itself (job and hand-off rows come from the
 *  triggers). */
export interface Fact {
  family: Exclude<EventFamily, "job">
  type: string
  ref?: string
  agentId?: string
  data?: Record<string, unknown>
}

export interface JobEventRow {
  seq: number
  family: EventFamily
  type: string
  ref: string | null
  agentId: string | null
  data: Record<string, unknown> | null
  /** Set on `job` rows only, like the four fields after it. */
  jobId: string
  version: number
  from: string | null
  to: string | null
  by: string | null
  note: string | null
  at: number
  publishedAt: number | null
}

function parseData(raw: unknown): Record<string, unknown> | null {
  if (typeof raw !== "string") return null
  try { return JSON.parse(raw) } catch { return null }
}

function toRow(r: any): JobEventRow {
  return {
    seq: r.seq, family: r.family, type: r.type, ref: r.ref ?? null, agentId: r.agent_id ?? null, data: parseData(r.data),
    jobId: r.job_id, version: r.version, from: r.from_state ?? null, to: r.to_state ?? null,
    by: r.by ?? null, note: r.note ?? null, at: r.at, publishedAt: r.published_at ?? null,
  }
}

/** Writes, reads and stamps `event_log`. */
export class JobEventLog {
  constructor(private db: Database.Database) {
    ensureJobEvents(db)
  }

  /** Log a fact; the publisher puts it on the bus. Returns its seq. */
  append(fact: Fact, now = Date.now()): number {
    return Number(this.db.prepare("INSERT INTO event_log (family, type, ref, agent_id, data, at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(fact.family, fact.type, fact.ref ?? null, fact.agentId ?? null, fact.data ? JSON.stringify(fact.data) : null, now).lastInsertRowid)
  }

  /** Rows not yet on the bus, oldest first. */
  unpublished(limit = 200): JobEventRow[] {
    return (this.db.prepare("SELECT * FROM event_log WHERE published_at IS NULL ORDER BY seq LIMIT ?").all(limit) as any[]).map(toRow)
  }

  markPublished(seq: number, now: number): boolean {
    return this.db.prepare("UPDATE event_log SET published_at = ? WHERE seq = ? AND published_at IS NULL").run(now, seq).changes > 0
  }

  /** The newest seq logged, 0 when the log is empty. */
  lastSeq(): number {
    return (this.db.prepare("SELECT MAX(seq) AS seq FROM event_log").get() as { seq: number | null }).seq ?? 0
  }

  /** Facts of one type logged after `seq`, oldest first. */
  ofTypeAfter(type: string, seq: number): JobEventRow[] {
    return (this.db.prepare("SELECT * FROM event_log WHERE seq > ? AND type = ? ORDER BY seq").all(seq, type) as any[]).map(toRow)
  }

  /** A job's moves, oldest first. */
  forJob(jobId: string, limit = 200): JobEventRow[] {
    return (this.db.prepare("SELECT * FROM event_log WHERE job_id = ? ORDER BY seq LIMIT ?").all(jobId, limit) as any[]).map(toRow)
  }

  /** Delete published rows past their keep time: job moves before
   *  `jobsBefore`, every other fact before `factsBefore`. An unpublished
   *  row is kept whatever its age: it has not reached the bus yet. */
  prune(jobsBefore: number, factsBefore: number = jobsBefore): number {
    return this.db.prepare("DELETE FROM event_log WHERE published_at IS NOT NULL AND at < CASE family WHEN 'job' THEN ? ELSE ? END")
      .run(jobsBefore, factsBefore).changes
  }
}
