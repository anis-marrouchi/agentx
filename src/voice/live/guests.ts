// --- Guests in a Claude voice talk: one room, one voice at a time (#3075) ---
//
// A second agent (Nadia in Anis's talk with Hakim, #3053) joins the open
// talk as a guest instead of listening through the Mac's microphone with a
// script of its own. The talk already has the owner's microphone, one way
// to write speech down and one audio stream to the orb, so the guest hears
// the owner (not only the host on the speakers), and nothing it says can
// play over the host: every answer is a turn of the same talk, one after
// the other, and the owner cuts in on whoever speaks.
//
// A turn goes to the participant its words name, at the start ("Nadia,
// what…") or at the end ("…, Nadia?"); unnamed words go to the host, as
// before. An agent whose answer names the other one hands it the word.
// That turn waits until the voice is free, and is dropped when the owner
// spoke in between. Each agent is told what the others said since its own
// last turn (TalkRoom), so it keeps up with the talk.

import { findAddressed, type Addressable } from "../address"

/** Says one sentence: 24 kHz PCM16 chunks as they come (ClaudeVoiceDeps.speak). */
export type PcmSpeak = (text: string, signal: AbortSignal, onPcm: (pcm: Buffer) => void) => Promise<void>

/** An agent that joined the talk: its names, and its own voice. */
export interface VoiceGuest extends Addressable {
  speak: PcmSpeak
}

/** Agent-to-agent turns in a row, with no word from the owner, before the
 *  talk waits for the owner: two agents never talk on for good. */
export const MAX_PASSES = 4
/** Lines of the room told to a turn at most, the latest ones. */
const ROOM_NOTE_LINES = 12
/** Longest one line of the room told to a turn. */
const ROOM_LINE_MAX = 400

const norm = (s: string) =>
  s.toLowerCase().replace(/^@/, "").replace(/[^\p{L}\p{N}\s-]/gu, " ").replace(/\s+/g, " ").trim()

/** The one participant the last one or two words name exactly ("…, Nadia?"). */
function lastNamed<A extends Addressable>(text: string, people: A[]): A | null {
  const words = norm(text).split(" ").filter(Boolean)
  for (const tail of [words.length > 1 ? words.slice(-2).join(" ") : "", words.at(-1) ?? ""]) {
    if (!tail) continue
    const hit = people.filter((p) => [p.id, p.name ?? "", ...(p.mentions ?? [])].map(norm).includes(tail))
    if (hit.length === 1) return hit[0]
    if (hit.length > 1) return null
  }
  return null
}

/** The participant the words are for: the one a sentence names at its
 *  start (address.ts rules, misheard names too) or at its end. "Stop.
 *  Nadia, are you ready?" is for Nadia. The first sentence that names
 *  someone wins; `fromEnd`: the last one, for an answer that ends by
 *  handing the word on ("…, which line would you use, Nadia?"). */
export function namedIn<A extends Addressable>(text: string, people: A[], fromEnd = false): A | null {
  // A colon starts a phrase too: "Mirage launch, first channel: Nadia, …".
  const sentences = text.match(/[^.!?…:;]+[.!?…:;]*/g) ?? []
  if (fromEnd) sentences.reverse()
  for (const s of sentences) {
    const found = findAddressed(s, people) ?? lastNamed(s, people)
    if (found) return found
  }
  return null
}

/** "Invite Nadia" or "remove Nadia" said in the talk (#2979). */
export type GuestCommand = { kind: "invite" | "remove"; agent: Addressable }

// The name sits in the first group. Words around it are dropped first.
const INVITE = [
  /^(?:can you |could you |please |let'?s )*(?:invite|add|bring|get|call|pull)\s+(.+?)(?:\s+(?:in|into|on|onto|to)\s+(?:the |this |our )?(?:talk|call|meet|meeting|conversation))?(?:\s+in)?$/,
  /^(.+?),?\s+(?:join us|come in|join the (?:talk|call|meet|meeting))$/,
]
const REMOVE = [
  /^(?:please )?(?:remove|drop|dismiss)\s+(.+?)(?:\s+from\s+(?:the |this |our )?(?:talk|call|meet|meeting))?$/,
  /^(?:please )?let\s+(.+?)\s+go$/,
  /^(.+?),?\s+(?:can go|you can go|you can leave|can leave|leave the (?:talk|call|meet|meeting))$/,
]

const commandText = (s: string): string =>
  s.toLowerCase().replace(/[.!?…]+\s*$/u, "").replace(/^\s*(?:ok(?:ay)?|so|and|alright|now)[,\s]+/u, "").replace(/\s+/g, " ").trim()

/** "invite Nadia" / "remove Nadia" said as a whole turn, with the agent it
 *  names, or null (#2979). A name that matches no agent, or several, is no
 *  command: the turn goes on as words. */
export function guestCommand(text: string, agents: Addressable[]): GuestCommand | null {
  const said = commandText(text)
  for (const [kind, forms] of [["invite", INVITE], ["remove", REMOVE]] as const) {
    for (const re of forms) {
      const m = re.exec(said)
      if (!m) continue
      const name = m[1].replace(/^(?:the agent |agent )/, "").trim()
      // The name alone, set off as address.ts expects a misheard name. It
      // must be the whole of what was captured: "get Nadia here please" is
      // a sentence about Nadia, not a command.
      const agent = findAddressed(`${name},`, agents)
      if (agent && wholeName(name, agent)) return { kind, agent }
    }
  }
  return null
}

/** True when `name` is one of the agent's names, or one word (a misheard
 *  name findAddressed matched one letter off). */
function wholeName(name: string, agent: Addressable): boolean {
  const n = norm(name)
  return !n.includes(" ") || [agent.id, agent.name ?? "", ...(agent.mentions ?? [])].map(norm).includes(n)
}

interface RoomLine { who: string; text: string; to?: string }

/** What was said in the talk, so each agent hears what it missed. */
export class TalkRoom {
  private lines: RoomLine[] = []
  private seen = new Map<string, number>()

  /** `who` said `text`; `to`: the agent the owner's words went to. */
  add(who: string, text: string, to?: string): void {
    const t = text.replace(/\s+/g, " ").trim()
    if (!t) return
    const last = this.lines.at(-1)
    // An answer said line by line is one entry.
    if (last && last.who === who && !to && !last.to && who !== OWNER) last.text += ` ${t}`
    else this.lines.push({ who, text: t, ...(to ? { to } : {}) })
  }

  /** The lines `agent` has not heard (said by others, and owner's words
   *  that went to others); marks them heard. Every one of the owner's
   *  lines is kept (#3311); the others' lines fill the rest of the note,
   *  the latest ones. */
  catchUp(agent: string): RoomLine[] {
    const from = this.seen.get(agent) ?? 0
    this.seen.set(agent, this.lines.length)
    const missed = this.lines.slice(from).filter((l) => l.who !== agent && l.to !== agent)
    const owner = missed.filter((l) => l.who === OWNER).length
    let drop = Math.max(0, missed.length - owner - Math.max(0, ROOM_NOTE_LINES - owner))
    return missed.filter((l) => l.who === OWNER || drop-- <= 0)
  }
}

/** The room's speaker for the owner's words. */
export const OWNER = "owner"

/** The lines an agent missed, as a note ahead of its turn. The owner's
 *  words go in whole (#3311); the others' lines are cut to ROOM_LINE_MAX. */
export function roomNote(lines: RoomLine[], nameOf: (who: string) => string): string {
  if (!lines.length) return ""
  const said = lines.map((l) => {
    const text = l.who !== OWNER && l.text.length > ROOM_LINE_MAX ? l.text.slice(0, ROOM_LINE_MAX - 1) + "…" : l.text
    return `${l.who === OWNER ? "The owner" : nameOf(l.who)}: "${text}"`
  })
  return `[Said in this talk since your last turn: ${said.join(" ")}]`
}

/** Who else is in the talk, for an agent's turn. */
export function talkNote(self: string, others: string[]): string {
  return `[A live voice talk with the owner and ${others.join(" and ")}. One voice speaks at a time. `
    + `To hand the word to one of them, name them at the start or the end of your answer. You are ${self}.]`
}
