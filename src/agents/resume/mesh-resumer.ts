import type { Resumer } from "./coordinator"
import { queuedMarker } from "@/agents/queued"
import type { MeshOrigin } from "./origin"

// --- Resume a run another node forwarded here (#311) ---
//
// A GitLab webhook lands on the server, which forwards the task to the
// agent's home node and posts the answer it gets back. After a restart
// here nobody is waiting on that forward any more, so the answer (and any
// "cut off" notice) is sent to the forwarding node's /channel/send, which
// posts it with its own adapter — the same place a live reply goes.

export interface MeshPeerRef {
  peer: string
  peerUrl: string
  healthy: boolean
  channels: string[]
  /** The node's own name, from its agent card. */
  node?: string
}

export interface MeshResumerDeps {
  peers(): MeshPeerRef[]
  /** POST a /channel/send body to the peer. */
  send(peer: MeshPeerRef, body: Record<string, unknown>): Promise<void>
  /** Run the agent turn; resolves with its answer. */
  execute(input: { agentId: string; message: string; origin: MeshOrigin; attempt: number; resumedFrom: string }): Promise<{ content: string; error?: string; midTurnDelivered?: boolean }>
  log(msg: string): void
}

/** The forwarding node when it is known and up, else any healthy peer that
 *  hosts the channel; null when no peer can deliver. */
export function findReplyPeer(origin: MeshOrigin, peers: MeshPeerRef[]): MeshPeerRef | null {
  const up = peers.filter((p) => p.healthy)
  if (origin.node) {
    const want = origin.node.toLowerCase()
    const named = up.find((p) => p.node?.toLowerCase() === want || p.peer.toLowerCase() === want)
    if (named) return named
  }
  return up.find((p) => p.channels.includes(origin.channel)) ?? null
}

export function createMeshResumer(deps: MeshResumerDeps): Resumer {
  const route = (origin: MeshOrigin) => {
    const peer = findReplyPeer(origin, deps.peers())
    if (!peer) throw new Error(`no healthy mesh peer can deliver to "${origin.channel}"`)
    return peer
  }
  // `countsAsReply` is set where the meaning is known (#1892): the resumed
  // run's answer counts, the resume notice does not. The transport only
  // posts the body it is given.
  const body = (origin: MeshOrigin, text: string, countsAsReply: boolean) => ({
    channel: origin.channel,
    chatId: origin.chatId,
    text,
    replyTo: origin.replyTo,
    accountId: origin.accountId,
    agentId: origin.agentId,
    countsAsReply,
  })

  return {
    resume: async ({ origin, note, attempt, run }) => {
      if (origin.kind !== "mesh") throw new Error("not a mesh run")
      // Check the way back before starting, so a run nobody could hear is
      // reported to the operator instead of answered into the void.
      route(origin)
      // Handed over, not awaited, like the router resumer.
      void deps.execute({
        agentId: run.agentId,
        message: `${note}\n${run.originalMessage ?? ""}`,
        origin,
        attempt,
        resumedFrom: run.taskId,
      })
        .then(async (resp) => {
          if (resp.error || !resp.content) {
            deps.log(`[resume] ${run.taskId} finished without an answer: ${resp.error ?? "empty"}`)
            return
          }
          // Read by a turn already running on the chat: its answer covers it (#3369).
          if (resp.midTurnDelivered) return
          await deps.send(route(origin), body(origin, resp.content, true))
        })
        .catch((e: any) => deps.log(`[resume] ${run.taskId} failed: ${e?.message ?? e}`))
    },
    tell: async (origin, text) => {
      if (origin.kind !== "mesh") return
      await deps.send(route(origin), body(origin, text, false))
    },
  }
}

/** The origin to record for a /task a peer forwarded with `replyVia`, or
 *  undefined for any other caller (they keep the default direct origin). */
export function meshOriginFromTask(body: Record<string, unknown>, agentId: string): MeshOrigin | undefined {
  const via = body.replyVia as Record<string, unknown> | undefined
  const ctx = body.context as Record<string, unknown> | undefined
  if (!via || typeof via !== "object" || !ctx) return undefined
  if (typeof ctx.channel !== "string" || typeof ctx.chatId !== "string") return undefined
  const str = (v: unknown) => (typeof v === "string" && v ? v : undefined)
  return {
    kind: "mesh",
    node: str(via.node),
    channel: ctx.channel,
    chatId: ctx.chatId,
    agentId,
    replyTo: str(via.messageId),
    accountId: str(via.accountId),
    context: ctx,
  }
}

/** The /task answer for a forwarded run a shutdown cut off. It resumes on
 *  boot and answers through the forwarding node, so tell that node it was
 *  accepted (the queued marker, mode "resuming") instead of an error: its
 *  router then posts no ❌ and no "Nothing is retrying" notice, which would
 *  be false and invite a second run. Anything else passes through. */
export function forwardedTaskAnswer<R extends { error?: string; errorKind?: string; queueClosed?: boolean; parked?: boolean }>(response: R, origin: MeshOrigin | undefined): R {
  if (!origin || response.errorKind !== "interrupted") return response
  // Refused at the queue's close and not parked (#2436): nothing resumes it.
  if (response.queueClosed && !response.parked) return response
  return { ...response, error: queuedMarker("resuming", 1) }
}
