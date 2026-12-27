import type Database from "better-sqlite3"
import { UNKNOWN_AGENT } from "@/channels/outbound-marker"
import { agentRanBetween } from "@/storage/traces"
import type { EventEnvelope } from "./envelope"

// --- May this comment be the agent's own? (#3881) ---
//
// An agent must never be woken by its own comment. A comment with the
// hidden `<!-- agentx:<id> -->` mark names its author, and the own-event
// guard does the rest. But an agent can also comment with a command-line
// tool and leave the mark out, from an account a person uses too. Such a
// comment goes out with the agent "unknown": written from an account
// AgentX posts with, by nobody knows who. An agent can only have written
// it during a run of its own, so an agent that was running when the
// comment was written is not woken by it. The price is that a person's
// comment from that same shared account is skipped by agents that were
// running just then; a comment from any other account never is.

/** Clock difference with the forge, and the webhook's way here. */
const MARGIN_MS = 30_000

export type MaybeOwn = (agentId: string, e: EventEnvelope, data?: unknown) => boolean

/** True when `agentId` may have written the comment `e` is about. When the
 *  runs cannot be read, it may. */
export function maybeOwnComment(db: Database.Database | null, agentId: string, e: EventEnvelope, data?: unknown): boolean {
  if (e.agentId !== UNKNOWN_AGENT) return false
  const arrived = Date.parse(e.at)
  // `data` stays on the machine the webhook reached; a peer has only `at`.
  const written = Date.parse(String((data as { writtenAt?: unknown } | undefined)?.writtenAt ?? ""))
  const from = Math.min(arrived, Number.isNaN(written) ? arrived : written) - MARGIN_MS
  if (!db || Number.isNaN(from)) return true
  try {
    return agentRanBetween(db, agentId, from, arrived)
  } catch {
    return true
  }
}
