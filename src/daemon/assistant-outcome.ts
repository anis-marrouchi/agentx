// --- What the desktop assistant's thread says when a turn does not simply answer (#2598) ---
//
// POST /api/assistant (the Hub chat and the desktop orb) wrote the
// registry's error text into the thread as it came: the `__queued__`
// sentinel, "Agent "x" not started: the daemon is restarting", or a raw
// API error. /ask already had a plain line for each of these; this module
// gives the assistant the same lines, from the same helpers:
//
//   busy, queued behind a running turn   parseQueued → queuedText     (calm)
//   waiting for room on the node         heldLine                      (calm, while pending)
//   an upgrade holds new starts          upgradingWhen                 (calm, while pending)
//   the daemon is draining               upgradingWhen, not taken      (HTTP 503)
//   any model / runtime failure          friendlyModelError            (error)
//
// A calm line is a notice, not an error: the row keeps status "done" (or
// "pending" while it waits) and carries the line in `notice`, so older
// clients still read plain text and newer ones style it as a notice.

import { friendlyModelError, renderFriendlyError } from "@/agents/error-map"
import { parseQueued, queuedText } from "@/agents/queued"
import { upgradingWhen } from "@/daemon/upgrade-keep"

export interface AssistantOutcome {
  status: "done" | "error"
  content: string
  /** A calm line (not an error) the client shows as a notice, or null. */
  notice: string | null
}

const RESTARTING_RE = /not started: the daemon is restarting|daemon is restarting/i

/** The line for a turn that waits behind an upgrade's start hold. The
 *  message is in the thread and starts if the hold ends without a switch;
 *  it is not kept across a restart (unlike /ask's widget rows): if the
 *  daemon switches, the row reads as interrupted at the next start. The
 *  line says both, so it never promises more than that. */
export function upgradeHoldNotice(msLeft: number | null): string {
  return `${upgradingWhen(msLeft)} If the restart stops this message, send it again then.`
}

/** The 503 line for a message sent while the daemon drains for a restart:
 *  it is not taken, so the person is asked to send it again. */
export function drainNotice(msLeft: number | null): string {
  return `${upgradingWhen(msLeft)} This message was not taken: send it again then.`
}

/** What the thread keeps for a finished turn. */
export function assistantOutcome(resp: { content?: string | null; error?: unknown }): AssistantOutcome {
  const raw = resp.error == null || resp.error === "" ? "" : String(resp.error)
  if (!raw) return { status: "done", content: resp.content ?? "", notice: null }
  const queued = parseQueued(raw)
  if (queued) {
    const text = queuedText(queued.pending)
    return { status: "done", content: text, notice: text }
  }
  if (RESTARTING_RE.test(raw)) {
    return { status: "error", content: "AgentX restarted before this could start. Please send it again.", notice: null }
  }
  return { status: "error", content: renderFriendlyError(friendlyModelError(raw)), notice: null }
}

/** The same for a turn that threw. */
export function assistantThrown(err: unknown): AssistantOutcome {
  return assistantOutcome({ error: (err as any)?.message ?? String(err) })
}
