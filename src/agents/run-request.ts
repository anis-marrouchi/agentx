/**
 * The owner's request a run works on (#2150 B1–B3, design v3.2).
 *
 * Worked out once, when the run arrives (registry.execute), and carried on
 * the task as `workKey`: a hand-off the run makes is recorded under it, so
 * its answer lands on that request's thread. Never guessed from the home,
 * and never set on a run that came from a peer: its message names the
 * sender's request, which does not exist on this node.
 */

import { fromPeer } from "@/channels/run-on"
import { isPickup } from "@/requests/tracker"

const WHOLE_REQUEST_ID = /^req-[0-9A-HJKMNP-TV-Z]{26}$/

/** The request id of a run: its work key (the request its message names,
 *  `workKeyOf`), or the request a plan turn picks up. Null for a run from
 *  a peer (`fromPeer`: a mesh forward or a placed run) and for a run on no
 *  request. */
export function requestIdOfRun(
  context: Record<string, unknown> | undefined | null,
  workKey: string | null,
): string | null {
  if (fromPeer(context ?? undefined)) return null
  if (workKey) return workKey
  const chatId = context?.chatId
  if (isPickup(context) && typeof chatId === "string" && WHOLE_REQUEST_ID.test(chatId)) return chatId
  return null
}
