import type { LocalSessions } from "./local-sessions"
import type { AttachRegistry } from "./registry"
import type { InboxItem } from "./types"

// --- Talk to a coding session from the Hub (#2109 S3) ---
//
// The Hub's box under an open "On this Mac" session queues a message in that
// session's attach inbox. It is only announced: the session's Stop hook says
// "N messages from the AgentX Hub waiting — run /inbox" and the person at the
// terminal takes it with /inbox. AgentX never takes the turn of a session it
// did not start, whatever the session's delivery mode (research note §5, C1;
// service.ts). If nobody takes it in `hubWaitMs`, it expires and the Hub says
// so. Nothing is sent anywhere else.
//
// Claude Code only: Codex and Gemini CLI sessions have status hooks and no
// inbox (S2), so they stay view only.

/** What became of one Hub message, in the Hub's words. */
export type HubMessageState =
  /** Queued; the terminal shows the note at the end of its next turn. */
  | "waiting"
  /** The person ran /inbox and the session is answering it. */
  | "taken"
  | "answered"
  /** Nobody took it in time, or the session ended. */
  | "expired"

export interface HubMessage {
  id: string
  text: string
  at: number
  state: HubMessageState
  settledAt?: number
}

export type HubSendResult =
  | { ok: true; message: HubMessage }
  | { ok: false; status: number; error: string }

/** The words a session sees for a Hub message, from the Stop hook or /inbox. */
export function hubMessageText(item: Pick<InboxItem, "sender" | "text">, more = 0): string {
  return [
    `[agentx] Message from ${item.sender} in the AgentX Hub:`,
    "",
    item.text,
    "",
    "Answer it here as you would answer the person at this terminal. Your reply shows in the Hub.",
    more > 0 ? `(${more} more waiting after this one.)` : "",
  ].filter(Boolean).join("\n")
}

/** Queue a message typed in the Hub for one open Claude Code session. */
export function sendFromHub(
  reg: AttachRegistry,
  sessions: LocalSessions,
  sessionId: string,
  text: string,
  sender: string,
  now: number = Date.now(),
): HubSendResult {
  const body = text.trim()
  if (!body) return { ok: false, status: 400, error: "Write a message first." }
  // Only sessions a person opened are in the list: AgentX's own runs are
  // left out where the list is filled (local-sessions.ts).
  const open = sessions.thread(sessionId, now)
  if (!open) return { ok: false, status: 404, error: "This session is not open any more." }
  if (open.tool !== "claude") {
    return { ok: false, status: 409, error: "Only Claude Code sessions can take a message. This one is view only." }
  }
  // A session that has not fired SessionStart since the daemon started is
  // known to the list but not to the registry yet. Registered as last seen
  // at its own last hook event: a Hub send is not activity in the session.
  if (!reg.get(sessionId)) reg.register(sessionId, { cwd: open.cwd || undefined, model: open.model, now: open.lastEventAt })
  const item = reg.offerFromHub(sessionId, body, sender, now)
  if (!item) return { ok: false, status: 409, error: "This session only watches events and takes no messages." }
  return { ok: true, message: hubMessage(item) }
}

/** The Hub's messages to a session, oldest first, with what became of each. */
export function hubMessages(reg: AttachRegistry, sessionId: string): HubMessage[] {
  return reg.hubItems(sessionId).map(hubMessage)
}

function hubMessage(i: InboxItem): HubMessage {
  const state: HubMessageState =
    i.state === "pending" ? "waiting" : i.state === "claimed" ? "taken" : i.state
  return { id: i.id, text: i.text, at: i.createdAt, state, ...(i.settledAt ? { settledAt: i.settledAt } : {}) }
}
