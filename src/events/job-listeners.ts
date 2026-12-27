import type Database from "better-sqlite3"
import type { EventEnvelope } from "./envelope"
import { formatEventLine, normalizeRef } from "./subscriptions"
import type { WakeJournal } from "./wake-journal"
import type { MaybeOwn } from "./own-comment"
import { EXACT_REF_EVENTS } from "./standard"
import { homeRefsOf, normalizeHome } from "@/a2a/home"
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
//   - `issue.*` / `mr.*`, `pr.commented` or `pr.reviewed` on its home, by
//     a person (not AgentX's own note or label);
//   - any event whose ref its waiter names (`waiting on dlg-…`, a job id).
//     `pr.merged` and `deploy.done` need the exact ref (namesExactly): a
//     link and the short ref of one pull request are the same.
// A match moves the job from waiting to continue with its check time now
// (JobStore.wakeOnEvent); the job wake (jobs/wake.ts) starts the run in
// the job's own chat within a minute, under the job's caps of wakes and
// cost, with a `[full run]` mark so no batch window holds it.
//
// Guards (B4): the root guards of standing listeners do not apply, since a
// child's answer comes back under the parent's own root. Dedup is the job
// state itself: only a job still waiting is moved, so a second event for
// the same wait does nothing. The own-event guard still applies: a job is
// not woken by its own agent's event, nor by a comment its agent may have
// written (own-comment.ts). Only events of this node count.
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
  /** True when the job's agent may have written the comment itself. */
  maybeOwn?: MaybeOwn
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
      const own = e.agentId && e.agentId === job.agent_id ? "own-event"
        : this.deps.maybeOwn?.(job.agent_id, e, payload) ? "maybe-own" : null
      if (own) {
        out.push({ jobId: job.id, agentId: job.agent_id, woke: false, reason: own })
        this.deps.journal?.jobWake(job.agent_id, e, job.id, own)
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

    const exactly = (ref: string) => {
      const [, path, n] = /^(.*?)(?:[#!](\d+))?$/.exec(normalizeHome(ref) ?? normalizeRef(ref))!
      return (db.prepare(`${WAITING} AND instr(lower(waiting_on), ?) > 0 AND instr(waiting_on, ?) > 0 LIMIT ${WAKE_MAX * 4}`).all(path, n ?? "") as any[])
        .filter((r) => namesExactly(r.waiting_on, ref))
    }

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
    if (/^(?:(?:issue|mr)\.|pr\.(?:commented|reviewed)$)/.test(e.type) && e.ref && !data.byAgentx && !data.selfMarked) {
      const suffixes = homeSuffixes(e.ref)
      if (suffixes.length) {
        const where = suffixes.map(() => "lower(COALESCE(home_link, '')) LIKE ?").join(" OR ")
        add(db.prepare(`${WAITING} AND (${where}) LIMIT ${WAKE_MAX}`).all(...suffixes.map((s) => `%${s}`)) as any[],
          `a person acted on its home ${e.ref}`)
      }
    }
    // A ref the waiter names: `waiting on lead-agent (dlg-mxhbq97j)`. Not
    // for a job move (its ref is the job's home, which many jobs share),
    // nor for a hand-off (read above: only an answer not delivered).
    if (e.type !== "job.state" && !e.type.startsWith("handoff.") && e.ref && e.ref.length >= REF_MIN && e.ref !== "*") {
      add(EXACT_REF_EVENTS.has(e.type) ? exactly(e.ref) : named(normalizeRef(e.ref)), `its waiter names ${e.ref}`)
    }
    return found
  }

  /** Subscribe to a bus; returns the function that unsubscribes. */
  attach(bus: { subscribe(fn: (e: EventEnvelope, data?: unknown) => void): () => void }): () => void {
    return bus.subscribe((e, data) => { this.handle(e, data) })
  }
}

/** One thing a waiting job listens for (#3194 S7), read like the waker
 *  reads it, the other way round: from the job to the events. `owner`:
 *  it waits on the reader, and no event moves it. `none`: nothing here
 *  moves it, only its check time. */
export interface JobOn {
  kind: "owner" | "handoff" | "job" | "home" | "ref" | "none"
  /** The hand-off or job id, or the `group/project#N` / `!N` ref. */
  ref?: string
  /** The agent the answer or the move comes from, when one is known. */
  who?: string
}

/** What a waiting job on this machine listens for: the same four sources
 *  `waitingFor` reads, at most WAKE_MAX. Null for a job that is not
 *  waiting here (another state, or handed to a peer). */
export function jobListensFor(db: Database.Database, job: { id: string; state: string; waitingOn: string | null; home: { link: string } | null; peer?: string | null }): JobOn[] | null {
  if (job.state !== "waiting" || job.peer) return null
  if (job.waitingOn === "owner") return [{ kind: "owner" }]
  const out: JobOn[] = []
  const seen = new Set<string>()
  const push = (o: JobOn) => {
    const k = `${o.kind}\n${o.ref ?? ""}`
    if (!seen.has(k) && out.length < WAKE_MAX) { seen.add(k); out.push(o) }
  }
  // Its own hand-offs still open whose answer is not delivered to its chat
  // (a database without the hand-off table has none).
  const handoffs = !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'handoffs'").get()
  for (const h of handoffs ? db.prepare("SELECT id, callee FROM handoffs WHERE request_id = ? AND way_home = 'none' AND status IS NULL LIMIT ?").all(job.id, WAKE_MAX) as any[] : []) {
    push({ kind: "handoff", ref: h.id, who: h.callee ?? undefined })
  }
  // Its child jobs not ended yet.
  const ends = [...CHILD_ENDS]
  for (const c of db.prepare(`SELECT id, agent_id FROM requests WHERE parent_id = ? AND COALESCE(job_state, '') NOT IN (${ends.map(() => "?").join(", ")}) LIMIT ?`).all(job.id, ...ends, WAKE_MAX) as any[]) {
    push({ kind: "job", ref: c.id, who: c.agent_id })
  }
  // Its home, when it is an issue, a pull request or an MR.
  const home = homeRef(job.home?.link ?? "")
  if (home) push({ kind: "home", ref: home })
  // What its waiter names: an open hand-off as above, a job, an issue or MR.
  const text = job.waitingOn ?? ""
  for (const m of handoffs ? text.matchAll(/\bdlg-[a-z0-9]{6,}\b/gi) : []) {
    const h = db.prepare("SELECT callee FROM handoffs WHERE id = ? AND way_home = 'none' AND status IS NULL").get(m[0].toLowerCase()) as any
    if (h) push({ kind: "handoff", ref: m[0].toLowerCase(), who: h.callee ?? undefined })
  }
  for (const m of text.matchAll(/\b(?:req|job)-[a-z0-9_-]{4,}\b/gi)) {
    const j = db.prepare("SELECT agent_id, job_state FROM requests WHERE lower(id) = ?").get(m[0].toLowerCase()) as any
    if (j && !CHILD_ENDS.has(j.job_state)) push({ kind: "job", ref: m[0], who: j.agent_id })
  }
  for (const m of text.matchAll(/(?<![\w./-])((?:[a-z0-9][\w.-]*\/)+[\w.-]*[a-z0-9])([#!])(\d+)\b/gi)) {
    push({ kind: "ref", ref: normalizeRef(m[0]) })
  }
  // The link of a pull or merge request: its merge wakes the job.
  for (const m of text.matchAll(/\bhttps?:\/\/\S+?\/(?:pull|merge_requests)\/\d+/gi)) {
    const ref = homeRef(m[0])
    if (ref) push({ kind: "ref", ref })
  }
  return out.length ? out : [{ kind: "none" }]
}

/** A GitLab issue or MR link (`…/group/project/-/issues/12`, work items
 *  too), a GitHub issue or pull request link, or a bare ref, as the ref its
 *  facts carry. "" for anything else. */
export function homeRef(link: string): string {
  const url = /^https?:\/\/[^/]+\/(.+?)\/-\/(issues|work_items|merge_requests)\/(\d+)\b/i.exec(link.trim())
  if (url) return normalizeRef(`${url[1]}${url[2] === "merge_requests" ? "!" : "#"}${url[3]}`)
  const gh = /^https?:\/\/[^/]+\/([^/]+\/[^/]+)\/(?:issues|pull)\/(\d+)\b/i.exec(link.trim())
  if (gh) return normalizeRef(`${gh[1]}#${gh[2]}`)
  return /^[a-z0-9._-]+(\/[a-z0-9._-]+)+[#!]\d+$/i.test(link.trim()) ? normalizeRef(link) : ""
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
    : [`/${path}/-/issues/${n}`, `/${path}/-/work_items/${n}`, `/${path}/issues/${n}`, `/${path}/pull/${n}`, normalizeRef(ref)]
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

/** True when `text` names exactly `ref`: as written, or as the link or the
 *  short ref of the same pull or merge request. Stricter than namesRef:
 *  `v1.4.0` is not in `v1.4.0-rc1`, nor `acme/app#12` in `x/acme/app#12`. */
export function namesExactly(text: string | null, ref: string): boolean {
  const t = (text ?? "").toLowerCase()
  const home = normalizeHome(ref)
  if (home && homeRefsOf(t).includes(home)) return true
  return [normalizeRef(ref), home].some((r) => {
    if (!r) return false
    const literal = r.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    return new RegExp(`(?<![\\w./@#+-])${literal}(?![\\w@#+-]|[./:]\\w)`).test(t)
  })
}
