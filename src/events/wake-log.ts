import type Database from "better-sqlite3"
import type { WakeJournal, WakeRecord } from "./wake-journal"

// --- wake_log: the wake journal, kept in SQLite (#3194 S4) ---
//
// The journal (wake-journal.ts) stays in memory for the Hub. Every change
// to a record is also written here, one row per agent and event, so what
// the listeners did survives a restart and the weekly shadow comparison
// can count it. Rows older than KEEP_MS are pruned on write, at most once
// an hour.

export const WAKE_LOG_KEEP_MS = 30 * 24 * 60 * 60 * 1000
const PRUNE_EVERY_MS = 60 * 60 * 1000

export function ensureWakeLog(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS wake_log (
      agent_id TEXT NOT NULL,
      event_id TEXT NOT NULL,
      listener_id TEXT,
      root_id TEXT,
      event_node TEXT,
      outcome TEXT NOT NULL,
      reason TEXT,
      attempts INTEGER NOT NULL DEFAULT 0,
      task_id TEXT,
      decided_at INTEGER NOT NULL,
      started_at INTEGER,
      ended_at INTEGER,
      at INTEGER NOT NULL,
      PRIMARY KEY (agent_id, event_id)
    );
    CREATE INDEX IF NOT EXISTS idx_wake_log_at ON wake_log(at);
  `)
}

export interface WakeLogRow {
  agentId: string
  eventId: string
  listenerId: string | null
  outcome: string
  reason: string | null
  attempts: number
  taskId: string | null
  decidedAt: number
  at: number
}

export class WakeLog {
  private upsert: Database.Statement
  private lastPrune = 0

  constructor(private db: Database.Database, private log: (msg: string) => void, private now: () => number = Date.now) {
    ensureWakeLog(db)
    this.upsert = db.prepare(`
      INSERT INTO wake_log (agent_id, event_id, listener_id, root_id, event_node, outcome, reason, attempts, task_id, decided_at, started_at, ended_at, at)
      VALUES (@agentId, @eventId, @listener, @rootId, @eventNode, @status, @reason, @attempts, @taskId, @decidedAt, @startedAt, @endedAt, @at)
      ON CONFLICT(agent_id, event_id) DO UPDATE SET
        listener_id = COALESCE(excluded.listener_id, wake_log.listener_id), outcome = excluded.outcome, reason = excluded.reason,
        attempts = excluded.attempts, task_id = COALESCE(excluded.task_id, wake_log.task_id), started_at = excluded.started_at,
        ended_at = excluded.ended_at, at = excluded.at
    `)
  }

  /** Write one journal record. Never throws: a failed write is said. */
  write(r: WakeRecord): void {
    try {
      const t = this.now()
      this.upsert.run({
        agentId: r.agentId, eventId: r.eventId, listener: r.listener ?? null, rootId: r.rootId, eventNode: r.eventNode,
        status: r.status, reason: r.reason ?? r.error ?? null, attempts: r.attempts, taskId: r.taskId ?? null,
        decidedAt: r.decidedAt, startedAt: r.startedAt ?? null, endedAt: r.endedAt ?? null, at: t,
      })
      if (t - this.lastPrune >= PRUNE_EVERY_MS) {
        this.lastPrune = t
        this.db.prepare("DELETE FROM wake_log WHERE at < ?").run(t - WAKE_LOG_KEEP_MS)
      }
    } catch (e: any) {
      this.log(`[events] wake_log not written: ${e?.message ?? e}`)
    }
  }

  /** Write every change of `journal` through to the table. */
  follow(journal: WakeJournal): () => void {
    return journal.onChange((r) => this.write(r))
  }

  /** The newest rows, for one agent or all. */
  recent(limit = 50, agentId?: string): WakeLogRow[] {
    const rows = (agentId
      ? this.db.prepare("SELECT * FROM wake_log WHERE agent_id = ? ORDER BY at DESC LIMIT ?").all(agentId, limit)
      : this.db.prepare("SELECT * FROM wake_log ORDER BY at DESC LIMIT ?").all(limit)) as any[]
    return rows.map((r) => ({
      agentId: r.agent_id, eventId: r.event_id, listenerId: r.listener_id ?? null, outcome: r.outcome, reason: r.reason ?? null,
      attempts: r.attempts, taskId: r.task_id ?? null, decidedAt: r.decided_at, at: r.at,
    }))
  }
}
