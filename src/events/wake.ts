import { expiryOf, type EventEnvelope } from "./envelope"
import { formatEventLine, matchesFilters, matchesSubscription, namesEventRef, subscriptionsFor, type SubscriptionInput } from "./subscriptions"
import { EXACT_REF_EVENTS } from "./standard"
import { normalizeHome } from "@/a2a/home"
import type { WakeJournal } from "./wake-journal"
import type { MaybeOwn } from "./own-comment"

// --- Wake on event ---
//
// A `wake` subscription starts a turn for the subscribing agent when a
// matching event is published. It is opt-in and guarded three ways:
//   1. Loop guard: never on the agent's own events, and never on an event
//      whose rootId the agent has already worked under. A woken turn runs
//      under the event's root, so anything it causes shares that root and
//      cannot wake it again.
//      Nor on a comment it may have written itself (own-comment.ts).
//   2. Dedup: one wake per rootId, however many matching events it has.
//   3. Rate limit: each wake subscription wakes the agent at most its
//      `maxPerHour` times in a sliding hour.
// Events that arrived from other machines through the mesh feed
// (peer-feed.ts) wake only a subscription whose `nodes` names that
// machine: a broad subscription must not turn every peer's activity into
// turns here. Pull and digest still see them. Peer wakes have tighter
// guards (#1062 Event E, notes/design/event-bus-agent-use.md §5):
//   - `maxPerHour` defaults to 2 instead of 4;
//   - a 60-minute deadline when neither the event nor the subscription
//     sets one, so a feed catch-up after an outage fires no backlog;
//   - node root guard: no wake on a peer event whose rootId this node
//     published under in the last 24 hours (this node caused it);
//   - per-peer budget: at most 20 wakes an hour per peer, across agents.
// Every skipped wake is logged with its reason, and every wake (skipped,
// held, run, failed) is kept in the optional journal the Hub reads (#1648).
// A wake is a cold dispatch, so the dispatch cap can hold it (#1284). A
// held wake is not dropped: it is queued and retried with a growing delay
// until the window frees up, and each hold is logged with its reason.
// An agent whose slots all stay busy for the whole slot wait is held the
// same way (#1596), rather than the wake being lost after one try.
// A wake can carry a deadline: the event's `expiresAt`, or the
// subscription's `maxDelayMin` after the event. A wake not started by then
// is dropped and logged, never run late, and the woken turn is told the
// deadline so it can still skip when it starts just after it.
//
// A `notice` subscription (#2654) goes through the same guards (own
// event, own root, one per root, deadline) but costs no run: the event is
// handed to `deps.notice` and goes at the head of the agent's next run
// (agents/notices.ts). An event sent with `urgent: true` wakes a notice
// subscription like a wake one, within the same hourly limit; an urgent
// event over that limit falls back to a notice instead of being lost.
// When a wake and a notice subscription both match, the wake wins.
//
// `pr.merged` and `deploy.done` (EXACT_REF_EVENTS, #3881) wake only through
// a subscription whose `refs` names the event's ref. For any other
// subscription they are a notice, urgent or not. A merge happens once, so
// the daemon's `pr.merged` and one an agent sent for the same pull request
// count as one event per agent.

export type WakeOutcome =
  | { agentId: string; eventId: string; woke: true }
  | { agentId: string; eventId: string; woke: false; noticed: true }
  | { agentId: string; eventId: string; woke: false; reason: "own-event" | "maybe-own" | "own-root" | "node-root" | "duplicate-root" | "rate-limit" | "expired" | "notices-full" }

interface Decision { outcome: WakeOutcome; sub?: SubscriptionInput; key?: string }

/** Subscriptions the waker acts on: wake and notice. */
const ACTED: ReadonlySet<string | undefined> = new Set(["wake", "notice"])

export interface WakeDeps {
  /** Current agent definitions (read on every event, so reloads apply). */
  agents: () => Record<string, { subscriptions?: SubscriptionInput[] }>
  /** The second source (#3194 B3): standing listeners an agent added
   *  itself (the `listeners` table, events/listeners.ts), by agent. Read
   *  on every event. Same guards as a config subscription; each has its
   *  own hourly bucket, keyed by its id. */
  listeners?: () => Map<string, Array<SubscriptionInput & { id: string }>>
  /** Start the turn. Called asynchronously, off the publish path. Resolve
   *  to `{ held: <reason> }` when the dispatch cap held it or the agent
   *  stayed busy: it is retried. `deadline` (epoch ms), when set, bounds
   *  how long the dispatch may wait for a slot. */
  dispatch: (agentId: string, e: EventEnvelope, sub: SubscriptionInput, opts: WakeRunOptions) => Promise<WakeDispatch | unknown> | void
  /** Keep the event for the agent's next run (a `notice` subscription).
   *  Return false when it could not be kept (the agent's notices are
   *  full). Without it, notice subscriptions are ignored. */
  notice?: (agentId: string, e: EventEnvelope, sub: SubscriptionInput) => boolean
  log: (msg: string) => void
  /** True for events this node published itself (bus.isLocal). Without
   *  it every event counts as local. */
  isLocal?: (e: EventEnvelope) => boolean
  /** True when the event is a comment the agent may have written itself
   *  (own-comment.ts): it is not woken, nor given a notice. */
  maybeOwn?: MaybeOwn
  /** Records what each wake did, for the Hub's events feed (#1648). */
  journal?: WakeJournal
  now?: () => number
}

/** What dispatch resolves to when the wake was held, not run. */
export interface WakeDispatch { held: string }

export interface WakeRunOptions {
  /** Epoch ms after which the wake must not start. */
  deadline?: number
}

/** Wakes per hour a subscription allows when it sets no `maxPerHour`. */
export const DEFAULT_WAKES_PER_HOUR = 4
/** The same, for an event from a peer. */
export const PEER_WAKES_PER_HOUR = 2
/** Deadline of a peer wake when neither the event nor the subscription sets one. */
export const PEER_WAKE_DEADLINE_MIN = 60
/** Wakes per hour one peer's events may cause on this node, across agents. */
export const PEER_WAKE_BUDGET = 20

/** When a wake for `e` through `sub` stops being worth starting: the
 *  earlier of the event's `expiresAt` and `maxDelayMin` after the event.
 *  A peer event with neither gets PEER_WAKE_DEADLINE_MIN. */
export function wakeDeadline(e: EventEnvelope, sub: SubscriptionInput, peer = false): number | undefined {
  const own = expiryOf(e)
  const at = Date.parse(e.at)
  const delayMin = sub.maxDelayMin ?? (peer && own === undefined ? PEER_WAKE_DEADLINE_MIN : undefined)
  const bySub = delayMin && !Number.isNaN(at) ? at + delayMin * 60_000 : undefined
  if (own === undefined) return bySub
  if (bySub === undefined) return own
  return Math.min(own, bySub)
}

const HOUR_MS = 60 * 60 * 1000
/** Held wakes: first retry after this, doubling up to RETRY_MAX_MS. */
export const RETRY_BASE_MS = 5 * 60 * 1000
export const RETRY_MAX_MS = 30 * 60 * 1000
/** Retries before a held wake is given up (about 7 hours). */
export const RETRY_ATTEMPTS = 16
/** Held wakes waiting at once, across agents; more are dropped and logged. */
export const RETRY_QUEUE_CAP = 100
/** How long a root stays remembered for dedup and the loop guard. */
const ROOT_TTL_MS = 24 * HOUR_MS
/** Roots remembered per agent, oldest dropped first. */
const ROOT_CAP = 2000

export class EventWaker {
  private wakes = new Map<string, number[]>()
  /** Per agent: rootId → last time seen. `own` holds roots the agent's own
   *  events carried; `woken` holds roots it was woken for. */
  private own = new Map<string, Map<string, number>>()
  private woken = new Map<string, Map<string, number>>()
  /** Roots this node published events under (key ""), for the node root guard. */
  private nodeRoots = new Map<string, Map<string, number>>()
  /** Per peer node: times of the wakes its events caused here. */
  private peerWakes = new Map<string, number[]>()
  /** Held wakes waiting for their retry, by agent and event id. */
  private held = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly now: () => number

  constructor(private deps: WakeDeps) {
    this.now = deps.now ?? Date.now
  }

  /** Decide, and dispatch, the wakes one envelope causes. */
  handle(e: EventEnvelope, data?: unknown): WakeOutcome[] {
    const out: WakeOutcome[] = []
    const agents = this.deps.agents()
    const t = this.now()
    const local = this.isLocal(e)
    if (local) remember(this.nodeRoots, "", e.rootId, t)
    const added = this.addedListeners()
    for (const [agentId, def] of Object.entries(agents)) {
      // Config subscriptions keep their index as bucket key (as before);
      // an agent's own listeners are keyed by their id.
      const all: Array<{ s: SubscriptionInput; index: string }> = [
        ...(def.subscriptions ?? []).map((s, i) => ({ s, index: String(i) })),
        ...(added.get(agentId) ?? []).map((s) => ({ s, index: `l:${s.id}` })),
      ]
      const listed = all.map(({ s }) => s)
      const subs = [
        ...subscriptionsFor(listed, "wake"),
        ...(this.deps.notice ? subscriptionsFor(listed, "notice") : []),
      ]
      if (subs.length === 0) continue
      // An agent's own event never wakes it. Its root is remembered, so a
      // later event under the same root is recognised as its own doing.
      if (e.agentId === agentId) {
        remember(this.own, agentId, e.rootId, t)
        // It sent the merge itself: the daemon's event for it is no news.
        const merged = mergeKey(e)
        if (merged) remember(this.woken, agentId, merged, t)
        // Not logged: an agent's own steps would flood the log.
        if (subs.some((s) => matchesFilters({ ...s, agents: undefined }, e))) {
          out.push({ agentId, eventId: e.id, woke: false, reason: "own-event" })
        }
        continue
      }
      // Wake subscriptions that match, by their index in the agent's list:
      // each has its own rate bucket.
      const hits = all
        .filter(({ s }) => ACTED.has(s.delivery) && (s.delivery === "wake" || !!this.deps.notice) &&
          matchesSubscription(s, e, agentId) && (local || (s.nodes?.includes(e.node) ?? false)))
        .flatMap((h) => {
          if (h.s.delivery !== "wake" || mayWake(h.s, e)) return [h]
          return this.deps.notice ? [{ ...h, s: { ...h.s, delivery: "notice" as const } }] : []
        })
      if (hits.length === 0) continue
      let { outcome, sub, key }: Decision = this.deps.maybeOwn?.(agentId, e, data)
        ? { outcome: { agentId, eventId: e.id, woke: false, reason: "maybe-own" } }
        : this.decide(agentId, e, hits, t)
      // Which listener took it, for wake_log: `l:<id>` for an agent's own
      // row, `config:<index>` for agentx.json.
      const listener = key === undefined ? undefined : key.startsWith("l:") ? key.slice(2) : `config:${key}`
      if ("noticed" in outcome && !this.deps.notice!(agentId, e, sub!)) {
        outcome = { agentId, eventId: e.id, woke: false, reason: "notices-full" }
      }
      out.push(outcome)
      if ("noticed" in outcome) {
        this.deps.journal?.noticed(agentId, e, listener)
        this.deps.log(`[events] notice kept for ${agentId} — ${formatEventLine(e)} root=${e.rootId.slice(0, 8)}`)
        continue
      }
      this.deps.journal?.decided(agentId, e, outcome.woke ? undefined : outcome.reason, listener)
      if (!outcome.woke) {
        this.deps.log(`[events] wake skipped for ${agentId}: ${outcome.reason} — ${formatEventLine(e)} root=${e.rootId.slice(0, 8)}`)
        continue
      }
      this.deps.log(`[events] waking ${agentId} — ${formatEventLine(e)} root=${e.rootId.slice(0, 8)}`)
      setImmediate(() => this.run(agentId, e, sub!, 0))
    }
    return out
  }

  /** Held wakes still waiting for a retry. */
  pendingRetries(): number {
    return this.held.size
  }

  /** Cancel every queued retry (daemon shutdown). */
  stop(): void {
    for (const timer of this.held.values()) clearTimeout(timer)
    this.held.clear()
  }

  private addedListeners(): Map<string, Array<SubscriptionInput & { id: string }>> {
    try {
      return this.deps.listeners?.() ?? new Map()
    } catch (err: any) {
      // A read that fails never stops the config subscriptions.
      this.deps.log(`[events] listeners not read: ${err?.message ?? err}`)
      return new Map()
    }
  }

  private isLocal(e: EventEnvelope): boolean {
    return this.deps.isLocal ? this.deps.isLocal(e) : true
  }

  private deadline(e: EventEnvelope, sub: SubscriptionInput): number | undefined {
    return wakeDeadline(e, sub, !this.isLocal(e))
  }

  private run(agentId: string, e: EventEnvelope, sub: SubscriptionInput, attempt: number): void {
    const journal = this.deps.journal
    const failed = (err: any) => {
      this.deps.log(`[events] wake of ${agentId} failed: ${err?.message ?? err}`)
      journal?.finished(agentId, e.id, String(err?.message ?? err) || "failed")
    }
    const deadline = this.deadline(e, sub)
    if (deadline !== undefined && this.now() >= deadline) {
      const at = new Date(deadline).toISOString()
      this.deps.log(`[events] wake of ${agentId} expired before it started (deadline ${at}) — ${formatEventLine(e)} root=${e.rootId.slice(0, 8)}`)
      journal?.held(agentId, e.id, `expired before it started (deadline ${at})`, false)
      return
    }
    if (attempt > 0) journal?.retrying(agentId, e.id)
    try {
      Promise.resolve(this.deps.dispatch(agentId, e, sub, { deadline })).then((result) => {
        const held = heldReason(result)
        if (held) this.retry(agentId, e, sub, attempt, held)
        else journal?.finished(agentId, e.id, errorOf(result))
      }, failed)
    } catch (err: any) {
      failed(err)
    }
  }

  private retry(agentId: string, e: EventEnvelope, sub: SubscriptionInput, attempt: number, reason: string): void {
    const key = `${agentId}#${e.id}`
    const line = `${formatEventLine(e)} root=${e.rootId.slice(0, 8)}`
    if (attempt >= RETRY_ATTEMPTS) {
      this.deps.log(`[events] wake of ${agentId} dropped after ${attempt} retries, still held: ${reason} — ${line}`)
      this.deps.journal?.held(agentId, e.id, `${reason} (gave up after ${attempt} retries)`, false)
      return
    }
    if (!this.held.has(key) && this.held.size >= RETRY_QUEUE_CAP) {
      this.deps.log(`[events] wake of ${agentId} dropped, ${RETRY_QUEUE_CAP} held wakes already queued: ${reason} — ${line}`)
      this.deps.journal?.held(agentId, e.id, `${reason} (retry queue full)`, false)
      return
    }
    const delay = Math.min(RETRY_BASE_MS * 2 ** attempt, RETRY_MAX_MS)
    const deadline = this.deadline(e, sub)
    if (deadline !== undefined && this.now() + delay >= deadline) {
      const at = new Date(deadline).toISOString()
      this.deps.log(`[events] wake of ${agentId} expired, still held at its deadline ${at}: ${reason} — ${line}`)
      this.deps.journal?.held(agentId, e.id, `expired, still held at its deadline ${at}: ${reason}`, false)
      return
    }
    this.deps.journal?.held(agentId, e.id, reason, true)
    this.deps.log(`[events] wake of ${agentId} held: ${reason} — retry ${attempt + 1}/${RETRY_ATTEMPTS} in ${Math.round(delay / 60_000)} min — ${line}`)
    const timer = setTimeout(() => {
      this.held.delete(key)
      this.run(agentId, e, sub, attempt + 1)
    }, delay)
    timer.unref?.()
    this.held.set(key, timer)
  }

  private decide(
    agentId: string, e: EventEnvelope, hits: Array<{ s: SubscriptionInput; index: string }>, t: number,
  ): Decision {
    const base = { agentId, eventId: e.id }
    if (seen(this.own, agentId, e.rootId, t)) return { outcome: { ...base, woke: false, reason: "own-root" } }
    const peer = !this.isLocal(e)
    // This node published under that root: the peer event came out of
    // work done here, whichever agent did it.
    if (peer && seen(this.nodeRoots, "", e.rootId, t)) return { outcome: { ...base, woke: false, reason: "node-root" } }
    const merged = mergeKey(e)
    const took = () => {
      remember(this.woken, agentId, e.rootId, t)
      if (merged) remember(this.woken, agentId, merged, t)
    }
    if (seen(this.woken, agentId, e.rootId, t) || (merged && seen(this.woken, agentId, merged, t))) return { outcome: { ...base, woke: false, reason: "duplicate-root" } }
    // A subscription whose deadline for this event has passed (an old
    // event from a peer's catch-up, say) does not take the wake.
    const live = hits.filter(({ s }) => { const d = wakeDeadline(e, s, peer); return d === undefined || t < d })
    if (live.length === 0) return { outcome: { ...base, woke: false, reason: "expired" } }
    // One peer's events cause at most PEER_WAKE_BUDGET wakes an hour here.
    const peerRecent = peer ? (this.peerWakes.get(e.node) ?? []).filter((w) => t - w < HOUR_MS) : []
    if (peer) this.peerWakes.set(e.node, peerRecent)
    const budgetLeft = !peer || peerRecent.length < PEER_WAKE_BUDGET
    // The first matching subscription that may run it (wake, or notice on
    // an urgent event) with room in its own hourly bucket takes the wake.
    for (const { s, index } of budgetLeft ? live : []) {
      if (s.delivery !== "wake" && !(e.urgent && mayWake(s, e))) continue
      const key = `${agentId}#${index}`
      const recent = (this.wakes.get(key) ?? []).filter((w) => t - w < HOUR_MS)
      const max = s.maxPerHour ?? (peer ? PEER_WAKES_PER_HOUR : DEFAULT_WAKES_PER_HOUR)
      if (recent.length >= max) { this.wakes.set(key, recent); continue }
      recent.push(t)
      this.wakes.set(key, recent)
      if (peer) peerRecent.push(t)
      took()
      return { outcome: { ...base, woke: true }, sub: s, key: index }
    }
    // No run: a notice subscription keeps it for the next run instead.
    const notice = live.find(({ s }) => s.delivery === "notice")
    if (notice) {
      took()
      return { outcome: { ...base, woke: false, noticed: true }, sub: notice.s, key: notice.index }
    }
    return { outcome: { ...base, woke: false, reason: "rate-limit" } }
  }

  /** Subscribe to a bus; returns the function that unsubscribes and
   *  cancels queued retries. */
  attach(bus: { subscribe(fn: (e: EventEnvelope, data?: unknown) => void): () => void }): () => void {
    const off = bus.subscribe((e, data) => { this.handle(e, data) })
    return () => { off(); this.stop() }
  }
}

/** May this subscription start a run for `e`? Always, except an event that
 *  wakes only on its exact ref. */
function mayWake(s: SubscriptionInput, e: EventEnvelope): boolean {
  return !EXACT_REF_EVENTS.has(e.type) || namesEventRef(s, e)
}

/** What a merge is remembered by, whoever reports it. */
function mergeKey(e: EventEnvelope): string | undefined {
  return e.type === "pr.merged" && e.ref ? `pr.merged ${normalizeHome(e.ref) ?? e.ref}` : undefined
}

function remember(store: Map<string, Map<string, number>>, agentId: string, rootId: string, t: number): void {
  let roots = store.get(agentId)
  if (!roots) { roots = new Map(); store.set(agentId, roots) }
  roots.delete(rootId)
  roots.set(rootId, t)
  if (roots.size > ROOT_CAP) roots.delete(roots.keys().next().value as string)
}

function seen(store: Map<string, Map<string, number>>, agentId: string, rootId: string, t: number): boolean {
  const at = store.get(agentId)?.get(rootId)
  return at !== undefined && t - at < ROOT_TTL_MS
}

function heldReason(result: unknown): string | undefined {
  if (!result || typeof result !== "object") return undefined
  const held = (result as Partial<WakeDispatch>).held
  return typeof held === "string" && held ? held : undefined
}

/** The error a dispatch result carries, when it has one. */
function errorOf(result: unknown): string | undefined {
  if (!result || typeof result !== "object") return undefined
  const err = (result as { error?: unknown }).error
  return typeof err === "string" && err.trim() ? err : undefined
}

/** The notice line a `notice` subscription keeps for the next run: the
 *  event line, then the subscription's instruction when it has one. */
export function noticeText(e: EventEnvelope, prompt?: string): string {
  const line = `event ${formatEventLine(e)}`
  return prompt?.trim() ? `${line}. When this arrives: ${prompt.trim()}` : line
}

/** The message a woken turn receives: what happened, who emitted it, where
 *  to read more, its deadline when it has one, and the subscription's own
 *  instruction when it has one. */
export function wakeMessage(e: EventEnvelope, prompt?: string, deadline?: number): string {
  const lines = [
    "[Event] A subscription of yours matched:",
    formatEventLine(e),
    `Event: ${e.type} (kind ${e.kind}), emitted by ${e.agentId ? `${e.agentId} on ${e.node}` : e.node}${e.ref ? `, ref ${e.ref}` : ""}.`,
    `Event id ${e.id}, root ${e.rootId}. Call agentx_events for the surrounding events.`,
  ]
  if (deadline !== undefined) {
    lines.push(`Deadline: ${new Date(deadline).toISOString()}. If that time has passed when you read this, reply only that the event expired and take no action.`)
  }
  if (prompt?.trim()) lines.push(`When this event arrives: ${prompt.trim()}`)
  else lines.push("Act on it if it needs you; otherwise reply briefly that no action is needed.")
  return lines.join("\n")
}
