import { stopChannel, stopChat, type PresenceRow } from "./reach"

// --- The owner's main channel right now (#3181, the owner voice 12-09) ---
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

// --- Where a message "to the owner" goes (#3181 PR 2) ---
//
// An agent that writes to the owner names no channel (agentx_send with
// channel "owner"): the daemon picks the owner address that reaches the
// main channel. Voice and desktop go to Telegram: the talk announcer says
// a text at a pause (files still land in Telegram), and Telegram's desktop
// app shows it on the computer. The phone app takes the push. A file
// never goes to the push, which cannot carry it. Nothing preferred is up:
// the first owner address that is.

const PREFER: Record<MainChannelName, string[]> = {
  voice: ["telegram"],
  desktop: ["telegram"],
  phone: ["push", "telegram"],
  telegram: ["telegram"],
}
const TEXT_ONLY = new Set(["push", "ntfy"])

/** The owner addresses a message "to the owner" may take, in order: the
 *  ladder (or the told channels and addresses), then the owner's own chats
 *  with agents (told.record). On the live Mac only told.record is set, so
 *  without it the owner had push and ntfy only. A "<channel>:default" stop
 *  is a real address only where the channel has no chats (push, ntfy);
 *  elsewhere ("telegram:default") it takes that channel's first real chat
 *  from the list, or is dropped: Telegram has no chat "default". */
export function ownerStops(ladder: string[], record: string[]): string[] {
  const all = [...ladder, ...record]
  const out: string[] = []
  for (const s of all) {
    const ch = stopChannel(s)
    const stop = stopChat(s) !== "default" || TEXT_ONLY.has(ch)
      ? s
      : all.find((r) => stopChannel(r) === ch && stopChat(r) !== "default")
    if (stop && !out.includes(stop)) out.push(stop)
  }
  return out
}

export function ownerAddress(input: {
  main: MainChannel
  /** The owner addresses, "channel:chatId", in ladder order. */
  stops: string[]
  up: (channel: string) => boolean
  media?: boolean
}): { channel: string; chatId: string } | null {
  const usable = input.stops.filter((s) => input.up(stopChannel(s)) && !(input.media && TEXT_ONLY.has(stopChannel(s))))
  for (const ch of PREFER[input.main.channel]) {
    const stop = usable.find((s) => stopChannel(s) === ch)
    if (stop) return { channel: ch, chatId: stopChat(stop) }
  }
  return usable[0] ? { channel: stopChannel(usable[0]), chatId: stopChat(usable[0]) } : null
}
