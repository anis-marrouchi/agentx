import type { AgentNotices, Notice } from "./notices"

// --- Runs nobody waits on, dropped before they started (#3288) ---
//
// A run dropped from the queue answers its caller with the reason: a chat
// gets the line, a hand-off or a plan step fails and is handled. Two kinds of
// run have no caller that reads the answer: the turn that tells an agent what
// was decided on its approval card, and the batched notices run. For those the
// message is kept as a notice, so it rides on the agent's next run.

/** What of a run's answer says it never started. */
export interface DroppedAnswer {
  error?: string
  errorKind?: string
  queueClosed?: boolean
  parked?: boolean
}

/** Did the queue drop this run before it started, with nothing else set to
 *  start it again? A run an operator cancelled is not one: that was meant. */
export function droppedUnheard(res: DroppedAnswer): boolean {
  if (res.queueClosed) return !res.parked
  return res.errorKind === "agent_busy" || res.errorKind === "no_room"
}

/** Keep the text of a dropped turn as work for the agent's next run. True: kept. */
export function keepDroppedTurn(
  notices: AgentNotices,
  turn: { agentId: string; from: string; text: string; key: string },
  res: DroppedAnswer,
): boolean {
  // On a busy home the registry has kept it already (keepRefused).
  if (!droppedUnheard(res) || res.error?.includes("kept as a notice")) return false
  notices.add(turn.agentId, turn.from, turn.text, { key: turn.key, act: true, max: 3000 })
  return true
}

/** Give the notices of a dropped notices run back to the agent. True: given back. */
export function keepDroppedNotices(notices: AgentNotices, agentId: string, taken: Notice[], res: DroppedAnswer): boolean {
  if (!droppedUnheard(res)) return false
  notices.giveBack(agentId, taken)
  return true
}
