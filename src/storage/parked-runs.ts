import type Database from "better-sqlite3"

// --- Runs still queued when the daemon stopped, kept for the next one (#2436) ---
//
// The admission queue closes at a restart or upgrade switch. A chat message
// is replayed from the router's inflight log; an agent-to-agent or mesh run
// that never started would be answered "the daemon is restarting" and lost.
// Those are written here at close, and the next daemon starts each once,
// oldest first, through the same resumers as a run a restart cut off.
//
// A row is deleted when it is taken. A row past its time limit is marked
// expired and logged instead of run, and deleted 7 days later.

export interface ParkedRun {
  id: string
  agentId: string
  channel: string
  chatId: string | null
  /** When it joined the old daemon's queue (ms). */
  enqueuedAt: number
  parkedAt: number
  /** After this (ms) it is not started any more. */
  expiresAt: number
  /** The run's message, credentials redacted. */
  message: string
  /** serializeOrigin() of the run, credentials redacted. */
  origin: string
}

export const EXPIRED_KEEP_MS = 7 * 24 * 60 * 60_000

export function ensureParkedRunsTable(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS admission_parked (
      id TEXT PRIMARY KEY,
      agent_id TEXT NOT NULL,
      channel TEXT NOT NULL,
      chat_id TEXT,
      enqueued_at INTEGER NOT NULL,
      parked_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      message TEXT NOT NULL,
      origin TEXT NOT NULL,
      state TEXT NOT NULL DEFAULT 'parked',
      expired_at INTEGER
    );
    CREATE INDEX IF NOT EXISTS idx_admission_parked_state ON admission_parked(state, enqueued_at);
  `)
}

export function parkRun(db: Database.Database, run: ParkedRun): void {
  db.prepare(`
    INSERT INTO admission_parked (id, agent_id, channel, chat_id, enqueued_at, parked_at, expires_at, message, origin)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(run.id, run.agentId, run.channel, run.chatId, run.enqueuedAt, run.parkedAt, run.expiresAt, run.message, run.origin)
}

/** Every parked run, oldest first, in one transaction: the ones still in
 *  time are deleted and returned to start, the others are marked expired
 *  and returned to log. Expired rows older than EXPIRED_KEEP_MS go. A
 *  second process booting on the same database gets nothing. */
export function takeParkedRuns(db: Database.Database, now = Date.now()): { start: ParkedRun[]; expired: ParkedRun[] } {
  return db.transaction(() => {
    const rows = db.prepare(`SELECT * FROM admission_parked WHERE state = 'parked' ORDER BY enqueued_at, parked_at`).all() as Array<Record<string, any>>
    const runs = rows.map((r): ParkedRun => ({
      id: r.id, agentId: r.agent_id, channel: r.channel, chatId: r.chat_id ?? null,
      enqueuedAt: r.enqueued_at, parkedAt: r.parked_at, expiresAt: r.expires_at,
      message: r.message, origin: r.origin,
    }))
    const start = runs.filter((r) => r.expiresAt > now)
    const expired = runs.filter((r) => r.expiresAt <= now)
    const del = db.prepare(`DELETE FROM admission_parked WHERE id = ?`)
    for (const r of start) del.run(r.id)
    const exp = db.prepare(`UPDATE admission_parked SET state = 'expired', expired_at = ? WHERE id = ?`)
    for (const r of expired) exp.run(now, r.id)
    db.prepare(`DELETE FROM admission_parked WHERE state = 'expired' AND expired_at < ?`).run(now - EXPIRED_KEEP_MS)
    return { start, expired }
  })()
}
