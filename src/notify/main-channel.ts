import type { PresenceRow } from "./reach"

// --- The owner's main channel right now (#3181, Anis voice 12-09) ---
//
// "It shall tell what is the main channel I am using. For example, like
// now, it's using the voice mode." One answer, in this order:
//
//   voice     a live voice talk is open: the talking agent carries other
//             agents' messages and says them at a pause (talk-announce.ts)
//   desktop   the owner used the computer's own surfaces lately (the Hub,
//             the desktop app, the orb: presence surface "computer")
//   phone     the owner used the phone app lately (surfaces phone, desk)
//   telegram  nothing above: the fallback
//
// Pure: the live talks and the presence rows come in, the answer goes out.

export type MainChannelName = "voice" | "desktop" | "phone" | "telegram"

export interface MainChannel {
  channel: MainChannelName
  /** The agent the owner is talking with, for "voice". */
  agentId?: string
  /** When the owner was last seen there, for "desktop" and "phone". */
  seenAt?: number
}

/** Presence older than this does not make a surface the main one. */
export const MAIN_FRESH_MS = 10 * 60_000

const SURFACES: Record<"desktop" | "phone", string[]> = {
  desktop: ["computer"],
  phone: ["phone", "desk"],
}

export function mainChannel(input: {
  /** The agents of the owner's open live talks, oldest first. */
  talks: string[]
  presence: PresenceRow[]
  now: number
  freshMs?: number
}): MainChannel {
  if (input.talks.length) return { channel: "voice", agentId: input.talks[0] }
  const fresh = input.now - (input.freshMs ?? MAIN_FRESH_MS)
  let best: MainChannel | null = null
  for (const channel of ["desktop", "phone"] as const) {
    const at = Math.max(-Infinity, ...input.presence.filter((p) => SURFACES[channel].includes(p.surface)).map((p) => p.at))
    if (at >= fresh && (!best || at > best.seenAt!)) best = { channel, seenAt: at }
  }
  return best ?? { channel: "telegram" }
}

/** One line for an agent: where the owner is now and what that means for its message. */
export function mainChannelLine(m: MainChannel, agentName: (id: string) => string = (id) => id): string {
  switch (m.channel) {
    case "voice": return `Main channel: a live voice talk with ${agentName(m.agentId ?? "")}.`
    case "desktop": return "Main channel: the desktop."
    case "phone": return "Main channel: the phone app."
    default: return "Main channel: Telegram."
  }
}
