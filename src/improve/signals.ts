// --- Failure signals: stage 1 of self-improvement (#1783) ---
//
// The failures the owner notices (a request they reopen, a close that did
// not do what they asked, a hand-off refused or lost, two sessions on the
// same work) happen in separate parts of AgentX, and nothing counted them.
// Each is recorded here as one row, with no model call: kind, agent, a
// reference (request, delegation or task id), a short detail, the time.
// Later stages rank the recurring ones and hand the worst to the retro.
//
// Recording never throws and never blocks the caller: a signal that cannot
// be written is dropped. The same kind and reference within DEDUPE_MS is
// one row. Rows older than RETENTION_DAYS are deleted.

import type Database from "better-sqlite3"

export const SIGNAL_KINDS = [
  "owner_reopened",
  "owner_check_mismatch",
  "request_stalled",
  "handoff_refused",
  "delegation_failed",
  "callback_repeat_skipped",
  "same_work_waited",
  // The home lease (#2084): a run waited for, or was refused by, the run of
  // the same agent that holds its home.
  "same_work_joined",
  "home_busy",
  "close_proof_missing",
  "job_stalled",
  // Cost signals (#1995): token waste, ranked like failures.
  "job_cost_high",
  "start_no_cache_reuse",
  "context_rewrite",
  "model_switch",
  // The start-size guard (#2009), a cost kind too.
  "start_over_budget",
  // Awareness signals (#1997): an agent acted without knowing the state.
  "duplicate_session",
  "stale_status_told",
  // Bayan signals (#1998): an unclear hand-off or reply, on its sender.
  "a2a_extra_rounds",
  "clarification_asked",
  "owner_asked_subject",
  // retro:01M8AG6YTMQG790EQXF01DFG00: a run ended waiting until a time on
  // a plan step it filed nothing on (requests.waitingStep warn).
  "waiting_step_unfiled",
  // #3122: a hand-off to a busy agent waited in the queue; one that ended
  // waiting went past its due time and woke its owner or sender.
  "handoff_queued_busy",
  "handoff_waiting_past_due",
] as const
export type SignalKind = (typeof SIGNAL_KINDS)[number]

/** What each kind means, for the CLI and the docs. */
export const SIGNAL_MEANING: Record<SignalKind, string> = {
  owner_reopened: "the owner reopened a closed request",
  owner_check_mismatch: "a close did not do what the owner asked (owner-words check)",
  request_stalled: "a request needs attention: failed, timed out, cut off or quiet",
  handoff_refused: "a hand-off was refused (budget, cycle, permissions, capability or an unnamed sender), or its receiver was blocked by missing information",
  delegation_failed: "a hand-off ended in error, timeout or lost",
  callback_repeat_skipped: "a helper's end repeated what it had already written",
  same_work_waited: "a run waited for another run of the same agent on the same request",
  same_work_joined: "a run waited for another run of the same agent on the same home (issue, merge request) and ran after it (#2084)",
  home_busy: "a run was refused: another run of the same agent held its home until the caller's wait budget ran out (#2084)",
  close_proof_missing: "a close by check went through with deliverables that have no proof link (closeProof warn)",
  job_stalled: "a run of agent work ended without stating its job's state, even when asked once (jobState)",
  job_cost_high: "a run used 3 times or more the usual tokens of its job type (agent + channel + workflow or cron job)",
  start_no_cache_reuse: "a new session wrote its whole start again although the same agent ran on the same model minutes before",
  context_rewrite: "a call wrote 80% or more of its context to the cache again, instead of reading it",
  model_switch: "the main thread changed model inside a run, or a resumed session went on with another model",
  start_over_budget: "a new session's first call read more than 64,000 tokens, far over the 15,000 start budget (#2009)",
  duplicate_session: "two runs of one agent went ahead on the same request at once: the lane wait ran out, or a home lease backstop stopped a stuck run",
  stale_status_told: "an agent said it waits on another agent whose hand-off had already ended done",
  a2a_extra_rounds: "a hand-off took more than one round before the receiver started the work",
  clarification_asked: "the receiver of a hand-off asked back what was meant or missing instead of starting",
  owner_asked_subject: "the owner asked what a reply was about",
  waiting_step_unfiled: "a run ended waiting until a time and filed nothing on the plan step it owns, so the step would be nudged (requests.waitingStep warn)",
  handoff_queued_busy: "a hand-off found every slot of its receiver busy and waited in the hand-off queue until it was free (#3122)",
  handoff_waiting_past_due: "a hand-off that ended waiting went past its due time and woke its owner, then its sender (#3122)",
}

export const DEDUPE_MS = 10 * 60_000
export const RETENTION_DAYS = 90
const DETAIL_MAX = 300
const PRUNE_EVERY_MS = 3_600_000

export interface Signal {
  kind: SignalKind
  agentId?: string | null
  ref?: string | null
  detail?: string | null
}

export interface SignalRow { id: number; at: number; kind: SignalKind; agentId: string | null; ref: string | null; detail: string | null }

const ready = new WeakSet<Database.Database>()
const prunedAt = new WeakMap<Database.Database, number>()

function ensureTable(db: Database.Database): void {
  if (ready.has(db)) return
  db.exec(`CREATE TABLE IF NOT EXISTS improve_signals (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at INTEGER NOT NULL,
    kind TEXT NOT NULL,
    agent_id TEXT,
    ref TEXT,
    detail TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_improve_signals_kind_at ON improve_signals(kind, at);
  CREATE INDEX IF NOT EXISTS idx_improve_signals_agent_at ON improve_signals(agent_id, at);`)
  ready.add(db)
}

/** Record one signal in `db`. True when a row was written (false for a
 *  repeat inside DEDUPE_MS, or any failure). */
export function recordSignal(db: Database.Database, s: Signal, now = Date.now()): boolean {
  try {
    ensureTable(db)
    const ref = s.ref ?? null
    const agent = s.agentId ?? null
    if (ref) {
      const dup = db.prepare(
        "SELECT 1 FROM improve_signals WHERE kind = ? AND ref = ? AND agent_id IS ? AND at >= ? LIMIT 1",
      ).get(s.kind, ref, agent, now - DEDUPE_MS)
      if (dup) return false
    }
    const detail = s.detail ? s.detail.replace(/\s+/g, " ").trim().slice(0, DETAIL_MAX) : null
    db.prepare("INSERT INTO improve_signals (at, kind, agent_id, ref, detail) VALUES (?, ?, ?, ?, ?)").run(now, s.kind, agent, ref, detail)
    if (now - (prunedAt.get(db) ?? 0) > PRUNE_EVERY_MS) {
      prunedAt.set(db, now)
      db.prepare("DELETE FROM improve_signals WHERE at < ?").run(now - RETENTION_DAYS * 86_400_000)
    }
    return true
  } catch {
    return false
  }
}

// The daemon registers its database once at start; code without a handle
// on it (delegations, the work lane, the delegation gate) emits through it.
let sinkDb: Database.Database | null = null

export function setSignalDb(db: Database.Database | null): void {
  sinkDb = db
}

/** The daemon's database, for readers on the emit path (cost signals). */
export function signalDb(): Database.Database | null {
  return sinkDb
}

/** Record through the daemon's database. A no-op when none is set. */
export function emitSignal(s: Signal, now = Date.now()): boolean {
  return sinkDb ? recordSignal(sinkDb, s, now) : false
}

export interface SignalSummary {
  since: number
  total: number
  byKind: Array<{ kind: SignalKind; count: number }>
  byAgent: Array<{ agentId: string; count: number; kinds: Partial<Record<SignalKind, number>> }>
  /** The details seen most often per kind: what keeps happening. */
  top: Array<{ kind: SignalKind; agentId: string | null; detail: string; count: number }>
}

export function readSignals(db: Database.Database, since: number, limit = 500): SignalRow[] {
  ensureTable(db)
  return db.prepare(
    "SELECT id, at, kind, agent_id AS agentId, ref, detail FROM improve_signals WHERE at >= ? ORDER BY at DESC, id DESC LIMIT ?",
  ).all(since, limit) as SignalRow[]
}

export function summarizeSignals(db: Database.Database, since: number, topN = 10): SignalSummary {
  ensureTable(db)
  const byKind = db.prepare(
    "SELECT kind, COUNT(*) AS count FROM improve_signals WHERE at >= ? GROUP BY kind ORDER BY count DESC, kind",
  ).all(since) as Array<{ kind: SignalKind; count: number }>
  const rows = db.prepare(
    "SELECT COALESCE(agent_id, '-') AS agentId, kind, COUNT(*) AS count FROM improve_signals WHERE at >= ? GROUP BY agent_id, kind",
  ).all(since) as Array<{ agentId: string; kind: SignalKind; count: number }>
  const agents = new Map<string, { agentId: string; count: number; kinds: Partial<Record<SignalKind, number>> }>()
  for (const r of rows) {
    const a = agents.get(r.agentId) ?? { agentId: r.agentId, count: 0, kinds: {} }
    a.count += r.count
    a.kinds[r.kind] = r.count
    agents.set(r.agentId, a)
  }
  const top = db.prepare(
    `SELECT kind, agent_id AS agentId, detail, COUNT(*) AS count FROM improve_signals
     WHERE at >= ? AND detail IS NOT NULL GROUP BY kind, agent_id, detail HAVING COUNT(*) > 1 ORDER BY count DESC LIMIT ?`,
  ).all(since, topN) as SignalSummary["top"]
  return {
    since,
    total: byKind.reduce((n, k) => n + k.count, 0),
    byKind,
    byAgent: [...agents.values()].sort((a, b) => b.count - a.count || a.agentId.localeCompare(b.agentId)),
    top,
  }
}
