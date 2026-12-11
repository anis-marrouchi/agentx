import { randomUUID } from "crypto"
import type Database from "better-sqlite3"
import type { ChannelAdapter, OutgoingMessage } from "@/channels/types"
import { recordAgentPost } from "@/requests/checkers/app-posts"
import { deliverToChat, type DelegationWiring } from "./delegation-wiring"

// --- The "app" channel: an agent writes into one of its phone chats (#2492) ---
//
// Send-only. The post goes through deliverToChat as the sending agent,
// never as the owner: the dashboard files it in the conversation, unread.
// The dashboard drops a post for a conversation that is not the sender's,
// so that is refused here, where the sender can still hear it.

export const APP_CHAT_ID = /^app:c[a-z0-9]{8,32}$/

export interface AppChannelDeps {
  wiring: Pick<DelegationWiring, "config" | "registry" | "router" | "replies">
  db: () => Database.Database | null
  now?: () => number
}

export function appChannel(deps: AppChannelDeps): ChannelAdapter {
  return {
    name: "app",
    async start() {},
    async stop() {},
    onMessage() {},
    async send(msg: OutgoingMessage) {
      const agentId = msg.agentId
      if (!agentId || !deps.wiring.config.agents[agentId]) {
        throw new Error('A message to an app chat is posted by an agent of this machine: set agentId to yours.')
      }
      if (!APP_CHAT_ID.test(msg.chatId)) throw new Error('An app chat id looks like "app:c…" (the chatId of that conversation\'s turns).')
      if (msg.media || msg.poll || msg.buttons) throw new Error("An app chat takes text only here: no file, poll or buttons.")
      const db = deps.db()
      if (db && !hasTurn(db, agentId, msg.chatId)) {
        throw new Error(`${agentId} has no conversation ${msg.chatId} on this machine: an agent posts only into its own app chats.`)
      }
      const taskId = `send:${randomUUID()}`
      await deliverToChat(deps.wiring, {
        channel: "app",
        chatId: msg.chatId,
        text: msg.text,
        agentId,
        // The router records the send in the agent's session.
        record: false,
        taskId,
        outcome: "done",
        summary: `${agentId} sent a message to an app chat`,
      })
      if (db) recordAgentPost(db, agentId, msg.chatId, (deps.now ?? Date.now)())
      return taskId
    },
  }
}

function hasTurn(db: Database.Database, agentId: string, chatId: string): boolean {
  try {
    return !!db.prepare("SELECT 1 FROM task_traces WHERE channel = 'app' AND chat_id = ? AND lower(agent_id) = lower(?) LIMIT 1").get(chatId, agentId)
  } catch {
    return true // no task_traces here: nothing to check against
  }
}
