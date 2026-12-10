/**
 * A request's thread (#2150 B1–B3, design v2 + v3): the one log people,
 * agents and (later) guests read about a request, paged by the id it
 * returned last (`after=`), never by time.
 *
 * Three writers, each once:
 * - a hand-off answer, keyed by its hand-off id (`source_handoff_id`), so
 *   an answer delivered twice or again after a restart lands once;
 * - a plan event a reader needs (`PlanStore.event`, same transaction);
 * - a message posted on the request.
 *
 * `request_plan_events` stays the plan check's own bookkeeping. A thread
 * row holds at most THREAD_BODY_MAX characters of a hand-off answer and
 * points to the hand-off by id for the rest (handoffs.result_text).
 */

import type Database from "better-sqlite3"

export const THREAD_BODY_MAX = 4000
export const THREAD_PAGE_MAX = 50

export type ThreadKind = "message" | "handoff-answer" | "plan-event"

export interface ThreadRow {
  id: number
  requestId: string
  kind: ThreadKind
  from: string | null
  body: string
  /** The hand-off a `handoff-answer` row came from. */
  handoffId?: string
  /** The plan step a `plan-event` row is about, and the event's kind. */
  step?: number
  event?: string
  at: number
}

export function ensureThreadTable(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS request_thread_messages (
      id                INTEGER PRIMARY KEY AUTOINCREMENT,
      request_id        TEXT NOT NULL REFERENCES requests(id) ON DELETE CASCADE,
      kind              TEXT NOT NULL,
      from_agent        TEXT,
      body              TEXT NOT NULL,
      source_handoff_id TEXT,
      step              INTEGER,
      event             TEXT,
      created_at        INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_request_thread ON request_thread_messages(request_id, id);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_request_thread_handoff ON request_thread_messages(source_handoff_id) WHERE source_handoff_id IS NOT NULL;
  `)
}

function clipBody(text: string): string {
  const t = text.trim()
  return t.length > THREAD_BODY_MAX ? `${t.slice(0, THREAD_BODY_MAX - 1)}…` : t
}

/** A hand-off's end, put on its request's thread (#2150): only a hand-off
 *  recorded with a request id (never guessed from its home), once per
 *  hand-off id. Returns the row id, or null when none was written. */
export function threadHandoffEnd(
  thread: Pick<ThreadStore, "handoffAnswer">,
  rec: { id: string; requestId?: string; callee: string; peer?: string },
  result: { status: string; text: string },
  now: number,
): number | null {
  if (!rec.requestId) return null
  const from = rec.peer ? `${rec.callee}@${rec.peer}` : rec.callee
  const body = result.status === "done" ? result.text : `[${result.status}] ${result.text}`
  return thread.handoffAnswer(rec.requestId, rec.id, from, body, now)
}

/** A page of the thread as an agent reads it: one line a row, and the
 *  cursor to pass as `after` next time. */
export function describeThread(requestId: string, after: number, rows: ThreadRow[]): string {
  if (!rows.length) return `Nothing new on ${requestId}'s thread after ${after}.`
  const lines = rows.map((r) => {
    const at = new Date(r.at).toISOString().slice(0, 16).replace("T", " ") + "Z"
    const who = r.kind === "plan-event" ? `plan${r.step != null ? ` step ${r.step}` : ""} ${r.event ?? ""}`.trim() : r.from ?? "someone"
    const via = r.handoffId ? ` (hand-off ${r.handoffId})` : ""
    return `#${r.id} ${at} ${who}${via}: ${r.body}`
  })
  const last = rows[rows.length - 1].id
  return [...lines, `Read on with after: ${last}${rows.length >= THREAD_PAGE_MAX ? " (there may be more)" : ""}.`].join("\n")
}

export class ThreadStore {
  constructor(private db: Database.Database) {
    ensureThreadTable(db)
  }

  /** A message on the request. Returns the new row's id. */
  post(requestId: string, from: string | null, body: string, now: number): number {
    return Number(this.db.prepare(
      "INSERT INTO request_thread_messages (request_id, kind, from_agent, body, created_at) VALUES (?, 'message', ?, ?, ?)",
    ).run(requestId, from, clipBody(body), now).lastInsertRowid)
  }

  /** A hand-off's answer, once per hand-off id: a second delivery (a
   *  retry, a restart) writes nothing and returns the first row's id.
   *  Null when the request is gone. */
  handoffAnswer(requestId: string, handoffId: string, from: string, body: string, now: number): number | null {
    if (!this.db.prepare("SELECT 1 FROM requests WHERE id = ?").get(requestId)) return null
    this.db.prepare(
      `INSERT INTO request_thread_messages (request_id, kind, from_agent, body, source_handoff_id, created_at)
       VALUES (?, 'handoff-answer', ?, ?, ?, ?)
       ON CONFLICT(source_handoff_id) WHERE source_handoff_id IS NOT NULL DO NOTHING`,
    ).run(requestId, from, clipBody(body), handoffId, now)
    const row = this.db.prepare("SELECT id FROM request_thread_messages WHERE source_handoff_id = ?").get(handoffId) as { id: number } | undefined
    return row?.id ?? null
  }

  /** A plan event a reader needs (PlanStore.event calls it). */
  planEvent(requestId: string, step: number | null, event: string, detail: string, now: number): number {
    return Number(this.db.prepare(
      "INSERT INTO request_thread_messages (request_id, kind, body, step, event, created_at) VALUES (?, 'plan-event', ?, ?, ?, ?)",
    ).run(requestId, clipBody(detail), step, event, now).lastInsertRowid)
  }

  /** Rows with an id above `after`, oldest first, at most `limit` (≤ 50).
   *  The cursor for the next read is the last row's id. */
  after(requestId: string, after = 0, limit = THREAD_PAGE_MAX): ThreadRow[] {
    const n = Math.max(1, Math.min(THREAD_PAGE_MAX, Math.floor(limit) || THREAD_PAGE_MAX))
    const rows = this.db.prepare(
      `SELECT id, request_id, kind, from_agent, body, source_handoff_id, step, event, created_at
       FROM request_thread_messages WHERE request_id = ? AND id > ? ORDER BY id LIMIT ?`,
    ).all(requestId, Math.max(0, Math.floor(after) || 0), n) as Array<Record<string, any>>
    return rows.map((r) => ({
      id: r.id,
      requestId: r.request_id,
      kind: r.kind,
      from: r.from_agent ?? null,
      body: r.body,
      ...(r.source_handoff_id ? { handoffId: r.source_handoff_id } : {}),
      ...(r.step != null ? { step: r.step } : {}),
      ...(r.event ? { event: r.event } : {}),
      at: r.created_at,
    }))
  }
}
