// --- Guests in a live talk: three of us on the same talk (#2979 PR 1) ---
//
// Anis 12-03: "get her on the call without having us to hang up and call
// her ... three of us on the same meet." During a Claude voice talk the
// person says "invite Nadia" (or "bring Nadia in", "add Nadia") and Nadia
// joins: she hears the talk as its shared transcript and answers, in her
// own voice, every turn that starts with her name. "Remove Nadia" (or
// "Nadia can go", "drop Nadia") lets her go. Every other turn stays with
// the agent the talk is with (the host).
//
// Names are matched as for voice addressing (address.ts): the agent's id,
// its name and its mentions, one letter off for a name set off by a pause.
// The rules a guest follows in a talk are the Meet bridge's, adapted
// (skills/live-talk-guest/SKILL.md, from noqta/noqta#764).

import { findAddressed, type Addressable } from "../address"

/** Lines of the talk a guest is given with a turn addressed to it. */
export const GUEST_CONTEXT_LINES = 10
/** Lines kept in a talk's transcript. */
const TRANSCRIPT_MAX = 200
/** Longest line kept, so one long answer does not fill a guest's brief. */
const LINE_MAX = 600

export interface TalkLine {
  /** "owner" for the person, else the agent id that said it. */
  who: string
  text: string
}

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

const clean = (s: string): string =>
  s.toLowerCase().replace(/[.!?…]+\s*$/u, "").replace(/^\s*(?:ok(?:ay)?|so|and|alright|now)[,\s]+/u, "").replace(/\s+/g, " ").trim()

/** "invite Nadia" / "remove Nadia" said as a whole turn, with the agent it
 *  names, or null. A name that matches no agent, or several, is no command:
 *  the turn goes to the host as words. */
export function guestCommand(text: string, agents: Addressable[]): GuestCommand | null {
  const said = clean(text)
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

const words = (s: string): string => s.toLowerCase().replace(/^@/, "").replace(/[^\p{L}\p{N}\s-]/gu, " ").replace(/\s+/g, " ").trim()

/** True when `name` is one of the agent's names, or one word (a misheard
 *  name findAddressed matched one letter off). */
function wholeName(name: string, agent: Addressable): boolean {
  const n = words(name)
  return !n.includes(" ") || [agent.id, agent.name ?? "", ...(agent.mentions ?? [])].map(words).includes(n)
}

/** The guest a turn is addressed to (it starts with the guest's name), or null. */
export function addressedGuest(text: string, guests: Addressable[]): Addressable | null {
  return guests.length ? findAddressed(text, guests) : null
}

/** What was said in one talk, by whom, for its guests and its host. */
export class TalkTranscript {
  private lines: TalkLine[] = []

  add(who: string, text: string): void {
    const t = text.replace(/\s+/g, " ").trim()
    if (!t) return
    const last = this.lines[this.lines.length - 1]
    // A line said sentence by sentence is one line.
    if (last && last.who === who) last.text = `${last.text} ${t}`.slice(0, LINE_MAX)
    else this.lines.push({ who, text: t.slice(0, LINE_MAX) })
    if (this.lines.length > TRANSCRIPT_MAX) {
      const over = this.lines.length - TRANSCRIPT_MAX
      this.lines.splice(0, over)
      this.dropped += over
    }
  }

  /** Lines dropped from the front, so a position stays valid. */
  private dropped = 0

  /** Where the next line goes, as a position since(…) takes. */
  get end(): number { return this.dropped + this.lines.length }

  last(n: number): TalkLine[] { return this.lines.slice(-n) }

  /** Lines from position `from` on, said by anyone but `who`. */
  since(from: number, who: string): TalkLine[] {
    return this.lines.slice(Math.max(0, from - this.dropped)).filter((l) => l.who !== who)
  }
}

const nameOf = (who: string, names: (id: string) => string): string => (who === "owner" ? "Owner" : names(who))

/** The transcript as lines a model reads: "Owner: …", "Nadia: …". */
export function transcriptText(lines: TalkLine[], names: (id: string) => string): string {
  return lines.map((l) => `${nameOf(l.who, names)}: ${l.text}`).join("\n")
}

/** What a guest is asked for a turn addressed to it: the talk so far, who
 *  is in it, and the person's words. */
export function guestBrief(o: {
  guest: string; host: string; members: string[]; lines: TalkLine[]; words: string; names: (id: string) => string
}): string {
  const others = o.members.filter((m) => m !== o.guest).map(o.names)
  return [
    `[You are a guest in the owner's live voice talk with ${others.join(" and ") || o.names(o.host)}. You were invited in to help.`,
    "Answer only what is asked of you, short, as spoken words: one or two sentences, no lists, no links, no ids.",
    "If it needs real work, say you will do it after the talk and say what.",
    `The talk so far:\n${transcriptText(o.lines, o.names) || "(nothing yet)"}`,
    "The owner now says to you:]",
    o.words,
  ].join("\n")
}

/** What the host is told of the talk since its last turn (the owner's
 *  words to a guest, the guest's answers), so the talk is one talk for it
 *  too. "" when nothing was said there. */
export function hostNote(lines: TalkLine[], names: (id: string) => string): string {
  if (!lines.some((l) => l.who !== "owner")) return ""
  return `[In this talk, since your last answer:\n${transcriptText(lines, names)}]`
}
