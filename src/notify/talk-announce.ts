// --- Another agent's message, said in the owner's live voice talk (#3181) ---
//
// The owner, voice 12-09: "the agent talking shall accept these messages and
// tell them, announce them whenever there's room."
//
// While the owner talks live with an agent, a message another agent sends
// to one of his own addresses (Telegram, by default) is not sent there. It
// goes into the talk's queue (LiveSession.relay), which the voice says
// only when the floor is free: never over the owner, never over its own
// answer. Said: the told row is marked seen, via "voice". Not said before
// the talk ends: the message goes on to the address it was sent to, as it
// was, and stays unseen until he opens it.
//
// A message with a file, buttons or a poll is not taken: it needs a screen.
// The talking agent's own messages are not taken either: "send me that
// link on Telegram" must reach Telegram, not its own talk.
// A message too long to say, or with a link, is said AND sent to its
// address as usual: a clipped body or a URL read aloud is lost otherwise.
// Said, its told row is marked seen.

export interface AnnounceTalk {
  agentId: string
  relay: (message: string, done: (said: boolean) => void) => boolean
}

export interface Announcement {
  /** The agent that sent it. */
  from: string
  title: string
  text: string
  /** The channel it was addressed to ("telegram"): named when it is sent too. */
  where?: string
}

/** A talk took the message: its agent, and whether the full text is sent too. */
export interface Taken {
  agentId: string
  alsoSend: boolean
}

/** The message id the router answers for a message a talk took: "talk:<agent>". */
export const TALK_MESSAGE_PREFIX = "talk:"

/** The router's hook: what a talk took, else null (send as usual). With
 *  alsoSend the router sends it as usual too. */
export type TalkAnnouncer = (a: Announcement & { rowId?: number }, sendOn: () => Promise<void>) => Taken | null

export interface AnnounceDeps {
  talks: () => AnnounceTalk[]
  agentName: (id: string) => string
  /** The voice said it: the owner heard it. */
  heard: () => void
  /** The talk ended first: send it as it was addressed. */
  sendOn: () => Promise<void>
  log: (msg: string) => void
}

/** Longest message text handed to the voice; a longer one is sent too. */
export const ANNOUNCE_MAX_CHARS = 600

const LINK = /\bhttps?:\/\/|\bwww\./i

function bodyOf(a: Announcement): string {
  return [a.title, a.text].map((s) => s.trim()).filter(Boolean).join("\n")
}

/** True when saying the message is not enough: it is clipped, or has a link. */
export function needsText(a: Announcement): boolean {
  const body = bodyOf(a)
  return body.length > ANNOUNCE_MAX_CHARS || LINK.test(body)
}

/** An open talk with another agent than the sender. */
function otherTalk(deps: Pick<AnnounceDeps, "talks" | "log">, from: string): AnnounceTalk | undefined {
  try { return deps.talks().find((t) => t.agentId !== from) } catch (e: any) {
    deps.log(`[announce] the open talks could not be read: ${e?.message ?? e}`)
    return undefined
  }
}

/** What the talking agent is given to say at the next pause. */
export function announcePrompt(a: Announcement, senderName: string): string {
  const body = bodyOf(a)
  const clipped = body.length > ANNOUNCE_MAX_CHARS ? body.slice(0, ANNOUNCE_MAX_CHARS - 1) + "…" : body
  if (needsText(a)) {
    return `[Message during this talk] ${senderName} sent the owner a message while they are talking with you. ` +
      `The full text is on ${a.where || "their phone"}:\n` + clipped + "\n" +
      `When there is room, tell them in a sentence or two who sent it and what it is about, and that the full text` +
      `${LINK.test(body) ? " and the link are" : " is"} on ${a.where || "their phone"}. Do not read links aloud. ` +
      `Then go back to what you were talking about.`
  }
  return `[Message during this talk] ${senderName} sent the owner a message while they are talking with you, ` +
    "so it was not sent to their phone:\n" + clipped + "\n" +
    `When there is room, tell them in a sentence or two who sent it and what it says, then go back to what you were talking about.`
}

/**
 * Hands the message to the owner's open live talk with another agent than
 * the sender. Taken: the caller sends nothing now, unless alsoSend (too long
 * to say, or a link): then it sends as usual and the talk only says it.
 * Null when no such talk is open or it refused (closing): send as usual.
 */
export function announceInTalk(a: Announcement, deps: AnnounceDeps): Taken | null {
  const talk = otherTalk(deps, a.from)
  if (!talk) return null
  const alsoSend = needsText(a)
  const sender = deps.agentName(a.from)
  let settled = false
  const done = (said: boolean): void => {
    if (settled) return
    settled = true
    if (said) {
      deps.log(`[announce] ${a.from}'s message said in the live talk with ${talk.agentId}: ${a.title.slice(0, 80)}`)
      try { deps.heard() } catch (e: any) { deps.log(`[announce] seen mark not written: ${e?.message ?? e}`) }
      return
    }
    if (alsoSend) return
    deps.log(`[announce] the talk with ${talk.agentId} ended before ${a.from}'s message was said; sent on: ${a.title.slice(0, 80)}`)
    deps.sendOn().catch((e: any) => deps.log(`[announce] ${a.from}'s message could not be sent on: ${e?.message ?? e}`))
  }
  let taken = false
  try { taken = talk.relay(announcePrompt(a, sender), done) } catch (e: any) {
    deps.log(`[announce] the live talk did not take ${a.from}'s message: ${e?.message ?? e}`)
  }
  if (!taken) return null
  deps.log(`[announce] ${a.from}'s message waits for a pause in the live talk with ${talk.agentId}${alsoSend ? "; the full text is sent too" : ""}`)
  return { agentId: talk.agentId, alsoSend }
}
