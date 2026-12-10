import type Database from "better-sqlite3"
import type { EventEnvelope } from "./envelope"
import { formatEventLine, normalizeRef } from "./subscriptions"
import type { WakeJournal } from "./wake-journal"
import { FULL_RUN_MARK } from "@/jobs/lean-wake"

// --- Listeners read from waiting jobs (#3194 B3, B4, PR 3) ---
//
// A job that waits on something listens for it. The listener is not
// stored: it is read from the job row each time an event comes, so it is
// gone in the same write that moves the job (no orphan). What a waiting
// job listens for:
//   - `handoff.answered` of a hand-off it sent (handoffs.request_id) whose
//     answer is not delivered to its chat (way home `none`): a delivered
//     answer starts the caller's run already;
//   - `job.state` of one of its child jobs (requests.parent_id) reaching
//     done, blocked, stalled or dropped;
//   - `issue.*` / `mr.*` on its home, by a person (not AgentX's own note
//     or label);
//   - any event whose ref its waiter names (`waiting on dlg-…`, a job id).
// A match moves the job from waiting to continue with its check time now
// (JobStore.wakeOnEvent); the job wake (jobs/wake.ts) starts the run in
// the job's own chat within a minute, under the job's caps of wakes and
// cost, with a `[full run]` mark so no batch window holds it.
//
// Guards (B4): the root guards of standing listeners do not apply, since a
// child's answer comes back under the parent's own root. Dedup is the job
// state itself: only a job still waiting is moved, so a second event for
// the same wait does nothing. The own-event guard still applies: a job is
// not woken by its own agent's event. Only events of this node count.
// Nothing here keeps an `event_log` seq cursor: rows moved by a rollback
// and upgrade get new seq numbers (#3306 review), so a replay is judged by
// the job's state, never by seq.

/** A child job's moves that end its parent's wait. */
const CHILD_ENDS = new Set(["done", "blocked", "stalled", "dropped"])
/** Shortest ref matched inside a waiter's text, so `#1` matches nothing. */
const REF_MIN = 6
/** Waiting jobs one event may wake. */
const WAKE_MAX = 20

export interface JobWakeOutcome { jobId: string; agentId: string; woke: boolean; reason?: string }

export interface JobListenerDeps {
  db: Database.Database
  /** Move the job on (JobStore.wakeOnEvent). */
  wake: (jobId: string, why: string, now: number) => boolean
  /** True when the event was published on this node. */
  isLocal?: (e: EventEnvelope) => boolean
  journal?: WakeJournal
  log: (msg: string) => void
  /** Off: nothing is read or moved (`events.jobListeners`, default on). */
  enabled?: () => boolean
  now?: () => number
}

interface WaitingJob { id: string; agent_id: string; waiting_on: string | null; why: string }

export class JobListeners {
  constructor(private deps: JobListenerDeps) {}

  handle(e: EventEnvelope, payload?: unknown): JobWakeOutcome[] {
    if (this.deps.enabled && !this.deps.enabled()) return []
    if (this.deps.isLocal && !this.deps.isLocal(e)) return []
    let found: Map<string, WaitingJob>
    try {
      found = this.waitingFor(e, payload)
    } catch (err: any) {
      this.deps.log(`[events] waiting jobs not read for ${e.type}: ${err?.message ?? err}`)
      return []
    }
    const out: JobWakeOutcome[] = []
    const now = (this.deps.now ?? Date.now)()
    for (const job of found.values()) {
      if (job.waiting_on === "owner") continue
      if (e.agentId && e.agentId === job.agent_id) {
        out.push({ jobId: job.id, agentId: job.agent_id, woke: false, reason: "own-event" })
        this.deps.journal?.jobWake(job.agent_id, e, job.id, "own-event")
        continue
      }
      const why = `woken by ${e.type}${e.ref ? ` ${e.ref}` : ""} (${job.why}) ${FULL_RUN_MARK}`
      let woke = false
      try {
        woke = this.deps.wake(job.id, why, now)
      } catch (err: any) {
        this.deps.log(`[events] job ${job.id} not woken: ${err?.message ?? err}`)
      }
      // Not moved: it stopped waiting between the read and the write.
      if (!woke) continue
      out.push({ jobId: job.id, agentId: job.agent_id, woke: true })
      this.deps.journal?.jobWake(job.agent_id, e, job.id)
      this.deps.log(`[events] job ${job.id} of ${job.agent_id} woken — ${formatEventLine(e)}`)
    }
    return out
  }

  /** The open jobs waiting on what `e` says happened, by id. */
  private waitingFor(e: EventEnvelope, payload: unknown): Map<string, WaitingJob> {
    const { db } = this.deps
    const found = new Map<string, WaitingJob>()
    const add = (rows: Array<Omit<WaitingJob, "why">>, why: string) => {
      for (const r of rows) if (!found.has(r.id) && found.size < WAKE_MAX) found.set(r.id, { ...r, why })
    }
    const WAITING = `SELECT id, agent_id, waiting_on FROM requests
      WHERE job_state = 'waiting' AND state NOT IN ('done', 'declined', 'dropped') AND peer IS NULL`
    const data = (payload && typeof payload === "object" ? payload : {}) as Record<string, unknown>
    // Jobs whose waiter text names `ref` as a whole ref: `#12` is not
    // `#123` (#3307 review). SQL finds candidates, JS checks the edges.
    const named = (ref: string) =>
      (db.prepare(`${WAITING} AND instr(lower(COALESCE(waiting_on, '')), ?) > 0 LIMIT ${WAKE_MAX * 4}`).all(ref) as any[])
        .filter((r) => namesRef(r.waiting_on, ref))

    if (e.type === "handoff.answered" && e.ref) {
      const h = db.prepare("SELECT request_id, way_home FROM handoffs WHERE id = ?").get(e.ref) as
        | { request_id: string | null; way_home: string | null } | undefined
      // A delivered answer starts the caller's run itself: no second one.
      if (h && h.way_home === "none") {
        if (h.request_id) add(db.prepare(`${WAITING} AND id = ?`).all(h.request_id) as any[], `its hand-off ${e.ref} was answered`)
        add(named(normalizeRef(e.ref)), `hand-off ${e.ref} it waits on was answered`)
      }
    }
    if (e.type === "job.state" && typeof data.jobId === "string" && CHILD_ENDS.has(String(data.to))) {
      add(db.prepare(`${WAITING} AND id = (SELECT parent_id FROM requests WHERE id = ?)`).all(data.jobId) as any[],
        `its child job ${data.jobId} is ${data.to}`)
      if (data.jobId.length >= REF_MIN) {
        add(named(data.jobId.toLowerCase()), `job ${data.jobId} it waits on is ${data.to}`)
      }
    }
    if (/^(issue|mr)\./.test(e.type) && e.ref && !data.byAgentx && !data.selfMarked) {
      const suffixes = homeSuffixes(e.ref)
      if (suffixes.length) {
        const where = suffixes.map(() => "lower(COALESCE(home_link, '')) LIKE ?").join(" OR ")
        add(db.prepare(`${WAITING} AND (${where}) LIMIT ${WAKE_MAX}`).all(...suffixes.map((s) => `%${s}`)) as any[],
          `a person acted on its home ${e.ref}`)
      }
    }
    // A ref the waiter names: `waiting on pm-agent (dlg-mxhbq97j)`. Not
    // for a job move (its ref is the job's home, which many jobs share),
    // nor for a hand-off (read above: only an answer not delivered).
    if (e.type !== "job.state" && !e.type.startsWith("handoff.") && e.ref && e.ref.length >= REF_MIN && e.ref !== "*") {
      add(named(normalizeRef(e.ref)), `its waiter names ${e.ref}`)
    }
    return found
  }

  /** Subscribe to a bus; returns the function that unsubscribes. */
  attach(bus: { subscribe(fn: (e: EventEnvelope, data?: unknown) => void): () => void }): () => void {
    return bus.subscribe((e, data) => { this.handle(e, data) })
  }
}

/** How a home link ends for an issue or MR ref (`group/project#12`,
 *  `group/project!3`), on GitLab and GitHub, lower case. Empty for a ref
 *  of another shape. */
export function homeSuffixes(ref: string): string[] {
  const m = normalizeRef(ref).match(/^([a-z0-9._/-]+)([#!])(\d+)$/)
  if (!m) return []
  const [, path, sep, n] = m
  return sep === "!"
    ? [`/${path}/-/merge_requests/${n}`, `/${path}/merge_requests/${n}`, `/${path}/pull/${n}`, normalizeRef(ref)]
    : [`/${path}/-/issues/${n}`, `/${path}/-/work_items/${n}`, `/${path}/issues/${n}`, normalizeRef(ref)]
}

/** True when `text` names `ref` (lower case) as a whole ref: the character
 *  before and after each match is not a letter or digit, so `#12` does not
 *  match `#123` and `dlg-ab` does not match `dlg-abc`. */
export function namesRef(text: string | null, ref: string): boolean {
  if (!ref) return false
  const t = (text ?? "").toLowerCase()
  const edge = (c: string | undefined) => c === undefined || !/[a-z0-9]/.test(c)
  for (let i = t.indexOf(ref); i >= 0; i = t.indexOf(ref, i + 1)) {
    if (edge(t[i - 1]) && edge(t[i + ref.length])) return true
  }
  return false
}
