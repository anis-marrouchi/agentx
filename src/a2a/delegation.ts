// --- Delegation with a callback, for work a person started (#277) ---
//
// When a person asks agent A something and A hands part of it to agent B,
// A must not sit on the person's turn until B finishes. Instead:
//
//   1. start()     B's run is launched in the background (a local
//                  registry.execute, or mesh.sendTask to a peer). A gets a
//                  task id back at once, tells the person who it asked,
//                  and ends its turn.
//   2. complete()  B's answer (or error, or timeout) is recorded once per
//                  task id. Later copies are dropped.
//   3. callback    A gets a new turn in the SAME (agent, channel, chatId)
//                  session, carrying B's answer. A's reply to that turn is
//                  sent to the person on the original channel.
//
// Nothing here is a second queue. B runs through the registry or the mesh
// exactly as a synchronous delegation would; the callback turn is an
// ordinary registry.execute on A's session. The only state kept is one
// row per task id in the `handoffs` table of the jobs database
// (handoff-store.ts, #1861), so a restart can tell the person that a
// delegation was lost instead of saying nothing, and pass on once more an
// answer a restart kept from reaching them. The old
// `.agentx/a2a/delegations.jsonl` is no longer written (#1961): a node that
// still has one imports it into the table once at start and renames it
// (importDelegationLog in handoff-store.ts).

import { emitSignal } from "@/improve/signals"
import { createHash, randomBytes } from "crypto"
import { carryOrigin, HUMAN_CHANNELS, isHumanFacingTurn, isInsideDelegation, rootInitiatorOf, sentOrigin, withOriginId, type RootInitiator } from "./initiator"
import { isQueued } from "@/agents/queued"
import { LIMIT_NOTE, MAX_LIMIT_HOLDS, limitRetryAt, usageLimitHold } from "./usage-hold"
import { taskTypeOf } from "@/agents/task-context"
import { homeRefsOf, normalizeHome } from "./home"
import { HOME_WINDOW_MS, crowdedHome } from "./home-owner"
import { CACHE_TTL_MS } from "@/agents/prompt-cache"
import { describeJobState, endStateInAnswer, stalledLine, type EndState } from "@/agents/run-state"
import type { HandoffStore } from "./handoff-store"
import { senderTagOf } from "./sender-name"
import { DEFAULT_STALE_SESSION_MINUTES } from "@/agents/sessions"

/** "waiting": the callee answered, but said its run ends to wait for
 *  something (a build, another agent, a time) before the work is done
 *  (#1100). It is not done. */
export type DelegationStatus = "done" | "waiting" | "error" | "timeout" | "lost"

/** What a callee said it waits for when its run ended (markWaiting). */
export interface Waiting {
  on: string
  dueAt?: number
}

/** The caller's running turn, as the daemon resolved it. */
export interface CallerTurn {
  agentId: string
  /** RunningTask id, when known. */
  taskId?: string
  context: Record<string, unknown>
  /** The owner's request the turn works on (its RunningTask.workKey,
   *  #2150): the hand-off is recorded under it. */
  requestId?: string
}

/** Where the callback turn runs and the reply goes: the caller's own chat. */
export interface DelegationOrigin {
  channel: string
  chatId: string
  group?: string
  accountId?: string
  channelMeta?: unknown
  runbookPath?: string
  runbookFiles?: string[]
}

export interface DelegationRecord {
  id: string
  caller: string
  callee: string
  /** Mesh peer name; absent for an agent on this node. */
  peer?: string
  /** The request, clipped. Shown back to the caller in the callback. */
  request: string
  origin: DelegationOrigin
  root: RootInitiator
  startedAt: number
  /** The caller's task type (`context.taskType`, #1049). */
  taskType?: string
  /** "send": an agent's send_agent from a turn no person is waiting on.
   *  Its answer goes back to the asking agent's own chat (#1100). Absent:
   *  a delegation a person started. */
  kind?: "send"
  /** How many callback turns led to the asking turn. Bounded, so two
   *  agents cannot call each other back forever. */
  depth?: number
  /** The issue or merge request it is about, in comparable form (#1100). */
  home?: string
  /** What the work is called, as the sender wrote it (#2555): the job's
   *  headline. Not kept in the journal. */
  headline?: string
  /** What makes two sends the same work (#2007 piece 3, joinKey). */
  joinKey?: string
  /** The owner's request the asking turn works on (#2150): the answer goes
   *  on that request's thread. Absent: no thread. Written only by the node
   *  that records the hand-off (the caller's). */
  requestId?: string
  /** "deliver": a /mesh/task with async:true (#2007 S5). The raw answer,
   *  or one line on failure, goes to `origin` (the chat the request named)
   *  instead of a callback turn. "none" (#2007 piece 2): an agent caller
   *  that cannot be called back; nobody gets a turn, the row is read by
   *  its id and a named sender gets a notice (`origin` is NONE_ORIGIN).
   *  Absent: a callback. */
  wayHome?: WayHome
  /** A local hand-off on a node that sends it again after a restart
   *  (#2467): the full message and the run's settings, kept while open. */
  resend?: ResendSpec
  /** It was sent again after a restart already: never a second time. */
  resent?: true
}

/** What sending a local hand-off again after a restart needs (#2467). */
export interface ResendSpec {
  message: string
  calleeContext?: Record<string, unknown>
  timeoutMs?: number
  slotWaitMs?: number
  alert?: string
}

/** The first line of a hand-off sent again after a restart: the callee
 *  may find work its stopped run already did. */
export const RESEND_NOTE = "[Sent again after a restart: an earlier run of this hand-off was stopped by a daemon restart before it answered. Check what it already did before you redo it.]\n\n"

/** Did a restart stop this callee run (#2467)? The registry refuses new
 *  runs while the daemon stops ("not started: the daemon is restarting"),
 *  the drain kills the ones still going ("killed by daemon restart") and
 *  the process registry stops live turns (`registry-stop`). */
export function handoffCutByRestart(error: string | undefined): boolean {
  return !!error && /not started: the daemon is restarting|killed by daemon restart|\bregistry-stop\b/.test(error)
}

/** The first line of a hand-off sent again once its busy callee was free
 *  (#3122): it waited in the hand-off queue, not in a notice. */
export const BUSY_NOTE = "[Sent once you were free: this hand-off came while every slot of yours was busy and waited in the hand-off queue.]\n\n"
/** A queued hand-off not started this long after it was sent wakes its
 *  sender (#3122 AC1), unless the config sets another time. */
export const DEFAULT_BUSY_DUE_MS = 60 * 60_000
/** The longest a hand-off waits in the queue for a busy callee before it
 *  ends as an error, as before (#3122). */
export const DEFAULT_BUSY_HOLD_MAX_MS = 24 * 60 * 60_000
/** How often a queued hand-off looks whether its callee has a free slot. */
export const BUSY_RECHECK_MS = 60_000

/** How far back the waiting check reads hand-offs that ended waiting
 *  (#3122 AC2): older ones are left to the people who own them. */
export const WAITING_WAKE_WINDOW_MS = 7 * 24 * 60 * 60_000
/** How often the waiting check runs. */
export const WAITING_SWEEP_MS = 60_000
/** How many waiting hand-offs one check wakes one agent for, each with its
 *  own notice (#3125). The rest go to that agent in one summary notice. */
export const WAITING_WAKE_PER_AGENT = 5

/** How a hand-off's answer goes home, besides a callback (#2007). */
export type WayHome = "deliver" | "none"

/** The origin of a `none` row: no chat, nothing is ever sent to it. */
export const NONE_ORIGIN: DelegationOrigin = Object.freeze({ channel: "none", chatId: "" }) as DelegationOrigin

export interface DelegationResult {
  status: DelegationStatus
  text: string
  /** With status "waiting": what for, and until when. */
  waiting?: Waiting
  /** The job's state the callee's run ended with (agents/run-state.ts),
   *  when it gave one or was asked for one. The status follows it:
   *  continue is "waiting" (not finished), blocked and stalled are
   *  "error" (the caller decides what happens next). */
  state?: EndState
}

/** What a callee's run returned. */
export interface CalleeRun {
  content: string
  error?: string
  /** The registry's kind for the error (AgentResponse.errorKind), and for
   *  a dispatch_hold when it can go again (#2467 item 2). */
  errorKind?: string
  retryAt?: number
  /** Set by the registry on a run it checked (local runs only). */
  jobState?: EndState
}

/** The leading ISO date or time of an `until`/`when`, before any words
 *  after it ("2026-12-21 08:59Z (card expiry)…", #3579). */
const LEADING_ISO = /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?/i

const dueOf = (v: string | undefined): number | undefined => {
  const s = v?.trim() ?? ""
  let t = s ? Date.parse(s) : NaN
  if (!Number.isFinite(t)) {
    const lead = s.match(LEADING_ISO)
    if (lead) t = Date.parse(lead[0])
  }
  return Number.isFinite(t) && t > 0 ? t : undefined
}

/** Said to the caller when an `until`/`when` has no time that can be read,
 *  so the default due time is not a silent one (#3579). */
const unreadTime = (v: string | undefined, dueAt: number | undefined) =>
  v && !dueAt ? ` (no time could be read from "${clip(v, 60)}", so the default due time applies)` : ""

/** The state line the registry put on the end of an answer. */
const STATE_TRAILER = /(?:^|\n+)[ \t]*\[job (?:state|stalled)\][^\n]*$/i

/** The answer with its state on the first line, where no clip cuts it. */
function stateFirst(text: string, callee: string, state: EndState): string {
  const line = state.state === "stalled" ? stalledLine(callee) : `[Job state] ${describeJobState(state)}`
  const body = text.trimEnd().replace(STATE_TRAILER, "").trim()
  return body && body !== "(empty answer)" ? `${line}\n\n${body}` : line
}

/**
 * The outcome of a delegation from how the callee's run ended. A run that
 * stated its job continues, waits or is blocked, or stated nothing even
 * when asked (stalled), is not "done" (#1861). `said`: what the run said
 * it waits for with agentx_waiting (markWaiting). `peer`: the answer came
 * back as text from another node, so its state is read from its last lines.
 * `wrote`: the callee already wrote to the caller during the work
 * (relayReply).
 *
 * An empty answer is an error only when nothing else was said (#2007 B3):
 * no job state, no agentx_waiting, nothing written to the caller. A callee
 * that said any of those ended empty on purpose.
 */
export function resultOfRun(r: CalleeRun, o: { callee: string; said?: Waiting; peer?: boolean; wrote?: boolean }): DelegationResult {
  if (r.error) return { status: "error", text: r.error }
  const text = r.content || "(empty answer)"
  const state = r.jobState ?? (o.peer ? endStateInAnswer(r.content) : null) ?? undefined
  if (!r.content?.trim() && !state && !o.said && !o.wrote) return { status: "error", text: `empty answer from ${o.callee}` }
  if (o.said) return { status: "waiting", text, waiting: o.said, ...(state?.state === "waiting" ? { state } : {}) }
  if (!state) return { status: "done", text }
  switch (state.state) {
    // A long answer is clipped on its way back: keep the proof in sight.
    case "done": return { status: "done", text: text.length > FALLBACK_CLIP ? stateFirst(text, o.callee, state) : text, state }
    case "waiting": {
      const dueAt = dueOf(state.until)
      return { status: "waiting", text: stateFirst(text, o.callee, state), waiting: { on: clip(state.on, 300) + unreadTime(state.until, dueAt), ...(dueAt ? { dueAt } : {}) }, state }
    }
    case "continue": {
      const dueAt = dueOf(state.when)
      return { status: "waiting", text: stateFirst(text, o.callee, state), waiting: { on: clip(`${o.callee} to carry on: ${state.left}`, 300) + unreadTime(state.when, dueAt), ...(dueAt ? { dueAt } : {}) }, state }
    }
    default: return { status: "error", text: stateFirst(text, o.callee, state), state }
  }
}

const whenText = (ms: number) => new Date(ms).toISOString().slice(0, 16).replace("T", " ") + " UTC"

export interface InjectedTurn {
  agentId: string
  message: string
  context: Record<string, unknown>
}

export interface DelegationDeps {
  /** Run the callee on this node. `onStart` gets the running task id. */
  runLocal(
    callee: string,
    message: string,
    context: Record<string, unknown>,
    opts: {
      timeoutMs: number
      onStart: (runId: string) => void
      extras?: Record<string, unknown>
      /** Continue the callee's session from this chat of its own, the
       *  last run on the same home (#1100), instead of a fresh one. */
      resumeFrom?: Array<{ channel: string; chatId: string }>
      /** The resume is a topic resume (#2010, topicSessions on): only then
       *  does the new chat keep a pointer to its source chat. */
      topic?: true
      /** How long the run may wait for a free slot of a busy callee
       *  (registry.execute's slotWaitMs). */
      slotWaitMs?: number
      /** The shortage a machine alert reports (#3901, AgentTask.machineAlert). */
      alert?: string
      /** Read once the run may start (after its home lease, #2084), in
       *  place of `resumeFrom`: by then the run ahead on the home ended,
       *  so its session is free to continue. */
      resumeLater?: () => Array<{ channel: string; chatId: string }>
      /** Aborted at the delegation's time limit: a run still waiting for
       *  its home or a slot leaves the line and never starts (#2084). */
      signal?: AbortSignal
    },
  ): Promise<CalleeRun>
  /** True when a local run of `callee` on this named home will hold the
   *  registry's home lease (#2084), which then waits for the run ahead.
   *  Absent or false: the hand-off waits for it here, as before. */
  leasesHome?(callee: string, home: string): boolean
  /** Run the callee on a mesh peer and return its answer text. */
  runPeer(
    peer: string,
    callee: string,
    message: string,
    context: Record<string, unknown>,
    /** No senderAgentId for a caller that names no agent ("?"). */
    opts: { timeoutMs: number; senderAgentId?: string },
  ): Promise<string>
  /** Stop a local callee run that went past the timeout. */
  cancelLocal?(runId: string, reason: string): void
  /** This node's id (config.node.id), put on a callee's parent link so a
   *  peer's run names the machine its parent runs on (#2145). */
  nodeId?: string
  /** Run one turn for the caller (registry.execute). */
  injectTurn(turn: InjectedTurn): Promise<{ content: string; error?: string; midTurnDelivered?: boolean }>
  /** True while the caller is mid-turn on this chat. */
  isChatBusy(agentId: string, channel: string, chatId: string): boolean
  /** Can a reply on this channel reach the person? */
  canDeliver(channel: string): boolean
  /** Send the caller's reply to the person. `record` asks for it to be
   *  added to the session too (only for text the turn itself did not
   *  produce). `taskId` and `outcome` let a channel that keeps its own
   *  thread (the phone app) file the reply under the right delegation. */
  deliver(msg: {
    channel: string
    chatId: string
    text: string
    /** Absent only for a deliver row whose request named no agent. */
    agentId?: string
    accountId?: string
    record: boolean
    taskId: string
    /** "error" when the reply is the plain report of a failed delegation. */
    outcome: "done" | "error"
    /** The caller's answer in the conversation (true), or a notice (#1892). */
    countsAsReply?: boolean
  }): Promise<void>
  log(msg: string): void
  /** Told when a delegation starts and how it ends (open requests, #356).
   *  Errors thrown here are the listener's to handle. */
  onStarted?(record: DelegationRecord): void
  /** How long a "continue" end with no due time keeps its join key
   *  (#2007 Q6). Default CONTINUE_JOIN_MS. */
  continueJoinMs?: number
  onDone?(record: DelegationRecord, result: DelegationResult): void
  /** A line added to the callback message, e.g. how to close the open
   *  request this delegation belongs to. */
  callbackNote?(record: DelegationRecord, result: DelegationResult): string | undefined
  /** The callback turn was stopped by a restart and its one re-run failed
   *  too: the person got the short notice; note it on the open request.
   *  Errors thrown here are the listener's to handle. */
  onRelayFailed?(record: DelegationRecord, result: DelegationResult, reason: string): void
  /** The answer to an agent's own send (kind "send", no person waits):
   *  true when it was kept for the agent's next run instead of a callback
   *  turn of its own (requests/wake-gate.ts, #2891 C). */
  holdResult?(record: DelegationRecord, message: string, failed: boolean): boolean
  /** Default true: a callback turn a restart stopped before it answered
   *  (`registry-stop`, empty reply) runs once more after the next start. */
  requeueRelayOnRestart?: boolean
  /** On (#2467): a local hand-off a restart stopped, or one still open
   *  when this process starts, is sent to its callee once more after boot
   *  instead of ending as error or lost. Needs the table. Absent: off. */
  resendAfterRestart?: boolean
  /** On (#2467 item 2): a local hand-off whose callee run failed on a
   *  usage limit stays open and is sent again after the limit resets, up
   *  to MAX_LIMIT_HOLDS times, instead of ending as an error. Needs the
   *  table. Absent: off. */
  holdOnUsageLimit?: boolean
  /** The longest a hand-off is held for a usage limit (ms); a reset
   *  further away ends it as an error, as before. */
  limitHoldMaxMs?: number
  /** A hand-off was held for its callee's usage limit (#2467 item 2):
   *  tell the caller once, with a notice on its next run. */
  holdNotice?(rec: DelegationRecord, text: string): void
  /** On (#3122 AC1): a local hand-off its callee could not start because
   *  every slot was busy waits in the hand-off queue and is sent again
   *  once the callee has a free slot, instead of ending as an error. The
   *  registry then keeps no notice of it. Needs the table. Absent: off. */
  holdWhenBusy?: boolean
  /** A queued hand-off not started this long after it was sent wakes its
   *  sender once (holdNotice). Default DEFAULT_BUSY_DUE_MS. */
  busyDueMs?: number
  /** The longest a hand-off waits in the queue; past it, it ends as an
   *  error. Default DEFAULT_BUSY_HOLD_MAX_MS. */
  busyHoldMaxMs?: number
  /** How often a queued hand-off checks its callee. Default BUSY_RECHECK_MS. */
  busyRecheckMs?: number
  /** True when the callee has a free slot now. Absent: sent again at each
   *  recheck, and the registry waits for the slot as usual. `alert`: the
   *  slot of its machine alerts (#3901). */
  calleeFree?(callee: string, alert?: boolean): boolean
  /** On (#3122 AC2), in ms: a local hand-off that ended waiting and is
   *  past its due time, or this long after it ended when it named none,
   *  wakes its callee (the owner of the wait); still waiting this long
   *  after that, it wakes its caller. 0 or absent: off. Needs the table. */
  waitingWakeMs?: number
  /** Wake an agent of this machine with a notice (its next run, or a run
   *  of its own). False when there is no such agent. */
  wakeAgent?(agentId: string, from: string, text: string): boolean
  /** One owner per home (#2467 item 7): the most agents that may act on
   *  one home in a day before a hand-off there names its one owner to the
   *  callee. 0 or absent: off. Needs the table. */
  homeAgentLimit?: number
  /** Who holds the home's lease now (#2150, `coord_leases`): named in the
   *  crowded-home note. Advisory; absent or failing: not named. */
  homeHolders?(home: string): string[]
  /** Upper bound for one delegation, start to answer. */
  timeoutMs: number
  /** Default true: a person-started delegation goes async on its own. */
  asyncWhenHuman?: boolean
  /** How long a callback waits for the caller's chat to be free. */
  busyWaitMs?: number
  pollMs?: number
  /** How long after a callee's run on a home ended a new delegation on
   *  that home still continues its session (#1100). Default 12 h. */
  sameHomeMs?: number
  /** The same for work with no home (#1749): a callee asked again from the
   *  same caller chat continues its last run from there. Default 2 h. */
  sameChatMs?: number
  /** How long a finished delegation's callback waits for the other
   *  delegations still running from the same caller chat, so their
   *  answers come back as one turn (#1749). Default 0: only answers
   *  already in are joined. */
  coalesceMs?: number
  /** The hand-off journal in the jobs database (#1861): what is still out
   *  and what callback is held are read back from it at start. Absent: a
   *  node with no database keeps hand-offs in memory only. */
  store?: HandoffStore | null
  now?: () => number
  /** A `none` row of a named sender agent ended (#2007 C7): tell it, with
   *  a notice on its next run (agents/notices.ts). */
  notify?(rec: DelegationRecord, result: DelegationResult): void
  /** How long a sender's last ended run stays the session its next send
   *  continues (the implicit per-sender key, #2007 piece 2). Default: the
   *  session stale window (DEFAULT_STALE_SESSION_MINUTES). */
  senderKeyMs?: number
  /** Topic sessions (#2010): a hand-off with no named home whose message
   *  names exactly one issue or merge request continues the callee's last
   *  run on it, while that run's prompt cache is still warm. Off (default):
   *  only the line "would continue <chat> on <topic>" is logged. */
  topicSessions?: boolean
  /** How long after a topic run ended its session is still warm enough to
   *  continue (session.resumeGate.cacheTtlMinutes). Default CACHE_TTL_MS. */
  topicWarmMs?: number
}

/** The topic of a hand-off with no named home (#2010): the one issue or
 *  merge request its message names, or undefined when it names none or
 *  several (a wrong match costs more than one missed resume). */
export function topicOf(message: string | null | undefined): string | undefined {
  const refs = homeRefsOf(message)
  return refs.length === 1 ? refs[0] : undefined
}

/** How every callback message starts. A turn whose message starts with
 *  this is the relay of a delegation's result to the person. */
export const DELEGATION_RESULT_MARKER = "[agentx:delegation-result"

/** Is this turn message the relay of a delegation result? */
export function isDelegationRelay(message: string | null | undefined): boolean {
  return typeof message === "string" && message.startsWith(DELEGATION_RESULT_MARKER)
}

/** Did a restart stop this turn before it answered? The process registry
 *  stops every live turn with the reason `registry-stop` on shutdown.
 *  Such a relay is re-run once (retro:01M4BZCSM8P9NSFBR2BC2JAJHH, #846). */
export function stoppedByRestart(resp: { content: string; error?: string }): boolean {
  // Also a turn the node queue refused at the switch before it started
  // (#2436): an upgrade's start hold keeps callbacks waiting until then.
  return !!resp.error && /\bregistry-stop\b|not started: the daemon is restarting/.test(resp.error) && resp.content.trim().length === 0
}

/** A send from a callback turn this many hops deep is not called back
 *  again: it goes out as a plain send (#1100). */
export const MAX_SEND_DEPTH = 4

/** How many called-back hops led to this turn: a callback turn carries it
 *  in `delegation.depth`, the callee of a send in `sendDepth`. */
export function callbackDepthOf(ctx: Record<string, unknown> | undefined | null): number {
  const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? Math.floor(v) : 0)
  return Math.max(n((ctx?.delegation as { depth?: unknown } | undefined)?.depth), n(ctx?.sendDepth))
}

/** A /task body whose top-level `sendDepth` (a mesh peer's plain
 *  /send/agent, #1100) joins its `context`, where callbackDepthOf reads
 *  it. The larger count wins. Returns the context to use, or the body's own. */
export function contextWithSendDepth(body: Record<string, unknown>): Record<string, unknown> | undefined {
  const ctx = body.context && typeof body.context === "object" ? body.context as Record<string, unknown> : undefined
  const top = callbackDepthOf({ sendDepth: body.sendDepth })
  if (!top || callbackDepthOf(ctx) >= top) return ctx
  return { ...(ctx ?? {}), sendDepth: top }
}

/** The delegation a callee's chat belongs to (`a2a:<caller>:<callee>:<dlg-id>`). */
export function delegationIdOfChat(chatId: string | undefined | null): string | null {
  const m = typeof chatId === "string" ? /^a2a:[^:]+:[^:]+:(dlg-[A-Za-z0-9-]+)$/.exec(chatId) : null
  return m ? m[1] : null
}

const REQUEST_CLIP = 500
const RESULT_CLIP = 12_000
/** The answer as a person reads it when the caller wrote no summary. */
const FALLBACK_CLIP = 3500

function clip(s: string, n: number): string {
  return s.length > n ? s.slice(0, n - 1) + "…" : s
}

/** Whether a stored request may have been cut by clip(s, REQUEST_CLIP). */
function wasClipped(request: string): boolean {
  return request.length >= REQUEST_CLIP && request.endsWith("…")
}

/** The parts of the caller's context the callback turn needs. Bulky or
 *  one-off fields (history, media, reply-to text) stay behind. */
export function originOf(ctx: Record<string, unknown>): DelegationOrigin | null {
  const channel = typeof ctx.channel === "string" ? ctx.channel : ""
  const chatId = typeof ctx.chatId === "string" && ctx.chatId
    ? ctx.chatId
    : typeof ctx.group === "string" ? ctx.group : ""
  if (!channel || !chatId) return null
  const o: DelegationOrigin = { channel, chatId }
  if (typeof ctx.group === "string") o.group = ctx.group
  if (typeof ctx.accountId === "string") o.accountId = ctx.accountId
  if (ctx.channelMeta && typeof ctx.channelMeta === "object") o.channelMeta = ctx.channelMeta
  if (typeof ctx.runbookPath === "string") o.runbookPath = ctx.runbookPath
  if (Array.isArray(ctx.runbookFiles)) o.runbookFiles = ctx.runbookFiles.filter((f): f is string => typeof f === "string")
  return o
}

/** The message the caller receives as its new turn. `reply`: the callee
 *  wrote to the caller itself while it works, rather than ending its run.
 *  `wrote`: this is the end of a run that already wrote to the caller. */
export function buildCallbackMessage(rec: DelegationRecord, result: DelegationResult, opts: { reply?: boolean; wrote?: boolean } = {}): string {
  const who = rec.peer ? `${rec.callee} on ${rec.peer}` : rec.callee
  const w = result.waiting
  const waitWords = w ? `${w.on}${w.dueAt ? `, expected by ${whenText(w.dueAt)}` : ""}` : ""
  const st = result.state
  const outcome = opts.reply ? `answered (${rec.callee} sent this to you itself)` : {
    done: "finished",
    waiting: st?.state === "continue"
      ? `is NOT finished: ${rec.callee} ended its run with work left${w?.dueAt ? `, to carry on by ${whenText(w.dueAt)}` : ""}`
      : `is NOT finished: ${rec.callee} ended its run to wait for ${waitWords || "something"}`,
    error: st?.state === "blocked"
      ? `is NOT finished: ${rec.callee} says it is blocked`
      : st?.state === "stalled"
        ? `is NOT finished: ${rec.callee} ended its run without saying whether it is done, and gave no state when asked`
        : "failed",
    timeout: "did not answer in time",
    lost: "was lost (this machine restarted before the answer came back)",
  }[result.status]
  const ok = result.status === "done" || result.status === "waiting"
  if (result.status === "waiting" && !opts.reply) {
    const nextWait = rec.kind === "send"
      ? "Do not count it as done. Carry on with what does not depend on it. If it is still not finished when it is due, you will be told."
      : "Tell the person it is under way and what it waits for. Do not say it is done."
    return [
      `${DELEGATION_RESULT_MARKER} task=${rec.id} from=${rec.callee}${rec.peer ? ` peer=${rec.peer}` : ""} status=waiting]`,
      `Earlier in this conversation you asked ${who} to help. That work ${outcome}.`,
      ...(opts.wrote ? [`${rec.callee} already wrote to you during the work; this is how its run ended.`] : []),
      "",
      "What you asked:",
      rec.request,
      "",
      `${who} said:`,
      clip(result.text, RESULT_CLIP),
      "",
      nextWait,
    ].join("\n")
  }
  // A send no person waits on: the asking agent acts on the answer here,
  // in the conversation the ask came from (#1100).
  const next = rec.kind === "send"
    ? ok
      ? "Act on it here, in the work you asked for it: carry on, or pass it to whoever waits on it. Nothing is sent anywhere unless you send it."
      : `Decide now, in this conversation, and do one: resume it (ask ${rec.callee} again and say what is already done), split it into smaller asks, or drop it and tell whoever waits on it. Do not leave it unsaid.`
    : ok
      ? "Tell the person what came back, in your own words, and act on it if they asked you to."
      : "Tell the person it did not work and what they can do next. Do not retry on your own unless they asked you to."
  return [
    `${DELEGATION_RESULT_MARKER} task=${rec.id} from=${rec.callee}${rec.peer ? ` peer=${rec.peer}` : ""} status=${opts.reply ? "reply" : result.status}]`,
    `Earlier in this conversation you asked ${who} to help. That work ${outcome}.`,
    ...(opts.wrote ? [`${rec.callee} already wrote to you during the work; this is how its run ended. Do not act twice on what it already told you.`] : []),
    "",
    "What you asked:",
    rec.request,
    "",
    ok ? `${who} answered:` : "Details:",
    clip(result.text, RESULT_CLIP),
    "",
    next,
  ].join("\n")
}

/** What the person sees when the caller could not write its own summary. */
export function fallbackReply(rec: DelegationRecord, result: DelegationResult): string {
  const who = rec.peer ? `${rec.callee} on ${rec.peer}` : rec.callee
  if (result.status === "done") return `${who} finished:\n\n${clip(result.text, FALLBACK_CLIP)}`
  if (result.state?.state === "continue") return `${who} is not finished yet; it has work left:\n\n${clip(result.text, FALLBACK_CLIP)}`
  if (result.status === "waiting") return `${who} is not finished yet; it is waiting for ${result.waiting?.on ?? "something"}:\n\n${clip(result.text, FALLBACK_CLIP)}`
  if (result.state?.state === "blocked") return `${who} is not finished; it says it is blocked:\n\n${clip(result.text, FALLBACK_CLIP)}`
  if (result.state?.state === "stalled") return `${who} did not say whether the work is done. Treat it as stalled:\n\n${clip(result.text, FALLBACK_CLIP)}`
  return `The request to ${who} did not complete (${result.status}): ${clip(result.text, 500)}`
}

/** What the person sees when the callback turn was stopped by a restart
 *  and its one re-run did not answer either. */
export function relayFailureNotice(rec: DelegationRecord, result: DelegationResult): string {
  const who = rec.peer ? `${rec.callee} on ${rec.peer}` : rec.callee
  return `${rec.caller} could not pass on the answer from ${who} (${result.status}) because of a restart. Ask ${rec.caller} for it again. Ref: ${rec.id}`
}

/** A callback turn a restart stopped, waiting for its one re-run. */
interface HeldRelay {
  record: DelegationRecord
  result: DelegationResult
  /** 1: stopped once, re-run on the next start. 2: the re-run has begun;
   *  if it is stopped too, the next start sends the notice instead. */
  attempt: number
  /** It passed on a message the callee wrote (relayReply), not its end. */
  reply?: boolean
  /** The end of a run that already wrote to the caller. */
  wrote?: boolean
  /** Its callback turn never started before the restart (#1861). */
  pending?: boolean
}

/** One answer a callback turn passes on. `reply`: a message the callee
 *  wrote while it works (relayReply). `wrote`: the end of a run that
 *  already wrote to the caller. */
interface CallbackItem {
  rec: DelegationRecord
  result: DelegationResult
  reply?: boolean
  wrote?: boolean
}

interface CallbackBatch {
  items: CallbackItem[]
  startedAt: number
  done: Promise<void>
}

/** Answers batch per caller chat, and an agent's sends apart from the
 *  delegations a person started (they are told different things). */
function batchKeyOf(rec: DelegationRecord): string {
  return `${rec.caller}\u0000${rec.origin.channel}\u0000${rec.origin.chatId}\u0000${rec.kind ?? ""}`
}

/** Does a run's final answer add nothing to what the callee already wrote
 *  to its caller? True when at least REPEAT_SHARE of its words are in what
 *  was written. A progress note ("on it") followed by the real result
 *  still comes back. Measured on 60 such ends (2026-11-05..07): the
 *  caller answered "nothing new" to nearly all, at shares 0.15 to 0.90. */
export function repeatsWritten(finalText: string, written: string[]): boolean {
  const words = (t: string) => new Set(t.toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}._/#-]*/gu) ?? [])
  const fin = words(finalText)
  if (fin.size === 0) return true
  const seen = words(written.join("\n"))
  let shared = 0
  for (const w of fin) if (seen.has(w)) shared++
  return shared / fin.size >= REPEAT_SHARE
}
/** Share of the final answer's words already written for it to count as a repeat. */
export const REPEAT_SHARE = 0.5

/** How long after a "continue" end with no due time a resend still joins
 *  that hand-off (#2007 Q6): the job wake's grace for a woken run to start
 *  (jobs/wake.ts, graceMinutes 10). The daemon fills continueJoinMs from
 *  requests.jobs.wake.graceMinutes, so the two cannot drift (#2042). */
export const CONTINUE_JOIN_MS = 10 * 60_000

function sha(...parts: string[]): string {
  const h = createHash("sha256")
  for (const p of parts) h.update(p).update("\u0000")
  return h.digest("hex")
}

/** The join key (#2007 B1, B2): caller, callee and home; the caller's
 *  chat; the full message, not the clip the row keeps. Hashes only, so
 *  the key never holds the text or the chat. The chat is its own part, so
 *  the same text from another chat can be found (sameTextPattern). */
export function joinKey(o: { caller: string; callee: string; home?: string; origin: Pick<DelegationOrigin, "channel" | "chatId">; message: string }): string {
  return `j1:${sha(o.caller, o.callee, o.home ?? "").slice(0, 24)}:${sha(o.origin.channel, o.origin.chatId).slice(0, 24)}:${sha(o.message)}`
}

/** The caller a deliver row names when the request named no agent. */
export const UNNAMED_CALLER = "?"

/** The callee as the join key counts it: a deliver row (#2007 S5) names
 *  its peer too, since "default" on one peer is not "default" on another. */
function keyCallee(o: { callee: string; peer?: string; wayHome?: WayHome }): string {
  return o.wayHome === "deliver" && o.peer ? `${o.callee}@${o.peer}` : o.callee
}

/** The LIKE pattern of a key with its chat part left open. */
function sameTextPattern(key: string): string {
  const [v, pair, , text] = key.split(":")
  return `${v}:${pair}:%:${text}`
}

export class DelegationManager {
  private pendingById = new Map<string, DelegationRecord>()
  private recent: Array<{ id: string; caller: string; callee: string; peer?: string; status: DelegationStatus | "running"; startedAt: number; endedAt?: number; origin?: DelegationOrigin; depth?: number; callerRun?: string; calleeRun?: string; request?: string }> = []
  /** One callback at a time per caller chat, in completion order. */
  private chains = new Map<string, Promise<void>>()
  /** Per caller chat, the answers waiting for a callback that has not
   *  started yet (queueCallback). */
  private batches = new Map<string, CallbackBatch>()
  private timers = new Map<string, ReturnType<typeof setTimeout>>()
  private localRuns = new Map<string, string>()
  /** Callback turns a restart stopped, and answers back whose callback
   *  turn never started before it (`pending`, #1861), by task id (see
   *  HeldRelay). */
  private heldRelays = new Map<string, HeldRelay>()
  /** Delegations whose callee said its run ends to wait (markWaiting). */
  private waiting = new Map<string, Waiting>()
  /** Delegations whose callee already wrote to the caller (relayReply),
   *  with what it wrote: an end that only repeats it is not called back. */
  private answered = new Map<string, string[]>()
  /** Per callee and home (#1100): the chat of its last run there, and
   *  that run while it is still going. In memory: a restart starts over. */
  private homes = new Map<string, { chats: Array<{ channel: string; chatId: string }>; taskId: string; running: Promise<void> | null; endedAt: number | null; implicit: boolean; sender?: true; topic?: true }>()
  /** Callee chats with a same-home run going right now: never continued. */
  private busyChats = new Set<string>()
  /** Starts whose text was already open from another chat of the same
   *  caller (#2007 B2): the accepted cost, counted since this process began. */
  private sameTextCount = 0
  /** Sends from one sender to one callee that came while its last run there
   *  was still going (#2007 C5): before piece 2 they were offered to that
   *  run mid-turn; now each starts beside it. Counted since this process
   *  began; no store. */
  private midTurnCount = 0
  /** Hand-offs sent again after a restart (#2467), since this process
   *  began. No store. */
  private resentCount = 0
  /** Crowded homes (#2467 item 7): when each was last logged, so the
   *  warning is logged once a day per home, and how many hand-offs were
   *  told of an owner since this process began. No store. */
  private crowdedLogged = new Map<string, number>()
  private crowdedCount = 0
  /** Hand-offs held for a usage limit (#2467 item 2): holds so far, and
   *  the timer that sends each again. In memory: a restart sends an open
   *  one again at boot (resendAfterBoot). */
  private limitHolds = new Map<string, number>()
  private holdTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private heldCount = 0
  /** Hand-offs queued for a busy callee (#3122 AC1): when each was first
   *  queued and whether its sender was told it is past due. The timer is
   *  in holdTimers. In memory: a restart sends an open one again at boot
   *  (resendAfterBoot). */
  private busyHolds = new Map<string, { since: number; told: boolean }>()
  private busyHeldCount = 0
  private readonly now: () => number
  private readonly store: HandoffStore | null

  /** When this process began: the waiting check's cut-off (#3125). */
  private readonly bootAt: number

  constructor(private deps: DelegationDeps) {
    this.now = deps.now ?? Date.now
    this.bootAt = this.now()
    this.store = deps.store ?? null
    // Without the table, nothing is read back: memory only (#1861).
    if (this.store) this.load(this.store)
    if (this.store && (deps.waitingWakeMs ?? 0) > 0 && deps.wakeAgent) {
      this.sweepTimer = setInterval(() => { this.sweepWaiting() }, WAITING_SWEEP_MS)
      ;(this.sweepTimer as any).unref?.()
    }
  }

  private sweepTimer: ReturnType<typeof setInterval> | null = null

  /**
   * Wake the owner of every hand-off that ended waiting and is past its
   * due time, or `waitingWakeMs` after it ended when it named none (#3122
   * AC2): its callee, who waits. Still waiting `waitingWakeMs` after that,
   * the second miss goes to its caller, who sent it. Each once; a row the
   * work moved on from (a later hand-off on its home) is left alone. A
   * "continue" row is the job wake's (jobs/wake.ts), not this check's.
   *
   * No flood after an upgrade or a restart (#3125): a row never woken whose
   * owner wake was due more than `waitingWakeMs` before this process began
   * is marked seen and wakes nobody; it ended before this check ran, or
   * while the daemon was down long enough that the work has its own life.
   * One check wakes one agent for at most WAITING_WAKE_PER_AGENT rows, each
   * with its own notice; the rest are noted woken and listed in one summary
   * notice to that agent. Returns how many rows were woken.
   */
  sweepWaiting(): number {
    const every = this.deps.waitingWakeMs ?? 0
    if (every <= 0 || !this.store || !this.deps.wakeAgent) return 0
    const now = this.now()
    const rows = this.journal("read the waiting hand-offs", (s) => s.waitingRows(now - WAITING_WAKE_WINDOW_MS), [])
    let woken = 0
    const perAgent = new Map<string, number>()
    const over = new Map<string, string[]>()
    for (const r of rows) {
      if (r.kind === "continue") continue
      const due = r.dueAt ?? r.endedAt + every
      const owner = r.wakes === 0
      if (owner && due < this.bootAt - every) {
        this.journal("mark an old waiting hand-off seen", (s) => s.markSeen(r.id, now), false)
        continue
      }
      if (owner ? now < due : now < (r.wokenAt ?? due) + every) continue
      if (!this.journal("note the wake", (s) => s.markWoken(r.id, r.wakes + 1, now), false)) continue
      const to = owner ? r.callee : r.caller
      const n = (perAgent.get(to) ?? 0) + 1
      perAgent.set(to, n)
      if (n > WAITING_WAKE_PER_AGENT) {
        over.set(to, [...(over.get(to) ?? []), r.id])
        continue
      }
      const on = r.on ? `"${clip(r.on, 200)}"` : "something"
      const where = r.home ? ` on ${r.home}` : ""
      const text = owner
        ? `Your hand-off ${r.id} from ${r.caller}${where} ended waiting on ${on}, due ${whenText(due)}. It is past due and nothing has moved on it. Do the next step now, or say the new state (agentx_waiting with a due time). If it is not yours, hand it to its owner.`
        : `Your hand-off ${r.id} to ${r.callee}${where} is still waiting on ${on}, due ${whenText(due)}. ${r.callee} was woken at ${whenText(r.wokenAt ?? due)} and nothing has moved since. Decide the next step: chase it, give it to another agent, or tell the owner.`
      let sent = false
      try { sent = this.deps.wakeAgent(to, owner ? r.caller : r.callee, text) } catch (e: any) {
        this.deps.log(`[delegation ${r.id}] could not wake ${to}: ${e?.message ?? e}`)
      }
      this.deps.log(`[delegation ${r.id}] waiting past due${where}; ${owner ? "owner" : "sender"} ${to} ${sent ? "woken" : "not on this machine, not woken"}`)
      if (sent) {
        woken++
        emitSignal({ kind: "handoff_waiting_past_due", agentId: to, ref: r.id, detail: `waiting past due (${owner ? "first miss, owner" : "second miss, sender"})` })
      }
    }
    for (const [to, ids] of over) {
      const shown = ids.slice(0, 20).join(", ")
      const text = `${ids.length} more of your hand-offs are waiting past due and nothing has moved on them: ${shown}${ids.length > 20 ? `, and ${ids.length - 20} more` : ""}. GET /a2a/delegations lists them. For each, do the next step, say the new state (agentx_waiting with a due time), or hand it to its owner.`
      let sent = false
      try { sent = this.deps.wakeAgent(to, "agentx", text) } catch (e: any) {
        this.deps.log(`[delegation] could not wake ${to}: ${e?.message ?? e}`)
      }
      this.deps.log(`[delegation] ${ids.length} more waiting past due for ${to}, one summary; ${sent ? "woken" : "not on this machine, not woken"}`)
      if (sent) {
        woken += ids.length
        emitSignal({ kind: "handoff_waiting_past_due", agentId: to, ref: ids[0], detail: `waiting past due (summary of ${ids.length})` })
      }
    }
    return woken
  }

  /**
   * Decide whether a delegation from this caller turn goes the callback
   * way. `asyncFlag` is the request's own `async` field: false always
   * keeps it synchronous, true asks for a callback from a root turn that
   * is not a person's (a cron, say), and absent means "only when a person
   * started it". Inside a delegation nothing goes async, whatever the
   * flag: a delegated hop has a caller waiting on its answer, and a
   * callback turn must not start a chain of callbacks.
   */
  shouldCallback(caller: CallerTurn | null, asyncFlag?: boolean): boolean {
    if (asyncFlag === false || !caller) return false
    if (isInsideDelegation(caller.context)) return false
    if (!originOf(caller.context)) return false
    if (asyncFlag === true) return true
    if (this.deps.asyncWhenHuman === false) return false
    return isHumanFacingTurn(caller.context) && this.deps.canDeliver(String(caller.context.channel))
  }

  /**
   * An agent's send_agent that `shouldCallback` turned down (#1100): no
   * person waits on it, but the asking agent does. Its answer, failure or
   * timeout comes back as a turn in the asking agent's own chat, instead
   * of only into a log. Inside a delegation too: that turn's chat is
   * where its work lives. Not past MAX_SEND_DEPTH callback hops.
   */
  shouldCallbackSend(caller: CallerTurn | null): boolean {
    const origin = caller ? originOf(caller.context) : null
    if (!caller || !origin) return false
    // Never from a person's chat (a callback or watcher turn there): what
    // the agent says to the answer is for its work, not for the person,
    // and a reply, a fallback or a queue flush there would reach them.
    if (HUMAN_CHANNELS.has(origin.channel) || this.deps.canDeliver(origin.channel)) return false
    return callbackDepthOf(caller.context) < MAX_SEND_DEPTH
  }

  /** The pending delegation a callee's message to its caller answers:
   *  the callee writes from the delegation's own chat, to the agent that
   *  asked. Null for anything else. Local callees only. */
  replyTarget(from: { agentId?: string; chatId?: string }, to: string): DelegationRecord | null {
    const id = delegationIdOfChat(from.chatId)
    const rec = id ? this.pendingById.get(id) : undefined
    // Only an agent's send: a delegation a person started keeps its own
    // way back to that person.
    if (!rec || rec.kind !== "send" || rec.peer || rec.wayHome || rec.callee !== from.agentId || rec.caller !== to) return null
    return rec
  }

  /** The callee wrote to its caller while it works: that message goes to
   *  the caller's chat for this delegation, as a callback turn. The
   *  delegation's own end is still called back: what the callee wrote may
   *  only have been a progress note. */
  relayReply(rec: DelegationRecord, text: string): void {
    this.answered.set(rec.id, [...(this.answered.get(rec.id) ?? []), text])
    this.deps.log(`[delegation ${rec.id}] ${rec.callee} wrote to ${rec.caller}; passed to ${rec.origin.channel}:${rec.origin.chatId}`)
    void this.enqueue(rec, () => this.callback([{ rec, result: { status: "done", text }, reply: true }]))
  }

  /** Launch the callee in the background and return its task id. */
  start(opts: {
    caller: CallerTurn
    callee: string
    peer?: string
    message: string
    /** Context for the callee's run; a2a defaults fill the gaps. */
    calleeContext?: Record<string, unknown>
    /** Passed to runLocal untouched (e.g. the intent-ledger ref). */
    extras?: Record<string, unknown>
    /** "send": see shouldCallbackSend. */
    kind?: "send"
    /** Upper bound for this one, instead of the default. */
    timeoutMs?: number
    /** The issue or merge request the work is about (#1100). A local
     *  callee already on the same home finishes first; this one then
     *  resumes that session instead of starting beside it. */
    home?: string
    /** What the work is called, as the sender wrote it (#2555). */
    headline?: string
    /** "deliver" (#2007 S5): `caller.context` is the chat the request
     *  named; the answer goes there as it is, with no callback turn.
     *  "none" (#2007 piece 2): an agent caller with no turn to call back
     *  (`caller.context` may be empty: the root is built from the agent
     *  id); the row is read by its id, a named sender gets a notice. */
    wayHome?: WayHome
    /** The call that does the work, instead of runLocal or runPeer: the
     *  /mesh/task async peer call, made exactly as before this row. */
    run?: () => Promise<string>
    /** Passed to runLocal: how long a busy callee's slot may be waited for
     *  (a none send keeps the queued send's wait, #1258). */
    slotWaitMs?: number
    /** Passed to runLocal: the shortage a machine alert reports (#3901).
     *  Not in `calleeContext`, which a caller of /task writes itself. */
    alert?: string
  }): { taskId: string; record: DelegationRecord; duplicate?: true; carried?: true } {
    const origin = opts.wayHome === "none" ? NONE_ORIGIN : originOf(opts.caller.context)
    if (!origin) throw new Error("caller turn has no channel/chatId to call back to")
    const id = `dlg-${this.now().toString(36)}-${randomBytes(4).toString("hex")}`
    const root = withOriginId(rootInitiatorOf(opts.caller.context as any, opts.caller.agentId))
    const taskType = taskTypeOf(opts.calleeContext)
    const depth = callbackDepthOf(opts.caller.context)
    const home = normalizeHome(opts.home)
    // One run per message (#2007 piece 3): the same message from the same
    // chat, on the same home, joins the one still open.
    // A labelled "?" sender (#2007 review item 2) is its own caller here.
    const keyCaller = keyCallerOf(opts.caller.agentId, senderLabelOf(opts.caller.agentId, opts.caller.context))
    const key = this.store ? joinKey({ caller: keyCaller, callee: keyCallee(opts), home, origin, message: opts.message }) : undefined
    const record: DelegationRecord = {
      id,
      caller: opts.caller.agentId,
      callee: opts.callee,
      ...(opts.peer ? { peer: opts.peer } : {}),
      request: clip(opts.message, REQUEST_CLIP),
      origin,
      root,
      startedAt: this.now(),
      ...(taskType ? { taskType } : {}),
      ...(opts.kind ? { kind: opts.kind } : {}),
      ...(depth ? { depth } : {}),
      ...(home ? { home } : {}),
      ...(opts.headline ? { headline: clip(opts.headline, 200) } : {}),
      ...(key ? { joinKey: key } : {}),
      ...(opts.caller.requestId ? { requestId: opts.caller.requestId } : {}),
      ...(opts.wayHome ? { wayHome: opts.wayHome } : {}),
      // A local run this node starts itself can be sent again after a
      // restart (#2467): never a peer's, nor a call made by `run`.
      ...((this.deps.resendAfterRestart || this.deps.holdOnUsageLimit || this.deps.holdWhenBusy) && this.store && !opts.peer && !opts.run
        ? { resend: {
            message: opts.message,
            ...(opts.calleeContext ? { calleeContext: opts.calleeContext } : {}),
            ...(opts.timeoutMs ? { timeoutMs: opts.timeoutMs } : {}),
            ...(opts.slotWaitMs ? { slotWaitMs: opts.slotWaitMs } : {}),
            ...(opts.alert ? { alert: opts.alert } : {}),
          } }
        : {}),
    }
    // The row first, before anything in memory is touched: a duplicate
    // leaves no trace.
    if (key) {
      const open = this.joined(key) ?? this.claim(record)
      if (open) {
        this.deps.log(`[delegation ${open}] ${record.caller} -> ${record.callee}: the same message again from ${origin.channel}:${origin.chatId}; joined, nothing started`)
        return { taskId: open, record: this.pendingById.get(open) ?? { ...record, id: open }, duplicate: true, ...(this.carriedByJob(open) ? { carried: true as const } : {}) }
      }
      this.noteSameText(record)
    } else {
      this.journal("record the hand-off", (s) => s.insert(record, record.startedAt), undefined)
    }
    try {
      return this.launchStarted(record, this.withOwnerNote(record, opts))
    } catch (e: any) {
      // Anything that throws after the insert ends the row (C3), or its key
      // stays taken and every repeat would join a run that never started.
      this.abandon(record, e?.message ?? String(e))
      throw e
    }
  }

  /** The join key a send from this caller turn would have; null when the
   *  turn has no chat to call back to or the node has no table. */
  joinKeyOf(o: { caller: CallerTurn; callee: string; home?: string; message: string; peer?: string; wayHome?: WayHome }): string | null {
    const origin = o.wayHome === "none" ? NONE_ORIGIN : originOf(o.caller.context)
    if (!origin || !this.store) return null
    return joinKey({ caller: keyCallerOf(o.caller.agentId, senderLabelOf(o.caller.agentId, o.caller.context)), callee: keyCallee(o), home: normalizeHome(o.home), origin, message: o.message })
  }

  /**
   * The hand-off a send with this key joins, or null when it is new work.
   * An open row joins. An ended row frees its key, except one whose callee
   * carries on through a job wake (`continue`, #2007 Q6): until its due
   * time, or CONTINUE_JOIN_MS after it ended when it gave none, a resend
   * joins it instead of starting the same job twice.
   */
  joined(key: string | null): string | null {
    if (!key) return null
    return this.journal("look up the join key", (s) => {
      const open = s.openByJoin(key)
      if (open) return open
      const last = s.newestByJoin(key)
      if (!last || last.status !== "waiting" || last.waiting?.kind !== "continue") return null
      const until = last.waiting.dueAt ?? (last.endedAt ?? 0) + (this.deps.continueJoinMs ?? CONTINUE_JOIN_MS)
      return this.now() < until ? last.id : null
    }, null)
  }

  /** True when a joined hand-off has ended and its callee carries on
   *  through a job wake (a `continue` row, #2042): a resend that joins it
   *  is told the result comes through the job, not as a new answer. */
  carriedByJob(id: string): boolean {
    return this.journal("read the hand-off", (s) => s.statusOf(id) === "waiting", false)
  }

  /** Starts since this process began whose text was already open from
   *  another chat of the same caller (#2007 B2). */
  sameTextOtherChat(): number {
    return this.sameTextCount
  }

  /** Same-sender follow-ups that came while the last run was going (C5). */
  midTurnFollowUps(): number {
    return this.midTurnCount
  }

  /**
   * Insert the row with its join key (#2007 C3): null when it was
   * inserted, or the open row's id when one with the key is there. A row
   * that ended in between gets one more try. A failed insert (a disk or
   * lock error, not a clash) turns the guard off for this send only.
   */
  private claim(record: DelegationRecord): string | null {
    const store = this.store!
    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        if (store.insert(record, record.startedAt)) return null
        const open = store.openByJoin(record.joinKey!)
        if (open) return open
      }
      // Still recorded, without the key (#2042): the run stays visible to
      // the list, the read by id and restart recovery.
      const plain = store.insert({ ...record, joinKey: undefined }, record.startedAt)
      this.deps.log(`[delegation ${record.id}] WARNING: the hand-off was not recorded with its join key${plain ? "; recorded without it" : ""}; duplicate guard off for this send`)
    } catch (e: any) {
      this.deps.log(`[delegation ${record.id}] WARNING: could not record the hand-off (${e?.message ?? e}); duplicate guard off for this send`)
    }
    return null
  }

  /** The same text open from another chat of the caller (B2): it runs
   *  twice, the accepted cost. Logged once per start, and counted. */
  private noteSameText(record: DelegationRecord): void {
    const others = this.journal("look up the same text", (s) => s.openSameText(sameTextPattern(record.joinKey!), record.joinKey!), [])
    if (!others.length) return
    this.sameTextCount++
    const o = others[0]
    this.deps.log(`[delegation ${record.id}] same text already open from another chat (${o.origin}) as ${o.id}; runs again (${this.sameTextCount} since start)`)
  }

  /** A start that threw after its row was written: the row ends "error"
   *  and nothing of it is left pending. */
  private abandon(record: DelegationRecord, why: string): void {
    const id = record.id
    const t = this.timers.get(id)
    if (t) clearTimeout(t)
    this.timers.delete(id)
    this.pendingById.delete(id)
    this.localRuns.delete(id)
    for (const r of this.recent) if (r.id === id) { r.status = "error"; r.endedAt = this.now() }
    this.journal("end the hand-off", (s) => s.end(id, "error", this.now(), undefined, { status: "error", text: `could not start: ${why}` }), "missing")
    this.deps.log(`[delegation ${id}] could not start: ${why}`)
  }

  /** The run of a hand-off whose row is written. */
  private launchStarted(record: DelegationRecord, opts: Parameters<DelegationManager["start"]>[0], again = false): { taskId: string; record: DelegationRecord } {
    const { id, root, origin } = record
    const home = record.home
    // A "?" sender that gave a name it is not an agent of this machine by
    // (review item 2): its own session and sender line, the row's caller ?.
    const label = senderLabelOf(record.caller, { sender: root?.sender })
    const depth = record.depth ?? 0
    this.pendingById.set(id, record)
    // The asking run (#2145): the Hub lists this hand-off under it.
    const callerRun = opts.caller.taskId
    this.remember({ id, caller: record.caller, callee: record.callee, peer: record.peer, status: "running", startedAt: record.startedAt, origin, ...(depth ? { depth } : {}), ...(callerRun ? { callerRun, request: clip(record.request, 160) } : {}) })
    // A deliver row is not an open request's hand-off nor a job: nobody
    // waits on it in a turn, so the request and job listeners stay out.
    // A none row has no caller turn either (#2007 piece 2).
    // Sent again after a restart (#2467): the listeners heard of it at its
    // first start, and its request and job rows are still open.
    if (!record.wayHome && !again) {
      try { this.deps.onStarted?.(record) } catch { /* a listener never stops a delegation */ }
    }

    const calleeContext: Record<string, unknown> = {
      channel: "a2a",
      chatId: `a2a:${record.caller}:${record.callee}:${id}`,
      sender: senderTagOf(label ?? record.caller),
      ...(opts.calleeContext ?? {}),
      // The root always travels, and always as computed here: a caller
      // cannot claim a different origin for work it hands on.
      initiator: sentOrigin(root),
      // A labelled "?" sender's name is not checked (#2052): the callee
      // is told so, and a caller cannot claim otherwise. A named caller is
      // an agent of this machine (#2116: the callee's askers trust only
      // this); a peer checks its own callers, so nothing is vouched there.
      senderVerified: label ? false : record.peer ? undefined : true,
      // The callee's own sends count on from here (MAX_SEND_DEPTH).
      ...(record.kind === "send" ? { sendDepth: depth + 1 } : {}),
      ...(home ? { home } : {}),
      // The Queue page names the run by the sender's headline (#3267).
      ...(record.headline ? { queueCard: { headline: record.headline } } : {}),
      // A busy callee's refusal comes back to the hand-off queue (#3122):
      // the registry keeps no notice of it as well.
      ...(this.queuesBusy(record) ? { handoffQueue: true } : {}),
      // The run that asked (#2145), so the callee's run, here or on a
      // peer, shows under it on the Hub. Display only.
      ...(callerRun && record.caller !== UNNAMED_CALLER ? { parentRun: { taskId: callerRun, agentId: record.caller, ...(this.deps.nodeId ? { node: this.deps.nodeId } : {}) } } : {}),
    }
    carryOrigin(calleeContext, root)
    const who = record.peer ? `${record.callee}@${record.peer}` : record.callee
    const wayHome = record.wayHome === "none" ? "no callback; read it by id" : `${record.wayHome ?? "callback"} to ${origin.channel}:${origin.chatId}`
    this.deps.log(`[delegation ${id}] ${record.caller} -> ${who} started (root=${root.kind}:${root.channel}, ${wayHome})`)

    // One session per piece of work (#1100): the callee's run on the same
    // home, still going or recent, is the session this one continues.
    // Work with no home counts the caller's chat as its home (#1749): asked
    // again from the same conversation, the callee picks up where its last
    // run there ended, instead of starting cold. It never waits for a run
    // still going there; it starts fresh beside it.
    //
    // A none row with no home keeps the one session per sender that the
    // old /send/agent chat (`{a2a, <sender>}`) gave (#2007 piece 2): its
    // key is the callee and the sender. With no run there yet in this
    // process or in the table (load), it continues that legacy chat, so the
    // deploy itself starts nobody cold. Only this key is seeded that way:
    // never the caller-chat key above, so no two keys share a session.
    const implicit = !home
    const senderKey = !record.peer && !home && record.wayHome === "none"
    const homeKey = record.peer
      ? null
      : home
        ? `${record.callee}\u0000${home}`
        : senderKey
          ? senderKeyOf(record.callee, keyCallerOf(record.caller, label))
          : `${record.callee}\u0000chat\u0000${record.caller}\u0000${origin.channel}\u0000${origin.chatId}`
    const keyPrior = (homeKey ? this.sameHome(homeKey) : null)
      ?? (senderKey ? { chats: [legacySenderChat(record.caller, label)], taskId: "legacy", running: null } : null)
    // Topic sessions (#2010): with no named home, the one issue or merge
    // request the message names is a second key, kept here only: never in
    // record.home, the callee's context or the hand-off row, so nothing
    // else reads it as a home and nothing waits on it. Its run is offered
    // only while warm (topicWindow), and like every implicit key it starts
    // fresh beside a run still going, never waits.
    const topic = homeKey && !home ? topicOf(opts.message) : undefined
    const topicKey = topic ? `${record.callee}\u0000topic\u0000${topic}` : null
    const topicPrior = topicKey ? this.sameHome(topicKey) : null
    const useTopic = !!(topicPrior && this.deps.topicSessions)
    const prior = useTopic ? topicPrior : keyPrior
    const calleeChat = { channel: String(calleeContext.channel), chatId: String(calleeContext.chatId) }
    // Newest first: a run that failed before it saved a session falls back
    // to the one before it. Read when it launches: while any earlier run on
    // the home is still going (one this delegation stopped waiting for), it
    // starts fresh instead, since that run may be writing the very session
    // an older chat names. No two runs write one session.
    const chatKeyOf = (c: { channel: string; chatId: string }) => `${record.callee}\u0000${c.channel}\u0000${c.chatId}`
    const resumable = () => {
      const chats = prior?.chats ?? []
      if (chats.some((c) => this.busyChats.has(chatKeyOf(c)))) {
        if (!implicit) this.deps.log(`[delegation ${id}] a run on ${home} is still going; starting a fresh session instead`)
        if (senderKey) {
          // Before piece 2 this follow-up was offered to the running turn
          // mid-turn (C5). Accepted: it runs beside it. Counted.
          this.midTurnCount++
          this.deps.log(`[delegation ${id}] follow-up from ${record.caller} to ${record.callee} while its last run is going; starts fresh beside it (${this.midTurnCount} since start)`)
        }
        return []
      }
      const from = chats.filter((c) => !(c.channel === calleeChat.channel && c.chatId === calleeChat.chatId))
      if (implicit && from.length) this.deps.log(`[delegation ${id}] ${record.callee} continues its session from ${useTopic ? `its last run on ${topic} (${from[0].channel}:${from[0].chatId})` : senderKey ? `${record.caller}'s last send (${from[0].channel}:${from[0].chatId})` : `${origin.channel}:${origin.chatId}`}`)
      if (topicPrior && !useTopic) {
        const would = topicPrior.chats.find((c) => !(c.channel === calleeChat.channel && c.chatId === calleeChat.chatId))
        if (would && !topicPrior.chats.some((c) => this.busyChats.has(chatKeyOf(c)))) {
          this.deps.log(`[delegation ${id}] would continue ${would.channel}:${would.chatId} on ${topic} (topicSessions is off)`)
        }
      }
      return from
    }
    // The registry's home lease waits for a run ahead on this home (#2084)
    // only for a local run on a home that names its project, with the lease
    // on. Any other hand-off on a home waits for it here, as before.
    const leased = !!home && !record.peer && !opts.run && !!this.deps.leasesHome?.(record.callee, home)
    if (prior && !implicit) {
      this.deps.log(`[delegation ${id}] ${record.callee} is on ${home} (${prior.taskId}); ${prior.running ? `waits for it${leased ? " on the home's lane" : ""}, then ` : ""}continues its session`)
    }

    const timeoutMs = opts.timeoutMs ?? this.deps.timeoutMs
    const launch = (): Promise<CalleeRun> => {
      // Gone already (a restart reported it lost while it waited).
      if (!this.pendingById.has(id)) return Promise.resolve({ content: "", error: "no longer pending" })
      // The clock starts when the hand-off is sent: a wait for the home's
      // lane (#2084) counts, and at the limit the waiter leaves the line.
      const gone = new AbortController()
      const timer = setTimeout(() => {
        gone.abort(new Error(`delegation ${id} timed out`))
        const runId = this.localRuns.get(id)
        if (runId) {
          try { this.deps.cancelLocal?.(runId, `delegation ${id} timed out`) } catch { /* best effort */ }
        }
        void this.complete(id, { status: "timeout", text: `No answer from ${who} after ${Math.round(timeoutMs / 60_000) || 1} minute(s).` })
      }, timeoutMs)
      ;(timer as any).unref?.()
      this.timers.set(id, timer)
      if (opts.run) return opts.run().then((text) => ({ content: text } as CalleeRun))
      if (record.peer) {
        return this.deps.runPeer(record.peer, record.callee, opts.message, calleeContext, { timeoutMs, ...(record.caller !== UNNAMED_CALLER ? { senderAgentId: record.caller } : {}) })
          .then((text) => ({ content: text } as CalleeRun))
      }
      // A named home's session is read once the run holds its lease
      // (#2084): the run ahead of it there has ended by then. Topic and
      // caller-chat sessions are read now, as before.
      const later = leased && !(this.deps.topicSessions && homeKey)
      const resumeFrom = later ? undefined : resumable()
      const mine = chatKeyOf(calleeChat)
      // With topic sessions on (#2010), two keys can name one source chat
      // (a topic key and a caller-chat key): a run that takes a source
      // makes it busy for every key while it goes, so no second run
      // resumes the same native session beside it. Off: as before.
      const taken = this.deps.topicSessions && homeKey ? (resumeFrom ?? []).map(chatKeyOf).filter((k) => !this.busyChats.has(k)) : []
      const busy = homeKey ? [mine, ...taken] : []
      for (const k of busy) this.busyChats.add(k)
      const release = () => { for (const k of busy) this.busyChats.delete(k) }
      let started: Promise<CalleeRun>
      try {
        started = this.deps.runLocal(record.callee, opts.message, calleeContext, {
          timeoutMs,
          onStart: (runId) => {
            this.localRuns.set(id, runId)
            const entry = this.recent.find((r) => r.id === id)
            if (entry) entry.calleeRun = runId
          },
          extras: opts.extras,
          ...(resumeFrom?.length ? { resumeFrom, ...(useTopic ? { topic: true as const } : {}) } : {}),
          ...(later ? { resumeLater: resumable } : {}),
          ...(opts.slotWaitMs ? { slotWaitMs: opts.slotWaitMs } : {}),
          ...(opts.alert ? { alert: opts.alert } : {}),
          signal: gone.signal,
        })
      } catch (e) {
        release()
        throw e
      }
      return started.finally(release)
    }
    // A leased run waits for the run ahead in the registry's home lane
    // (#2084), not here as well. Without a lease the wait is here, bounded
    // by this delegation's own time limit: a run ahead that never settles
    // (stuck before it started) does not hold it forever.
    const waitFor = prior?.running && !implicit && !leased
      ? Promise.race([prior.running, new Promise<void>((r) => { const t = setTimeout(r, timeoutMs); (t as any).unref?.() })])
      : null
    const run = waitFor ? waitFor.then(launch) : launch()
    if (homeKey) {
      const running = run.then(() => undefined, () => undefined)
      this.homes.set(homeKey, { chats: [calleeChat, ...(keyPrior?.chats ?? [])].slice(0, 3), taskId: id, running, endedAt: null, implicit, ...(senderKey ? { sender: true as const } : {}) })
      // The topic key names the same run (#2010), so a later run on either
      // key sees it as busy while it goes and continues it once it ended.
      if (topicKey) this.homes.set(topicKey, { chats: [calleeChat, ...(topicPrior?.chats ?? [])].slice(0, 3), taskId: id, running, endedAt: null, implicit: true, topic: true })
      void running.then(() => {
        for (const k of topicKey ? [homeKey, topicKey] : [homeKey]) {
          const h = this.homes.get(k)
          if (h?.taskId === id) { h.running = null; h.endedAt = this.now() }
        }
      })
    }
    run
      .then((r) => {
        // A run that said it ends to wait (markWaiting) is not done
        // (#1100), nor is one whose job continues, is blocked or stalled
        // (#1861).
        // A restart stopped it (#2467): the row stays open and the next
        // start sends it again, once. The time limit still runs, in case
        // this process does not stop after all. Only with
        // resendAfterRestart on: holdOnUsageLimit alone also stores the
        // message, and then a restart ends it as an error, as before.
        if (this.deps.resendAfterRestart && record.resend && !record.resent && this.store && handoffCutByRestart(r.error)) {
          this.deps.log(`[delegation ${id}] ${who} was stopped by a restart (${clip(r.error ?? "", 120)}); kept open to send again after the restart`)
          return
        }
        // The callee's plan is over its limit (#2467 item 2): the row
        // stays open and the run goes again after the reset.
        if (this.holdForLimit(record, opts, r)) return
        // Every slot of the callee was busy (#3122 AC1): it waits in the
        // queue and goes once the callee is free.
        if (this.holdForBusy(record, opts, r)) return
        const said = this.waiting.get(id)
        this.waiting.delete(id)
        const wrote = !!this.answered.get(id)?.length
        return this.complete(id, resultOfRun(r, { callee: record.callee, said, peer: !!record.peer, wrote }))
      })
      .catch((e: any) => this.complete(id, { status: "error", text: e?.message ?? String(e) }))

    return { taskId: id, record }
  }

  /**
   * Record the outcome of a delegation and call the caller back. Returns
   * false for a task id that is unknown or already completed: the first
   * outcome wins, later ones (a late answer after a timeout, a retried
   * delivery) are dropped.
   */
  async complete(id: string, result: DelegationResult): Promise<boolean> {
    const rec = this.pendingById.get(id)
    if (!rec) {
      // The table knows every kept row; without it (memory only), the
      // recent list knows this process's last 200.
      const ended = this.journal("read the hand-off", (s) => s.statusOf(id), null)
        ?? this.recent.find((r) => r.id === id && r.status !== "running")?.status
      if (ended) this.deps.log(`[delegation ${id}] duplicate ${result.status} suppressed`)
      else this.deps.log(`[delegation ${id}] ${result.status} for an unknown task ignored`)
      return false
    }
    // The callee already wrote to the caller (relayReply): its end still
    // comes back, said as such, since what it wrote may only have been a
    // progress note. An end that only repeats what it wrote is not: the
    // caller's turn for it answered "nothing new" every time.
    const written = this.answered.get(id)
    const repeat = !!written && result.status === "done" && repeatsWritten(result.text, written)
    this.pendingById.delete(id)
    const timer = this.timers.get(id)
    if (timer) clearTimeout(timer)
    this.timers.delete(id)
    const held = this.holdTimers.get(id)
    if (held) clearTimeout(held)
    this.holdTimers.delete(id)
    this.limitHolds.delete(id)
    this.busyHolds.delete(id)
    this.localRuns.delete(id)
    this.waiting.delete(id)
    this.answered.delete(id)
    // The first outcome wins across processes too: another daemon on this
    // database that already ended it has called back. An answer that will
    // be called back is marked pending in the same write: should the daemon
    // stop before its callback turn starts, the next start runs it once.
    const deliver = rec.wayHome === "deliver"
    const none = rec.wayHome === "none"
    const pending = repeat || deliver || none ? undefined : { result: { ...result, text: clip(result.text, RESULT_CLIP) }, ...(written ? { wrote: true } : {}) }
    if (this.journal("end the hand-off", (s) => s.end(id, result.status, this.now(), pending, result), "missing") === "taken") {
      this.deps.log(`[delegation ${id}] ${result.status} dropped: another process ended it already`)
      return false
    }
    const entry = this.recent.find((r) => r.id === id)
    if (entry) { entry.status = result.status; entry.endedAt = this.now() }
    this.deps.log(`[delegation ${id}] ${rec.callee} ${result.status} after ${Math.round((this.now() - rec.startedAt) / 1000)}s`)
    if (deliver) {
      await this.deliverRaw(rec, result)
      return true
    }
    if (none) {
      this.settleNone(rec, result)
      return true
    }
    try { this.deps.onDone?.(rec, result) } catch { /* a listener never stops a callback */ }
    // A callee that said it is blocked did not fail, and a stalled one
    // already left its own signal (job_stalled).
    if (!result.state && (result.status === "error" || result.status === "timeout" || result.status === "lost")) {
      emitSignal({ kind: "delegation_failed", agentId: rec.caller, ref: id, detail: `${rec.callee}${rec.peer ? `@${rec.peer}` : ""} ${result.status}: ${result.text.slice(0, 160)}` })
    }

    // An agent's send that ends waiting (#2891): nothing new to act on yet,
    // and no person waits on it. A notice on the asker's next run instead
    // of a whole turn; the work's real end, or its due time, wakes it.
    if (rec.kind === "send" && result.status === "waiting" && !written) {
      this.journal("clear the pending callback", (s) => s.clearPending([id], this.now()), undefined)
      this.deps.log(`[delegation ${id}] ${rec.callee} ended waiting; ${rec.caller} gets a notice, no callback turn`)
      this.settleNone(rec, result)
      return true
    }
    if (repeat) {
      this.deps.log(`[delegation ${id}] ${rec.callee}'s end repeats what it already wrote to ${rec.caller}; no callback turn`)
      emitSignal({ kind: "callback_repeat_skipped", agentId: rec.callee, ref: id, detail: `wrote to ${rec.caller}, then ended with the same answer` })
      return true
    }
    await this.queueCallback({ rec, result, wrote: !!written })
    return true
  }

  /** A deliver row's end (#2007 S5), as /mesh/task async sent it before
   *  the row: the raw answer to the named chat, or one line saying it
   *  failed (a notice, not the agent's reply). At most once: complete()
   *  runs once per id, and the row ends before the send, so a crash in
   *  between leaves the chat untold. */
  private async deliverRaw(rec: DelegationRecord, result: DelegationResult): Promise<void> {
    const ok = result.status === "done" || result.status === "waiting"
    // The peer answered: an answer that states blocked or stalled is still
    // its answer, sent as it is. Only a real error, a timeout or a loss
    // (no state) gets the failure line.
    const answered = ok || !!result.state
    const text = answered ? result.text : `Delegation to ${rec.peer ?? "this node"}/${rec.callee} failed: ${result.text}`
    const known = rec.caller !== UNNAMED_CALLER
    if (!answered && known) {
      emitSignal({ kind: "delegation_failed", agentId: rec.caller, ref: rec.id, detail: `${rec.callee}${rec.peer ? `@${rec.peer}` : ""} ${result.status}: ${result.text.slice(0, 160)}` })
    }
    const { channel, chatId } = rec.origin
    try {
      await this.deps.deliver({
        channel, chatId, text, ...(known ? { agentId: rec.caller } : {}), accountId: rec.origin.accountId,
        // As before: the text goes in the session of the agent it names.
        record: known, taskId: rec.id, outcome: ok ? "done" : "error", countsAsReply: answered,
      })
      this.deps.log(`[delegation ${rec.id}] ${result.status} delivered to ${channel}:${chatId}`)
    } catch (e: any) {
      this.deps.log(`[delegation ${rec.id}] delivery to ${channel}:${chatId} failed: ${e?.message ?? e}`)
    }
  }

  /** A none row's end (#2007 piece 2): no callback turn. A named sender
   *  hears it once, as a notice on its next run (C7); an unnamed one ("?")
   *  reads it by id. */
  private settleNone(rec: DelegationRecord, result: DelegationResult): void {
    if (rec.caller === UNNAMED_CALLER) return
    if (!result.state && (result.status === "error" || result.status === "timeout" || result.status === "lost")) {
      emitSignal({ kind: "delegation_failed", agentId: rec.caller, ref: rec.id, detail: `${rec.callee}${rec.peer ? `@${rec.peer}` : ""} ${result.status}: ${result.text.slice(0, 160)}` })
    }
    try { this.deps.notify?.(rec, result) } catch (e: any) {
      this.deps.log(`[delegation ${rec.id}] could not leave ${rec.caller} a notice: ${e?.message ?? e}`)
    }
  }

  /**
   * Answers for one caller chat come back as one turn (#1749): a caller
   * that handed out four pieces of work gets one callback, not four. An
   * answer joins the batch of its chat that has not started yet; the batch
   * waits up to coalesceMs for the other delegations still running from
   * that chat, then for the chat to be free, and only then closes.
   */
  private queueCallback(item: CallbackItem): Promise<void> {
    const key = batchKeyOf(item.rec)
    const open = this.batches.get(key)
    if (open) {
      open.items.push(item)
      return open.done
    }
    const batch: CallbackBatch = { items: [item], startedAt: this.now(), done: Promise.resolve() }
    this.batches.set(key, batch)
    batch.done = this.enqueue(item.rec, async () => {
      await this.settle(key, batch)
      const { channel, chatId } = item.rec.origin
      await this.waitUntilFree(item.rec.caller, channel, chatId)
      if (this.batches.get(key) === batch) this.batches.delete(key)
      await this.callback(batch.items)
    })
    return batch.done
  }

  /** Wait while other delegations from the batch's chat still run, up to
   *  coalesceMs from when the batch opened. */
  private async settle(key: string, batch: CallbackBatch): Promise<void> {
    const limit = this.deps.coalesceMs ?? 0
    if (limit <= 0) return
    const poll = this.deps.pollMs ?? 500
    const inBatch = () => new Set(batch.items.map((i) => i.rec.id))
    const siblings = () => {
      const have = inBatch()
      return [...this.pendingById.values()].some((r) => batchKeyOf(r) === key && !have.has(r.id))
    }
    while (siblings() && this.now() - batch.startedAt < limit) {
      await new Promise((r) => setTimeout(r, poll))
    }
  }

  /** One callback at a time per caller chat, in the order they come. */
  private enqueue(rec: DelegationRecord, run: () => Promise<void>): Promise<void> {
    const key = `${rec.caller}\u0000${rec.origin.channel}\u0000${rec.origin.chatId}`
    const prev = this.chains.get(key) ?? Promise.resolve()
    const next = prev.then(run).catch((e: any) => {
      this.deps.log(`[delegation ${rec.id}] callback failed: ${e?.message ?? e}`)
    })
    this.chains.set(key, next)
    void next.finally(() => { if (this.chains.get(key) === next) this.chains.delete(key) })
    return next
  }

  /** After a restart: every delegation that was started and never
   *  finished is reported to its caller as lost, and every callback turn
   *  the restart stopped runs once more (see requeueRelays). */
  async recover(): Promise<number> {
    const relays = this.requeueRelays()
    // A local hand-off that keeps its message is sent again, once
    // (#2467); every other one is reported lost, as before.
    const lost = [...this.pendingById.values()].filter((rec) => !this.resendAfterBoot(rec))
    for (const rec of lost) {
      this.remember({ id: rec.id, caller: rec.caller, callee: rec.callee, peer: rec.peer, status: "running", startedAt: rec.startedAt, origin: rec.origin, ...(rec.depth ? { depth: rec.depth } : {}) })
    }
    await Promise.all(lost.map((rec) => this.complete(rec.id, {
      status: "lost",
      text: "This machine restarted while the work was in progress, so its answer never came back.",
    })))
    await relays
    return lost.length
  }

  /** Hand-offs sent again after the last restart (#2467), since this
   *  process began. */
  resentAfterRestart(): number {
    return this.resentCount
  }

  /** Hand-offs told of their home's owner (#2467 item 7) since start. */
  crowdedHomeNotes(): number {
    return this.crowdedCount
  }

  /** A hand-off on a home more than `homeAgentLimit` agents acted on in
   *  the last day (#2467 item 7), its own row included: the callee's
   *  message starts with the count and the home's one owner. The warning
   *  is logged once a day per home. Anything else: `opts` as they are. */
  private withOwnerNote<T extends { message: string }>(record: DelegationRecord, opts: T): T {
    const limit = this.deps.homeAgentLimit ?? 0
    if (!record.home || limit <= 0) return opts
    const now = this.now()
    const home = record.home
    const crowd = this.journal("read the agents on a home", (s) => crowdedHome(s.homeActors(home, now - HOME_WINDOW_MS), home, limit, record.callee, this.holdersOf(home)), null)
    if (!crowd) return opts
    this.crowdedCount++
    const last = this.crowdedLogged.get(home)
    if (last === undefined || now - last >= HOME_WINDOW_MS) {
      this.crowdedLogged.set(home, now)
      this.deps.log(`[delegation ${record.id}] ${crowd.agents.length} agents acted on ${home} in the last day (most ${limit}); owner ${crowd.owner}`)
    }
    return { ...opts, message: `${crowd.note}\n${opts.message}` }
  }

  /** Who holds the home's lease now, for the crowded note. A failing
   *  read names nobody: the note is advice, the hand-off goes on. */
  private holdersOf(home: string): string[] {
    try {
      return this.deps.homeHolders?.(home) ?? []
    } catch (e) {
      this.deps.log(`[delegation] could not read who holds ${home}: ${e instanceof Error ? e.message : String(e)}`)
      return []
    }
  }

  /** Hand-offs held for their callee's usage limit (#2467 item 2), since
   *  this process began. */
  heldForLimit(): number {
    return this.heldCount
  }

  /**
   * Hold a hand-off whose callee run failed on a usage limit (#2467 item
   * 2) and send it again after the reset. True when it is held; false when
   * it ends as before: holding off, not a limit, a peer's or a `run` call
   * (no message kept), held MAX_LIMIT_HOLDS times already, or a reset
   * further away than limitHoldMaxMs. The caller hears it once.
   */
  private holdForLimit(record: DelegationRecord, opts: Parameters<DelegationManager["start"]>[0], r: CalleeRun): boolean {
    if (!this.deps.holdOnUsageLimit || !this.store || !record.resend || record.peer) return false
    const id = record.id
    if (!this.pendingById.has(id)) return false
    const now = this.now()
    const hold = usageLimitHold(r, now)
    if (!hold) return false
    const holds = this.limitHolds.get(id) ?? 0
    const who = record.callee
    if (holds >= MAX_LIMIT_HOLDS) {
      this.deps.log(`[delegation ${id}] ${who} still over its usage limit after ${holds} holds; ends as an error`)
      return false
    }
    const at = limitRetryAt(hold, now)
    const max = this.deps.limitHoldMaxMs ?? 12 * 60 * 60_000
    if (at - now > max) {
      this.deps.log(`[delegation ${id}] ${who}'s usage limit resets ${whenText(at)}, past the ${Math.round(max / 60_000)} min hold limit; ends as an error`)
      return false
    }
    // The time limit counts from each send: the wait is not the callee's.
    const timer = this.timers.get(id)
    if (timer) clearTimeout(timer)
    this.timers.delete(id)
    this.localRuns.delete(id)
    this.limitHolds.set(id, holds + 1)
    this.heldCount++
    const when = hold.until !== undefined ? `after its limit resets, at ${whenText(at)}` : `at ${whenText(at)} (the limit message gave no reset time)`
    this.deps.log(`[delegation ${id}] ${record.caller} -> ${who}: ${who} is over its usage limit (${clip(r.error ?? "", 120)}); held, sent again ${when}`)
    if (holds === 0 && record.caller !== UNNAMED_CALLER) {
      try {
        this.deps.holdNotice?.(record, `Your hand-off ${id} to ${who} is held: ${who} is over its usage limit. It is sent to ${who} again ${when}, and its answer comes back to you as usual. Nothing to do unless it is urgent; then ask another agent.`)
      } catch (e: any) {
        this.deps.log(`[delegation ${id}] could not tell ${record.caller} of the hold: ${e?.message ?? e}`)
      }
    }
    const t = setTimeout(() => {
      this.holdTimers.delete(id)
      if (!this.pendingById.has(id)) return
      this.deps.log(`[delegation ${id}] ${record.caller} -> ${who}: sent again after the usage limit hold (${holds + 1} of ${MAX_LIMIT_HOLDS})`)
      try {
        this.launchStarted(record, { ...opts, message: LIMIT_NOTE + record.resend!.message }, true)
      } catch (e: any) {
        void this.complete(id, { status: "error", text: `could not send it again after the usage limit: ${e?.message ?? e}` })
      }
    }, Math.max(0, at - now))
    ;(t as any).unref?.()
    this.holdTimers.set(id, t)
    return true
  }

  /** Hand-offs queued for a busy callee since this process began (#3122). */
  heldForBusy(): number {
    return this.busyHeldCount
  }

  /** Does a refusal of this hand-off for a busy callee come back to the
   *  queue (#3122)? Only a local one this node can send again. */
  private queuesBusy(record: DelegationRecord): boolean {
    return !!this.deps.holdWhenBusy && !!this.store && !!record.resend && !record.peer
  }

  /**
   * Queue a hand-off whose callee could not start it because every slot
   * was busy (#3122 AC1), and send it again once the callee has a free
   * slot. It is never ended as an error only for that. Past its due time
   * (busyDueMs from its start) the sender is woken once; past
   * busyHoldMaxMs it ends as an error, as before. True when it is queued.
   */
  private holdForBusy(record: DelegationRecord, opts: Parameters<DelegationManager["start"]>[0], r: CalleeRun): boolean {
    if (!this.queuesBusy(record) || r.errorKind !== "agent_busy") return false
    const id = record.id
    if (!this.pendingById.has(id)) return false
    const now = this.now()
    const who = record.callee
    const max = this.deps.busyHoldMaxMs ?? DEFAULT_BUSY_HOLD_MAX_MS
    const prior = this.busyHolds.get(id)
    const hold = prior ?? { since: now, told: false }
    if (now - hold.since >= max) {
      this.deps.log(`[delegation ${id}] ${who} stayed busy ${Math.round(max / 60_000)} min; ends as an error`)
      return false
    }
    // The time limit counts from each send: the wait is not the callee's.
    const timer = this.timers.get(id)
    if (timer) clearTimeout(timer)
    this.timers.delete(id)
    this.localRuns.delete(id)
    if (!prior) {
      this.busyHolds.set(id, hold)
      this.busyHeldCount++
      emitSignal({ kind: "handoff_queued_busy", agentId: who, ref: id, detail: `hand-off from ${record.caller} queued: every slot busy` })
    }
    this.deps.log(`[delegation ${id}] ${record.caller} -> ${who}: ${who} is busy (${clip(r.error ?? "", 120)}); queued, sent once it is free`)
    const due = record.startedAt + (this.deps.busyDueMs ?? DEFAULT_BUSY_DUE_MS)
    const recheck = Math.max(1, this.deps.busyRecheckMs ?? BUSY_RECHECK_MS)
    const arm = () => {
      const t = setTimeout(tick, recheck)
      ;(t as any).unref?.()
      this.holdTimers.set(id, t)
    }
    const tick = () => {
      this.holdTimers.delete(id)
      if (!this.pendingById.has(id)) return
      const at = this.now()
      if (!hold.told && at >= due && record.caller !== UNNAMED_CALLER) {
        hold.told = true
        try {
          this.deps.holdNotice?.(record, `Your hand-off ${id} to ${who} has not started by its due time (${whenText(due)}): ${who} is still busy. It stays in the queue and runs once ${who} is free, until ${whenText(hold.since + max)}. If it is urgent, ask another agent or tell the owner.`)
          this.deps.log(`[delegation ${id}] queued past its due time; ${record.caller} woken`)
        } catch (e: any) {
          this.deps.log(`[delegation ${id}] could not tell ${record.caller} it is past due: ${e?.message ?? e}`)
        }
      }
      if (at - hold.since >= max) {
        void this.complete(id, { status: "error", text: `${who} stayed busy for ${Math.round(max / 60_000)} min; the hand-off waited in the queue and was not run` })
        return
      }
      let free = true
      try { free = this.deps.calleeFree ? this.deps.calleeFree(who, !!opts.alert) : true } catch { free = true }
      if (!free) return arm()
      this.deps.log(`[delegation ${id}] ${record.caller} -> ${who}: ${who} is free; sent from the queue`)
      try {
        this.launchStarted(record, { ...opts, message: BUSY_NOTE + record.resend!.message }, true)
      } catch (e: any) {
        void this.complete(id, { status: "error", text: `could not send it from the queue: ${e?.message ?? e}` })
      }
    }
    arm()
    return true
  }

  /**
   * Send a hand-off still open at start to its callee once more (#2467).
   * True when it was sent, or another process on this database took it;
   * false when it is to be reported lost: resend off, a peer's, kept no
   * message (a row from before this change) or sent again once already.
   */
  private resendAfterBoot(rec: DelegationRecord): boolean {
    if (!this.deps.resendAfterRestart || !this.store || !rec.resend || rec.resent || rec.peer) return false
    if (!this.journal("claim the resend", (s) => s.claimResend(rec.id, this.now()), false)) {
      if (this.journal("read the hand-off", (s) => s.statusOf(rec.id), null)) return false
      this.pendingById.delete(rec.id)
      this.deps.log(`[delegation ${rec.id}] resend to ${rec.callee} after the restart already taken by another process`)
      return true
    }
    const again: DelegationRecord = { ...rec, resent: true }
    this.resentCount++
    this.deps.log(`[delegation ${rec.id}] ${rec.caller} -> ${rec.callee}: sent again after the restart (once)`)
    try {
      this.launchStarted(again, {
        caller: { agentId: rec.caller, context: {} },
        callee: rec.callee,
        message: RESEND_NOTE + rec.resend.message,
        ...(rec.resend.calleeContext ? { calleeContext: rec.resend.calleeContext } : {}),
        ...(rec.resend.timeoutMs ? { timeoutMs: rec.resend.timeoutMs } : {}),
        ...(rec.resend.slotWaitMs ? { slotWaitMs: rec.resend.slotWaitMs } : {}),
        ...(rec.resend.alert ? { alert: rec.resend.alert } : {}),
        ...(rec.kind ? { kind: rec.kind } : {}),
        ...(rec.home ? { home: rec.home } : {}),
        ...(rec.wayHome ? { wayHome: rec.wayHome } : {}),
      }, true)
    } catch (e: any) {
      this.deps.log(`[delegation ${rec.id}] could not send it again after the restart: ${e?.message ?? e}`)
      return false
    }
    return true
  }

  /**
   * Callback turns the last restart stopped before they answered. Each
   * runs once more, at most once per task id: the re-run is written down
   * before it starts, so a re-run stopped by yet another restart is not
   * run a third time. That one, or a re-run that fails, gets the short
   * notice instead. Returns how many were re-run.
   */
  async requeueRelays(): Promise<number> {
    const held = [...this.heldRelays.values()]
    let rerun = 0
    await Promise.all(held.map((h) => {
      const rec = h.record
      if (h.attempt >= 2) {
        return this.enqueue(rec, () => this.relayFailed(rec, h.result, "its re-run was stopped by another restart"))
      }
      // Written down before it starts, and only once: a second process on
      // this database finds it taken.
      if (!this.journal("claim the re-run", (s) => s.claimRerun(rec.id, this.now()), true)) {
        this.heldRelays.delete(rec.id)
        this.deps.log(`[delegation ${rec.id}] re-run of the callback to ${rec.caller} already taken by another process`)
        return Promise.resolve()
      }
      rerun++
      this.holdRelay({ ...h, attempt: 2 })
      this.deps.log(h.pending
        ? `[delegation ${rec.id}] re-running the callback to ${rec.caller} a restart kept from starting`
        : `[delegation ${rec.id}] re-running the callback to ${rec.caller} a restart stopped`)
      return this.enqueue(rec, () => this.callback([{ rec, result: h.result, reply: h.reply === true, wrote: h.wrote === true }], 2))
    }))
    return rerun
  }

  /** Recent delegations, newest first. Ids, agents and status only. Read
   *  from the table, so the list survives a restart (#2007); a node with
   *  no database, or a failed read, lists this process's last 200. */
  list(limit = 50): Array<{ id: string; caller: string; callee: string; peer?: string; status: string; startedAt: string; endedAt?: string }> {
    const stored = this.journal("list the hand-offs", (s) => s.list(limit), null)
    if (stored) return stored
    return this.recent.slice(-limit).reverse().map((r) => ({
      id: r.id,
      caller: r.caller,
      callee: r.callee,
      ...(r.peer ? { peer: r.peer } : {}),
      status: r.status,
      startedAt: new Date(r.startedAt).toISOString(),
      ...(r.endedAt ? { endedAt: new Date(r.endedAt).toISOString() } : {}),
    }))
  }

  /** This process's recent hand-offs with the run that asked each one
   *  (#2145): the Hub shows them under that run. In memory: a restart
   *  ends the asking runs too. */
  handoffsByRun(): Array<{ id: string; callee: string; peer?: string; status: string; startedAt: number; endedAt?: number; callerRun?: string; calleeRun?: string; request?: string }> {
    return this.recent.filter((r) => !!r.callerRun)
  }

  isPending(id: string): boolean {
    return this.pendingById.has(id)
  }

  /** The callee's run on this home that a new one continues: still going,
   *  or ended within sameHomeMs (sameChatMs for a caller chat's). Old
   *  entries are dropped on the way. */
  private sameHome(key: string): { chats: Array<{ channel: string; chatId: string }>; taskId: string; running: Promise<void> | null } | null {
    const homeWindow = this.deps.sameHomeMs ?? 12 * 3_600_000
    const chatWindow = this.deps.sameChatMs ?? 2 * 3_600_000
    const senderWindow = this.senderWindow()
    const topicWindow = this.topicWindow()
    const now = this.now()
    for (const [k, h] of this.homes) {
      const window = h.topic ? topicWindow : h.sender ? senderWindow : h.implicit ? chatWindow : homeWindow
      if (h.endedAt !== null && now - h.endedAt > window) this.homes.delete(k)
    }
    return this.homes.get(key) ?? null
  }

  /** The headline the sender gave the delegation a local run (by its run
   *  id) works on, while it is pending (#3098). */
  headlineOfRun(runId: string): string | null {
    for (const [id, run] of this.localRuns) {
      if (run === runId) return this.pendingById.get(id)?.headline ?? null
    }
    return null
  }

  /** A callee's run (by its run id) says it ends to wait for something
   *  before the work is done (#1100): its end is reported as "waiting",
   *  not done. The delegation it runs for, or null when it runs for none
   *  on this node. */
  markWaiting(runId: string, w: Waiting): DelegationRecord | null {
    for (const [id, run] of this.localRuns) {
      if (run !== runId) continue
      const rec = this.pendingById.get(id)
      if (!rec) return null
      this.waiting.set(id, { on: clip(w.on, 300), ...(w.dueAt ? { dueAt: w.dueAt } : {}) })
      this.deps.log(`[delegation ${id}] ${rec.callee} ends its run waiting for ${clip(w.on, 120)}`)
      return rec
    }
    return null
  }

  /** The asking agent and its chat for a delegation, running or recent:
   *  where news about that work belongs (#1100). `depth` is the asking
   *  turn's callback hop count (MAX_SEND_DEPTH). */
  originFor(id: string): { caller: string; origin: DelegationOrigin; depth: number } | null {
    const rec = this.pendingById.get(id)
    // A none row has no chat where news could go.
    if (rec?.wayHome === "none") return null
    if (rec) return { caller: rec.caller, origin: rec.origin, depth: rec.depth ?? 0 }
    const r = this.recent.find((e) => e.id === id)
    return r?.origin ? { caller: r.caller, origin: r.origin, depth: r.depth ?? 0 } : null
  }

  /** Stop timers (daemon shutdown, tests). Pending work stays in the table. */
  stop(): void {
    for (const t of this.timers.values()) clearTimeout(t)
    this.timers.clear()
    for (const t of this.holdTimers.values()) clearTimeout(t)
    this.holdTimers.clear()
    if (this.sweepTimer) clearInterval(this.sweepTimer)
    this.sweepTimer = null
  }

  /** One turn for the caller, passing on every answer in `items` (all for
   *  the same caller chat). `attempt` 2 is the one re-run of a callback a
   *  restart stopped; it always carries a single answer. */
  private async callback(items: CallbackItem[], attempt = 1): Promise<void> {
    const rec = items[0].rec
    const last = items[items.length - 1].rec
    const tag = items.map((i) => i.rec.id).join(",")
    const { channel, chatId } = rec.origin
    const messageOf = (): string => {
      const parts = items.map(({ rec: r, result, reply, wrote }) => {
        let note: string | undefined
        try { note = this.deps.callbackNote?.(r, result) } catch { /* a listener never stops a callback */ }
        const base = buildCallbackMessage(r, result, { reply, wrote })
        return note ? `${base}\n\n${note}` : base
      })
      return items.length > 1
        ? `${parts.join("\n\n---\n\n")}\n\n${items.length} pieces of work you handed out came back together. Answer them in one reply.`
        : parts[0]
    }
    // An agent's own sends, no person waiting (#2891 C): held for its next
    // run when it had a wake run in the window. Not a re-run after a restart.
    if (attempt === 1 && this.deps.holdResult && items.every((i) => i.rec.kind === "send")) {
      let held = false
      const failed = items.some((i) => !i.reply && i.result.status !== "done" && i.result.status !== "waiting")
      try { held = this.deps.holdResult(rec, messageOf(), failed) } catch (e: any) { this.deps.log(`[delegation ${tag}] could not hold the answer: ${e?.message ?? e}`) }
      if (held) {
        const ends = items.filter((i) => !i.reply).map((i) => i.rec.id)
        if (ends.length) this.journal("clear the pending callback", (s) => s.clearPending(ends, this.now()), undefined)
        this.deps.log(`[delegation ${tag}] answer held for ${rec.caller}'s next run`)
        return
      }
    }
    await this.waitUntilFree(rec.caller, channel, chatId)
    const context: Record<string, unknown> = {
      ...rec.origin,
      sender: `agent:${rec.callee}`,
      delegation: {
        taskId: rec.id, from: rec.callee, ...(rec.peer ? { peer: rec.peer } : {}), status: items[0].reply ? "reply" : items[0].result.status,
        ...(items.length > 1 ? { taskIds: items.map((i) => i.rec.id) } : {}),
        // A send from this turn counts one hop more (MAX_SEND_DEPTH).
        depth: Math.max(...items.map((i) => i.rec.depth ?? 0)) + 1,
        // Work this turn hands on keeps the chain's root (#1749).
        root: rec.root && sentOrigin(rec.root),
      },
    }
    carryOrigin(context, rec.root)
    // The turn starts now: an answer marked pending at complete() no longer
    // needs its re-run (a restart from here on holds it, below). Not for a
    // reply: the end of the same delegation may still wait behind it.
    const ends = items.filter((i) => !i.reply).map((i) => i.rec.id)
    if (ends.length) this.journal("clear the pending callback", (s) => s.clearPending(ends, this.now()), undefined)
    let resp: Awaited<ReturnType<DelegationDeps["injectTurn"]>>
    try {
      const message = messageOf()
      resp = await this.deps.injectTurn({ agentId: rec.caller, message, context })
    } catch (e: any) {
      resp = { content: "", error: e?.message ?? String(e) }
    }
    // A restart stopped the turn before it answered: the person would get
    // nothing (the channels are already down). Keep it for one re-run after
    // the next start; a re-run stopped too is told on the start after that.
    if (stoppedByRestart(resp) && (attempt > 1 || this.deps.requeueRelayOnRestart !== false)) {
      if (attempt === 1) {
        for (const i of items) this.holdRelay({ record: i.rec, result: i.result, attempt: 1, ...(i.reply ? { reply: true } : {}), ...(i.wrote ? { wrote: true } : {}) })
        this.deps.log(`[delegation ${tag}] callback to ${rec.caller} stopped by a restart; it runs once more after the next start`)
      } else {
        this.deps.log(`[delegation ${tag}] re-run of the callback to ${rec.caller} stopped by a restart too; the person is told after the next start`)
      }
      return
    }
    // The registry queued it behind other work; its flush replies on the
    // channel itself.
    if (isQueued(resp.error)) {
      this.deps.log(`[delegation ${tag}] callback queued behind other work for ${rec.caller}`)
      if (attempt > 1) for (const i of items) this.releaseRelay(i.rec.id)
      return
    }
    // The caller's running turn read it: that turn's answer covers it. The
    // content is only the "Got it" meant for a person who wrote (#3369).
    if (resp.midTurnDelivered) {
      this.deps.log(`[delegation ${tag}] callback read by the running turn of ${rec.caller}; nothing sent`)
      if (attempt > 1) for (const i of items) this.releaseRelay(i.rec.id)
      return
    }
    const own = !resp.error && resp.content.trim().length > 0
    // An agent's send: the turn was the asking agent's own work. Nothing
    // goes to a person from here (its chat is an agent's anyway).
    if (rec.kind === "send") {
      if (attempt > 1) for (const i of items) this.releaseRelay(i.rec.id)
      if (!own) this.deps.log(`[delegation ${tag}] ${rec.caller} gave no reply to the callback${resp.error ? `: ${resp.error}` : ""}`)
      return
    }
    if (attempt > 1) {
      if (!own) {
        const why = `its re-run gave no reply${resp.error ? ` (${clip(resp.error, 200)})` : ""}`
        for (const i of items) await this.relayFailed(i.rec, i.result, why)
        return
      }
      for (const i of items) this.releaseRelay(i.rec.id)
      this.deps.log(`[delegation ${tag}] re-run of the callback to ${rec.caller} answered`)
    }
    if (!own) this.deps.log(`[delegation ${tag}] ${rec.caller} gave no reply to the callback${resp.error ? `: ${resp.error}` : ""}; sending the plain result`)
    const text = own ? resp.content : items.map((i) => fallbackReply(i.rec, i.result)).join("\n\n")
    if (!this.deps.canDeliver(channel)) {
      this.deps.log(`[delegation ${tag}] no route to ${channel}:${chatId}; the reply is in ${rec.caller}'s session only`)
      return
    }
    const ok = (s: DelegationStatus) => s === "done" || s === "waiting"
    try {
      await this.deps.deliver({
        channel, chatId, text, agentId: rec.caller, accountId: rec.origin.accountId, record: !own,
        taskId: last.id,
        outcome: own || items.every((i) => ok(i.result.status)) ? "done" : "error",
        countsAsReply: true,
      })
      this.deps.log(`[delegation ${tag}] ${rec.caller} updated ${channel}:${chatId}`)
    } catch (e: any) {
      this.deps.log(`[delegation ${tag}] delivery to ${channel}:${chatId} failed: ${e?.message ?? e}`)
    }
  }

  /** The re-run did not answer: send the short notice to the person and
   *  note it on the open request. Never re-runs again. */
  private async relayFailed(rec: DelegationRecord, result: DelegationResult, reason: string): Promise<void> {
    this.releaseRelay(rec.id)
    this.deps.log(`[delegation ${rec.id}] callback to ${rec.caller} not relayed: ${reason}; telling the person`)
    try { this.deps.onRelayFailed?.(rec, result, reason) } catch { /* a listener never stops the notice */ }
    const { channel, chatId } = rec.origin
    // An agent's send has no person to tell (see callback).
    if (rec.kind === "send") return
    if (!this.deps.canDeliver(channel)) {
      this.deps.log(`[delegation ${rec.id}] no route to ${channel}:${chatId} for the notice`)
      return
    }
    try {
      await this.deps.deliver({
        channel, chatId, text: relayFailureNotice(rec, result), agentId: rec.caller, accountId: rec.origin.accountId,
        record: true, taskId: rec.id, outcome: "error", countsAsReply: false,
      })
    } catch (e: any) {
      this.deps.log(`[delegation ${rec.id}] notice to ${channel}:${chatId} failed: ${e?.message ?? e}`)
    }
  }

  private holdRelay(h: HeldRelay): void {
    // Keep waiting and state: the re-run must end the hand-off the same way.
    const held: HeldRelay = { record: h.record, result: { ...h.result, text: clip(h.result.text, RESULT_CLIP) }, attempt: h.attempt, ...(h.reply ? { reply: true } : {}) }
    const wrote = h.wrote ? { wrote: true } : {}
    this.heldRelays.set(h.record.id, { ...held, ...wrote })
    const ts = this.now()
    this.journal("hold the callback", (s) => s.hold(held.record, { ...held, ...wrote }, held.attempt, ts), undefined)
  }

  private releaseRelay(id: string): void {
    if (!this.heldRelays.delete(id)) return
    const ts = this.now()
    this.journal("release the callback", (s) => s.release(id, ts), undefined)
  }

  /** "database": hand-offs survive a restart. "memory-only": this node
   *  has no database, so a restart forgets them (shown in /health). */
  journalMode(): "database" | "memory-only" {
    return this.store ? "database" : "memory-only"
  }

  /** What GET /a2a/delegations/:id reads (#2007): the table, or null on a
   *  node with no database. */
  journalReader(): Pick<HandoffStore, "read" | "homeActors"> | null {
    return this.store
  }

  /** Delete hand-offs that ended before `before` (requests.retentionDays).
   *  Held callbacks stay. Returns how many went. */
  prune(before: number): number {
    return this.journal("prune", (s) => s.prune(before), 0)
  }

  /** One write or read of the table. A failure is logged and the work goes
   *  on in memory. */
  private journal<T>(what: string, fn: (s: HandoffStore) => T, fallback: T): T {
    if (!this.store) return fallback
    try {
      return fn(this.store)
    } catch (e: any) {
      this.deps.log(`[delegation] could not ${what} in the handoffs table: ${e?.message ?? e}`)
      return fallback
    }
  }

  private async waitUntilFree(agentId: string, channel: string, chatId: string): Promise<void> {
    const maxWait = this.deps.busyWaitMs ?? 25 * 60_000
    const poll = this.deps.pollMs ?? 500
    const start = this.now()
    while (this.deps.isChatBusy(agentId, channel, chatId)) {
      if (this.now() - start > maxWait) {
        this.deps.log(`[delegation] ${agentId} still busy on ${channel}:${chatId} after ${Math.round(maxWait / 1000)}s; calling back anyway`)
        return
      }
      await new Promise((r) => setTimeout(r, poll))
    }
  }

  private remember(entry: DelegationManager["recent"][number]): void {
    if (this.recent.some((r) => r.id === entry.id)) return
    this.recent.push(entry)
    if (this.recent.length > 200) this.recent.splice(0, this.recent.length - 200)
  }

  /** At start: what was still out and what callback was held are read
   *  back from the table. A leftover old file was imported into it before
   *  (importDelegationLog). */
  private load(store: HandoffStore): void {
    try {
      for (const rec of store.open()) this.pendingById.set(rec.id, rec)
      const dropped: string[] = []
      for (const h of store.held()) {
        // An answer whose callback never started is re-run once, like a held
        // callback, unless the owner turned re-runs after a restart off:
        // then it is dropped.
        if (h.pending && this.deps.requeueRelayOnRestart === false) dropped.push(h.record.id)
        else this.heldRelays.set(h.record.id, h)
      }
      if (dropped.length) {
        store.clearPending(dropped, this.now())
        this.deps.log(`[delegation] ${dropped.length} answer(s) a restart kept from their callback not re-run (requeueRelayOnRestart is off): ${dropped.join(", ")}`)
      }
    } catch (e: any) {
      this.deps.log(`[delegation] could not read the handoffs table: ${e?.message ?? e}`)
    }
    this.rebuildSenderKeys(store)
    this.rebuildTopicKeys(store)
  }

  private senderWindow(): number {
    return this.deps.senderKeyMs ?? DEFAULT_STALE_SESSION_MINUTES * 60_000
  }

  /** Warm-only (#2010): a topic run is offered only while its prompt cache
   *  lives. A cold resume is the case only the resume gate can price. */
  private topicWindow(): number {
    return this.deps.topicWarmMs ?? CACHE_TTL_MS
  }

  /**
   * The topic keys after a restart (#2010), from the rows that ended inside
   * the warm window: each row's topic is read again from its request (the
   * message clipped to 500 characters). A clipped request gives no key: a
   * ref across the cut would read as another ref (team/site!1234 as
   * team/site!12), and the cut part may have named a second ref, which
   * gave the live run no key. A fresh start is the safe side. Newest
   * first: the first row of a key wins. Ended rows only; a lost row may
   * still be resumed on its own chat.
   */
  private rebuildTopicKeys(store: HandoffStore): void {
    const now = this.now()
    let rows: ReturnType<HandoffStore["topicRows"]>
    try {
      rows = store.topicRows(now - this.topicWindow(), now)
    } catch (e: any) {
      this.deps.log(`[delegation] could not rebuild the topic sessions: ${e?.message ?? e}`)
      return
    }
    let rebuilt = 0
    for (const r of rows) {
      if (wasClipped(r.request)) continue
      const topic = topicOf(r.request)
      if (!topic) continue
      const key = `${r.callee}\u0000topic\u0000${topic}`
      if (this.homes.has(key)) continue
      const chat = { channel: "a2a", chatId: `a2a:${r.caller}:${r.callee}:${r.id}` }
      this.homes.set(key, { chats: [chat], taskId: r.id, running: null, endedAt: r.endedAt, implicit: true, topic: true })
      rebuilt++
    }
    if (rebuilt) this.deps.log(`[delegation] ${rebuilt} topic session(s) rebuilt from the handoffs table`)
  }

  /**
   * The per-sender keys after a restart (#2007 N2): `homes` lives in
   * memory, so each (caller, callee) key is rebuilt from its newest ended
   * row within the session stale window. Only its own rows (R3): way_home
   * 'none' with no home, never a callback (#1749 caller-chat) or named-home
   * row, whose chat another key continues. Only rows that really ended
   * (R4): done, error, timeout, waiting; a lost row was cut off mid-run and
   * may still be resumed on its own chat.
   */
  private rebuildSenderKeys(store: HandoffStore): void {
    const now = this.now()
    let rows: ReturnType<HandoffStore["senderRows"]>
    try {
      rows = store.senderRows(now - this.senderWindow(), now)
    } catch (e: any) {
      this.deps.log(`[delegation] could not rebuild the per-sender sessions: ${e?.message ?? e}`)
      return
    }
    let rebuilt = 0
    for (const r of rows) {
      const key = senderKeyOf(r.callee, keyCallerOf(r.caller, senderLabelOf(r.caller, { sender: r.sender })))
      if (this.homes.has(key)) continue // newest first: the first one wins
      const chat = { channel: "a2a", chatId: `a2a:${r.caller}:${r.callee}:${r.id}` }
      this.homes.set(key, { chats: [chat], taskId: r.id, running: null, endedAt: r.endedAt, implicit: true, sender: true })
      rebuilt++
    }
    if (rebuilt) this.deps.log(`[delegation] ${rebuilt} per-sender session(s) rebuilt from the handoffs table`)
  }
}

/** The implicit key of a none row with no home: one session per sender. */
function senderKeyOf(callee: string, caller: string): string {
  return `${callee}\u0000sender\u0000${caller}`
}

/** The chat a sender's sends ran on before #2007 piece 2 (`/send/agent`'s
 *  `chatId: senderAgentId || "a2a"`): the seed of its per-sender key. */
function legacySenderChat(caller: string, label?: string): { channel: string; chatId: string } {
  return { channel: "a2a", chatId: label ?? (caller === UNNAMED_CALLER ? "a2a" : caller) }
}

/** The name a "?" caller gave (its context's `sender: "agent:<name>"`), or
 *  undefined: a /send/agent sender that is not an agent of this machine
 *  keeps its own session and sender line (#2007 review item 2). */
export function senderLabelOf(caller: string, context: { sender?: unknown } | undefined | null): string | undefined {
  if (caller !== UNNAMED_CALLER) return undefined
  const s = typeof context?.sender === "string" ? context.sender : ""
  // A named script (#2467 item 5) keeps its prefix: "script:<name>".
  const label = s.startsWith("agent:") ? s.slice(6).trim() : s.startsWith("script:") && s.length > 7 ? s.trim() : ""
  return label && label !== UNNAMED_CALLER ? label : undefined
}

/** Who a key names as the caller: a labelled "?" sender by its label. */
function keyCallerOf(caller: string, label: string | undefined): string {
  return label ? `${UNNAMED_CALLER}:${label}` : caller
}
