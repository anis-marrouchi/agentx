import type Database from "better-sqlite3"
import { logger } from "@/utils/logger"
import { checkMove } from "./machine"

// --- One transition() for job and request state (#3194 PR 1b, 1c) ---
//
// A move of a row's job state goes through here: it reads the state
// before, runs the write, reads the state after, and checks the move
// against JOB_MOVES (./machine). The write and both reads are one SQLite
// transaction, so the check sees exactly the move that was made, and the
// outbox trigger (./outbox) logs it in the same transaction.
//
// Every writer of `job_state` in the request store and the job store
// goes through here (PR 1c). The table is still checked in shadow: a move
// it would refuse is still written, logged, and kept in
// `job_refused_moves` (`refusedMoves`), which survives a restart, so the
// enforcement step reads one count over the whole shadow week. The
// request label is checked by the drift trigger (src/requests/projection.ts).
//
// A writer passes its whole statement: the stores keep their own columns
// and conditions, and this function owns the check. The statement writes
// the one row `id` names (an UPDATE whose WHERE has `id = ?`, or the
// INSERT that opens it).

export interface Move {
  /** The row the statement writes. */
  id: string
  /** Who or what made the move: "request:progress", "job:declare"… */
  by: string
  /** The UPDATE or INSERT, on that one row. */
  sql: string
  params: unknown[]
}

export interface MoveResult {
  changed: boolean
  from: string | null
  to: string | null
  /** Set when JOB_MOVES would refuse the move (shadow: it was written). */
  refused: string | null
}

/** Moves the table refused (shadow: written anyway), at or after `since`
 *  (epoch ms). Read from `job_refused_moves`, so a restart does not reset it. */
export function refusedMoves(db: Database.Database, since = 0): number {
  return (db.prepare("SELECT COUNT(*) AS n FROM job_refused_moves WHERE at >= ?").get(since) as { n: number }).n
}

export function transition(db: Database.Database, move: Move): MoveResult {
  const read = db.prepare("SELECT job_state FROM requests WHERE id = ?").pluck()
  return db.transaction((): MoveResult => {
    const from = (read.get(move.id) as string | null | undefined) ?? null
    const changed = db.prepare(move.sql).run(...move.params).changes > 0
    const to = changed ? ((read.get(move.id) as string | null | undefined) ?? null) : from
    const check = changed && from !== to ? checkMove(from, to) : { allowed: true as const }
    if (!check.allowed) {
      db.prepare("INSERT INTO job_refused_moves (job_id, from_state, to_state, by, why, at) VALUES (?, ?, ?, ?, ?, ?)")
        .run(move.id, from, to, move.by, check.why, Date.now())
      logger.warn(`[jobs] move not in the table (shadow, written): ${move.id} ${check.why} by ${move.by}`)
    }
    return { changed, from, to, refused: check.allowed ? null : check.why }
  })()
}

/** Each move of a batch through transition(), in one transaction. Returns
 *  how many rows changed. */
export function transitionAll(db: Database.Database, moves: Move[]): number {
  return db.transaction((): number => moves.reduce((n, m) => n + (transition(db, m).changed ? 1 : 0), 0))()
}
