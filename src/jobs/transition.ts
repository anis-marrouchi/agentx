import type Database from "better-sqlite3"
import { logger } from "@/utils/logger"
import { checkMove } from "./machine"

// --- One transition() for job and request state (#3194 PR 1b) ---
//
// A move of a row's job state goes through here: it reads the state
// before, runs the write, reads the state after, and checks the move
// against JOB_MOVES (./machine). The write and both reads are one SQLite
// transaction, so the check sees exactly the move that was made, and the
// outbox trigger (./outbox) logs it in the same transaction.
//
// In this step the table is checked in shadow: a move it would refuse is
// still written, logged here and counted (`refusedMoves`), so the next
// step can enforce it once the count stays at 0. The request label is
// checked by the drift trigger (src/requests/projection.ts).
//
// A writer passes its whole UPDATE: the stores keep their own columns
// and conditions, and this function owns the check. The statement must
// update the one row `id` names (its WHERE has `id = ?`).

export interface Move {
  /** The row the UPDATE changes. */
  id: string
  /** Who or what made the move: "request:progress", "job:ownerWakeSpent"… */
  by: string
  /** The UPDATE, on that one row. */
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

let refused = 0
/** Moves the table would have refused since start (shadow). */
export function refusedMoves(): number {
  return refused
}

export function transition(db: Database.Database, move: Move): MoveResult {
  const read = db.prepare("SELECT job_state FROM requests WHERE id = ?").pluck()
  return db.transaction((): MoveResult => {
    const from = (read.get(move.id) as string | null | undefined) ?? null
    const changed = db.prepare(move.sql).run(...move.params).changes > 0
    const to = changed ? ((read.get(move.id) as string | null | undefined) ?? null) : from
    const check = changed && from !== to ? checkMove(from, to) : { allowed: true as const }
    if (!check.allowed) {
      refused++
      logger.warn(`[jobs] move not in the table (shadow, written): ${move.id} ${check.why} by ${move.by}`)
    }
    return { changed, from, to, refused: check.allowed ? null : check.why }
  })()
}
