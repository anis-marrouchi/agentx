import type Database from "better-sqlite3"

// --- What agents posted into app chats (#2492) ---
//
// A post an agent sends is not a turn, so task_traces has no row for it.
// This is what the reply close check reads for "<agent> replies on app
// chat app:…".

const KEEP_MS = 90 * 24 * 3_600_000

export function recordAgentPost(db: Database.Database, agentId: string, chatId: string, at: number): void {
  db.exec("CREATE TABLE IF NOT EXISTS app_posts (chat_id TEXT NOT NULL, agent_id TEXT NOT NULL, at INTEGER NOT NULL)")
  db.exec("CREATE INDEX IF NOT EXISTS idx_app_posts_chat ON app_posts (chat_id, at)")
  db.prepare("INSERT INTO app_posts (chat_id, agent_id, at) VALUES (?, ?, ?)").run(chatId, agentId, at)
  db.prepare("DELETE FROM app_posts WHERE at < ?").run(at - KEEP_MS)
}

/** When `agentId` posted in this chat after `after`, oldest first. Empty
 *  when nothing was ever posted here. */
export function agentPosts(db: Database.Database, chatId: string, agentId: string, after: number, limit: number): Array<{ at: number }> {
  try {
    return db.prepare("SELECT at FROM app_posts WHERE chat_id = ? AND lower(agent_id) = lower(?) AND at > ? ORDER BY at LIMIT ?")
      .all(chatId, agentId, after, limit) as Array<{ at: number }>
  } catch {
    return []
  }
}
