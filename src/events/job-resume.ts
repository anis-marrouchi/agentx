import type { EventEnvelope } from "./envelope"

// --- `continue` resumes on its own `job.state` event (#3194 B5, PR 4) ---
//
// A job that moves to `continue` has nothing to wait for. Its move is on
// the bus as `job.state`, so the due wakes are started then, instead of
// at the daemon's next minute check. Nothing else changes: the same
// JobWake decides what runs, with its batch window, its caps of wakes and
// cost, and its look at the row as it is now. So an old or replayed event
// starts nothing, and a `continue` that names a later time stays asleep
// until then. The minute check stays as the backup.

/** Moves that come close together are one pass. */
const SETTLE_MS = 2_000

export interface JobResumeDeps {
  /** Start the wakes due now (JobWake.wakeNow). */
  wake: () => void
  /** True when the event was published on this node. */
  isLocal?: (e: EventEnvelope) => boolean
  /** Off: only the minute check wakes (`events.jobResume`, default on). */
  enabled?: () => boolean
  log: (msg: string) => void
  settleMs?: number
}

export class JobResume {
  private timer: NodeJS.Timeout | null = null

  constructor(private deps: JobResumeDeps) {}

  handle(e: EventEnvelope, payload?: unknown): void {
    if (e.type !== "job.state") return
    if (this.deps.enabled && !this.deps.enabled()) return
    if (this.deps.isLocal && !this.deps.isLocal(e)) return
    if ((payload as { to?: unknown } | undefined)?.to !== "continue") return
    if (this.timer) return
    this.timer = setTimeout(() => {
      this.timer = null
      try {
        this.deps.wake()
      } catch (err: any) {
        this.deps.log(`[events] job resume failed: ${err?.message ?? err}`)
      }
    }, this.deps.settleMs ?? SETTLE_MS)
    this.timer.unref?.()
  }

  /** Subscribe to a bus; returns the function that unsubscribes. */
  attach(bus: { subscribe(fn: (e: EventEnvelope, data?: unknown) => void): () => void }): () => void {
    const unsubscribe = bus.subscribe((e, data) => { this.handle(e, data) })
    return () => {
      unsubscribe()
      if (this.timer) clearTimeout(this.timer)
      this.timer = null
    }
  }
}
