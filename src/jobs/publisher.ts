import type Database from "better-sqlite3"
import type { TypedEventBus } from "@/events/bus"
import { checkMove } from "./machine"
import { ensureJobEvents, hasOldJobEvents, JobEventLog, type Fact, type JobEventRow } from "./outbox"

// --- Publishes the event log on the bus (#3194 section 10.3) ---
//
// Reads `event_log` rows not yet published, oldest first, puts each on
// the bus and stamps it. It runs at start (so the rows a crash or a stop
// left behind go out then) and every few seconds after. Model-free: it
// never starts a run.
//
// A job move goes out as `job.state`. Every other fact goes out with kind
// `fact` and its own type (`handoff.sent`, `issue.commented`,
// `signal.<name>`), as `event:<seq>`.
//
// A job event's id is `job:<job>@v<version>`, so the same move published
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
// logged. The rows themselves stay in `event_log`, so the refusals can
// be counted from SQLite at any time, across restarts (S4).

export const JOB_STATE_EVENT = "job.state"
export const JOB_EVENT_KIND = "job"
export const FACT_EVENT_KIND = "fact"
const TICK_MS = 5_000
const BATCH = 200
/** How long published rows are kept: job moves 90 days, other facts 30. */
export const JOB_EVENTS_KEEP_MS = 90 * 24 * 60 * 60 * 1000
export const FACT_EVENTS_KEEP_MS = 30 * 24 * 60 * 60 * 1000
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

  /** Log a fact for the next drain. A failed write is said, never thrown:
   *  the caller's own work goes on. */
  record(fact: Fact): void {
    try {
      this.log.append(fact)
    } catch (e: any) {
      this.say(`[events] ${fact.type} not logged: ${e?.message ?? e}`)
    }
  }

  /** Where the log stands now, for a wait that starts here. */
  lastSeq(): number {
    return this.log.lastSeq()
  }

  /** Facts of one type logged after `seq`, oldest first. */
  ofTypeAfter(type: string, seq: number): JobEventRow[] {
    return this.log.ofTypeAfter(type, seq)
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  private tick(): void {
    try {
      // An older release's CLI on this database puts `job_events` and its
      // triggers back: take its rows over.
      if (hasOldJobEvents(this.db)) ensureJobEvents(this.db)
      this.drain()
      const now = Date.now()
      if (now - this.lastPrune >= PRUNE_EVERY_MS) {
        this.lastPrune = now
        this.log.prune(now - JOB_EVENTS_KEEP_MS, now - FACT_EVENTS_KEEP_MS)
      }
    } catch (e: any) {
      this.say(`[jobs] events not published: ${e?.message ?? e}`)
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
    if (row.family !== "job") return this.publishFact(row)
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

  private publishFact(row: JobEventRow): void {
    const id = `event:${row.seq}`
    // A machine fact goes out like the other machine.* events (named,
    // `custom`), so the Hub's Events view lists it, with its own words.
    const machine = row.family === "machine"
    const said = (machine || row.family === "work") && typeof row.data?.summary === "string" ? row.data.summary : ""
    this.bus.publish({
      id,
      rootId: id,
      kind: machine ? "custom" : FACT_EVENT_KIND,
      type: row.type,
      summary: said || (row.ref ? `${row.type} ${row.ref}` : row.type),
      ...(row.agentId ? { agentId: row.agentId } : {}),
      ...(row.ref ? { ref: row.ref } : {}),
      at: new Date(row.at).toISOString(),
      ...(row.data ? { data: row.data } : {}),
    })
  }
}
