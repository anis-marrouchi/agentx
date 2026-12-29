import type Database from "better-sqlite3"
import { handleJobsApi } from "./api"
import { dbFacts } from "./facts"
import { handoffRootReader } from "./asked-first"
import { JobStore } from "./store"
import type { JobRecord } from "./store"
import { queueLines } from "@/requests/due-report"
import { jobListensFor, type JobOn } from "@/events/job-listeners"

// --- The Hub's read of the job ledger (#1861) ---
//
//   GET /api/admin/job-ledger        jobs, most recently active first, each
//                                    with its status line, and the count of
//                                    jobs in each state
//   GET /api/admin/job-ledger/<id>   one job, its runs, parent and children
//
// The same replies as the daemon's GET /jobs and GET /jobs/:id (api.ts),
// with the same query (?state= ?door= ?agent= ?requester= ?parent= ?roots=
// ?limit= ?offset=). Served by the dashboard after its admin token gate;
// another machine's jobs come through the dashboard's peer proxy.
//
// The path is not /api/admin/ledger/: that one is the cost ledger panel.

export const JOBS_HUB_PATH = "/api/admin/job-ledger"

/** One store per open database: its constructor checks the columns. */
const stores = new WeakMap<Database.Database, JobStore>()

function storeOf(db: Database.Database): JobStore {
  let store = stores.get(db)
  if (!store) { store = new JobStore(db); stores.set(db, store) }
  return store
}

/** Is this path the Hub's job ledger, or one job of it? */
export function isJobsHubPath(path: string): boolean {
  return path === JOBS_HUB_PATH || path.startsWith(JOBS_HUB_PATH + "/")
}

/** A job as the reply sends it, with what this file adds (#3194 S7). */
type HubJobOut = Pick<JobRecord, "id" | "state" | "waitingOn" | "home" | "peer"> & { on?: JobOn[] | null; lastMove?: JobLastMove | null }

/** The last move of a job, from `event_log`: from and to which state,
 *  who made it (`run:<id>` for a run's declaration, who closed or opened
 *  it, null for the daemon), its note and when. */
export interface JobLastMove { from: string | null; to: string; by: string | null; note: string | null; at: number }

/** Each job gets what it listens for while it waits, and its last move.
 *  One read of `event_log` for all of them. */
function addWaits(db: Database.Database, jobs: HubJobOut[]): void {
  if (!jobs.length) return
  const ids = [...new Set(jobs.map((j) => j.id))]
  const last = new Map<string, JobLastMove>()
  for (const r of db.prepare(
    `SELECT e.job_id, e.from_state, e.to_state, e.by, e.note, e.at FROM event_log e
     JOIN (SELECT job_id, MAX(seq) AS seq FROM event_log WHERE family = 'job' AND job_id IN (${ids.map(() => "?").join(", ")}) GROUP BY job_id) m
       ON m.seq = e.seq`,
  ).all(...ids) as any[]) {
    last.set(r.job_id, { from: r.from_state ?? null, to: r.to_state, by: r.by, note: r.note ?? null, at: r.at })
  }
  for (const j of jobs) {
    j.lastMove = last.get(j.id) ?? null
    j.on = jobListensFor(db, j)
  }
}

/** How the queue is computed (#1909): passed while due times are not off. */
export type QueueOptions = Omit<Parameters<typeof queueLines>[1], "now">

export function jobsHubReply(db: Database.Database | null, path: string, query: URLSearchParams, now: number, queue?: QueueOptions): { status: number; body: unknown } {
  if (!isJobsHubPath(path)) return { status: 404, body: { error: "not found" } }
  if (!db) return { status: 503, body: { error: "the database is not open" } }
  const reply = handleJobsApi("GET", "/jobs" + path.slice(JOBS_HUB_PATH.length), { store: storeOf(db), facts: dbFacts(db), query, now, handoffRoot: handoffRootReader(db) })
  if (reply.status === 200 && reply.body && typeof reply.body === "object") {
    const body = reply.body as { jobs?: HubJobOut[]; job?: HubJobOut; parent?: HubJobOut | null; children?: HubJobOut[] }
    try {
      addWaits(db, [...(body.jobs ?? []), ...(body.job ? [body.job] : []), ...(body.parent ? [body.parent] : []), ...(body.children ?? [])])
    } catch { /* the list is still worth sending, without the wait lines */ }
  }
  // The list carries the queue, one line per agent, with its computed times.
  if (queue && path === JOBS_HUB_PATH && reply.status === 200 && reply.body && typeof reply.body === "object") {
    try {
      (reply.body as Record<string, unknown>).queue = queueLines(db, { ...queue, now })
    } catch { /* the list is still worth sending */ }
  }
  return reply
}
