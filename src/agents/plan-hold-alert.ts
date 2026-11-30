// --- One alert per plan-hold window that blocks open requests (#2712) ---
//
// retro:01M8K2QRYHGX0V5MD4QKZTPAM7 — remove with this tag (this file, the
// registry hook setPlanHoldAlert, its wiring in daemon/index.ts and the
// config key session.planHoldAlert).
//
// While the Claude plan was held, the daemon kept waking agents for their
// open requests and every run ended in about 2 s with dispatch_hold. Nobody
// was told once. Here: the quota gate in registry.ts reports each hold it
// returns, and the owner gets ONE alert per hold window (until the hold's
// reset time) when open requests are held. A hold with no open request
// tells nobody. This does not stop the wake-ups (out of scope of #2712).

import type { QuotaGateAbort } from "./claude-code-quota"

/** A hold with no reset time in its message: its window lasts this long. */
export const UNKNOWN_WINDOW_MS = 60 * 60_000
/** The shortest window: a local cap frees a slot minutes after it fills,
 *  and a window that short would alert again at every refill. */
export const MIN_WINDOW_MS = 15 * 60_000

export interface PlanHoldSeen {
  /** The Claude account the hold is on. */
  account: string
  reason: QuotaGateAbort["reason"]
  /** When the hold's window resets (ms), when known. */
  resetsAt?: number
  /** The agentx.json key that sets the threshold, when one does. */
  thresholdKey?: string
  /** Open requests the hold keeps from running now. */
  openHeld: number
  now: number
}

export interface PlanHoldAlertText {
  title: string
  text: string
}

/** Remembers which hold windows were already told, per account. */
export class PlanHoldAlerts {
  /** account -> when its told window ends (ms). */
  private told = new Map<string, number>()

  /** The alert to send for this hold, or null when its window was already
   *  told or no open request is held. A hold with nothing held marks no
   *  window: a request that opens later in it is still told once. */
  take(seen: PlanHoldSeen): PlanHoldAlertText | null {
    for (const [account, until] of this.told) if (until <= seen.now) this.told.delete(account)
    if (seen.openHeld <= 0) return null
    if (this.told.has(seen.account)) return null
    const end = seen.resetsAt !== undefined && seen.resetsAt > seen.now ? seen.resetsAt : seen.now + UNKNOWN_WINDOW_MS
    this.told.set(seen.account, Math.max(end, seen.now + MIN_WINDOW_MS))
    return planHoldAlertText(seen)
  }
}

/** The alert's words: how many open requests are held, until when (UTC),
 *  and the agentx.json key that sets the threshold. */
export function planHoldAlertText(seen: PlanHoldSeen): PlanHoldAlertText {
  const n = seen.openHeld
  const until = seen.resetsAt !== undefined && seen.resetsAt > seen.now
    ? `until ${utc(seen.resetsAt)}`
    : "until the plan window resets (reset time not known)"
  const key = seen.thresholdKey
    ? `The threshold is set by ${seen.thresholdKey} in agentx.json.`
    : `No agentx.json threshold holds it: Claude itself rejected the plan window. To try again now: agentx usage plan --lift --account ${seen.account}.`
  return {
    title: `Claude plan hold blocks ${n} open request${n === 1 ? "" : "s"}`,
    text:
      `${n} open request${n === 1 ? " is" : "s are"} held: new agent runs on Claude account ${seen.account} are not started ${until}. ` +
      `${key} Wake-ups for these requests end at once with dispatch_hold until then. This alert is sent once per hold window; ` +
      `turn it off with session.planHoldAlert: false in agentx.json.`,
  }
}

function utc(ms: number): string {
  return new Date(ms).toISOString().replace(/:\d{2}\.\d{3}Z$/, " UTC").replace("T", " ")
}
