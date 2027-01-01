import { EventEmitter } from "events"
import type { RootInitiator } from "@/a2a/initiator"
import {
  capSummary, currentRoot, EventRing, newEventId,
  type EventEnvelope, type RecentQuery,
} from "./envelope"

// --- Internal event bus ---
//
// Typed pub/sub singleton. The router and registry emit lifecycle events
// instead of calling log / SSE / analytics inline; subscribers attach
// once at boot and observe without coupling to the hot path.
//
// Why a bus:
//   - Adding a new side-effect (audit log, dashboard SSE, plugin hook)
//     used to require editing router.ts or registry.ts. Now: subscribe.
//   - The Phase 1 traceRoute() function logs to a single sink; with the
//     bus, it's also published to anyone listening (dashboard, sqlite
//     writer, plugin). Same call site, more receivers.
//   - Plugin loader (Move 3) can subscribe; SQLite writer (Move 2) can
//     subscribe; nothing else changes.
//
// Why a singleton:
//   - The router + registry are themselves singletons inside the daemon
//     process. Passing the bus through every constructor would touch
//     every tier-A file for no benefit. The bus is a process-global,
//     same as `console` or the logger.
//
// Backward compat:
//   - Every existing log call stays put. The bus is ADDITIVE — emits
//     happen alongside existing logs, not in place of them. Future
//     commits can migrate inline `this.log(...)` → bus subscriber that
//     formats and logs.

/**
 * Lifecycle events the daemon emits. Keep this list narrow and stable
 * — every event becomes a public contract once a subscriber depends on
 * it. Add events sparingly and never remove or rename without a major
 * version bump.
 */
export interface AgentXEvents {
  /** Inbound message arrived at the router and was matched to an agent.
   *  Fired AFTER the routing pipeline produces a `match` decision. Drops
   *  fire `message:dropped` instead. */
  "message:matched": {
    channel: string
    chatId: string
    msgId: string
    accountId?: string
    agentId: string
    decidingStage: string
    at: string // ISO
  }

  /** Inbound message dropped by the routing pipeline. */
  "message:dropped": {
    channel: string
    chatId: string
    msgId: string
    accountId?: string
    decidingStage: string
    reason: string
    at: string
  }

  /** An agent's comment landed on a GitHub or GitLab issue, pull request
   *  or merge request, with the id the forge gave it (#1184). */
  "forge:commented": {
    channel: string
    chatId: string
    commentId: string
    agentId?: string
    at: string
  }

  /** A message waits behind a turn the agent is already running in the
   *  same chat. It runs later as its own turn (request status, #383). */
  "task:queued": {
    agentId: string
    channel: string
    chatId: string
    at: string
    sender?: { name?: string; id?: string; username?: string }
    /** See task:started. */
    humanRoot?: boolean
    /** The person who sent it (people, #384), so the member page can count
     *  the messages ahead of theirs (#443). */
    person?: string | null
    /** The first 200 characters of the message. */
    messagePreview?: string
    /** When it joined the line (ms). */
    queuedAt?: number
  }

  /** A run waits for the run of the same agent that holds its home (#2084):
   *  it runs after it, never beside it. `holderId` names the holder's lane
   *  grant; `taskId` its running task once it runs. */
  "task:joined": {
    agentId: string
    home: string
    holderId: string
    taskId?: string
    channel: string
    chatId: string
    at: string
  }

  /** The line of one chat was handed over: every message queued up to
   *  `flushedAt` now runs as a turn of its own, or as one combined turn
   *  (#443). Fires before those turns start. */
  "task:queue-flushed": {
    agentId: string
    channel: string
    chatId: string
    /** When the queue handed its messages over (ms). */
    flushedAt: number
    /** How many messages it handed over. */
    count: number
    at: string
  }

  /** The turn a queued message was handed to has ended, or the hand-over
   *  failed. A request still queued from before `flushedAt` never started
   *  (request status, #383). */
  "task:queue-ended": {
    agentId: string
    channel: string
    chatId: string
    /** When the queue handed its messages over (ms). */
    flushedAt: number
    at: string
  }

  /** A task is about to be dispatched to the agent runtime.
   *
   *  taskId is the ULID for the per-execution trace
   *  (src/storage/traces.ts). Emitters generate it BEFORE firing this
   *  event so it can also be threaded into the runtime call chain;
   *  the SQLite subscriber uses it to open the trace row, and the
   *  streaming parser uses it to record per-step tool_use/tool_result
   *  rows. Optional for backward compatibility — emitters that haven't
   *  been updated still produce a valid event and the subscriber
   *  falls back to allocating its own id. */
  "task:started": {
    agentId: string
    channel: string
    chatId: string
    messagePreview: string // first ~200 chars
    /** Full untruncated message — used by SQLite subscriber to populate
     *  task_traces.original_message so `agentx trace replay <taskId>` can
     *  re-fire the exact original task. Optional for back-compat with
     *  older emitters that only carried the preview. */
    fullMessage?: string
    /** What the person typed, when the message wraps it in a prompt of
     *  the caller's own (the dashboard's Ask an agent, #401). */
    requestText?: string
    /** What the person typed or said, alone (AgentTask.ownerWords, #3727). */
    ownerWords?: string
    at: string
    taskId?: string
    /** The workflow a workflow step belongs to (its run id is in the
     *  chatId): stored as task_traces.workflow_id (#1995). */
    workflowId?: string
    /** Why the daemon started this run (jobs/wake.ts WakeKind): stored as
     *  task_traces.wake_kind (#2012). Absent for any other run. */
    wakeKind?: string
    /** Resume after restart (#103): how to re-enter the run (JSON), its
     *  attempt number, and the cut-off run it continues. */
    resumeOrigin?: string | null
    resumeAttempt?: number
    resumedFrom?: string
    /** The one turn that asks an ended run for its job's state
     *  (agents/run-state.ts): a question, not the work starting again. */
    jobStateAsk?: boolean
    /** Who sent the message, when the channel knows (requests, #356). */
    sender?: { name?: string; id?: string; username?: string }
    /** The known person who started this chain (people, #384). Absent for
     *  an unknown sender and for turns software starts. */
    person?: { id: string; role?: "owner" | "member" | "client" | "guest" }
    /** True for the turn that talks to the person: not a delegated hop,
     *  not a callback (a2a/initiator isHumanFacingTurn). */
    humanRoot?: boolean
    /** True for the turn the daemon starts to hand a request back to its
     *  agent (requests/tracker pickupContext). */
    pickup?: boolean
    /** True when the daemon marked the turn as the owner's on one of this
     *  node's own surfaces (requests/operator): it started the turn itself,
     *  or the /task caller showed the operator key (#393). */
    operator?: boolean
    /** When the task is due (ms), when the caller gave one in the run's
     *  context as `dueAt` (#1030). */
    dueAt?: number
    /** The task's type, when the caller gave one in the run's context as
     *  `taskType` (#1049). */
    taskType?: string
    /** The issue or merge request the caller said the work is about, as
     *  given in the run's context as `home` (jobs, #1861). */
    home?: string
    /** Who started the chain this run belongs to, and its root id (#3341):
     *  the daemon's own record, stamped when the run started. */
    origin?: RootInitiator
    /** The job this run was started to wake, when the daemon started it
     *  (jobs/wake wakeContext, #1861). Never set by a caller of /task. */
    jobId?: string
  }

  /** A single step inside an in-flight task — typically a tool call or
   *  tool result inside the Claude streaming response. Producer is the
   *  per-event callback inside registry.execute's streaming path; the
   *  SQLite subscriber persists each step into task_trace_steps under
   *  the task's ULID. inputSummary / outputSummary are caller-byte-
   *  capped (typically 8KB) so a runaway tool result can't blow up the
   *  bus payload or DB row size.
   *
   *  Conventional `name` values: "tool_use" | "tool_result" |
   *  "llm_message" | "session_rotation" | "error" | "preflight". Free-
   *  form strings are accepted to let future capture sites extend
   *  without a schema bump. */
  "task:step": {
    taskId: string
    agentId: string
    name: string
    action?: string
    status?: "ok" | "error" | "in-flight"
    inputSummary?: string
    outputSummary?: string
    error?: string
    ms?: number
    /** A step of a talk on the phone: recorded, but not sent on the plain
     *  `GET /events` stream that this computer's screens follow (#3930). */
    onPhone?: true
    at: string
  }

  /** Task finished — success or failure. Includes usage so subscribers
   *  can write to billing, sqlite, or analytics without re-querying.
   *
   *  Tier-2 fields hold the portion of THIS task's tokens that fell into
   *  the "above-threshold" pricing tier (decided at record time by
   *  TokenTracker; see usage_daily v5 in src/storage/sqlite.ts). They are
   *  optional and additive — emitters that don't compute the split simply
   *  omit them and subscribers treat the missing values as 0. */
  "task:completed": {
    /** Trace ULID — when present, lets subscribers finalize the exact
     *  trace row that the matching task:started opened, eliminating the
     *  ambiguity when two tasks for the same (agent, channel, chatId)
     *  overlap. Optional for backward compatibility; subscribers fall
     *  back to a pending-map lookup when absent. */
    taskId?: string
    agentId: string
    channel: string
    chatId: string
    durationMs: number
    error?: string
    /** The kind of error, when the runtime named one ("cancelled", …). */
    errorKind?: string
    /** A daemon shutdown stopped the run. Its trace stays in flight so the
     *  next boot can resume it. */
    interrupted?: boolean
    /** Ended by a stop signal (agents/signals, #857): status `stopped`. */
    stopped?: boolean
    inputTokens?: number
    outputTokens?: number
    cacheReadTokens?: number
    cacheCreateTokens?: number
    tier2InputTokens?: number
    tier2OutputTokens?: number
    tier2CacheReadTokens?: number
    tier2CacheCreateTokens?: number
    /** Whether this turn continued a provider session, and which one. The
     *  resume decision happens after task:started (staleness, rotation,
     *  planner), so it can only be reported here. */
    resumed?: boolean
    resumeSessionId?: string
    /** The provider session the turn wrote to (Claude Code, Codex, OpenCode,
     *  Antigravity), so its log can be found again (task_traces
     *  .final_session_id; the run's flow, #3138). */
    finalSessionId?: string
    /** Request-gate experiment arm when the gate was active. */
    jevArm?: "treatment" | "holdout"
    /** Runtime-reported turn count, when the runtime reports one. */
    numTurns?: number
    /** What a fresh start's first call read, input + cache read + cache
     *  write (#2009); absent when not measured. task_traces.start_tokens. */
    startTokens?: number
    /** What the run cost in USD: the runtime's own figure when reported,
     *  else its tokens at the billed model's rate. Feeds the monthly
     *  budget (#1162) and task_traces.cost_usd. */
    costUsd?: number
    /** Lessons injected into this turn's prompt (memory, procedures, wiki). */
    injectedContext?: { memory: string[]; procedures: string[]; wiki: boolean }
    /** Agent's final reply text — recorded into task_traces.final_response
     *  so `replay --diff` can show original vs current output side-by-side.
     *  Optional for back-compat. */
    finalResponse?: string
    /** Model the upstream API actually billed (claude-opus-4-7, gpt-5.5, …)
     *  so per-agent / per-tier traffic is priced at its real rate instead
     *  of the daemon-wide default. Producers prefer `response.billedModel`
     *  (parsed from the runtime's reply) and fall back to the agent's
     *  configured `model`. Subscribers fall back to the constant default
     *  passed to attachSqliteSubscribers when this is absent. */
    billedModel?: string
    at: string
  }

  /** Claude session rotation fired (stale / max-turns / tier-2 / continuity / cost). */
  "session:rotated": {
    /** Trace ULID of the in-flight task at rotation time, when known.
     *  When set, the rotation is recorded as a step on that trace. */
    taskId?: string
    agentId: string
    channel: string
    chatId: string
    /** "model": the turn needs another model than the session runs on (#2001).
     *  "engine-move" / "engine-return": the chat moved to another CLI near a
     *  limit, or came back (#2351); neither makes a rotation memo. */
    reason: "stale" | "max-turns" | "tier-2" | "continuity" | "cost" | "model" | "engine-move" | "engine-return"
    lastTurnInputTokens?: number
    at: string
  }

  /** A chat's situation changed phase (#1892 phase 2). Emitted once per
   *  committed change, only by SituationStore, after the row is written.
   *  A person's override is a change with `setBy: "person"`. `cause` may
   *  name a sender: it reaches in-process listeners only, never the
   *  envelope that peers and the ring buffer keep. */
  "situation:phase": {
    situationId: string
    /** situationKey: `<channel>|<account>|<chat>`. */
    key: string
    channel: string
    chatId: string
    template: string
    endGeneration: number
    /** null: the record was just made. */
    from: "during" | "ending" | "ended" | null
    /** "cleared": a person removed the record. */
    to: "during" | "ending" | "ended" | "cleared"
    cause: string
    /** "peer": another organisation's agent said it ended (it only makes us quiet). */
    setBy: "rule" | "person" | "peer"
    endReason?: string
    /** The chat's owner agent, when known. */
    agentId?: string
    at: string
  }
}

type EventName = keyof AgentXEvents

/** How many peer event keys ingest() remembers for dedup. Far above the
 *  catch-up read size (see peer-feed.ts), so a repeat read of a peer's
 *  buffer after a reconnect is still recognised. */
const SEEN_MAX = 20_000
type Listener<E extends EventName> = (payload: AgentXEvents[E]) => void

/** Input to publish(). id, at, node and rootId are filled in when absent;
 *  rootId comes from the current root context (see envelope.ts). `data`
 *  is delivered to subscribers alongside the envelope but is never kept in
 *  the ring buffer; the daemon's /events adapter uses it to keep its wire
 *  shape. */
export interface PublishInput {
  kind: string
  type: string
  summary: string
  agentId?: string
  ref?: string
  expiresAt?: string
  urgent?: boolean
  id?: string
  at?: string
  rootId?: string
  parentId?: string
  data?: Record<string, unknown>
}

export type EnvelopeListener = (e: EventEnvelope, data?: Record<string, unknown>) => void

/** The one in-process bus. Typed lifecycle events keep their names and
 *  payloads for `on` subscribers; every event, typed or not, is also
 *  published as an EventEnvelope to `subscribe` listeners and the ring. */
export class TypedEventBus {
  private inner = new EventEmitter()
  private envelopeListeners = new Set<EnvelopeListener>()
  private ring = new EventRing()
  private node = "local"
  /** Envelopes taken in from mesh peers, keyed `${node}:${id}`, so the
   *  live stream and a catch-up read never deliver one event twice. Map
   *  insertion order makes the oldest key the first to drop. */
  private seen = new Map<string, true>()

  constructor() {
    // Default listener cap is 10 — easy to hit when several subsystems
    // subscribe (dashboard SSE, sqlite writer, audit log, drift detector).
    // 50 is generous without masking real leaks.
    this.inner.setMaxListeners(50)
  }

  /** Set the publishing node name and ring size (daemon boot / reload). */
  configure(opts: { node?: string; ringSize?: number }): this {
    if (opts.node) this.node = opts.node
    if (opts.ringSize) this.ring.resize(opts.ringSize)
    return this
  }

  on<E extends EventName>(event: E, listener: Listener<E>): this {
    this.inner.on(event, listener as (...args: unknown[]) => void)
    return this
  }

  off<E extends EventName>(event: E, listener: Listener<E>): this {
    this.inner.off(event, listener as (...args: unknown[]) => void)
    return this
  }

  emit<E extends EventName>(event: E, payload: AgentXEvents[E]): boolean {
    const delivered = this.inner.emit(event, payload)
    try { this.publish(lifecycleEnvelope(event, payload)) } catch { /* observability never breaks the emitter */ }
    return delivered
  }

  /** The single publish API. Returns the envelope as delivered. */
  publish(input: PublishInput): EventEnvelope {
    const root = currentRoot()
    const id = input.id ?? newEventId()
    const envelope: EventEnvelope = {
      id,
      rootId: input.rootId ?? root?.rootId ?? id,
      node: this.node,
      kind: input.kind,
      type: input.type,
      at: input.at ?? new Date().toISOString(),
      summary: capSummary(input.summary),
    }
    const parentId = input.parentId ?? root?.parentId
    if (parentId) envelope.parentId = parentId
    if (input.agentId) envelope.agentId = input.agentId
    if (input.ref) envelope.ref = input.ref
    if (input.expiresAt) envelope.expiresAt = input.expiresAt
    if (input.urgent === true) envelope.urgent = true
    this.ring.push(envelope)
    for (const fn of this.envelopeListeners) {
      try { fn(envelope, input.data) } catch { /* a bad listener must not break peers */ }
    }
    return envelope
  }

  /** Name this bus publishes under. An envelope whose `node` differs came
   *  from a mesh peer (see ingest). */
  get nodeName(): string {
    return this.node
  }

  /** True for envelopes this node published itself. */
  isLocal(e: EventEnvelope): boolean {
    return e.node === this.node
  }

  /** Take in an envelope published on a mesh peer. It keeps its id, node
   *  and root, lands in the ring and reaches `subscribe` listeners, but
   *  never the typed `on` listeners: the peer records its own traces.
   *  Returns false for an event already taken in, or one that claims to
   *  come from this node (an echo). */
  ingest(input: EventEnvelope): boolean {
    if (!input.node || input.node === this.node) return false
    const key = `${input.node}:${input.id}`
    if (this.seen.has(key)) return false
    this.seen.set(key, true)
    if (this.seen.size > SEEN_MAX) this.seen.delete(this.seen.keys().next().value as string)
    const envelope: EventEnvelope = {
      id: input.id,
      rootId: input.rootId || input.id,
      node: input.node,
      kind: input.kind,
      type: input.type,
      at: input.at,
      summary: capSummary(input.summary ?? ""),
    }
    if (input.parentId) envelope.parentId = input.parentId
    if (input.agentId) envelope.agentId = input.agentId
    if (input.ref) envelope.ref = input.ref
    if (input.expiresAt) envelope.expiresAt = input.expiresAt
    if (input.urgent === true) envelope.urgent = true
    this.ring.push(envelope)
    for (const fn of this.envelopeListeners) {
      try { fn(envelope) } catch { /* a bad listener must not break peers */ }
    }
    return true
  }

  /** Whether an event id is still in this node's ring buffer. */
  hasRecent(id: string): boolean {
    return this.ring.has(id)
  }

  /** Receive every envelope. Returns an unsubscribe function. */
  subscribe(fn: EnvelopeListener): () => void {
    this.envelopeListeners.add(fn)
    return () => { this.envelopeListeners.delete(fn) }
  }

  recent(q?: RecentQuery): EventEnvelope[] {
    return this.ring.recent(q)
  }

  listenerCount<E extends EventName>(event: E): number {
    return this.inner.listenerCount(event)
  }

  /** Test/dev helper — drop every subscriber and the ring. */
  removeAllListeners(): this {
    this.inner.removeAllListeners()
    this.envelopeListeners.clear()
    this.ring.clear()
    this.seen.clear()
    return this
  }
}

/** Map a typed lifecycle event to envelope fields. Summaries name what
 *  happened, never the prompt or the answer; `ref` is the trace id. */
function lifecycleEnvelope<E extends EventName>(event: E, payload: AgentXEvents[E]): PublishInput {
  const p = payload as AgentXEvents[EventName] & Record<string, any>
  const base = { type: event, at: p.at, agentId: p.agentId, ref: p.taskId }
  switch (event) {
    case "message:matched":
      return { ...base, kind: "message", ref: p.msgId, summary: `${p.channel} ${p.chatId} → ${p.agentId} (${p.decidingStage})` }
    case "message:dropped":
      return { ...base, kind: "message", ref: p.msgId, summary: `${p.channel} ${p.chatId} dropped at ${p.decidingStage}: ${p.reason}` }
    case "forge:commented":
      return { ...base, kind: "message", ref: p.commentId, summary: `comment ${p.commentId} on ${p.channel} ${p.chatId}` }
    case "task:queued":
      return { ...base, kind: "agent", summary: `queued on ${p.channel} ${p.chatId}` }
    case "task:joined":
      return { ...base, kind: "agent", ref: p.taskId ?? p.holderId, summary: `waits for run ${p.taskId ?? p.holderId} on ${p.home} (${p.channel} ${p.chatId})` }
    case "task:queue-flushed":
      return { ...base, kind: "agent", summary: `${p.count} queued message(s) handed over on ${p.channel} ${p.chatId}` }
    case "task:queue-ended":
      return { ...base, kind: "agent", summary: `queued turn ended on ${p.channel} ${p.chatId}` }
    case "task:started":
      return { ...base, kind: "agent", summary: `started on ${p.channel} ${p.chatId}` }
    case "task:step":
      return { ...base, kind: "agent", summary: [p.name, p.action, p.status].filter(Boolean).join(" ") }
    case "task:completed":
      return {
        ...base, kind: "agent",
        summary: p.stopped ? `stopped after ${p.durationMs}ms: ${p.error ?? "stop signal"}`
          : p.error ? `failed after ${p.durationMs}ms: ${p.error}` : `completed in ${p.durationMs}ms`,
      }
    case "session:rotated":
      return { ...base, kind: "agent", summary: `session rotated (${p.reason})` }
    case "situation:phase":
      return {
        ...base, kind: "situation", ref: p.situationId,
        summary: `${p.template} on ${p.channel} ${p.chatId}: ${p.from ?? "new"} → ${p.to}${p.endReason ? ` (${p.endReason})` : ""}, set by ${p.setBy}`,
      }
    default:
      return { ...base, kind: "agent", summary: String(event) }
  }
}

let _instance: TypedEventBus | undefined
export function getEventBus(): TypedEventBus {
  if (!_instance) _instance = new TypedEventBus()
  return _instance
}
