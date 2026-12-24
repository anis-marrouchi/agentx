import type Database from "better-sqlite3"

// --- The owner's own recorded words (#3727) ---
//
// Each surface where a person types or speaks stores their words alone in
// task_traces.owner_words, without the prompt around them. A quote counts
// only when it is in one of those rows, from a run the owner started.

export interface OwnerMessage { taskId: string; channel: string; words: string; at: number }

/** An answer is looked for in the last messages of a chat, not in its whole history. */
const MESSAGES = 50
const QUOTE_MAX = 500
/** Kept on each side of the quote, so a "not" before it stays visible. */
const AROUND = 100

/** A handed-over voice job runs in its own chat: what the owner said is in
 *  the talk's chat (voice-live-wiring.ts claudeVoiceChat). A job beside
 *  another one has a lane number at the end (`#2`, #3767). */
const chatsOf = (chatId: string) => (chatId.startsWith("voice-work:") ? [chatId, chatId.replace("voice-work:", "voice:").replace(/#\d+$/, "")] : [chatId])

/** The owner's last messages to this agent in the chat of its run, newest first. */
export function ownerMessages(db: Database.Database, taskId: string, ownerIds: readonly string[]): OwnerMessage[] {
  const run = db.prepare("SELECT agent_id, channel, chat_id FROM task_traces WHERE task_id = ?").get(taskId) as any
  if (!run?.chat_id || !ownerIds.length) return []
  const chats = chatsOf(run.chat_id)
  const marks = (list: readonly string[]) => list.map(() => "?").join(", ")
  const rows = db.prepare(`
    SELECT task_id, channel, owner_words, started_at FROM task_traces
    WHERE chat_id IN (${marks(chats)}) AND channel = ? AND agent_id = ? AND person IN (${marks(ownerIds)}) AND owner_words <> ''
    ORDER BY started_at DESC LIMIT ${MESSAGES}
  `).all(...chats, run.channel, run.agent_id, ...ownerIds) as any[]
  return rows.map((r) => ({ taskId: r.task_id, channel: r.channel, words: r.owner_words, at: r.started_at }))
}

/** The quote with the words around it, or null. Case and punctuation do not
 *  count; whole words do: "yes" is not in "yesterday". */
export function findQuote(message: string, quote: string): string | null {
  const words = quote.length > QUOTE_MAX ? null : quote.match(/[\p{L}\p{N}\p{M}]+/gu)
  if (!words) return null
  const at = new RegExp(`(?<![\\p{L}\\p{N}\\p{M}])${words.join("[^\\p{L}\\p{N}\\p{M}]+")}(?![\\p{L}\\p{N}\\p{M}])`, "iu").exec(message)
  if (!at) return null
  const from = Math.max(0, at.index - AROUND)
  const to = Math.min(message.length, at.index + at[0].length + AROUND)
  return `${from ? "…" : ""}${message.slice(from, to).replace(/\s+/g, " ").trim()}${to < message.length ? "…" : ""}`
}
