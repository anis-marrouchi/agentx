import { redactDeep } from "@/agents/antigravity-cli"
import { redactSecrets } from "@/agents/memory-trust"
import { carriedOriginOf, carryOrigin } from "@/a2a/initiator"
import { callerAgentOf, serializeOrigin, type RunOrigin } from "@/agents/resume/origin"
import type { ParkedRun } from "@/storage/parked-runs"
import type { InterruptedRun } from "@/storage/traces"

// --- Which queued runs are kept for the next daemon (#2436) ---
//
// Parked: runs whose answer the next daemon can still deliver through a
// resumer (agents/resume):
//   - agent to agent, naming its calling agent: the answer becomes a turn
//     on that agent (callerAgentOf);
//   - mesh: the answer goes back through the forwarding node.
// Not parked, each with its own way back:
//   - chat (router): replayed from the inflight log;
//   - delegated hops (they carry a chain root): never held; the
//     delegation manager sends a local hand-off cut by a restart again
//     (mesh.delegation.resendAfterRestart);
//   - callback turns (context.delegation): the delegation manager keeps
//     one cut by a restart for one re-run (requeueRelayOnRestart);
//   - plan steps: the plan hands the step out again (plan-sweep cutByRestart);
//   - sprint lanes: the sprint's boot resume owns the item;
//   - workflow steps: the step pauses on queueClosed and the dispatcher's
//     start-up recovery runs it again (workflows/dispatcher.ts);
//   - schedules: the scheduler gives the slot back, so the boot catch-up
//     fires it once (crons/scheduler.ts);
//   - webhooks, heartbeats, wakes: the next fire covers them.

/** Parked runs with no queue time limit (maxWaitMinutes 0) expire after this. */
export const PARK_FALLBACK_MS = 24 * 60 * 60_000

/** The origin to park the run under, or null when it is not parked. */
export function parkableOrigin(origin: RunOrigin, opts: { delegated: boolean; keepOnClose: boolean }): RunOrigin | null {
  if (opts.delegated || opts.keepOnClose) return null
  const ctx = origin.kind === "router" ? undefined : origin.context
  if (ctx?.delegation || ctx?.initiator) return null
  if (origin.kind === "mesh") return origin
  if (origin.kind === "direct" && callerAgentOf(origin)) return origin
  return null
}

/** The row for a parked run: credentials redacted as in a read-only view,
 *  expiring after the queue's time limit (C1 of the #2436 review). */
export function parkedRow(input: {
  id: string
  agentId: string
  channel: string
  chatId?: string | null
  enqueuedAt: number
  now: number
  maxWaitMinutes: number
  message: string
  origin: RunOrigin
  /** When its wait ends (AdmissionRequest.dropAt): the next daemon gives it
   *  what is left, not a full wait again (#3288). */
  dropAt?: number | null
}): ParkedRun | null {
  const left = input.dropAt == null || input.origin.kind === "router" ? {} : { slotWaitMs: Math.max(1, input.dropAt - input.now) }
  const redacted = redactDeep({ ...input.origin, ...left })
  // The redacted copy is a new object: the chain's first asker goes along.
  if (redacted.kind !== "router" && redacted.context) carryOrigin(redacted.context, input.origin.kind === "router" ? null : carriedOriginOf(input.origin.context))
  const origin = serializeOrigin(redacted)
  if (!origin) return null
  const limit = input.maxWaitMinutes > 0 ? input.maxWaitMinutes * 60_000 : PARK_FALLBACK_MS
  return {
    id: input.id,
    agentId: input.agentId,
    channel: input.channel,
    chatId: input.chatId ?? null,
    enqueuedAt: input.enqueuedAt,
    parkedAt: input.now,
    expiresAt: input.now + limit,
    message: redactSecrets(input.message),
    origin,
  }
}

/** A parked run in the shape the resumers read. */
export function parkedAsRun(p: ParkedRun): InterruptedRun {
  return {
    taskId: p.id,
    agentId: p.agentId,
    channel: p.channel,
    chatId: p.chatId,
    workflowRunId: null,
    startedAt: p.enqueuedAt,
    originalMessage: p.message,
    resumeOrigin: p.origin,
    resumeAttempt: 0,
    toolCalls: [],
  }
}

/** The line a parked run starts with on the next daemon. */
export const PARKED_NOTE = "[AgentX restart] This message waited in the queue while AgentX restarted, and starts now on the new daemon."
