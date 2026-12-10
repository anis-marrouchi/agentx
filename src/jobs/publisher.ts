import type Database from "better-sqlite3"
import type { TypedEventBus } from "@/events/bus"
import { checkMove } from "./machine"
import { JobEventLog, type JobEventRow } from "./outbox"

// --- Publishes the job outbox on the bus (#3194 section 10.3) ---
//
// Reads `job_events` rows not yet published, oldest first, puts each on
// the bus as a `job.state` event and stamps it. It runs at start (so the
// rows a crash or a stop left behind go out then) and every few seconds
// after. Model-free: it never starts a run.
//
// The event id is `job:<job>@v<version>`, so the same move published
// twice (a crash after the publish, before the stamp) is the same event.
// Its root is itself: a job move is an entry point, not a step inside
// the turn that caused it, so no listener's own-root guard skips it.
//
// The summary carries only the job id and the two states. The job's note
// rides in `data`, which reaches local subscribers but is not kept in
// the event ring nor sent to mesh peers.
//
// The job state table (machine.ts) is checked here in shadow: a move the
// table would refuse is still published, with `allowed: false`, and
// logged. The rows themselves stay in `job_events`, so the refusals can
// be counted from SQLite at any time, across restarts (S4).

export const JOB_STATE_EVENT = "job.state"
export const JOB_EVENT_KIND = "job"
const TICK_MS = 5_000
const BATCH = 200
/** How long published rows are kept. */
export const JOB_EVENTS_KEEP_MS = 90 * 24 * 60 * 60 * 1000
const PRUNE_EVERY_MS = 24 * 60 * 60 * 1000

export interface PublishStats {
  published: number
  /** Moves the state table would refuse, since start. */
  wouldRefuse: number
}

export class JobEventPublisher {
  private log: JobEventLog
  private timer: NodeJS.Timeout | null = null
  private lastPrune = 0
  readonly stats: PublishStats = { published: 0, wouldRefuse: 0 }

  constructor(
    private db: Database.Database,
    private bus: TypedEventBus,
    private say: (msg: string) => void,
  ) {
    this.log = new JobEventLog(db)
  }

  /** Publish what is waiting now, then every few seconds. */
  start(): void {
    if (this.timer) return
    this.tick()
    this.timer = setInterval(() => this.tick(), TICK_MS)
    this.timer.unref?.()
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  private tick(): void {
    try {
      this.drain()
      const now = Date.now()
      if (now - this.lastPrune >= PRUNE_EVERY_MS) {
        this.lastPrune = now
        this.log.prune(now - JOB_EVENTS_KEEP_MS)
      }
    } catch (e: any) {
      this.say(`[jobs] job events not published: ${e?.message ?? e}`)
    }
  }

  /** Publish every row waiting, in batches. Returns how many went out. */
  drain(now: () => number = Date.now): number {
    let sent = 0
    for (;;) {
      const rows = this.log.unpublished(BATCH)
      for (const row of rows) {
        this.publish(row)
        this.log.markPublished(row.seq, now())
        sent++
      }
      if (rows.length < BATCH) break
    }
    this.stats.published += sent
    return sent
  }

  private publish(row: JobEventRow): void {
    const job = this.db.prepare("SELECT agent_id, home_link FROM requests WHERE id = ?").get(row.jobId) as
      | { agent_id: string | null; home_link: string | null }
      | undefined
    const check = checkMove(row.from, row.to)
    if (!check.allowed) {
      this.stats.wouldRefuse++
      this.say(`[jobs] state table would refuse ${row.jobId} v${row.version}: ${check.why} (shadow, written anyway)`)
    }
    const id = `job:${row.jobId}@v${row.version}`
    this.bus.publish({
      id,
      rootId: id,
      kind: JOB_EVENT_KIND,
      type: JOB_STATE_EVENT,
      summary: `job ${row.jobId}: ${row.from ?? "new"} → ${row.to ?? "request state"}`,
      ...(job?.agent_id ? { agentId: job.agent_id } : {}),
      ref: job?.home_link || row.jobId,
      at: new Date(row.at).toISOString(),
      data: {
        jobId: row.jobId, version: row.version, from: row.from, to: row.to, by: row.by, note: row.note,
        allowed: check.allowed, ...(check.allowed ? {} : { why: check.why }),
      },
    })
  }
}
