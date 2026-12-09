// --- Another agent's message, said in the owner's live voice talk (#3181) ---
//
// Anis, voice 12-09: "the agent talking shall accept these messages and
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

export interface AnnounceTalk {
  agentId: string
  relay: (message: string, done: (said: boolean) => void) => boolean
}

export interface Announcement {
  /** The agent that sent it. */
  from: string
  title: string
  text: string
}

/** The message id the router answers for a message a talk took: "talk:<agent>". */
export const TALK_MESSAGE_PREFIX = "talk:"

/** The router's hook: the talking agent's id when a talk took the message, else null. */
export type TalkAnnouncer = (a: Announcement & { rowId?: number }, sendOn: () => Promise<void>) => string | null

export interface AnnounceDeps {
  talks: () => AnnounceTalk[]
  agentName: (id: string) => string
  /** The voice said it: the owner heard it. */
  heard: () => void
  /** The talk ended first: send it as it was addressed. */
  sendOn: () => Promise<void>
  log: (msg: string) => void
}

/** Longest message text handed to the voice; the rest waits in the chat. */
export const ANNOUNCE_MAX_CHARS = 600

function firstTalk(deps: Pick<AnnounceDeps, "talks" | "log">): AnnounceTalk | undefined {
  try { return deps.talks()[0] } catch (e: any) {
    deps.log(`[announce] the open talks could not be read: ${e?.message ?? e}`)
    return undefined
  }
}

/** What the talking agent is given to say at the next pause. */
export function announcePrompt(a: Announcement, senderName: string): string {
  const body = [a.title, a.text].map((s) => s.trim()).filter(Boolean).join("\n")
  const clipped = body.length > ANNOUNCE_MAX_CHARS ? body.slice(0, ANNOUNCE_MAX_CHARS - 1) + "…" : body
  return `[Message during this talk] ${senderName} sent the owner a message while they are talking with you, ` +
    "so it was not sent to their phone:\n" + clipped + "\n" +
    `When there is room, tell them in a sentence or two who sent it and what it says, then go back to what you were talking about.`
}

/**
 * Hands the message to the owner's open live talk. The talking agent's id
 * when a talk took it: the caller sends nothing now. Null when no talk is
 * open or the one open refused it (closing): the caller sends as usual.
 */
export function announceInTalk(a: Announcement, deps: AnnounceDeps): string | null {
  const talk = firstTalk(deps)
  if (!talk) return null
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
    deps.log(`[announce] the talk with ${talk.agentId} ended before ${a.from}'s message was said; sent on: ${a.title.slice(0, 80)}`)
    deps.sendOn().catch((e: any) => deps.log(`[announce] ${a.from}'s message could not be sent on: ${e?.message ?? e}`))
  }
  let taken = false
  try { taken = talk.relay(announcePrompt(a, sender), done) } catch (e: any) {
    deps.log(`[announce] the live talk did not take ${a.from}'s message: ${e?.message ?? e}`)
  }
  if (!taken) return null
  deps.log(`[announce] ${a.from}'s message waits for a pause in the live talk with ${talk.agentId}`)
  return talk.agentId
}
