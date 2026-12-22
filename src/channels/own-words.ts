import type { IncomingMessage } from "./types"

/** What the sender wrote themselves, for the record of the owner's words
 *  (#3727). Empty for an issue event, whose text is written by the adapter,
 *  and for a message somebody else wrote that was only forwarded. */
export function ownWordsOf(msg: IncomingMessage): string {
  if (msg.channel === "gitlab" || msg.channel === "github" || isForwarded(msg.raw)) return ""
  return msg.text
}

function isForwarded(raw: any): boolean {
  if (raw?.message?.forward_origin || raw?.message?.forward_date) return true
  // WhatsApp keeps it in the context of whichever kind of message this is.
  return Object.values(raw?.message ?? {}).some((part: any) => part?.contextInfo?.isForwarded === true)
}
