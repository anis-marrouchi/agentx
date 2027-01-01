import type Database from "better-sqlite3"
import { ensureColumns } from "@/storage/sqlite"

// --- The one due time of a promise (#3340) ---
//
// `requests.due_at` is the current due time, and `requests.due_by` is who
// wrote it. Every write goes through `writeDue`, and every report reads the
// record, so two surfaces can never name two times.
//
// The doer (the one who owes the work) sets the time. A time anyone else
// wrote is a guess: it stands until the doer gives a time, and never
// replaces one. Each write is kept in `due_times`, as history only.

/** The author of a time the daemon worked out from the queue. */
export const DUE_BY_DAEMON = "daemon"

/** One time written for a promise, oldest first in `dueHistory`. */
export interface DueTime {
  /** When it was written; null for a time from before the record. */
  setAt: number | null
  /** Null: the time was taken away. */
  dueAt: number | null
  by: string | null
  /** Not the doer's, at the time it was written. */
  guess: boolean
  /** It became the current time. False: a guess beside the doer's own time. */
  applied: boolean
}

const DOER_SQL = "COALESCE(NULLIF(owed_by, ''), agent_id)"

export function ensureDueRecord(db: Database.Database): void {
  const had = (db.prepare("PRAGMA table_info(requests)").all() as Array<{ name: string }>).some((c) => c.name === "due_by")
  db.exec(`
    CREATE TABLE IF NOT EXISTS due_times (
      id INTEGER PRIMARY KEY,
      request_id TEXT NOT NULL REFERENCES requests(id) ON DELETE CASCADE,
      set_at INTEGER,
      due_at INTEGER,
      due_by TEXT,
      guess INTEGER NOT NULL,
      applied INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_due_times_request ON due_times(request_id, id);
    CREATE INDEX IF NOT EXISTS idx_due_times_set ON due_times(set_at);
  `)
  if (had) return
  ensureColumns(db, "requests", [["due_by", "TEXT"]])
  fillAuthors(db)
}

/** Once, when the column is new: the author of a time already there, where
 *  something recorded it. The rest stay "author not recorded". */
function fillAuthors(db: Database.Database): void {
  const slots = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'due_slots'").get()
  if (slots) {
    db.prepare(
      `UPDATE requests SET due_by = (SELECT CASE s.source WHEN 'daemon' THEN ? ELSE s.agent_id END FROM due_slots s WHERE s.request_id = requests.id)
        WHERE due_at IS NOT NULL AND EXISTS (SELECT 1 FROM due_slots s WHERE s.request_id = requests.id AND s.given_due = requests.due_at)`,
    ).run(DUE_BY_DAEMON)
  }
  // A job's due time is only ever written by the run that declared it waiting.
  // A new database has no jobs, nor their column, yet.
  if ((db.prepare("PRAGMA table_info(requests)").all() as Array<{ name: string }>).some((c) => c.name === "kind")) {
    db.prepare("UPDATE requests SET due_by = agent_id WHERE due_at IS NOT NULL AND due_by IS NULL AND kind = 'job'").run()
  }
}

/** Write a due time. True: it is the current time now (or already was).
 *  False: the doer's own time stands and this one is kept as a guess in the
 *  history. A changed time clears what was said about the old one. */
export function writeDue(db: Database.Database, id: string, dueAt: number | null, by: string | null, now: number): boolean {
  return db.transaction(() => {
    const r = db.prepare(`SELECT due_at, due_by, ${DOER_SQL} AS doer FROM requests WHERE id = ?`).get(id) as
      { due_at: number | null; due_by: string | null; doer: string } | undefined
    if (!r) return false
    const guess = by !== r.doer
    const applied = !(guess && r.due_at !== null && r.due_by === r.doer)
    const last = db.prepare("SELECT due_at, due_by, applied FROM due_times WHERE request_id = ? ORDER BY id DESC LIMIT 1").get(id) as
      { due_at: number | null; due_by: string | null; applied: number } | undefined
    const add = db.prepare("INSERT INTO due_times (request_id, set_at, due_at, due_by, guess, applied) VALUES (?, ?, ?, ?, ?, ?)")
    // A time from before the record is history too.
    if (!last && r.due_at !== null) add.run(id, null, r.due_at, r.due_by, r.due_by === r.doer ? 0 : 1, 1)
    if (!applied) {
      // The requests check repeats itself: the same guess is kept once.
      const said = db.prepare("SELECT due_at FROM due_times WHERE request_id = ? AND due_by IS ? AND applied = 0 ORDER BY id DESC LIMIT 1").get(id, by) as
        { due_at: number | null } | undefined
      if (!said || said.due_at !== dueAt) add.run(id, now, dueAt, by, 1, 0)
      return false
    }
    if (r.due_at === dueAt && r.due_by === by) return true
    if (dueAt !== null || r.due_at !== null) add.run(id, now, dueAt, by, guess ? 1 : 0, 1)
    db.prepare(
      `UPDATE requests SET
         due_pushed_at = CASE WHEN due_at IS ? THEN due_pushed_at ELSE NULL END,
         due_pushed_for = CASE WHEN due_at IS ? THEN due_pushed_for ELSE NULL END,
         due_line = CASE WHEN due_at IS NOT ? THEN NULL ELSE due_line END,
         due_at = ?, due_by = ?, updated_at = ? WHERE id = ?`,
    ).run(dueAt, dueAt, dueAt, dueAt, dueAt === null ? null : by, now, id)
    return true
  })()
}

/** Every time written for it, oldest first. The last applied one is the
 *  current one; the rest are only history. */
export function dueHistory(db: Database.Database, id: string): DueTime[] {
  if (!hasDueTable(db)) return []
  return (db.prepare("SELECT set_at, due_at, due_by, guess, applied FROM due_times WHERE request_id = ? ORDER BY id").all(id) as any[])
    .map((r) => ({ setAt: r.set_at, dueAt: r.due_at, by: r.due_by, guess: !!r.guess, applied: !!r.applied }))
}

function hasDueTable(db: Database.Database): boolean {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'due_times'").get()
}

/** How open promises are dated, and how often a time changes (#3340). */
export interface DueCounts {
  /** Open promises. */
  open: number
  /** With a time from their doer. */
  doer: number
  /** With only a guess. */
  guess: number
  /** With no time at all. */
  none: number
  /** Times replaced by another one since `since`. */
  changes: number
  /** Changes per open promise per day. Null with no open promise. */
  changesPerPromiseDay: number | null
}

/** Reads only: a database from before the record counts every time as a guess. */
export function dueCounts(db: Database.Database, since: number, now: number): DueCounts {
  const has = (db.prepare("PRAGMA table_info(requests)").all() as Array<{ name: string }>).some((c) => c.name === "due_by")
  const row = db.prepare(
    `SELECT COUNT(*) AS open, COALESCE(SUM(due_at IS NULL), 0) AS none, COALESCE(SUM(${has ? `due_at IS NOT NULL AND due_by IS ${DOER_SQL}` : "0"}), 0) AS doer
       FROM requests WHERE promise = 1 AND state IN ('in_progress', 'waiting_owner', 'waiting_other', 'needs_attention')`,
  ).get() as { open: number; none: number; doer: number }
  // A change is a time written where the promise already had one: the first
  // time it gets, and one taken away, are not.
  const changes = !hasDueTable(db) ? 0 : (db.prepare(
    `SELECT COUNT(*) AS n FROM due_times t JOIN requests r ON r.id = t.request_id AND r.promise = 1
      WHERE t.set_at >= ? AND t.applied = 1 AND t.due_at IS NOT NULL
        AND (SELECT p.due_at FROM due_times p WHERE p.request_id = t.request_id AND p.applied = 1 AND p.id < t.id ORDER BY p.id DESC LIMIT 1)
          NOT IN (t.due_at)`,
  ).get(since) as { n: number }).n
  const days = Math.max((now - since) / 86_400_000, 1 / 24)
  return {
    open: row.open, doer: row.doer, guess: row.open - row.none - row.doer, none: row.none,
    changes, changesPerPromiseDay: row.open ? changes / row.open / days : null,
  }
}
