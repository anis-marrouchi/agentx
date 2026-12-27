import type { WakeKind } from "@/jobs/wake"

// --- One request wake run per agent per window (#2891) ---
//
// The requests check and the plan sweep started a run for each thing that
// came due: a plan step handed over, a quiet step nudged, a due time
// missed, a PR missing. Each was a fresh session that loaded the agent's
// whole context to read one line. lead-agent got 150 to 175 such runs a day
// (task_traces, 12-07..09).
//
// The gate lets the first one in an agent's window start its run, as
// before, so a quiet agent is not slowed down. The ones after it, inside
// the window, and any for a request the agent already has a run on, are
// held as notices instead: one per request step, replaced rather than
// stacked. They go at the head of the agent's next run that takes notices,
// or as one run of their own when the oldest has waited the notice hold
// (agents/notices.ts). A held line whose request closed or whose step
// finished before delivery is dropped then.
//
// The owner's words, a pick-up of an owner's request and the close checks
// (no-proof, proof-block) are never held.

/** The wake kinds the gate may hold. */
export const BATCHED_KINDS: ReadonlySet<WakeKind> = new Set<WakeKind>([
  "plan-dispatch", "plan-nudge", "plan-continue", "plan-reassign", "no-due", "overdue", "pr-due", "pr-lead",
])

export type GateDecision =
  | { run: true }
  /** merged: an earlier line for the same step still waited, and this one
   *  replaced it; nothing new reaches the agent. */
  | { run: false; why: "window" | "busy"; merged: boolean }

export interface WakeGateDeps {
  /** The window in minutes (requests.jobs.wake.batchMinutes). 0: off. */
  batchMinutes: () => number
  /** The agent has a run on this request now, live or queued. */
  busyOn: (agentId: string, requestId: string) => boolean
  /** Keep `text` for the agent's next run, under `key`: "new", or
   *  "replaced" when a line under that key still waited. False when it
   *  could not be kept: the wake then runs as before. */
  hold: (agentId: string, key: string, text: string, first?: boolean) => "new" | "replaced" | false
  log: (msg: string) => void
  now?: () => number
}

/** What a held line is keyed by: one per request step (a dispatch, then
 *  its nudges, replace each other), else one per request and kind. */
export function heldKey(requestId: string, step: number | null | undefined, kind: WakeKind): string {
  return step != null ? `req:${requestId}:step:${step}` : `req:${requestId}:kind:${kind}`
}

/** Reads a held line's key back. Null for any other key. */
export function parseHeldKey(key: string | undefined): { requestId: string; step: number | null } | null {
  const m = key ? /^req:([^:]+):(?:step:(\d+)|kind:[\w-]+)$/.exec(key) : null
  return m ? { requestId: m[1], step: m[2] ? Number(m[2]) : null } : null
}

/** The line the agent reads for a held wake. */
export function heldText(kind: WakeKind, requestId: string, text: string): string {
  return `[${kind} on request ${requestId}] ${text}`
}

export class RequestWakeGate {
  /** When each agent's last daemon wake run started (request or job). */
  private last = new Map<string, number>()
  private now: () => number

  constructor(private deps: WakeGateDeps) {
    this.now = deps.now ?? Date.now
  }

  /** A daemon wake run of `agentId` started (a job wake batch too), so
   *  request wakes in the window that follows are held. */
  noteWake(agentId: string, at = this.now()): void {
    this.last.set(agentId, at)
  }

  /** The answer to an agent's own send (#2891 C): no person waits on it.
   *  The first in the agent's window is passed on at once, as a turn of
   *  its own; later ones are held under `key` for the agent's next run.
   *  True when held. `first`: a failed or blocked answer, listed first. */
  holdResult(agentId: string, key: string, text: string, first = false): boolean {
    const minutes = this.deps.batchMinutes()
    if (!minutes) return false
    const now = this.now()
    const last = this.last.get(agentId)
    if (last === undefined || now - last >= minutes * 60_000) {
      this.last.set(agentId, now)
      return false
    }
    if (!this.deps.hold(agentId, key, text, first)) return false
    this.deps.log(`[delegation] ${key.replace(/^dlg:/, "")}: answer to ${agentId}'s send held for its next run (one wake run per ${minutes} min)`)
    return true
  }

  /** Start the run, or hold it. When held, the line is already kept. */
  decide(agentId: string, kind: WakeKind, requestId: string, text: string, step?: number | null): GateDecision {
    const minutes = this.deps.batchMinutes()
    if (!minutes || !BATCHED_KINDS.has(kind)) return { run: true }
    const now = this.now()
    const busy = this.deps.busyOn(agentId, requestId)
    const last = this.last.get(agentId)
    const inWindow = last !== undefined && now - last < minutes * 60_000
    if (!busy && !inWindow) {
      this.last.set(agentId, now)
      return { run: true }
    }
    const why = busy ? "busy" : "window"
    const kept = this.deps.hold(agentId, heldKey(requestId, step, kind), heldText(kind, requestId, text))
    if (!kept) return { run: true }
    this.deps.log(`[requests] ${requestId}: ${kind} for ${agentId} held for its next run (${why === "busy" ? "a run is on the request" : `one wake run per ${minutes} min`}${kept === "replaced" ? "; replaced the line still waiting" : ""})`)
    return { run: false, why, merged: kept === "replaced" }
  }
}
