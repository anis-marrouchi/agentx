import { randomUUID } from "crypto"
import { evaluateBranch, findNode, initialPendingFromTrigger, nextNodes } from "./engine"
import { parseResultToken, resolveHandler } from "./nodes/handlers"
import { deliver, messageKey, nextWakeAt, nudgeText, renderPersonMessage, stepVerdict } from "./nodes/follow-up"
import { DEFAULT_FOLLOW_UP, type AgentExecuteRequest, type AgentExecuteResponse, type FollowUpDefaults, type NodeResult, type OwnerPort, type StepProofMinter } from "./nodes/types"
import { RunStore, idempotencyKey } from "./run-store"
import { stripSecrets } from "./strip-secrets"
import type { WorkflowStore } from "./store"
import { TimerService, type TimerRecord } from "./timers"
import { matchesSignal, type SignalEmission } from "./signals"
import { consumeSelfLabels, wakeMatches, wakeTarget, type WakeResult, type WorkActivity } from "./wake"
import type { EventBus } from "../daemon/event-bus"
import { FOLLOW_UP_PORTS, type EntityRef, type NodeExecutionEntry, type PausedAt, type RunMeta, type Workflow, type WorkflowNode, type WorkflowRun } from "./types"
import { getLedgerMode } from "@/intent/mode"
import { getDefaultLedger } from "@/intent/instance"
import { recordWorkflowDispatch } from "@/intent/sources/workflow"
import { openDb } from "@/storage/sqlite"
import { recordTraceStart, recordTraceEnd } from "@/storage/traces"
import { withRoot } from "@/events/envelope"
import { normalizeChat } from "@/situations/normalize-chat"
import type { IncomingMessage } from "@/channels/types"
import { GATE_CLAIMS, blocksRouter, channelClaim, channelDispatchArgs, dispatchTargets, matchesResume, replyWaitMatches, type ChannelVerdict } from "./channel-claim"

// --- Dispatcher (V2) ---
//
// Entry point called by the hook layer. Given a triggering event:
//
//   1. Find workflows whose trigger filter matches.
//   2. For each match, resolve or create a run keyed by the event's entityRef.
//   3. If the run's home node is a remote peer, forward via mesh.
//   4. Locally: seed the trigger node's output into run.context, then
//      walk the DAG — execute each pending node's handler, fold the output
//      into run.context, enqueue successors, loop until pending is empty
//      or a handler paused / failed the run.
//
// All side effects (adapter calls, agent dispatch) happen inside node
// handlers. This module only orchestrates.

export interface MeshForwarder {
  forwardTransition(peer: string, payload: { workflowId: string; event: TriggerEvent; entityRef: EntityRef }): Promise<void>
  /** Broadcast a fresh trigger event to all healthy mesh peers that may host
   *  remote-allowed workflows for this trigger's source. Implementations
   *  should be best-effort: a failing peer must not block delivery to others
   *  or surface back to the local dispatch path. Optional — when absent,
   *  workflows are local-only as before. */
  broadcastTrigger?(payload: {
    trigger: { source: string; project?: string; repo?: string; chat?: string; labels?: string[] }
    entityRef: EntityRef
    event: TriggerEvent
  }): Promise<void>
  /** Forward an outbound channel send to whichever peer hosts the channel.
   *  Returns the message id from the remote adapter (or null when not
   *  available). Throws when no healthy peer hosts the channel — callers
   *  should treat that as a hard error and surface it as the action's
   *  failure. Optional — when absent, workflow `action.send` to a non-local
   *  channel just errors out, preserving today's behaviour. */
  forwardChannelSend?(payload: {
    channel: string
    chatId: string
    text: string
    accountId?: string
    parseMode?: string
    replyTo?: string
    /** Passed on to the peer's /channel/send (#1892, S16). */
    countsAsReply?: boolean
    situation?: { id: string; endGeneration: number }
  }): Promise<{ messageId: string | null }>
}

export interface TriggerEvent {
  /** Stable event id — used by idempotency keys so retried webhooks
   *  collapse into the same node execution. */
  id: string
  /** Output bundle produced by the trigger node. Hooks build this from
   *  the raw channel payload. Goes directly into `run.context[triggerId]`. */
  payload: Record<string, unknown>
}

export interface DispatcherOptions {
  store: WorkflowStore
  runs: RunStore
  nodeId: string
  forwarder?: MeshForwarder
  channels: Record<string, unknown>
  agents: { execute(req: AgentExecuteRequest): Promise<AgentExecuteResponse> }
  log?: (msg: string) => void
  /** Optional timer service. When provided, `timer.boundary` nodes
   *  schedule against it and resume on fire. When omitted, a default is
   *  constructed but its loop is NOT started — callers can start it via
   *  `dispatcher.timers.start()` once (typically at daemon boot). */
  timers?: TimerService
  /** Told of every signal emitted here; the daemon logs it (#3194). */
  onSignal?: (emission: SignalEmission) => void
  /** The logged signals, read back so a wait whose signal was logged but
   *  never delivered (a stop in between) still gets it (#3194). */
  signalLog?: {
    /** Where the log stands now. */
    mark(): number
    /** Signals of this name logged after `mark`, oldest first. */
    after(name: string, mark: number): SignalEmission[]
  }
  /** Optional observability bus. When present, the dispatcher emits
   *  run-phase events (created / ok / failed / paused / resumed /
   *  completed) so operators can watch live via SSE or CLI. No-op when
   *  absent — the dispatcher runs exactly as before. */
  events?: EventBus
  /** Follow-up (#788): how the engine tells and asks the owner. */
  owner?: OwnerPort
  /** Follow-up defaults, read at each use so a settings change applies. */
  followUp?: () => FollowUpDefaults
  /** A follow-up run ended (completed, failed, canceled). Called once. */
  onRunEnded?: (run: WorkflowRun, workflow: Workflow | null) => void | Promise<void>
  /** A follow-up step is blocked and needs the owner. Called once per block. */
  onBlocked?: (run: WorkflowRun, workflow: Workflow, nodeId: string, reason: string) => void | Promise<void>
  /** Refuses a run before it is created: returns why, or null to allow.
   *  Checked for startRun and for a child run (#1892: the situation
   *  workflows run only when the situation record starts them). */
  startGuard?: (workflowId: string, meta: Partial<RunMeta> | undefined) => string | null
  /** Mints an action.run step's proof (#1849). Absent: steps get none. */
  stepProof?: StepProofMinter
  /** Leaves a notice for an agent of this node (#2334): a step held long
   *  in the node queue tells the workflow's owner agent. */
  noticeAgent?: (agentId: string, from: string, text: string) => void
}

/** An inbound message a `person.wait` step may be waiting for. */
export interface InboundReply {
  channel: string
  chatId: string
  accountId?: string
  /** Who wrote it, in a group. */
  senderId?: string
  senderName?: string
  text: string
  media?: unknown
  messageId?: string
}

const TERMINAL = new Set(["completed", "failed", "canceled"])

/** Node types the start-up recovery (#876) may run again by itself after a
 *  restart cut a walk off: they read or decide, and running one twice
 *  changes nothing outside the run. Every other type (agent, action.*
 *  that writes, subProcess, signal.emit) may already have acted, so a run
 *  with one of them pending is held for the owner instead. */
const REPEAT_SAFE_NODE_TYPES = new Set([
  "trigger.channel", "trigger.manual", "trigger.cron", "trigger.hook", "trigger.form", "trigger.poll",
  "transform", "classify", "branch", "gateway.parallel", "rule",
  "action.readLabel", "signal.wait", "timer.boundary", "checkpoint", "end",
])

/** Subset of channel adapter API used for the auto-acknowledge lifecycle on
 *  channel-triggered runs. Duck-typed so any adapter implementing react +
 *  sendTyping (telegram today, future whatsapp/discord) gets the UX for free.
 *  The accountId arg is forwarded so multi-account adapters reply on the
 *  originating bot, not whichever bot the chat was last seen on. */
interface AckCapableAdapter {
  react?: (chatId: string, messageId: string, emoji?: string, accountId?: string) => Promise<void> | void
  sendTyping?: (chatId: string, accountId?: string) => Promise<void> | void
}

const ACK_TYPING_INTERVAL_MS = 4000

/** Max parallel node handlers per run. Caps fan-out storms (e.g.,
 *  gateway.parallel(fanOut) → 100 branches) from exhausting agent
 *  slots. Chosen to be meaningful for the common case (3–8 parallel
 *  approvers / implementations) while never going wild. */
const MAX_PARALLEL_PER_RUN = 8

export class WorkflowDispatcher {
  private readonly store: WorkflowStore
  private readonly runs: RunStore
  private readonly nodeId: string
  private readonly forwarder?: MeshForwarder
  private readonly channels: Record<string, unknown>
  private readonly agents: { execute(req: AgentExecuteRequest): Promise<AgentExecuteResponse> }
  private readonly log: (msg: string) => void
  readonly timers: TimerService
  private readonly onSignal?: (emission: SignalEmission) => void
  private readonly signalLog?: DispatcherOptions["signalLog"]
  readonly events?: EventBus
  owner?: OwnerPort
  private readonly followUpDefaults: () => FollowUpDefaults
  private readonly onRunEnded?: DispatcherOptions["onRunEnded"]
  private readonly onBlocked?: DispatcherOptions["onBlocked"]
  private readonly startGuard?: DispatcherOptions["startGuard"]
  private readonly stepProof?: StepProofMinter
  private readonly noticeAgent?: (agentId: string, from: string, text: string) => void
  /** Revokers of the step proofs live per run, so cancelling a run ends
   *  the proof of a step still running (#1849). */
  private readonly liveProofs = new Map<string, Set<() => void>>()
  /** Runs paused on a timerWait, for the recovery sweep (#1816). Filled by
   *  one full scan on the first sweep, then kept up as runs pause, so a
   *  sweep reads only these run files, not every run on disk. */
  private timerWaitRuns?: Set<string>
  /** When this dispatcher started. The start-up recovery (#876) only
   *  touches runs last written before it, so a run that started after
   *  boot is never walked twice. */
  private readonly bootAt = new Date().toISOString()
  private startRecoveryDone = false
  /** Walk loops going on now, per run. Recovery and an owner's resume
   *  (#876) walk a run only when nothing walks it already. */
  private readonly walking = new Map<string, number>()
  /** Runs paused on person.wait, by channel. Read on every inbound
   *  message, so it is kept in memory: built from disk once, then kept up
   *  to date as runs pause. A stale entry costs one read; the run's own
   *  pause is checked before it takes a message. */
  private replyWaiters: Map<string, Set<string>> | null = null
  /** "done" an agent reported from inside its own step's turn, before
   *  the turn ended (runId:nodeId). Applied when the turn ends. */
  private readonly earlyDone = new Map<string, Record<string, unknown>>()
  /** Per-run typing timer. Started when a channel-triggered run is created or
   *  resumed; stopped when the run terminates (completed / failed / canceled
   *  / paused). Keyed by runId so concurrent channel runs don't stomp on each
   *  other's lifecycles. */
  private readonly ackTypingTimers: Map<string, ReturnType<typeof setInterval>> = new Map()
  /** Per-run commit chain. The parallel walk loop fires node handlers
   *  concurrently via Promise.allSettled, but every state-mutating
   *  operation (recordExecution, joinCounter update, pause transition,
   *  resume) must land atomically — runs are a single log and the
   *  read-update-write on joinCounters + dedup check on idempotencyKey
   *  need to see a consistent snapshot. Serialising commits through a
   *  per-run promise chain gives us that guarantee without a broader
   *  global lock; different runs still progress independently. */
  private readonly commitChains: Map<string, Promise<unknown>> = new Map()

  constructor(opts: DispatcherOptions) {
    this.store = opts.store
    this.runs = opts.runs
    this.nodeId = opts.nodeId
    this.forwarder = opts.forwarder
    this.channels = opts.channels
    this.agents = opts.agents
    this.log = opts.log ?? (() => {})
    this.timers = opts.timers ?? new TimerService({ log: (m) => this.log(m) })
    this.onSignal = opts.onSignal
    this.signalLog = opts.signalLog
    this.events = opts.events
    this.owner = opts.owner
    this.followUpDefaults = opts.followUp ?? (() => DEFAULT_FOLLOW_UP)
    this.onRunEnded = opts.onRunEnded
    this.onBlocked = opts.onBlocked
    this.startGuard = opts.startGuard
    this.stepProof = opts.stepProof
    this.noticeAgent = opts.noticeAgent

    // Register the timer-fire callback once. TimerService is a per-node
    // singleton; re-registration would clobber prior instances, but the
    // dispatcher also is, so this is safe.
    this.timers.onFire((t) => this.resumeFromTimer(t))
    // Resume paused timer runs whose timer was lost (#1816).
    // On the first sweep, also pick up runs a daemon stop left behind (#876).
    this.timers.onSweep(async () => {
      if (!this.startRecoveryDone) {
        this.startRecoveryDone = true
        // #2648: the recovery lists open runs; built first, that list is
        // read from the index, not from every run file on the main thread.
        if (!this.runs.index.ready) await this.runs.buildIndex().catch((e: any) => this.log(`[workflows] run index build failed: ${e?.message ?? e}`))
        await this.recoverStuckRuns().catch((e: any) => this.log(`[workflows] start-up recovery failed: ${e?.message ?? e}`))
        await this.recoverMissedSignals().catch((e: any) => this.log(`[workflows] missed-signal recovery failed: ${e?.message ?? e}`))
      }
      return this.recoverOverdueTimers()
    })
  }

  /** Publish a run-phase event if an EventBus is configured. No-op
   *  otherwise. Used by the walk loop + resume paths so operators can
   *  Monitor runs live. */
  /** A step held long in the node queue (#2334): one log line, one run
   *  event, one notice to the workflow's owner agent (else the agent that
   *  started the run). When that agent is the held step's own agent, a
   *  notice to it would wait behind the held run, so the owner person is
   *  told instead (OwnerPort.notify); with no owner port it falls back to
   *  the agent notice. The queue calls it once per wait. */
  private stepHeld(workflow: Workflow, run: WorkflowRun, nodeId: string, text: string): void {
    this.log(`[workflow:${workflow.id}] run ${run.id}: ${text}`)
    this.emitRunEvent({ runId: run.id, workflowId: workflow.id, nodeId, phase: "held", status: "running", note: text.slice(0, 200), rootId: run.eventRootId })
    const to = workflow.ownerAgent ?? run.meta?.startedBy
    const notice = `${text} Run ${run.id}. It fails with queue_timeout when its queue time runs out.`
    const node = workflow.nodes.find((n) => n.id === nodeId)
    const heldAgent = node?.type === "agent" ? String((node.config as { agentId?: unknown }).agentId ?? "") : ""
    if (to && heldAgent && to === heldAgent && this.owner) {
      try {
        this.owner.notify(notice, run).catch((e: any) => this.log(`[workflow:${workflow.id}] run ${run.id}: held notice to the owner failed: ${e?.message ?? e}`))
      } catch (e: any) {
        this.log(`[workflow:${workflow.id}] run ${run.id}: held notice to the owner failed: ${e?.message ?? e}`)
      }
      return
    }
    if (!to || !this.noticeAgent) return
    try {
      this.noticeAgent(to, `workflow ${workflow.id}`, notice)
    } catch (e: any) {
      this.log(`[workflow:${workflow.id}] run ${run.id}: held notice not left: ${e?.message ?? e}`)
    }
  }

  private emitRunEvent(args: {
    runId: string; workflowId: string; nodeId?: string; phase: string; status?: string; note?: string; homeNode?: string
    /** The run's event root; defaults to the current root context. */
    rootId?: string
  }): void {
    if (!this.events) return
    try {
      this.events.publish({
        kind: "run",
        runId: args.runId, workflowId: args.workflowId,
        nodeId: args.nodeId, phase: args.phase,
        status: args.status, note: args.note, homeNode: args.homeNode,
        rootId: args.rootId,
      })
    } catch { /* defensive — a bus failure never breaks the engine */ }
  }

  /** Serialise a state-mutating operation against all other commits for
   *  the same run. Parallel branches execute their handlers concurrently,
   *  but their commits land one after another — keeping joinCounters +
   *  pending + pausedAt + recordExecution dedup consistent. */
  private async commit<T>(runId: string, fn: () => Promise<T> | T): Promise<T> {
    const prev = this.commitChains.get(runId) ?? Promise.resolve()
    const next = prev.then(() => fn(), () => fn())
    // Keep the chain alive until the caller's fn settles. We don't care
    // about fn's result type for the chain tail — `unknown` is enough.
    this.commitChains.set(runId, next.then(() => undefined, () => undefined))
    return next as Promise<T>
  }

  /** Public helper for the HTTP API to emit a signal programmatically. */
  emitSignal(args: { name: string; scope?: "workflow" | "global"; workflowId?: string; payload?: Record<string, unknown> }): SignalEmission {
    const emission: SignalEmission = {
      name: args.name,
      scope: args.scope ?? "global",
      workflowId: args.workflowId ?? "",
      payload: args.payload ?? {},
      emittedAt: new Date().toISOString(),
    }
    try { this.onSignal?.(emission) } catch (e: any) { this.log(`[workflows] signal "${emission.name}" not logged: ${e?.message ?? e}`) }
    // Resume the paused signalWait runs it matches. A full scan of the
    // active runs per emission is cheap (hundreds at most).
    void this.resumeFromSignal(emission)
      .catch((e: any) => this.log(`[workflows] resume from signal "${emission.name}" failed: ${e?.message ?? e}`))
    if (this.events) {
      try {
        this.events.publish({
          kind: "signal",
          name: emission.name,
          scope: emission.scope,
          workflowId: emission.workflowId || undefined,
          payload: emission.payload,
        })
      } catch { /* ignore */ }
    }
    return emission
  }

  /** Callback when a signal is published. Finds paused `signalWait` runs
   *  whose filter matches and resumes them. */
  private async resumeFromSignal(emission: SignalEmission): Promise<void> {
    for (const run of this.runs.list({ active: true })) await this.deliverSignal(run, emission)
  }

  /** Resume the paused `signalWait` runs whose signal is already in the log:
   *  emitted after the wait began, but the daemon stopped before it resumed
   *  them. The oldest matching signal wins. A run paused before waits
   *  recorded where the log stood is left to the next live signal. */
  async recoverMissedSignals(): Promise<number> {
    if (!this.signalLog) return 0
    let resumed = 0
    for (const run of this.runs.list({ active: true })) {
      const p = run.pausedAt
      if (run.status !== "paused" || p?.kind !== "signalWait" || p.afterSeq === undefined) continue
      try {
        for (const emission of this.signalLog.after(p.signalName, p.afterSeq)) {
          if (!await this.deliverSignal(run, emission)) continue
          resumed++
          break
        }
      } catch (e: any) {
        this.log(`[workflows] missed-signal recovery of run ${run.id} failed: ${e?.message ?? e}`)
      }
    }
    if (resumed) this.log(`[workflows] start-up recovery: ${resumed} run(s) resumed from a logged signal`)
    return resumed
  }

  /** Resume this run if it waits for this signal. True when it did. */
  private async deliverSignal(run: WorkflowRun, emission: SignalEmission): Promise<boolean> {
    if (run.status !== "paused" || !run.pausedAt || run.pausedAt.kind !== "signalWait") return false
    const waiter = {
      name: run.pausedAt.signalName,
      scope: run.pausedAt.scope,
      workflowId: run.workflowId,
      match: run.pausedAt.match ?? {},
    }
    if (!matchesSignal(waiter, emission)) return false
    const wf = this.store.list().find((w) => w.id === run.workflowId)
    if (!wf) return false
    // Resume under the per-run mutex so a concurrent walk batch (or
    // another signal firing at the same instant) can't see a half-
    // transitioned pausedAt/pending/status set.
    const resumed = await this.commit(run.id, () => {
      const fresh = this.runs.get(run.id)
      if (!fresh || fresh.status !== "paused" || !fresh.pausedAt || fresh.pausedAt.kind !== "signalWait") return false
      if (!matchesSignal({ name: fresh.pausedAt.signalName, scope: fresh.pausedAt.scope, workflowId: fresh.workflowId, match: fresh.pausedAt.match ?? {} }, emission)) return false
      const node = findNode(wf, fresh.pausedAt.nodeId)
      const successors = node ? wf.edges.filter((e) => e.from === node.id).map((e) => e.to) : []
      const output = {
        receivedAt: new Date().toISOString(),
        name: emission.name,
        payload: emission.payload,
      }
      this.runs.recordExecution({
        runId: fresh.id,
        entry: {
          at: output.receivedAt,
          nodeId: fresh.pausedAt.nodeId,
          inputKeys: [],
          status: "resumed",
          output,
          idempotencyKey: idempotencyKey(fresh.id, fresh.pausedAt.nodeId, `signal:${emission.name}:${emission.emittedAt}`),
        },
        nextPending: successors,
        status: "running",
        pausedAt: null,
        context: { ...fresh.context, [fresh.pausedAt.nodeId]: output },
      })
      this.log(`[workflow:${wf.id}] run ${fresh.id} resumed from signal "${emission.name}"`)
      this.emitRunEvent({ runId: fresh.id, workflowId: wf.id, nodeId: fresh.pausedAt.nodeId, phase: "resumed", status: "running", note: `signal:${emission.name}`, rootId: fresh.eventRootId })
      return true
    })
    if (!resumed) return false
    // Keyed by the emission (#3122): a second signal of the same name
    // (a run that waits again) is a new event, not a duplicate.
    void this.walk(wf, run.id, `signal:${emission.name}:${emission.emittedAt}`)
      .catch((e: any) => this.log(`[workflow:${wf.id}] walk-after-signal failed: ${e.message}`))
    return true
  }

  /** A note or label change landed on a work item (src/workflows/wake.ts).
   *  Every run paused on a timer whose `wake` watches that item gets its
   *  timer moved to now, or to the end of its gap after the last wake.
   *  Only pending timers are looked at, so this never reads idle runs. */
  async wake(a: WorkActivity): Promise<Array<{ runId: string; nodeId: string; result: WakeResult }>> {
    const out: Array<{ runId: string; nodeId: string; result: WakeResult }> = []
    const seen = new Set<string>()
    for (const t of this.timers.list()) {
      const key = `${t.runId}:${t.nodeId}`
      if (t.cancelKey !== key || seen.has(key)) continue
      seen.add(key)
      const run = this.runs.get(t.runId)
      const p = run?.pausedAt
      if (!run || p?.kind !== "timerWait" || p.nodeId !== t.nodeId || !wakeMatches(p.wake, a)) continue
      const result: WakeResult = a.selfMarked ? "self" : await this.commit(run.id, () => this.applyWake(run.id, t.nodeId, a))
      this.log(`[workflow:${run.workflowId}] wake run=${run.id} node=${t.nodeId} event=${a.on}:${a.ref} result=${result}`)
      out.push({ runId: run.id, nodeId: t.nodeId, result })
    }
    if (!out.length) this.log(`[workflows] wake event=${a.on}:${a.ref} result=no-run`)
    return out
  }

  /** Runs inside commit(runId). Moves the run's existing timer in place;
   *  `stale` when the run left this wait or the timer already fired, `self`
   *  when it is the run's own recorded label write (used up here). */
  private applyWake(runId: string, nodeId: string, a: WorkActivity): WakeResult {
    const fresh = this.runs.get(runId)
    const p = fresh?.pausedAt
    if (!fresh || fresh.status !== "paused" || p?.kind !== "timerWait" || p.nodeId !== nodeId || !p.wake) return "stale"
    const selfLeft = consumeSelfLabels(p.wake, a)
    if (selfLeft) {
      this.runs.patch(runId, { pausedAt: { ...p, wake: { ...p.wake, selfLabels: selfLeft } } })
      return "self"
    }
    const nowMs = Date.now()
    const target = wakeTarget({ nowMs, lastWakeAt: fresh.meta?.lastWakeAt, minGapSec: p.wake.minGapSec, fireAt: p.fireAt })
    if (!target) return "debounced"
    if (!this.timers.retime(`${runId}:${nodeId}`, target.fireAt)) return "stale"
    this.runs.patch(runId, {
      pausedAt: { ...p, fireAt: target.fireAt },
      ...(target.result === "woke" ? { meta: { lastWakeAt: new Date(nowMs).toISOString() } } : {}),
    })
    return target.result
  }

  /** Callback from the TimerService when a scheduled timer elapses. Reads
   *  the paused run, verifies the pause is still on this timer's node, and
   *  resumes by seeding the timer node's output with { firedAt } and
   *  enqueueing successors. A fire that finds nothing to resume is logged
   *  (#1816): the recovery sweep picks up a run whose timer was lost. */
  private async resumeFromTimer(t: TimerRecord): Promise<void> {
    const wfId = this.runs.get(t.runId)?.workflowId
    const wf = wfId ? this.store.list().find((w) => w.id === wfId) : undefined
    if (!wf) {
      this.log(`[workflows] timer ${t.id} for run ${t.runId} dropped: ${wfId ? `workflow "${wfId}" not loaded` : "run not found"}`)
      return
    }
    const kind = this.runs.get(t.runId)?.pausedAt?.kind
    if (kind === "replyWait" || kind === "agentStep") { await this.followUpTimer(wf, t); return }
    if (kind === "subProcess") { await this.subProcessTimeout(t); return }
    const resumed = await this.resumeTimerWait(wf, t.runId, t.nodeId, t.fireAt, {
      key: `timer:${t.id}`,
      note: `timer:${t.id}`,
    })
    if (resumed) {
      void this.walk(wf, t.runId, `timer:${t.id}`)
        .catch((e: any) => this.log(`[workflow:${wf.id}] walk-after-timer failed: ${e.message}`))
    }
  }

  /** Resume a run paused on `nodeId`'s timerWait, due at `fireAt`. Runs
   *  under the run's commit lock and checks the pause is still this one,
   *  so the timer fire and the recovery sweep can race safely: only the
   *  first resumes. Returns whether this call resumed the run. */
  private async resumeTimerWait(
    wf: Workflow, runId: string, nodeId: string, fireAt: string,
    how: { key: string; note: string; recovered?: boolean },
  ): Promise<boolean> {
    return this.commit(runId, () => {
      const fresh = this.runs.get(runId)
      if (!fresh || fresh.status !== "paused") return false
      const p = fresh.pausedAt
      if (!p || p.kind !== "timerWait" || p.nodeId !== nodeId || p.fireAt !== fireAt) return false
      const node = findNode(wf, nodeId)
      const successors = node ? wf.edges.filter((e) => e.from === node.id).map((e) => e.to) : []
      const firedAt = new Date().toISOString()
      const output: Record<string, unknown> = { firedAt, scheduledFor: fireAt, ...(how.recovered ? { recovered: true } : {}) }
      this.runs.recordExecution({
        runId: fresh.id,
        entry: {
          at: firedAt, nodeId, inputKeys: [], status: "resumed", output,
          idempotencyKey: idempotencyKey(fresh.id, nodeId, how.key),
          ...(how.recovered ? { note: "timer-recovered" } : {}),
        },
        nextPending: successors,
        status: "running",
        pausedAt: null,
        context: { ...fresh.context, [nodeId]: output },
      })
      if (how.recovered) {
        // The lost timer's file, if one is somehow still on disk.
        this.timers.cancel({ cancelKey: `${fresh.id}:${nodeId}` })
        const lateS = Math.round((Date.parse(firedAt) - Date.parse(fireAt)) / 1000)
        this.log(`[workflow:${wf.id}] run ${fresh.id} timer-recovered on "${nodeId}" (due ${fireAt}, ${lateS}s overdue)`)
      } else {
        this.log(`[workflow:${wf.id}] run ${fresh.id} resumed from timer "${nodeId}" (fired ${firedAt})`)
      }
      this.emitRunEvent({ runId: fresh.id, workflowId: wf.id, nodeId, phase: "resumed", status: "running", note: how.note, rootId: fresh.eventRootId })
      return true
    })
  }

  /** Recovery sweep (#1816): resume every paused timerWait run whose
   *  fireAt is more than two timer ticks overdue. A healthy timer fires
   *  within one tick, so such a run lost its timer (a dropped fire, a
   *  missing timer file). Each one is resumed and logged as
   *  `timer-recovered`. Runs from the TimerService at start and on its
   *  sweep interval. Only the first call scans every run on disk; later
   *  calls read just the runs in timerWaitRuns. Returns how many runs
   *  were resumed. */
  async recoverOverdueTimers(now: number = Date.now()): Promise<number> {
    const graceMs = 2 * this.timers.tickIntervalMs
    if (!this.timerWaitRuns) {
      const ids = new Set<string>()
      for (const run of this.runs.list({ active: true })) {
        if (run.status === "paused" && run.pausedAt?.kind === "timerWait") ids.add(run.id)
      }
      this.timerWaitRuns = ids
    }
    let recovered = 0
    for (const id of [...this.timerWaitRuns]) {
      const run = this.runs.get(id)
      const p = run?.pausedAt
      if (!run || run.status !== "paused" || !p || p.kind !== "timerWait") { this.timerWaitRuns.delete(id); continue }
      const dueMs = Date.parse(p.fireAt)
      if (Number.isNaN(dueMs) || now - dueMs <= graceMs) continue
      const wf = this.store.list().find((w) => w.id === run.workflowId)
      if (!wf) {
        this.log(`[workflows] run ${run.id} timer overdue on "${p.nodeId}" but workflow "${run.workflowId}" is not loaded — left paused`)
        continue
      }
      const ok = await this.resumeTimerWait(wf, run.id, p.nodeId, p.fireAt, {
        key: `timer-recovered:${p.fireAt}`,
        note: "timer-recovered",
        recovered: true,
      })
      if (!ok) continue
      recovered++
      void this.walk(wf, run.id, `timer-recovered:${p.nodeId}:${p.fireAt}`)
        .catch((e: any) => this.log(`[workflow:${wf.id}] walk-after-timer-recovery failed: ${e.message}`))
    }
    return recovered
  }

  /** Start-up recovery (#876). Runs once, on the first timer sweep, over
   *  runs last written before this dispatcher started. One rule, the same
   *  as the owner's `resume`: recovery only moves a run on by itself when
   *  doing so cannot repeat or lose anything; the rest is held and logged
   *  for the owner, who moves it with `agentx workflow resume`.
   *  - a run left `running` with steps pending (the daemon stopped in the
   *    middle of a step) is walked again from its pending steps, only when
   *    every pending step is repeat-safe (REPEAT_SAFE_NODE_TYPES). Steps
   *    already done left `pending` when they were recorded, so they do not
   *    run twice. A pending step that may have acted (an agent, a send, a
   *    merge or deploy action, a child run) is not run again: the run is
   *    set to paused and logged, and the owner's resume walks it, so the
   *    step runs again at most once and only when the owner asks;
   *  - a parent waiting on a subProcess child that has already ended: a
   *    completed child moves the parent on (its `done` port). A failed or
   *    canceled child is held: the parent is left paused and logged, so
   *    the owner's resume runs the step again with a new child, exactly as
   *    `resumeRun` does. Recovery never fails a parent by itself.
   *  Children are walked before their parents are checked, so a child
   *  that ends on this walk resumes its parent the normal way.
   *  Task runs (#883) are left out on purpose: `list` excludes them, and
   *  they are not walked by this engine (their agent task owns them). */
  async recoverStuckRuns(): Promise<{ walked: number; parents: number; held: number }> {
    const stale = this.runs.list({ active: true }).filter((r) => r.updatedAt < this.bootAt)
    let walked = 0
    let parents = 0
    let held = 0
    for (const run of stale) {
      try {
        // A step the last daemon never started (#2436): safe to run again.
        if (run.status === "paused" && run.pausedAt?.kind === "queueClosed") {
          if (await this.rerunQueueClosed(run.id, "start-up recovery")) walked++
          continue
        }
        if (run.status !== "running" || run.pending.length === 0 || run.pausedAt) continue
        if (this.walking.has(run.id)) continue
        const wf = this.store.list().find((w) => w.id === run.workflowId)
        if (!wf) { this.log(`[workflows] run ${run.id} was cut off with steps pending but workflow "${run.workflowId}" is not loaded — left as it is`); continue }
        const unsafe = run.pending.filter((id) => !REPEAT_SAFE_NODE_TYPES.has(findNode(wf, id)?.type ?? ""))
        if (unsafe.length > 0) {
          let paused = false
          await this.commit(run.id, () => {
            const fresh = this.runs.get(run.id)
            if (!fresh || fresh.status !== "running" || fresh.pausedAt || this.walking.has(fresh.id)) return
            this.runs.setStatus(fresh.id, "paused")
            paused = true
          })
          if (paused) {
            held++
            this.log(`[workflow:${wf.id}] run ${run.id} was cut off by a stop at ${unsafe.join(", ")}, which may already have acted — held for the owner (paused). Run it again with: agentx workflow resume ${run.id}`)
          }
          continue
        }
        this.log(`[workflow:${wf.id}] run ${run.id} recovered at start: walking again from ${run.pending.join(", ")}`)
        walked++
        void this.walk(wf, run.id, `recovered:${this.bootAt}`)
          .catch((e: any) => this.log(`[workflow:${wf.id}] walk-after-recovery failed: ${e?.message ?? e}`))
      } catch (e: any) {
        this.log(`[workflows] start-up recovery of run ${run.id} failed: ${e?.message ?? e}`)
      }
    }
    for (const run of stale) {
      try {
        const r = await this.resumeEndedChild(run.id)
        if (r === "moved") parents++
        else if (r === "held") held++
      } catch (e: any) {
        this.log(`[workflows] start-up recovery of parent ${run.id} failed: ${e?.message ?? e}`)
      }
    }
    if (walked || parents || held) this.log(`[workflows] start-up recovery: ${walked} run(s) walked again, ${parents} parent(s) moved on from a completed child, ${held} run(s) held for the owner`)
    return { walked, parents, held }
  }

  /** Runs again the agent step a restart refused before its turn started
   *  (#2436, pausedAt queueClosed). Nothing ran, so the step runs once
   *  more; false when the run is no longer paused there. */
  private async rerunQueueClosed(runId: string, by: string): Promise<boolean> {
    const run0 = this.runs.get(runId)
    const wf = run0 && this.store.list().find((w) => w.id === run0.workflowId)
    if (!wf) {
      this.log(`[workflows] run ${runId} waits at a step the restart did not start, but workflow "${run0?.workflowId ?? "?"}" is not loaded — left as it is`)
      return false
    }
    let nodeId = ""
    await this.commit(runId, () => {
      const fresh = this.runs.get(runId)
      const p = fresh?.pausedAt
      if (!fresh || fresh.status !== "paused" || p?.kind !== "queueClosed" || this.walking.has(fresh.id)) return
      nodeId = p.nodeId
      this.runs.recordExecution({
        runId: fresh.id,
        entry: {
          at: new Date().toISOString(), nodeId, inputKeys: [], status: "resumed",
          idempotencyKey: idempotencyKey(fresh.id, nodeId, `queue-closed:${this.bootAt}`),
          note: `not started before the restart; run again by ${by}`.slice(0, 200),
        },
        nextPending: [nodeId, ...fresh.pending.filter((x) => x !== nodeId)],
        status: "running",
        pausedAt: null,
      })
    })
    if (!nodeId) return false
    this.log(`[workflow:${wf.id}] run ${runId}: "${nodeId}" had not started when AgentX restarted; runs again (${by})`)
    void this.walk(wf, runId, `queue-closed:${this.bootAt}`)
      .catch((e: any) => this.log(`[workflow:${wf.id}] walk after restart failed: ${e?.message ?? e}`))
    return true
  }

  /** A parent still waiting on a subProcess child that has ended. A
   *  completed child: the parent gets its result ("moved"). A failed or
   *  canceled child: the parent is left paused for the owner ("held"). */
  private async resumeEndedChild(runId: string): Promise<"moved" | "held" | "none"> {
    const run = this.runs.get(runId)
    const p = run?.pausedAt
    if (!run || p?.kind !== "subProcess") return "none"
    if (run.status !== "paused" && !(run.status === "running" && run.pending.length === 0)) return "none"
    const child = this.runs.get(p.childRunId)
    if (!child) {
      this.log(`[workflow:${run.workflowId}] run ${run.id} waits on child ${p.childRunId} at "${p.nodeId}", but that run is gone — held for the owner. Run the step again with: agentx workflow resume ${run.id}`)
      return "held"
    }
    if (!TERMINAL.has(child.status)) return "none"
    if (child.status === "completed") {
      await this.resumeParent({ parentRunId: run.id, parentNodeId: p.nodeId, childRunId: child.id })
      return "moved"
    }
    // Failed or canceled: never fail the parent here. A parent an old CLI
    // resume set to `running` goes back to paused, so it reads as waiting.
    await this.commit(run.id, () => {
      const fresh = this.runs.get(run.id)
      if (fresh?.status === "running" && fresh.pending.length === 0 && !this.walking.has(fresh.id)) this.runs.setStatus(fresh.id, "paused")
    })
    this.log(`[workflow:${run.workflowId}] run ${run.id} waits at "${p.nodeId}" on child ${child.id}, which ${child.status} — held for the owner. Run the step again with: agentx workflow resume ${run.id}`)
    return "held"
  }

  /** The owner resumes a run (#876, `agentx workflow resume`). It does
   *  what the run needs to move, not only change its status:
   *  - paused by `workflow pause` (no pause reason): walked again;
   *  - left `running` with steps pending and no walk: walked again;
   *  - waiting on a subProcess child that completed: the parent takes the
   *    `done` port. The child failed or was canceled: the node runs again
   *    and starts a new child. The child is still going: the child is
   *    resumed the same way;
   *  - paused on anything else (a timer, a reply, an agent step, a stop):
   *    refused, with what it waits for. */
  async resumeRun(runId: string): Promise<{ ok: boolean; action: string }> {
    const run = this.runs.get(runId)
    if (!run) return { ok: false, action: `no such run: ${runId}` }
    if (TERMINAL.has(run.status)) return { ok: false, action: `run ${runId} has already ended (${run.status})` }
    const wf = this.store.list().find((w) => w.id === run.workflowId)
    if (!wf) return { ok: false, action: `workflow "${run.workflowId}" is not loaded` }
    const p = run.pausedAt

    if (p?.kind === "subProcess" && (run.status === "paused" || run.pending.length === 0)) {
      const child = this.runs.get(p.childRunId)
      if (child && !TERMINAL.has(child.status)) {
        const inner = await this.resumeRun(child.id)
        return { ok: inner.ok, action: `waits on child ${child.id}: ${inner.action}` }
      }
      if (child?.status === "completed") {
        await this.resumeParent({ parentRunId: run.id, parentNodeId: p.nodeId, childRunId: child.id })
        return { ok: true, action: `child ${child.id} had completed: moved on from "${p.nodeId}"` }
      }
      // The child failed, was canceled or is gone: run the node again.
      const why = child ? `child ${child.id} ${child.status}` : `child ${p.childRunId} is gone`
      let rerun = false
      await this.commit(run.id, () => {
        const fresh = this.runs.get(run.id)
        if (!fresh || fresh.pausedAt?.kind !== "subProcess" || fresh.pausedAt.childRunId !== p.childRunId) return
        this.timers.cancel({ cancelKey: `${fresh.id}:${p.nodeId}` })
        this.runs.recordExecution({
          runId: fresh.id,
          entry: { at: new Date().toISOString(), nodeId: p.nodeId, inputKeys: [], status: "resumed", idempotencyKey: idempotencyKey(fresh.id, p.nodeId, `rerun:${Date.now()}`), note: `resumed by the owner: "${p.nodeId}" runs again (${why})`.slice(0, 200) },
          nextPending: [p.nodeId, ...fresh.pending.filter((x) => x !== p.nodeId)],
          status: "running",
          pausedAt: null,
        })
        rerun = true
      })
      if (!rerun) return { ok: false, action: `run ${runId} changed while resuming; try again` }
      this.log(`[workflow:${wf.id}] run ${run.id} resumed by the owner: "${p.nodeId}" runs again (${why})`)
      void this.walk(wf, run.id, `resume:${Date.now()}`)
        .catch((e: any) => this.log(`[workflow:${wf.id}] walk-after-resume failed: ${e?.message ?? e}`))
      return { ok: true, action: `"${p.nodeId}" runs again with a new child (${why})` }
    }

    if (run.status === "paused" && p?.kind === "queueClosed") {
      return await this.rerunQueueClosed(run.id, "the owner")
        ? { ok: true, action: `"${p.nodeId}" runs again (it had not started when AgentX restarted)` }
        : { ok: false, action: `run ${runId} changed while resuming; try again` }
    }
    if (run.status === "paused" && p) {
      const hint = p.kind === "agentStop" ? ` Resume it with: agentx signal resume ${p.taskId ?? "<taskId>"}` : ""
      return { ok: false, action: `run ${runId} waits on ${p.kind} at "${p.nodeId}"; it moves on when that comes.${hint}` }
    }
    if (this.walking.has(run.id)) {
      // Paused while its walk finishes the step it is on: that walk stops
      // after the step and would leave the run paused, so say so rather
      // than report it moving.
      if (run.status === "paused") return { ok: false, action: `run ${runId} is finishing the step it is on; resume it again when that step ends` }
      return { ok: true, action: `run ${runId} is already moving` }
    }
    if (run.pending.length === 0) return { ok: false, action: `run ${runId} has no step pending` }
    let go = false
    await this.commit(run.id, () => {
      const fresh = this.runs.get(run.id)
      if (!fresh || TERMINAL.has(fresh.status) || fresh.pausedAt || this.walking.has(fresh.id) || fresh.pending.length === 0) return
      if (fresh.status === "paused") this.runs.setStatus(fresh.id, "running")
      go = true
    })
    if (!go) return { ok: false, action: `run ${runId} changed while resuming; try again` }
    this.log(`[workflow:${wf.id}] run ${run.id} resumed by the owner: walking ${run.pending.join(", ")}`)
    void this.walk(wf, run.id, `resume:${Date.now()}`)
      .catch((e: any) => this.log(`[workflow:${wf.id}] walk-after-resume failed: ${e?.message ?? e}`))
    return { ok: true, action: `walking ${run.pending.join(", ")}` }
  }

  /** Fire a specific workflow by id, bypassing matchByTrigger. Used by
   *  `trigger.hook` and `trigger.cron` subscribers — they already KNOW
   *  which workflow they're firing, and the workflow's trigger config
   *  may not carry a `source` field to match against the caller's event.
   *  `trigger` is synthesized so the reused dispatchOne path still has
   *  something to feed matchesResume/paused-run resume logic. */
  async dispatchWorkflow(args: {
    workflowId: string
    entityRef: EntityRef
    event: TriggerEvent
    trigger?: { source?: string; project?: string; repo?: string; chat?: string; labels?: string[] }
  }): Promise<{ claimed: boolean; run: WorkflowRun | null }> {
    const wf = this.store.list().find((w) => w.id === args.workflowId)
    if (!wf) { this.log(`[workflows] dispatchWorkflow: workflow "${args.workflowId}" not found`); return { claimed: false, run: null } }
    // Runs are indexed by entity only. A run of another workflow on this
    // entity must not be resumed, or walked with this workflow's graph.
    const activeRunId = this.runs.getActiveByEntity(args.entityRef)
    const active = activeRunId ? this.runs.get(activeRunId) : null
    if (active && active.workflowId !== wf.id) {
      this.log(`[workflow:${wf.id}] entity ${args.entityRef.id} has run ${active.id} of workflow "${active.workflowId}" — not dispatching`)
      return { claimed: false, run: null }
    }
    const triggerNode = wf.nodes.find((n) => n.type.startsWith("trigger."))
    const cfg = (triggerNode?.config ?? {}) as { source?: string; filter?: Record<string, unknown> }
    const effective = {
      source: args.trigger?.source ?? cfg.source ?? "hook",
      project: args.trigger?.project,
      repo: args.trigger?.repo,
      chat: args.trigger?.chat,
      labels: args.trigger?.labels,
    }
    return this.dispatchOne(wf, args.entityRef, stripSecrets(args.event), effective)
  }

  /** Fire 👀 + start the typing loop for a channel-triggered run, mirroring
   *  what MessageRouter does when it owns the conversation. Without this,
   *  workflow-claimed messages lose the "I see you, I'm working on it" UX
   *  that users learn to expect from the agent path.
   *
   *  Best-effort throughout: a failing adapter call must not break the walk.
   *  Idempotent: repeated calls for the same runId no-op (typing loop stays). */
  private startChannelAck(runId: string, payload: Record<string, unknown>): void {
    const channel = String(payload.channel ?? "")
    const chatId = String(payload.chatId ?? "")
    if (!channel || !chatId) return
    const adapter = this.channels[channel] as AckCapableAdapter | undefined
    if (!adapter) return
    const accountId = typeof payload.accountId === "string" ? payload.accountId : undefined
    const event = payload.event as { id?: unknown } | undefined
    const messageId = typeof event?.id === "string" ? event.id : (event?.id != null ? String(event.id) : undefined)

    if (messageId && adapter.react) {
      try { void Promise.resolve(adapter.react(chatId, messageId, "👀", accountId)).catch(() => {}) }
      catch { /* swallow — ack is decorative */ }
    }
    if (this.ackTypingTimers.has(runId)) return
    if (!adapter.sendTyping) return
    const tick = () => {
      try { void Promise.resolve(adapter.sendTyping!(chatId, accountId)).catch(() => {}) }
      catch { /* swallow */ }
    }
    tick()
    const timer = setInterval(tick, ACK_TYPING_INTERVAL_MS)
    this.ackTypingTimers.set(runId, timer)
  }

  /** Stop the typing loop for a run. Called when a run leaves the running
   *  state (terminal status OR pause — paused runs are waiting on an external
   *  event and should not appear "still typing"). */
  private stopChannelAck(runId: string): void {
    const timer = this.ackTypingTimers.get(runId)
    if (!timer) return
    clearInterval(timer)
    this.ackTypingTimers.delete(runId)
  }

  /** Main entry. The hook subscribers map channel events into this shape.
   *  `claimed` lists workflows that are actively handling this event for the
   *  entity — newly created, resumed, forwarded to a remote home, or dropped
   *  as a concurrent duplicate of a running run. The pre:channel-message hook
   *  uses this to suppress the router's default reply so the workflow owns
   *  the conversation (no double-send). A paused run whose resumeMatch didn't
   *  accept the event is deliberately NOT claimed, so unrelated chatter flows
   *  through the default agent while the workflow waits for the signal it
   *  cares about. */
  async dispatch(args: {
    trigger: { source: string; project?: string; repo?: string; chat?: string; labels?: string[] }
    entityRef: EntityRef
    event: TriggerEvent
    /** When true, this dispatch was initiated by a peer's broadcast (received
     *  via /workflow/event with kind=trigger). Only workflows that have
     *  explicitly opted in via `mesh.allowRemote: true` (and pass the
     *  `mesh.peers` allowlist when set) match in that mode — local workflows
     *  without the opt-in stay isolated. The flag also short-circuits the
     *  outbound fan-out below so a remote-origin dispatch never re-broadcasts
     *  back through the mesh (no echo loops). */
    fromRemote?: { peer: string }
    /** The courtesy gate (#1892) would drop this message if no run took
     *  it, and it is enforcing: an existing run still takes it (forward,
     *  resume, running), but no new run starts and no mesh peer is asked
     *  to start one. */
    noStart?: boolean
    /** Told when a new run starts for a message the gate would drop but
     *  does not enforce (shadow mode), so the router can log it. */
    onGatedStart?: () => void
  }): Promise<{ claimed: Workflow[]; runs: WorkflowRun[] }> {
    // Runs and mesh peers both get this event: no credential goes to either.
    const event = stripSecrets(args.event)
    const matches = this.matchByTrigger(args.trigger, args.fromRemote)
    const toRun = dispatchTargets(matches)
    const claimed: Workflow[] = []
    const runs: WorkflowRun[] = []
    for (const wf of toRun) {
      const r = await this.dispatchOne(wf, args.entityRef, event, args.trigger, args.noStart)
      if (r.claimed) claimed.push(wf)
      if (r.run) runs.push(r.run)
      if (r.started) args.onGatedStart?.()
    }

    // Mesh trigger fan-out. Only emit on local-origin dispatches; broadcasts
    // from peers (`fromRemote`) are never re-broadcast or we'd echo. The
    // forwarder decides per-peer whether to actually deliver — typically based
    // on cached peer agent-cards advertising allowRemote workflows for this
    // trigger source.
    if (!args.fromRemote && !args.noStart && this.forwarder?.broadcastTrigger) {
      // Fire-and-forget: a slow / unhealthy peer must not delay the local
      // hook return path that the router awaits. Failures are logged inside
      // the forwarder.
      void Promise.resolve(this.forwarder.broadcastTrigger({
        trigger: args.trigger,
        entityRef: args.entityRef,
        event,
      })).catch((e: any) => this.log(`[mesh-broadcast] ${e?.message ?? e}`))
    }

    return { claimed, runs }
  }

  private matchByTrigger(
    t: { source: string; project?: string; repo?: string; chat?: string; labels?: string[] },
    fromRemote?: { peer: string },
  ): Workflow[] {
    const all = this.store.list()
    const out: Workflow[] = []
    for (const wf of all) {
      // Lifecycle gate: only `active` workflows match new triggers.
      // disabled (operator kill switch) and quarantined (set by the
      // conflict detector) both opt out of fresh dispatches; in-flight
      // runs created while active continue to advance.
      if (wf.state && wf.state !== "active") continue
      // Mesh isolation: remote-origin events only see workflows that opted in.
      if (fromRemote) {
        if (!wf.mesh?.allowRemote) continue
        const allowed = wf.mesh.peers
        if (allowed && allowed.length > 0 && !allowed.includes(fromRemote.peer)) continue
      }
      const trigger = wf.nodes.find((n) => n.type.startsWith("trigger."))
      if (!trigger) continue
      const cfg = trigger.config as {
        source?: string
        filter?: { project?: string; repo?: string; chat?: string; labels?: string[]; fromJid?: string }
      }
      if (cfg.source !== t.source) continue
      // Project-scope gate. A workflow's top-level `project:` field is
      // a hard scope: events from a different project never match. This
      // is what stops cross-tenant fan-out — e.g. an `on:gitlab-issue`
      // event from `initech/int.initech.example.com` reaching `globex-pm-triage` (which is
      // tagged `project: globex/globex-system-v2`). Workflows with no
      // `project` field are global and match across projects (rare —
      // typically cross-project chores or templates). Events with no
      // `t.project` (manual / cron / 1:1 chat) bypass this check; the
      // project field only constrains project-scoped event sources.
      if (wf.project && t.project && wf.project !== t.project) continue
      const f = cfg.filter
      if (f) {
        if (f.project && f.project !== "*" && f.project !== t.project) continue
        if (f.repo && f.repo !== "*" && f.repo !== t.repo) continue
        if (f.chat && f.chat !== "*" && normalizeChat(t.source, f.chat) !== normalizeChat(t.source, t.chat)) continue
        if (f.labels?.length) {
          const have = new Set(t.labels ?? [])
          const hit = f.labels.some((l) => have.has(l))
          if (!hit) continue
        }
      }
      out.push(wf)
    }
    return out.sort((a, b) => b.priority - a.priority || a.id.localeCompare(b.id))
  }

  /** The node an active run on the entity is homed on (#2104): this node's
   *  id, a peer's name, or null when no run is active. The router reads it
   *  first when it picks a run's node, so a choice never splits a live
   *  workflow. */
  activeHomeNode(entityRef: EntityRef): string | null {
    return this.runs.getActiveByEntity(entityRef) ? this.runs.getHomeNodeByEntity(entityRef) : null
  }

  /** This node's id, as run home nodes name it. */
  get homeNodeId(): string {
    return this.nodeId
  }

  /** The entity's state the claim rule reads. The state is the entity's,
   *  not the workflow's: every workflow on the entity reads the same run. */
  private claimState(workflow: Workflow, entityRef: EntityRef): {
    activeRunId: string | null; run: WorkflowRun | null; homeNode: string | null
    nodeId: string; hasForwarder: boolean; hasTriggerNode: boolean
  } {
    const activeRunId = this.runs.getActiveByEntity(entityRef)
    const homeNode = activeRunId ? this.runs.getHomeNodeByEntity(entityRef) : null
    const remote = !!(activeRunId && homeNode && homeNode !== this.nodeId)
    return {
      activeRunId,
      homeNode,
      // A forwarded entity is not read locally, as dispatch never did.
      run: activeRunId && !remote ? this.runs.get(activeRunId) : null,
      nodeId: this.nodeId,
      hasForwarder: !!this.forwarder,
      hasTriggerNode: !!initialPendingFromTrigger(workflow),
    }
  }

  /** Which run would take this channel message, read only (#1892): a run
   *  waiting for this reply, or an existing run of a channel-triggered
   *  workflow on the chat that blocks the router's reply. Null when no run
   *  would (a run that would only start is no claim). The courtesy gate
   *  asks this before the message reaches the pre:channel-message hook;
   *  the hook's resumeFromReply and dispatch use the same rule. */
  claimantFor(msg: IncomingMessage): { runId: string; kind: "reply-wait" | ChannelVerdict } | null {
    const chatId = msg.group?.id ?? msg.sender.id
    const waiting = this.replyWaitCandidates({ channel: msg.channel, chatId, accountId: msg.accountId, senderId: msg.sender.id })
    if (waiting.length > 0) return { runId: waiting[0].id, kind: "reply-wait" }
    const args = channelDispatchArgs(msg)
    if (!args) return null
    const targets = dispatchTargets(this.matchByTrigger(args.trigger))
    if (targets.length === 0) return null
    const state = this.claimState(targets[0], args.entityRef)
    const verdict = channelClaim({ ...state, trigger: args.trigger, event: args.event })
    if (!GATE_CLAIMS.has(verdict) || !blocksRouter(targets)) return null
    return { runId: state.activeRunId ?? "", kind: verdict }
  }

  /** Runs waiting for a reply that this message answers, oldest first. */
  private replyWaitCandidates(msg: { channel: string; chatId: string; accountId?: string; senderId?: string }): WorkflowRun[] {
    if (!this.replyWaiters) {
      this.replyWaiters = new Map()
      for (const r of this.runs.list({ active: true })) {
        if (r.status === "paused" && r.pausedAt?.kind === "replyWait") this.noteReplyWaiter(r.id, r.pausedAt.channel)
      }
    }
    const ids = this.replyWaiters.get(msg.channel)
    if (!ids?.size) return []
    return [...ids]
      .map((id) => this.runs.get(id))
      .filter((r): r is WorkflowRun => {
        if (r?.status === "paused" && r.pausedAt?.kind === "replyWait") return true
        if (r) ids.delete(r.id)
        return false
      })
      .filter((r) => replyWaitMatches(r.pausedAt as Extract<PausedAt, { kind: "replyWait" }>, msg))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  }

  /**
   * Phase 1 commit 6.c — thin wrapper around the legacy dispatch. Calls
   * `dispatchOneLegacy` then, when `getLedgerMode("workflow") !== "off"`,
   * records the dispatch to the intent ledger and reports any divergence
   * between ledger and legacy. Wrapped in try/catch so a ledger failure
   * never breaks workflow dispatch — legacy stays authoritative until
   * the 1c per-source promotion lands.
   */
  private async dispatchOne(
    workflow: Workflow,
    entityRef: EntityRef,
    event: TriggerEvent,
    trigger: { source: string; project?: string; repo?: string; chat?: string; labels?: string[] },
    noStart?: boolean,
  ): Promise<{ claimed: boolean; run: WorkflowRun | null; started?: boolean }> {
    const result = await this.dispatchOneLegacy(workflow, entityRef, event, trigger, noStart)
    if (getLedgerMode("workflow") !== "off") {
      try {
        recordWorkflowDispatch(
          getDefaultLedger(),
          {
            workflowId: workflow.id,
            eventId: event.id,
            triggerSource: trigger.source,
            project: trigger.project ?? null,
            entityRef,
          },
          JSON.stringify({ event, trigger, entityRef }),
          {
            claimed: result.claimed,
            runId: result.run?.id ?? null,
          },
        )
      } catch (e: any) {
        this.log(`[ledger] workflow ${workflow.id} run ${result.run?.id ?? "?"} record failed: ${e?.message ?? e}`)
      }
    }
    return result
  }

  private async dispatchOneLegacy(
    workflow: Workflow,
    entityRef: EntityRef,
    event: TriggerEvent,
    trigger: { source: string; project?: string; repo?: string; chat?: string; labels?: string[] },
    noStart?: boolean,
  ): Promise<{ claimed: boolean; run: WorkflowRun | null; started?: boolean }> {
    // The decision is the shared pure rule (channel-claim.ts), so the
    // courtesy gate asks exactly what this method does (#1892).
    const state = this.claimState(workflow, entityRef)
    const verdict = channelClaim({ ...state, trigger, event })
    const { activeRunId, homeNode } = state

    // Remote home node — forward via mesh and bail. The remote owns the
    // conversation, so we still claim the event locally (no default reply).
    if (verdict === "no-forwarder") {
      this.log(`[workflow:${workflow.id}] run ${activeRunId} home'd on "${homeNode}" but no forwarder — dropping`)
      return { claimed: false, run: null }
    }
    if (verdict === "forward") {
      try {
        await this.forwarder!.forwardTransition(homeNode!, { workflowId: workflow.id, event, entityRef })
      } catch (e: any) {
        this.log(`[workflow:${workflow.id}] forward to "${homeNode}" failed: ${e.message}`)
      }
      return { claimed: true, run: null }
    }

    let run = state.run
    if (verdict === "no-trigger") { this.log(`[workflow:${workflow.id}] no trigger node found`); return { claimed: false, run: null } }
    if (verdict === "start" && noStart) {
      // The courtesy gate drops this message (#1892): a courtesy message
      // after the end of a talk must not start a run.
      this.log(`[workflow:${workflow.id}] not started for ${entityRef.id}: the courtesy gate drops event ${event.id}`)
      return { claimed: false, run: null }
    }
    if (verdict === "start" && this.startGuard?.(workflow.id, undefined)) {
      this.log(`[workflow:${workflow.id}] not started for ${entityRef.id}: ${this.startGuard(workflow.id, undefined)}`)
      return { claimed: false, run: null }
    }
    if (verdict === "start") {
      // New entity → create a run, seed trigger context, enqueue trigger's successors.
      const init = initialPendingFromTrigger(workflow)!
      run = this.runs.create({
        workflowId: workflow.id,
        initialPending: init.pending,
        entityRef,
        initialContext: { [init.triggerId]: event.payload },
      })
      this.log(`[workflow:${workflow.id}] run ${run.id} created from trigger "${init.triggerId}" for ${entityRef.id}`)
      this.emitRunEvent({ runId: run.id, workflowId: workflow.id, phase: "created", status: run.status, homeNode: run.homeNode, rootId: run.eventRootId })
      // Channel-triggered: kick off the react+typing lifecycle so users see
      // the same "I'm on it" affordances they get from the router's path.
      if (trigger.source.endsWith("-message")) this.startChannelAck(run.id, event.payload)
    } else if (verdict === "paused-other") {
      // Resume path: a matching event arrived for a paused run. Only
      // `checkpoint` pauses resume on channel events. userTask pauses on
      // form submit; subProcess on child end; signalWait on signal.emit;
      // timerWait on timer fire. Each of those has its own resume entry
      // point elsewhere — here we just drop the channel event and decline
      // to claim (so default routing handles it).
      this.log(`[workflow:${workflow.id}] run ${run!.id} paused on ${run!.pausedAt!.kind} — channel event bypasses workflow`)
      return { claimed: false, run: null }
    } else if (verdict === "resume-mismatch") {
      this.log(`[workflow:${workflow.id}] run ${run!.id} paused but event doesn't match resumeMatch — dropping`)
      return { claimed: false, run: null }
    } else if (verdict === "resume" && run?.pausedAt?.kind === "checkpoint") {
      const checkpointNode = findNode(workflow, run.pausedAt.nodeId)
      const successors = checkpointNode
        ? workflow.edges.filter((e) => e.from === checkpointNode.id).map((e) => e.to)
        : []
      const resumeEntry = {
        at: new Date().toISOString(),
        nodeId: run.pausedAt.nodeId,
        inputKeys: [],
        status: "resumed" as const,
        output: { event: event.payload },
        idempotencyKey: idempotencyKey(run.id, run.pausedAt.nodeId, `resume:${event.id}`),
      }
      const newContext: Record<string, Record<string, unknown>> = {
        ...run.context,
        [run.pausedAt.nodeId]: { event: event.payload },
      }
      const pausedCheckpointName = run.pausedAt.checkpointName
      const updated = this.runs.recordExecution({
        runId: run.id,
        entry: resumeEntry,
        nextPending: successors,
        status: "running",
        pausedAt: null,
        context: newContext,
      })
      if (updated) run = updated
      this.log(`[workflow:${workflow.id}] run ${run.id} resumed from checkpoint "${pausedCheckpointName}"`)
      if (trigger.source.endsWith("-message")) this.startChannelAck(run.id, event.payload)
    } else if (verdict === "running") {
      // Concurrent message on an already-running run. v1 policy: drop —
      // but still claim the event so the router doesn't ALSO reply.
      this.log(`[workflow:${workflow.id}] run ${run!.id} already running; dropping concurrent event ${event.id}`)
      return { claimed: true, run: null }
    } else {
      // completed / failed / canceled — dead run. The filter matched but
      // this conversation's workflow is over, so let default routing handle.
      this.log(`[workflow:${workflow.id}] run ${run?.id} is ${run?.status}; dropping event ${event.id}`)
      return { claimed: false, run: null }
    }
    if (!run) return { claimed: false, run: null }

    // Background walk — the dispatch call already returned 200 to the
    // webhook source. Agent calls inside the walk can take minutes.
    void this.walk(workflow, run.id, event.id)
    return { claimed: true, run, ...(verdict === "start" ? { started: true } : {}) }
  }

  /** Execute the pending queue until empty, paused, or failed. Wraps the
   *  inner walk in try/finally so the channel-ack typing loop is always
   *  cleared on exit — regardless of which branch (failed / paused / end /
   *  drained) returned. Without this wrapper, an early return inside the
   *  loop would leave the typing indicator running forever. */
  private async walk(workflow: Workflow, runId: string, triggeringEventId: string): Promise<void> {
    // Everything the walk does (agent tasks, mesh forwards, run events)
    // belongs to the run's root, whatever resumed it.
    const rootId = this.runs.get(runId)?.eventRootId
    const inner = () => this.walkInner(workflow, runId, triggeringEventId)
    this.walking.set(runId, (this.walking.get(runId) ?? 0) + 1)
    try { await (rootId ? withRoot({ rootId }, inner) : inner()) }
    finally {
      const n = (this.walking.get(runId) ?? 1) - 1
      if (n > 0) this.walking.set(runId, n); else this.walking.delete(runId)
      this.stopChannelAck(runId)
      await this.settle(runId)
    }
  }

  private async walkInner(workflow: Workflow, runId: string, triggeringEventId: string): Promise<void> {
    let run = this.runs.get(runId)
    if (!run) return

    // Batch-parallel walk: dispatch up to MAX_PARALLEL_PER_RUN pending
    // node handlers concurrently via Promise.allSettled. Each node's
    // handler runs unguarded (parallel); only the commit (recordExecution
    // + joinCounters + pause transitions) runs under the per-run mutex.
    // For linear workflows (single pending) this collapses to the old
    // serial path — identical behaviour, identical history.
    // #562: a loop can bring a node back inside one walk, under the same
    // event. Visit 1 keeps the plain key, so a re-delivered event still
    // dedups; visit 2 on gets its own key. A node this event resumed
    // already holds the plain key, so its first run here is visit 2.
    const visits = new Map<string, number>()
    const keyFor = (nodeId: string): string => {
      const base = idempotencyKey(runId, nodeId, triggeringEventId)
      const seen = visits.get(nodeId)
        ?? (run!.history.some((h) => h.idempotencyKey === base && h.status === "resumed") ? 1 : 0)
      visits.set(nodeId, seen + 1)
      return seen === 0 ? base : idempotencyKey(runId, nodeId, `${triggeringEventId}#${seen + 1}`)
    }
    while (run.status === "running" && run.pending.length > 0) {
      const batch = run.pending.slice(0, MAX_PARALLEL_PER_RUN)
      await Promise.allSettled(
        batch.map((nodeId) => this.executeNodeAndCommit(workflow, runId, nodeId, keyFor(nodeId))),
      )
      const fresh = this.runs.get(runId)
      if (!fresh) return
      run = fresh
      if (run.status !== "running") return
    }
  }

  /** Execute one node + commit its result. Handler runs outside the
   *  mutex (so sibling branches run concurrently). Dedup + recordExecution
   *  + joinCounters run inside commit() so state transitions never
   *  interleave. */
  private async executeNodeAndCommit(
    workflow: Workflow,
    runId: string,
    nodeId: string,
    key: string,
  ): Promise<void> {

    // --- phase 1 (guarded): dedup check + resolve handler ---
    const prelude = await this.commit(runId, () => {
      const run = this.runs.get(runId)
      if (!run) return { kind: "done" as const }
      if (run.status !== "running") return { kind: "done" as const }
      const node = findNode(workflow, nodeId)
      if (!node) {
        this.log(`[workflow:${workflow.id}] missing node "${nodeId}" — marking run failed`)
        this.runs.recordExecution({
          runId, entry: {
            at: new Date().toISOString(), nodeId, inputKeys: [], status: "failed",
            idempotencyKey: key, note: "node definition missing from workflow",
          },
          nextPending: run.pending.filter((x) => x !== nodeId),
          status: "failed",
        })
        return { kind: "done" as const }
      }
      const handler = resolveHandler(node.type)
      if (!handler) {
        this.log(`[workflow:${workflow.id}] no handler for node type "${node.type}"`)
        this.runs.recordExecution({
          runId, entry: {
            at: new Date().toISOString(), nodeId, inputKeys: [], status: "failed",
            idempotencyKey: key, note: `no handler for node type "${node.type}"`,
          },
          nextPending: run.pending.filter((x) => x !== nodeId),
          status: "failed",
        })
        return { kind: "done" as const }
      }
      if (run.history.some((h) => h.idempotencyKey === key)) {
        this.runs.recordExecution({
          runId, entry: {
            at: new Date().toISOString(), nodeId, inputKeys: [], status: "skipped",
            idempotencyKey: key + "_dedup", note: "duplicate execution dropped",
          },
          nextPending: run.pending.filter((x) => x !== nodeId),
        })
        return { kind: "done" as const }
      }
      return { kind: "go" as const, run, node, handler }
    })
    if (prelude.kind === "done") return

    // --- phase 2 (unguarded): actually run the handler, parallel-safe ---
    const { run, node, handler } = prelude
    const inputKeys = workflow.edges.filter((e) => e.to === nodeId).map((e) => e.from)

    // Improvement plan #9c — workflow steps populate task_traces so a
    // single `agentx trace list --workflow <runId>` shows every step,
    // joined by workflow_run_id. Agent nodes generate their own trace
    // via registry.execute (with workflow context already plumbed via
    // task.workflowRunId) so wrapping them here would double-count;
    // every other node type gets a synthetic trace row keyed by node
    // type so operators can answer "which transform / branch / signal
    // / action.builtin step ran when, and how long?"
    let workflowTraceTaskId: string | undefined
    if (node.type !== "agent") {
      const db = openDb()
      if (db) {
        try {
          workflowTraceTaskId = recordTraceStart(db, {
            agentId: `workflow:${node.type}`,
            channel: "workflow",
            chatId: `${workflow.id}:${nodeId}`,
            workflowRunId: runId,
            workflowId: workflow.id,
            workflowNodeId: nodeId,
            messagePreview: `${node.type} ${nodeId}`,
          })
        } catch { /* observability best-effort */ }
      }
    }

    // Improvement plan #9b — per-node retry on hard errors. Pause
    // results (userTask, signalWait, timerWait, subProcess) are
    // intentionally NOT retried — pausing is a normal lifecycle
    // transition. Only `{error}` results (handler returned an error
    // or threw) consume a retry budget.
    const retry = (node as { retry?: { maxAttempts: number; backoffMs: number } }).retry
      ?? { maxAttempts: 1, backoffMs: 1000 }
    let result: NodeResult = { error: "retry-loop did not run" }
    let attempt = 0
    // How long the step took, retries included (#858: run records).
    const stepStartedMs = Date.now()
    const timing = () => ({ startedAt: new Date(stepStartedMs).toISOString(), durationMs: Math.max(0, Date.now() - stepStartedMs) })
    while (attempt < retry.maxAttempts) {
      attempt++
      try {
        result = await handler({
          workflow, run, node,
          channels: this.channels,
          agents: this.agents,
          forwardChannelSend: this.forwarder?.forwardChannelSend?.bind(this.forwarder),
          log: this.log,
          owner: this.owner,
          followUp: this.followUpDefaults(),
          ...(this.stepProof && node.type === "action.run"
            ? { stepProof: (ttlMs: number) => this.mintStepProof(workflow, run, node, ttlMs) }
            : {}),
          held: (text: string) => this.stepHeld(workflow, run, node.id, text),
        })
      } catch (e: any) {
        this.log(`[workflow:${workflow.id}] handler "${node.type}" threw: ${e.message}`)
        result = { error: e.message }
      }
      // Stop on success or pause; keep going only on hard error.
      if (!result.error || result.paused) break
      if (attempt < retry.maxAttempts) {
        const wait = retry.backoffMs * Math.pow(2, attempt - 1)
        this.log(`[workflow:${workflow.id}] node "${nodeId}" failed (attempt ${attempt}/${retry.maxAttempts}): ${result.error.slice(0, 120)} — retrying in ${wait}ms`)
        await new Promise((r) => setTimeout(r, wait))
      }
    }

    // The agent said "done" with agentx_workflow while its turn ran.
    const early = this.earlyDone.get(`${runId}:${nodeId}`)
    if (early) {
      this.earlyDone.delete(`${runId}:${nodeId}`)
      if (result.paused && result.pausedAt?.kind === "agentStep" && !result.blocked) {
        result = { output: { ...(result.output ?? {}), ...early } }
      }
    }

    // Finalize the workflow-step trace row, regardless of result.
    // Status mirrors the result shape: error → "error", paused → "ok"
    // (the node ran successfully and is waiting on external input;
    // pause is a normal lifecycle transition, not a failure), else "ok".
    if (workflowTraceTaskId) {
      const db = openDb()
      if (db) {
        try {
          recordTraceEnd(db, workflowTraceTaskId, {
            status: result.error ? "error" : "ok",
            error: result.error ?? null,
          })
        } catch { /* */ }
      }
    }

    // --- phase 3 (guarded): persist result + side effects ---
    let stopped = false
    await this.commit(runId, async () => {
      const fresh = this.runs.get(runId)
      if (!fresh) return
      const now = new Date().toISOString()
      const remainingFromPending = fresh.pending.filter((x) => x !== nodeId)

      if (result.error) {
        // If run is already paused/terminal from a sibling, just append
        // the exec entry without flipping status.
        const statusUpdate = fresh.status === "running" ? ("failed" as const) : undefined
        this.runs.recordExecution({
          runId, entry: {
            at: now, nodeId, inputKeys, status: "failed",
            idempotencyKey: key, note: result.error.slice(0, 200), ...timing(),
          },
          nextPending: remainingFromPending,
          status: statusUpdate,
        })
        this.emitRunEvent({ runId, workflowId: workflow.id, nodeId, phase: "failed", status: statusUpdate ?? fresh.status, note: result.error.slice(0, 200) })
        return
      }
      if (result.paused && result.pausedAt && TERMINAL.has(fresh.status)) {
        // Ended meanwhile (canceled while the step ran): note it, don't revive it.
        this.runs.recordExecution({
          runId, entry: { at: now, nodeId, inputKeys, status: "skipped", idempotencyKey: key, note: `step ended after the run was ${fresh.status}` },
          nextPending: remainingFromPending,
        })
        return
      }
      if (result.paused && result.pausedAt) {
        let pausedAt = result.pausedAt
        let spawnedChild: WorkflowRun | null = null
        if (result.spawnChild && pausedAt.kind === "subProcess") {
          spawnedChild = await this.spawnChild({
            parent: fresh, parentNodeId: nodeId,
            childWorkflowId: result.spawnChild.workflowId,
            input: result.spawnChild.input,
          })
          if (!spawnedChild) {
            this.runs.recordExecution({
              runId, entry: {
                at: now, nodeId, inputKeys, status: "failed",
                idempotencyKey: key,
                note: `subProcess: child workflow "${result.spawnChild.workflowId}" not found`,
              },
              nextPending: remainingFromPending, status: "failed",
            })
            return
          }
          pausedAt = { ...pausedAt, childRunId: spawnedChild.id }
        }
        if (pausedAt.kind === "signalWait" && this.signalLog) {
          // Without a mark the wait still takes live signals.
          try { pausedAt = { ...pausedAt, afterSeq: this.signalLog.mark() } }
          catch (e: any) { this.log(`[workflow:${workflow.id}] run ${runId}: signal log not read: ${e?.message ?? e}`) }
        }
        this.runs.recordExecution({
          runId, entry: {
            at: now, nodeId, inputKeys, status: "paused", idempotencyKey: key, ...timing(),
            ...(result.blocked ? { note: `blocked: ${result.blocked}`.slice(0, 200) } : {}),
          },
          nextPending: remainingFromPending,
          status: "paused",
          pausedAt,
          // A followed agent step keeps what its turn said.
          ...(result.output ? { context: { ...fresh.context, [nodeId]: result.output } } : {}),
        })
        this.emitRunEvent({ runId, workflowId: workflow.id, nodeId, phase: "paused", status: "paused", note: pausedAt.kind })
        this.scheduleWake(runId, workflow.id, pausedAt)
        if (result.blocked) this.markBlocked(runId, workflow, nodeId, result.blocked)
        if (spawnedChild) this.kickChildWalk(spawnedChild)
        if (pausedAt.kind === "timerWait") {
          this.timerWaitRuns?.add(runId)
          try {
            this.timers.schedule({
              runId, workflowId: workflow.id, nodeId: pausedAt.nodeId,
              fireAt: pausedAt.fireAt,
              cancelKey: `${runId}:${pausedAt.nodeId}`,
            })
          } catch (e: any) {
            this.log(`[workflow:${workflow.id}] timer schedule failed: ${e.message}`)
          }
        }
        return
      }

      // Success path — fold output, join-gate, enqueue successors.
      const output: Record<string, unknown> = result.output ?? {}
      const newContext: Record<string, Record<string, unknown>> = { ...fresh.context, [nodeId]: output }
      // A branch or rule that picked no port, or a port with no edge, stops
      // the run (#3203). No port is checked before nextNodes: an edge
      // without a fromPort would otherwise match the empty port.
      const routes = node.type === "branch" || node.type === "rule"
      const { nextPending } = routes && !result.port
        ? { nextPending: [] as string[] }
        : nextNodes({ workflow, fromNodeId: nodeId, selectedPort: result.port })
      if (routes && nextPending.length === 0) {
        const why = result.port
          ? `stopped: ${nodeId} picked "${result.port}", which leads nowhere`
          : `stopped: ${nodeId} matched no case and has no default, which leads nowhere`
        const statusUpdate = fresh.status === "running" ? ("failed" as const) : undefined
        this.runs.recordExecution({
          runId,
          entry: { at: now, nodeId, inputKeys, status: "failed", output, idempotencyKey: key, note: why, ...timing() },
          nextPending: [],
          status: statusUpdate,
          context: newContext,
        })
        this.emitRunEvent({ runId, workflowId: workflow.id, nodeId, phase: "failed", status: statusUpdate ?? fresh.status, note: why })
        stopped = true
        return
      }

      const readyNext: string[] = []
      const joinCounters: Record<string, string[]> = { ...(fresh.joinCounters ?? {}) }
      for (const succId of nextPending) {
        const succ = findNode(workflow, succId)
        const isJoin = succ?.type === "gateway.parallel" && String((succ.config as { mode?: unknown } | undefined)?.mode ?? "fanOut") === "join"
        if (!isJoin) { readyNext.push(succId); continue }
        const arrived = joinCounters[succId] ?? []
        if (!arrived.includes(nodeId)) arrived.push(nodeId)
        joinCounters[succId] = arrived
        const expected = workflow.edges.filter((e) => e.to === succId).length
        if (arrived.length >= expected) {
          readyNext.push(succId)
          delete joinCounters[succId]
        }
      }
      const merged = [...remainingFromPending, ...readyNext]
      const terminal = node.type === "end"

      // Respect a sibling branch's pause: if the run is already non-running,
      // don't flip status back to running. Still record the exec entry +
      // merged pending so the resume path can see the siblings' successors.
      const statusUpdate = fresh.status === "running"
        ? (terminal ? (String(node.config.status ?? "completed") as WorkflowRun["status"]) : ("running" as const))
        : undefined

      const updated = this.runs.recordExecution({
        runId,
        entry: { at: now, nodeId, inputKeys, status: "ok", output, idempotencyKey: key, ...timing() },
        nextPending: terminal ? [] : merged,
        status: statusUpdate,
        context: newContext,
        joinCounters,
      })

      this.emitRunEvent({
        runId, workflowId: workflow.id, nodeId,
        phase: terminal ? "completed" : "ok",
        status: updated?.status ?? fresh.status,
      })

      if (result.emitSignal) {
        this.emitSignal({
          name: result.emitSignal.name,
          scope: result.emitSignal.scope,
          workflowId: workflow.id,
          payload: result.emitSignal.payload,
        })
      }

      // A child run that ended here reports to its parent from settle(),
      // the one place every ending passes through (#1905).
    })
    if (stopped) await this.tellStopped(runId)
  }

  /** A top-level run stopped by a port with nowhere to go (#3203): tell
   *  the owner once, with the same summary a follow-up run gets from
   *  settle(). Follow-up and child runs are left to settle(). */
  private async tellStopped(runId: string): Promise<void> {
    let run = this.runs.get(runId)
    if (!run || run.status !== "failed" || run.meta?.followUp || run.parentRunId || run.meta?.endNotifiedAt) return
    run = this.runs.setMeta(runId, { endNotifiedAt: new Date().toISOString() }) ?? run
    if (!this.onRunEnded) return
    try { await this.onRunEnded(run, this.store.get(run.workflowId)) }
    catch (e: any) { this.log(`[workflow:${run.workflowId}] stop notice for ${runId} failed: ${e?.message ?? e}`) }
  }

  // ---------------- Follow-up (#788) ----------------
  //
  // A follow-up run is one an agent, the CLI or the dashboard started for
  // a request (startRun). The run itself is the follow-up: each pause has
  // a resume path here (a card answer, a person's reply, a step reported
  // done, a timer), so nothing needs its own watcher.

  /** Start a run of `workflowId` with these inputs as the trigger's
   *  output. With approval at start (and messages to people in it), the
   *  run waits for the owner's yes before its first step. */
  async startRun(args: {
    workflowId: string
    inputs?: Record<string, unknown>
    meta?: Partial<RunMeta>
    entityRef?: EntityRef
  }): Promise<{ run: WorkflowRun | null; error?: string; awaitingApproval?: boolean }> {
    const wf = this.store.get(args.workflowId)
    if (!wf) return { run: null, error: `workflow "${args.workflowId}" not found` }
    const refused = this.startGuard?.(wf.id, args.meta) ?? null
    if (refused) { this.log(`[workflow:${wf.id}] run refused: ${refused}`); return { run: null, error: refused } }
    const init = initialPendingFromTrigger(wf)
    if (!init) return { run: null, error: `workflow "${wf.id}" has no trigger node` }
    const entityRef = args.entityRef ?? { backend: "follow-up", id: `${wf.id}:${randomUUID()}` }
    const meta: RunMeta = { tags: [], approvedAtStart: false, ...args.meta, followUp: args.meta?.followUp ?? true }
    const run = this.runs.create({
      workflowId: wf.id,
      initialPending: init.pending,
      entityRef,
      initialContext: { [init.triggerId]: args.inputs ?? {} },
      meta,
    })
    this.log(`[workflow:${wf.id}] follow-up run ${run.id} started${meta.startedBy ? ` by ${meta.startedBy}` : ""}`)
    this.emitRunEvent({ runId: run.id, workflowId: wf.id, phase: "created", status: run.status, homeNode: run.homeNode, rootId: run.eventRootId })

    const messages = this.startMessages(wf, run)
    const approval = wf.approval ?? this.followUpDefaults().approval
    // Only messages known in full at the start can be approved then; one
    // that uses what a later step produces is asked again before it goes.
    if (approval === "start" && messages.some((m) => m.msg) && !meta.approvedAtStart) {
      const fail = async (error: string) => {
        this.runs.setStatus(run.id, "failed")
        await this.settle(run.id)
        return { run: this.runs.get(run.id), error }
      }
      if (!this.owner) return fail("this workflow needs the owner's approval at start, and there is no owner to ask on this node")
      const lines = messages.map(({ nodeId, msg }) => msg
        ? `- ${nodeId} to ${msg.to ? `${msg.to} ` : ""}(${msg.channel} ${msg.chatId}): ${msg.text.replace(/\s+/g, " ").slice(0, 160)}`
        : `- ${nodeId}: asked again before it is sent (it uses what an earlier step produces)`)
      try {
        const { cardId } = await this.owner.ask({
          title: (meta.title ?? wf.title).slice(0, 120),
          ask: `Start "${wf.title}" and let it send the message(s) below without asking again?`.slice(0, 300),
          recommend: "Yes if the recipients and the text below are right.",
          context: lines.join("\n").slice(0, 600),
        }, run, init.triggerId)
        this.runs.recordExecution({
          runId: run.id,
          entry: { at: new Date().toISOString(), nodeId: init.triggerId, inputKeys: [], status: "paused", idempotencyKey: idempotencyKey(run.id, init.triggerId, "start-approval"), note: "waiting for the owner's approval at start" },
          nextPending: init.pending,
          status: "paused",
          pausedAt: { kind: "ownerDecision", nodeId: init.triggerId, cardId, purpose: "start" },
        })
        return { run: this.runs.get(run.id), awaitingApproval: true }
      } catch (e: any) {
        return fail(`could not ask the owner: ${e?.message ?? e}`)
      }
    }
    void this.walk(wf, run.id, `start:${run.id}`)
      .catch((e: any) => this.log(`[workflow:${wf.id}] walk after start failed: ${e.message}`))
    return { run }
  }

  /** The run's person.message steps as they read at the start: in full
   *  when they use only the run's inputs, else null (asked later). */
  private startMessages(wf: Workflow, run: WorkflowRun): Array<{ nodeId: string; msg: ReturnType<typeof renderPersonMessage> | null }> {
    const triggerId = wf.nodes.find((n) => n.type.startsWith("trigger."))?.id ?? ""
    return wf.nodes.filter((n) => n.type === "person.message").map((node) => {
      const c = node.config as Record<string, unknown>
      const refs = [c.channel, c.chatId, c.text, c.to, c.accountId].flatMap((v) => typeof v === "string" ? [...v.matchAll(/\{\{\s*([A-Za-z_][\w-]*)/g)].map((m) => m[1]) : [])
      if (refs.some((r) => r !== triggerId && r !== "env")) return { nodeId: node.id, msg: null }
      const msg = renderPersonMessage({ node, run, workflow: wf })
      return { nodeId: node.id, msg: msg.channel && msg.chatId && msg.text ? msg : null }
    })
  }

  /** A decision card raised for a run was answered or expired. Returns
   *  true when it belonged to a run waiting on it. */
  async resumeFromCard(card: { id: string; status: string; verdict?: string; text?: string; choice?: string; note?: string; origin?: { kind: string; runId?: string; nodeId?: string } }): Promise<boolean> {
    const runId = card.origin?.kind === "workflow" ? card.origin.runId : undefined
    if (!runId || card.status === "pending") return false
    const run0 = this.runs.get(runId)
    const wf = run0 ? this.store.get(run0.workflowId) : null
    if (!run0 || !wf) return false
    const port = card.status === "decided" ? (card.verdict === "yes" ? "yes" : "no") : "expired"
    let handled = false
    let walk = false
    let sendFailure: string | undefined
    // Sending happens outside the commit: a slow channel must not hold it.
    const p0 = run0.pausedAt
    let sent: { messageId: string | null } | { error: string } | null = null
    if (p0?.kind === "ownerDecision" && p0.cardId === card.id && p0.purpose === "send" && port === "yes" && p0.message) {
      sent = await deliver({ channels: this.channels, forwardChannelSend: this.forwarder?.forwardChannelSend?.bind(this.forwarder) }, { ...p0.message, text: card.text?.trim() || p0.message.text })
    }
    await this.commit(runId, () => {
      const fresh = this.runs.get(runId)
      const p = fresh?.pausedAt
      if (!fresh || fresh.status !== "paused" || p?.kind !== "ownerDecision" || p.cardId !== card.id) return
      handled = true
      const at = new Date().toISOString()
      const key = idempotencyKey(fresh.id, p.nodeId, `card:${card.id}`)
      if (p.purpose === "start") {
        if (port === "yes") {
          const approved: Record<string, string> = {}
          for (const { nodeId, msg } of this.startMessages(wf, fresh)) if (msg) approved[nodeId] = messageKey(msg)
          this.runs.setMeta(fresh.id, { approvedAtStart: true, approved })
          this.runs.recordExecution({ runId: fresh.id, entry: { at, nodeId: p.nodeId, inputKeys: [], status: "resumed", idempotencyKey: key, note: "approved at start" }, nextPending: fresh.pending, status: "running", pausedAt: null })
          walk = true
        } else {
          this.runs.recordExecution({ runId: fresh.id, entry: { at, nodeId: p.nodeId, inputKeys: [], status: "failed", idempotencyKey: key, note: port === "no" ? "the owner said no at start" : "the owner did not answer before the start card expired" }, nextPending: [], status: "canceled", pausedAt: null })
        }
        return
      }
      const decision = { cardId: card.id, verdict: card.verdict ?? null, status: card.status, choice: card.choice ?? null, text: card.text ?? null, note: card.note ?? null }
      if (p.purpose === "send") {
        if (port === "yes" && sent && "error" in sent) {
          sendFailure = sent.error
          this.runs.recordExecution({ runId: fresh.id, entry: { at, nodeId: p.nodeId, inputKeys: [], status: "failed", idempotencyKey: key, note: sent.error.slice(0, 200) }, nextPending: [], status: "failed", pausedAt: null })
          return
        }
        const output = port === "yes"
          ? { ...decision, ...p.message, text: card.text?.trim() || p.message?.text, messageId: sent && "messageId" in sent ? sent.messageId : null, approved: "step" }
          : { ...decision, ...p.message, declined: true }
        walk = this.resumeOn(wf, fresh, p.nodeId, output, port === "yes" ? "sent" : "declined", key, port === "yes" ? "sent after approval" : `not sent: ${port === "no" ? "the owner said no" : "the card expired"}`)
        return
      }
      walk = this.resumeOn(wf, fresh, p.nodeId, decision, port, key, `owner answered: ${port}`)
    })
    if (sendFailure) this.log(`[workflow:${wf.id}] run ${runId}: approved message not sent: ${sendFailure}`)
    if (walk) void this.walk(wf, runId, `card:${card.id}`).catch((e: any) => this.log(`[workflow:${wf.id}] walk after card failed: ${e.message}`))
    else if (handled) await this.settle(runId)
    return handled
  }

  /** An inbound message: the oldest run waiting for a reply in this chat
   *  (from this sender, in a group) takes it. Returns that run's id, or
   *  null when no run was waiting for it. */
  async resumeFromReply(msg: InboundReply): Promise<string | null> {
    // The same filter the courtesy gate reads through claimantFor (#1892).
    const waiting = this.replyWaitCandidates(msg)
    const ids = this.replyWaiters?.get(msg.channel)
    for (const candidate of waiting) {
      const wf = this.store.get(candidate.workflowId)
      if (!wf) continue
      let taken = false
      await this.commit(candidate.id, () => {
        const fresh = this.runs.get(candidate.id)
        const p = fresh?.pausedAt
        if (!fresh || fresh.status !== "paused" || p?.kind !== "replyWait" || p.nodeId !== (candidate.pausedAt as { nodeId: string }).nodeId) return
        taken = true
        const output = { text: msg.text, from: msg.senderId ?? null, fromName: msg.senderName ?? null, media: msg.media ?? null, channel: msg.channel, chatId: msg.chatId, at: new Date().toISOString(), reminders: p.reminders }
        this.timers.cancel({ cancelKey: `${fresh.id}:${p.nodeId}` })
        this.resumeOn(wf, fresh, p.nodeId, output, "reply", idempotencyKey(fresh.id, p.nodeId, `reply:${msg.messageId ?? output.at}`), "reply received")
      })
      if (!taken) continue
      ids?.delete(candidate.id)
      void this.walk(wf, candidate.id, `reply:${msg.messageId ?? Date.now()}`).catch((e: any) => this.log(`[workflow:${wf.id}] walk after reply failed: ${e.message}`))
      return candidate.id
    }
    return null
  }

  /** An agent says its step is done (agentx_workflow done), or that
   *  it is blocked. `nodeId` may be left out: the step the run waits on. */
  async stepDone(args: { runId: string; nodeId?: string; agentId?: string; output?: Record<string, unknown>; blocked?: string }): Promise<{ ok: boolean; error?: string }> {
    const run0 = this.runs.get(args.runId)
    if (!run0) return { ok: false, error: `no run "${args.runId}"` }
    const wf = this.store.get(run0.workflowId)
    if (!wf) return { ok: false, error: `workflow "${run0.workflowId}" is gone` }
    let error: string | undefined
    let walk = false
    let doneEvent = `done:${args.runId}`
    await this.commit(args.runId, () => {
      const fresh = this.runs.get(args.runId)
      const p = fresh?.pausedAt
      // Reported from inside the step's own turn: kept until the turn ends.
      if (fresh?.status === "running" && !args.blocked) {
        const nodeId = args.nodeId ?? fresh.pending.find((id) => findNode(wf, id)?.type === "agent")
        const node = nodeId ? findNode(wf, nodeId) : undefined
        const owner = node ? String((node.config as { agentId?: unknown }).agentId ?? "") : ""
        if (node?.type === "agent" && fresh.pending.includes(node.id) && (!args.agentId || args.agentId === owner || args.agentId === fresh.meta?.startedBy)) {
          this.earlyDone.set(`${fresh.id}:${node.id}`, { ...(args.output ?? {}), result: (args.output?.result as string | undefined) ?? "done", doneAt: new Date().toISOString() })
          return
        }
      }
      if (!fresh || fresh.status !== "paused" || p?.kind !== "agentStep") { error = `run ${args.runId} is not waiting on an agent step (it is ${fresh?.status ?? "gone"}${p ? `, on ${p.kind} ${p.nodeId}` : ""})`; return }
      if (args.nodeId && args.nodeId !== p.nodeId) { error = `run ${args.runId} waits on step "${p.nodeId}", not "${args.nodeId}"`; return }
      if (args.agentId && args.agentId !== p.agentId && args.agentId !== fresh.meta?.startedBy) { error = `step "${p.nodeId}" belongs to ${p.agentId}`; return }
      if (args.blocked) {
        // Already blocked: the owner was told once.
        if (!p.blocked) this.blockStep(wf, fresh, p, args.blocked)
        return
      }
      this.timers.cancel({ cancelKey: `${fresh.id}:${p.nodeId}` })
      if (fresh.meta?.blocked) this.runs.setMeta(fresh.id, { blocked: undefined })
      const output = { ...(fresh.context[p.nodeId] ?? {}), ...(args.output ?? {}), result: (args.output?.result as string | undefined) ?? "done", doneAt: new Date().toISOString() }
      doneEvent = `done:${output.doneAt}`
      walk = this.resumeOn(wf, this.runs.get(fresh.id)!, p.nodeId, output, undefined, idempotencyKey(fresh.id, p.nodeId, doneEvent), "reported done")
    })
    if (error) return { ok: false, error }
    // #562: one event id per report, so a later report in a loop is not a duplicate.
    if (walk) void this.walk(wf, args.runId, doneEvent).catch((e: any) => this.log(`[workflow:${wf.id}] walk after step done failed: ${e.message}`))
    else await this.settle(args.runId)
    return { ok: true }
  }

  /** The agent step of `agentId` a running run is on, for a stop signal
   *  about to pause it (#870). An error when the run cannot pause there. */
  agentStepOf(runId: string, agentId: string): { workflowId: string; nodeId: string } | { error: string } {
    const run = this.runs.get(runId)
    if (!run) return { error: `no workflow run ${runId}` }
    if (run.status !== "running") return { error: `workflow run ${runId} is ${run.status}` }
    const wf = this.store.get(run.workflowId)
    if (!wf) return { error: `workflow "${run.workflowId}" is gone` }
    const steps = run.pending.filter((id) => {
      const node = findNode(wf, id)
      return node?.type === "agent" && String((node.config as { agentId?: unknown }).agentId ?? "") === agentId
    })
    if (steps.length !== 1) return { error: steps.length ? `workflow run ${runId} runs ${agentId} in ${steps.length} steps at once` : `workflow run ${runId} is not on a step of ${agentId}` }
    return { workflowId: run.workflowId, nodeId: steps[0] }
  }

  /** A resume signal for a step a stop signal paused (#870). The step
   *  re-enters with `note` (the agent's resume plan) prepended to its
   *  prompt, and the run walks on from it. Resolves once the walk is
   *  started, not when the step ends. */
  async resumeStoppedStep(args: { runId: string; agentId: string; taskId?: string; note: string; by: string }): Promise<{ ok: true; nodeId: string } | { ok: false; error: string }> {
    const run0 = this.runs.get(args.runId)
    if (!run0) return { ok: false, error: `no workflow run ${args.runId}` }
    const wf = this.store.get(run0.workflowId)
    if (!wf) return { ok: false, error: `workflow "${run0.workflowId}" is gone` }
    let error: string | undefined
    let nodeId = ""
    await this.commit(args.runId, () => {
      const fresh = this.runs.get(args.runId)
      const p = fresh?.pausedAt
      if (!fresh || fresh.status !== "paused" || p?.kind !== "agentStop") {
        error = `workflow run ${args.runId} is not paused by a stop (it is ${fresh?.status ?? "gone"}${p ? `, on ${p.kind} ${p.nodeId}` : ""})`
        return
      }
      if (p.agentId !== args.agentId || (args.taskId && p.taskId && p.taskId !== args.taskId)) {
        error = `workflow run ${args.runId} is paused at step "${p.nodeId}" of ${p.agentId}, not at this task`
        return
      }
      nodeId = p.nodeId
      const at = new Date().toISOString()
      // The `resumed` entry carries the note: the step's handler reads it
      // from the step's newest entry, so only the re-entering turn uses it.
      this.runs.recordExecution({
        runId: fresh.id,
        entry: {
          at, nodeId, inputKeys: [], status: "resumed", output: { resumeNote: args.note },
          idempotencyKey: idempotencyKey(fresh.id, nodeId, `signal-resumed:${args.taskId ?? at}`),
          note: `resumed by ${args.by}`.slice(0, 200),
        },
        nextPending: [nodeId, ...fresh.pending.filter((x) => x !== nodeId)],
        status: "running",
        pausedAt: null,
      })
      this.emitRunEvent({ runId: fresh.id, workflowId: wf.id, nodeId, phase: "resumed", status: "running", note: `signal:resume by ${args.by}`, rootId: fresh.eventRootId })
    })
    if (error) return { ok: false, error }
    this.log(`[workflow:${wf.id}] run ${args.runId} resumed at step "${nodeId}" by ${args.by}`)
    void this.walk(wf, args.runId, `signal-resume:${args.taskId ?? Date.now()}`)
      .catch((e: any) => this.log(`[workflow:${wf.id}] walk after resume failed: ${e.message}`))
    return { ok: true, nodeId }
  }

  /** A step's proof, tracked under its run until it is revoked (#1849). */
  private mintStepProof(workflow: Workflow, run: WorkflowRun, node: WorkflowNode, ttlMs: number) {
    const m = this.stepProof?.({ workflow, run, node }, ttlMs) ?? null
    if (!m) return null
    const set = this.liveProofs.get(run.id) ?? new Set<() => void>()
    this.liveProofs.set(run.id, set)
    const revoke = () => {
      m.revoke()
      set.delete(revoke)
      if (!set.size && this.liveProofs.get(run.id) === set) this.liveProofs.delete(run.id)
    }
    set.add(revoke)
    return { token: m.token, revoke }
  }

  /** The owner stops a run (CLI, dashboard). */
  async cancelRun(runId: string, reason = "canceled by the owner"): Promise<boolean> {
    // A step still running loses its proof with the run.
    for (const revoke of [...(this.liveProofs.get(runId) ?? [])]) revoke()
    let done = false
    await this.commit(runId, () => {
      const fresh = this.runs.get(runId)
      if (!fresh || TERMINAL.has(fresh.status)) return
      const nodeId = fresh.pausedAt?.nodeId ?? fresh.pending[0] ?? "run"
      this.timers.cancel({ runId })
      this.runs.recordExecution({ runId, entry: { at: new Date().toISOString(), nodeId, inputKeys: [], status: "skipped", idempotencyKey: idempotencyKey(runId, nodeId, `cancel:${Date.now()}`), note: reason.slice(0, 200) }, nextPending: [], status: "canceled", pausedAt: null })
      done = true
    })
    if (done) await this.settle(runId)
    return done
  }

  /** Resume a paused follow-up step on `port`. Inside a commit. Returns
   *  true when there is a next step to walk. A step that ended on a port
   *  with nowhere to go stops the run (the summary says why). */
  private resumeOn(wf: Workflow, run: WorkflowRun, nodeId: string, output: Record<string, unknown>, port: string | undefined, key: string, note: string): boolean {
    const node = findNode(wf, nodeId)
    const { nextPending } = node ? nextNodes({ workflow: wf, fromNodeId: nodeId, selectedPort: port }) : { nextPending: [] as string[] }
    const ports = node ? FOLLOW_UP_PORTS[node.type] : undefined
    const dead = !!ports && port !== undefined && port !== ports.main && nextPending.length === 0
    const pending = [...run.pending.filter((x) => x !== nodeId), ...nextPending]
    this.runs.recordExecution({
      runId: run.id,
      entry: { at: new Date().toISOString(), nodeId, inputKeys: [], status: dead ? "failed" : "resumed", output: port ? { ...output, port } : output, idempotencyKey: key, note: dead ? `stopped: ${note}` : note },
      nextPending: dead ? [] : pending,
      status: dead ? "failed" : "running",
      pausedAt: null,
      context: { ...run.context, [nodeId]: port ? { ...output, port } : output },
    })
    this.emitRunEvent({ runId: run.id, workflowId: wf.id, nodeId, phase: dead ? "failed" : "resumed", status: dead ? "failed" : "running", note, rootId: run.eventRootId })
    return !dead
  }

  /** Reminders, deadlines and nudges. */
  private async followUpTimer(wf: Workflow, t: TimerRecord): Promise<void> {
    // Filled inside the commit, acted on after it.
    const after: {
      nudge?: { agentId: string; text: string }
      reminder?: { to: "person"; msg: { channel: string; chatId: string; accountId?: string; text: string } } | { to: "owner"; text: string }
      walk?: boolean
    } = {}
    await this.commit(t.runId, () => {
      const fresh = this.runs.get(t.runId)
      const p = fresh?.pausedAt
      if (!fresh || fresh.status !== "paused" || !p || p.nodeId !== t.nodeId) return
      const now = Date.now()
      const at = new Date(now).toISOString()
      if (p.kind === "replyWait") {
        if (now >= Date.parse(p.deadline)) {
          after.walk = this.resumeOn(wf, fresh, p.nodeId, { timedOut: true, reminders: p.reminders, deadline: p.deadline }, "timeout", idempotencyKey(fresh.id, p.nodeId, `deadline:${p.deadline}`), "no reply before the deadline")
          return
        }
        if (!p.nextRemindAt || now < Date.parse(p.nextRemindAt) || p.reminders >= p.maxReminders) { this.scheduleWake(fresh.id, wf.id, p); return }
        const n = p.reminders + 1
        const next: PausedAt = { ...p, reminders: n, ...(n < p.maxReminders && p.remindEveryMs ? { nextRemindAt: new Date(now + p.remindEveryMs).toISOString() } : { nextRemindAt: undefined }) }
        const sent = p.reminds ? fresh.context[p.reminds] as { text?: unknown } | undefined : undefined
        const reminder: NonNullable<typeof after.reminder> = sent && typeof sent.text === "string" && sent.text
          ? { to: "person", msg: { channel: p.channel, chatId: p.chatId, ...(p.accountId ? { accountId: p.accountId } : {}), text: `Reminder: ${sent.text}` } }
          : { to: "owner", text: `Still waiting for a reply on ${p.channel} (${p.chatId}) for step "${p.nodeId}" of ${fresh.meta?.title ? `"${fresh.meta.title}"` : `workflow ${wf.id}`}. Deadline: ${p.deadline.slice(0, 16).replace("T", " ")} UTC.` }
        this.runs.recordExecution({ runId: fresh.id, entry: { at, nodeId: p.nodeId, inputKeys: [], status: "paused", idempotencyKey: idempotencyKey(fresh.id, p.nodeId, `remind:${n}`), note: `reminder ${n}/${p.maxReminders} to ${reminder.to}` }, nextPending: fresh.pending, status: "paused", pausedAt: next })
        this.scheduleWake(fresh.id, wf.id, next)
        after.reminder = reminder
        return
      }
      if (p.kind === "agentStep") {
        if (p.blocked || !p.nextNudgeAt) return
        if (now < Date.parse(p.nextNudgeAt)) { this.scheduleWake(fresh.id, wf.id, p); return }
        if (p.nudges >= p.maxNudges) {
          this.blockStep(wf, fresh, p, p.maxNudges ? `no progress after ${p.maxNudges} reminder(s) to ${p.agentId}` : `no progress from ${p.agentId} for ${Math.round(p.stallMs / 60_000)} minute(s)`)
          return
        }
        const n = p.nudges + 1
        const next: PausedAt = { ...p, nudges: n, nextNudgeAt: new Date(now + p.stallMs).toISOString() }
        this.runs.recordExecution({ runId: fresh.id, entry: { at, nodeId: p.nodeId, inputKeys: [], status: "paused", idempotencyKey: idempotencyKey(fresh.id, p.nodeId, `nudge:${n}`), note: `nudge ${n}/${p.maxNudges} to ${p.agentId}` }, nextPending: fresh.pending, status: "paused", pausedAt: next })
        this.scheduleWake(fresh.id, wf.id, next)
        after.nudge = { agentId: p.agentId, text: nudgeText(fresh, p.nodeId, n, p.maxNudges, p.stallMs * n) }
        this.log(`[workflow:${wf.id}] run ${fresh.id}: nudge ${n}/${p.maxNudges} to ${p.agentId} on step "${p.nodeId}"`)
      }
    })
    if (after.walk) { void this.walk(wf, t.runId, `timer:${t.id}`).catch((e: any) => this.log(`[workflow:${wf.id}] walk after deadline failed: ${e.message}`)); return }
    await this.settle(t.runId)
    const r = after.reminder
    if (r?.to === "person") {
      const res = await deliver({ channels: this.channels, forwardChannelSend: this.forwarder?.forwardChannelSend?.bind(this.forwarder) }, r.msg)
      if ("error" in res) this.log(`[workflow:${wf.id}] run ${t.runId}: reminder not sent: ${res.error}`)
    } else if (r?.to === "owner") {
      const run = this.runs.get(t.runId)
      if (run) await this.owner?.notify(r.text, run).catch((e: any) => this.log(`[workflow:${wf.id}] run ${t.runId}: reminder to the owner failed: ${e?.message ?? e}`))
    }
    const nd = after.nudge
    if (nd) {
      // Fire and forget: the turn may take minutes. What it says decides.
      void this.agents.execute({ agentId: nd.agentId, message: nd.text, workflowRunId: t.runId })
        .then(async (resp) => {
          if (resp.error) { this.log(`[workflow:${wf.id}] run ${t.runId}: nudge turn on ${nd.agentId} failed: ${resp.error}`); return }
          const token = parseResultToken(resp.content).result
          const verdict = stepVerdict(token)
          if (verdict === "blocked") await this.stepDone({ runId: t.runId, nodeId: t.nodeId, blocked: lastLine(resp.content) || `${nd.agentId} says the step is ${token}` })
          else if (verdict === "done") await this.stepDone({ runId: t.runId, nodeId: t.nodeId, output: { reply: resp.content, result: token, via: "nudge" } })
        })
        .catch((e: any) => this.log(`[workflow:${wf.id}] run ${t.runId}: nudge turn failed: ${e?.message ?? e}`))
    }
  }

  /** Inside a commit: the agent step can't go on without the owner. */
  private blockStep(wf: Workflow, run: WorkflowRun, p: Extract<PausedAt, { kind: "agentStep" }>, reason: string): void {
    const next: PausedAt = { ...p, blocked: reason.slice(0, 300), nextNudgeAt: undefined }
    this.timers.cancel({ cancelKey: `${run.id}:${p.nodeId}` })
    this.runs.recordExecution({ runId: run.id, entry: { at: new Date().toISOString(), nodeId: p.nodeId, inputKeys: [], status: "paused", idempotencyKey: idempotencyKey(run.id, p.nodeId, `blocked:${Date.now()}`), note: `blocked: ${reason}`.slice(0, 200) }, nextPending: run.pending, status: "paused", pausedAt: next })
    this.markBlocked(run.id, wf, p.nodeId, reason)
  }

  /** Record the block and tell the owner once. */
  private markBlocked(runId: string, wf: Workflow, nodeId: string, reason: string): void {
    const run = this.runs.setMeta(runId, { blocked: { nodeId, reason: reason.slice(0, 300), at: new Date().toISOString() } })
    this.log(`[workflow:${wf.id}] run ${runId} blocked on "${nodeId}": ${reason}`)
    if (!run || !this.onBlocked) return
    void Promise.resolve(this.onBlocked(run, wf, nodeId, reason)).catch((e: any) => this.log(`[workflow:${wf.id}] blocked notice failed: ${e?.message ?? e}`))
  }

  private noteReplyWaiter(runId: string, channel: string): void {
    if (!this.replyWaiters) return
    if (!this.replyWaiters.has(channel)) this.replyWaiters.set(channel, new Set())
    this.replyWaiters.get(channel)!.add(runId)
  }

  /** Schedule the timer for a follow-up pause's next moment. */
  private scheduleWake(runId: string, workflowId: string, p: PausedAt): void {
    if (p.kind === "replyWait") this.noteReplyWaiter(runId, p.channel)
    const at = nextWakeAt(p)
    if (!at) return
    try {
      this.timers.cancel({ cancelKey: `${runId}:${p.nodeId}` })
      this.timers.schedule({ runId, workflowId, nodeId: p.nodeId, fireAt: at, cancelKey: `${runId}:${p.nodeId}` })
    } catch (e: any) {
      this.log(`[workflow:${workflowId}] timer schedule failed: ${e.message}`)
    }
  }

  /** After a walk or a resume: a follow-up run that ran out of steps is
   *  complete, and a run that ended gets its one summary. */
  private async settle(runId: string): Promise<void> {
    let run = this.runs.get(runId)
    if (!run) return
    const isChild = !!(run.parentRunId && run.parentNodeId)
    if (!run.meta?.followUp && !isChild) return
    if (run.status === "running" && run.pending.length === 0) run = this.runs.setStatus(runId, "completed") ?? run
    // A child run that ended, however it ended, hands its result to the
    // parent waiting on it (#1905). Safe to repeat: only a parent still
    // paused on this child takes it.
    if (isChild && TERMINAL.has(run.status)) {
      await this.resumeParent({ parentRunId: run.parentRunId!, parentNodeId: run.parentNodeId!, childRunId: run.id })
        .catch((e: any) => this.log(`[workflow:${run!.workflowId}] resumeParent failed: ${e?.message ?? e}`))
    }
    if (!run.meta?.followUp) return
    if (!TERMINAL.has(run.status) || run.meta?.endNotifiedAt) return
    run = this.runs.setMeta(runId, { endNotifiedAt: new Date().toISOString() }) ?? run
    this.timers.cancel({ runId })
    this.emitRunEvent({ runId, workflowId: run.workflowId, phase: "ended", status: run.status, rootId: run.eventRootId })
    if (!this.onRunEnded) return
    try { await this.onRunEnded(run, this.store.get(run.workflowId)) }
    catch (e: any) { this.log(`[workflow:${run.workflowId}] end notice for ${runId} failed: ${e?.message ?? e}`) }
  }

  // ---------------- Sub-process helpers ----------------

  /** Create a child run for a sub-process node. Returns null if the child
   *  workflow id doesn't exist. Depth cap is enforced at the handler layer
   *  before we get here. */
  private async spawnChild(args: {
    parent: WorkflowRun
    parentNodeId: string
    childWorkflowId: string
    input: Record<string, unknown>
  }): Promise<WorkflowRun | null> {
    const childWf = this.store.list().find((w) => w.id === args.childWorkflowId)
    if (!childWf) return null
    const refused = this.startGuard?.(childWf.id, undefined) ?? null
    if (refused) { this.log(`[workflow:${childWf.id}] child run refused: ${refused}`); return null }

    const init = initialPendingFromTrigger(childWf)
    if (!init) { this.log(`[workflow:${childWf.id}] no trigger node — cannot spawn as child`); return null }

    // Child gets a fresh context, seeded by the parent's inputMap. Top-level
    // keys are child-context keys; values are bundles. Parent linkage is
    // stamped onto the trigger node's bundle so downstream templates can
    // read {{trigger.parentRunId}} if useful.
    const childContext: Record<string, Record<string, unknown>> = {
      ...(args.input as Record<string, Record<string, unknown>>),
    }
    childContext[init.triggerId] = {
      ...(childContext[init.triggerId] ?? {}),
      parentRunId: args.parent.id,
      parentNodeId: args.parentNodeId,
    }

    const entityRef: EntityRef = {
      backend: "agentx-internal",
      id: `subprocess:${args.parent.id}:${args.parentNodeId}`,
    }

    const child = this.runs.create({
      workflowId: childWf.id,
      initialPending: init.pending,
      entityRef,
      initialContext: childContext,
      parentRunId: args.parent.id,
      parentNodeId: args.parentNodeId,
      rootRunId: args.parent.rootRunId ?? args.parent.id,
      depth: (args.parent.depth ?? 0) + 1,
    })
    this.log(`[workflow:${childWf.id}] child run ${child.id} spawned from ${args.parent.id}/${args.parentNodeId} (depth ${child.depth})`)
    // The caller (walk loop) kicks off the child walk AFTER persisting the
    // parent's paused state, so a fast child reaching end doesn't try to
    // resume a parent that hasn't been saved yet.
    return child
  }

  /** Kick a child run's walk loop — used by the walk loop after persisting
   *  the parent's pause. Fire-and-forget. */
  private kickChildWalk(childRun: WorkflowRun): void {
    const childWf = this.store.list().find((w) => w.id === childRun.workflowId)
    if (!childWf) return
    void this.walk(childWf, childRun.id, `spawn:${childRun.parentRunId}:${childRun.parentNodeId}`)
      .catch((e: any) => this.log(`[workflow:${childWf.id}] child walk failed: ${e.message}`))
  }

  /** Give a parent run paused on a subProcess node that node's result, and
   *  move it on (#1905). The child completed: the `done` port. It failed,
   *  was canceled, or `timedOut` (the parent stopped waiting): the `error`
   *  port, and with no edge for it the parent run fails at the node, the
   *  way any failed step fails its run. A parent that is no longer waiting
   *  on this child is left alone, so a late or repeated call does nothing. */
  async resumeParent(args: {
    parentRunId: string
    parentNodeId: string
    childRunId: string
    timedOut?: boolean
  }): Promise<void> {
    const preliminaryParent = this.runs.get(args.parentRunId)
    if (!preliminaryParent) return
    const parentWf = this.store.list().find((w) => w.id === preliminaryParent.workflowId)
    if (!parentWf) {
      this.log(`[workflows] child run ${args.childRunId} ended but its parent ${args.parentRunId} stays paused: workflow "${preliminaryParent.workflowId}" not loaded`)
      return
    }

    // Unset: the parent was not waiting on this child. True: it has steps to walk.
    let walk: boolean | undefined
    await this.commit(args.parentRunId, () => {
      const parent = this.runs.get(args.parentRunId)
      if (!parent) return
      // A parent set to `running` by hand while still waiting here, with
      // nothing pending and no walk (#876, an old CLI resume), still waits.
      const waiting = parent.status === "paused"
        || (parent.status === "running" && parent.pending.length === 0 && !this.walking.has(parent.id))
      if (!waiting) return
      const p = parent.pausedAt
      if (!p || p.kind !== "subProcess") return
      if (p.nodeId !== args.parentNodeId) return
      if (p.childRunId !== args.childRunId) return

      const child = this.runs.get(args.childRunId)
      // A child that ended just before the timeout counts as ended.
      const timedOut = !!args.timedOut && !(child && TERMINAL.has(child.status))
      if (!timedOut && !(child && TERMINAL.has(child.status))) return
      const status = timedOut ? "timedOut" : child!.status
      const ok = status === "completed"
      let error: string | undefined
      if (timedOut) {
        error = `child run ${args.childRunId} of "${p.childWorkflowId}" did not finish before the timeout${p.timeoutAt ? ` (${p.timeoutAt})` : ""}`
      } else if (!ok) {
        const failed = [...child!.history].reverse().find((h) => h.status === "failed" || (status === "canceled" && h.status === "skipped"))
        error = `child run ${args.childRunId} of "${p.childWorkflowId}" ${status}${failed ? ` at "${failed.nodeId}"${failed.note ? `: ${failed.note}` : ""}` : ""}`
      }
      const childOutput: Record<string, unknown> = {
        childRunId: args.childRunId,
        status,
        output: child ? pickChildOutput(child) : {},
        ...(error ? { error: error.slice(0, 500) } : {}),
      }
      this.timers.cancel({ cancelKey: `${parent.id}:${p.nodeId}` })
      walk = this.resumeOn(
        parentWf, parent, p.nodeId, childOutput, ok ? "done" : "error",
        idempotencyKey(parent.id, p.nodeId, `child:${args.childRunId}`),
        (error ?? `child:${args.childRunId}`).slice(0, 200),
      )
      this.log(`[workflow:${parentWf.id}] parent run ${parent.id} ${walk ? "resumed" : "failed"} at "${p.nodeId}": child ${args.childRunId} ${status}`)
    })
    if (walk === undefined) return
    if (walk) {
      void this.walk(parentWf, args.parentRunId, `child:${args.childRunId}`)
        .catch((e: any) => this.log(`[workflow:${parentWf.id}] walk-after-child failed: ${e.message}`))
    } else {
      // The parent failed here; if it is a child itself, its own parent hears.
      await this.settle(args.parentRunId)
    }
  }

  /** A subProcess node's `timeoutMin` passed: the parent goes on by the
   *  `error` port, then the child still running is canceled so it does not
   *  keep working for a parent that left. */
  private async subProcessTimeout(t: TimerRecord): Promise<void> {
    const p = this.runs.get(t.runId)?.pausedAt
    if (p?.kind !== "subProcess" || p.nodeId !== t.nodeId || !p.timeoutAt) return
    if (Date.now() < Date.parse(p.timeoutAt)) return
    await this.resumeParent({ parentRunId: t.runId, parentNodeId: p.nodeId, childRunId: p.childRunId, timedOut: true })
    const child = this.runs.get(p.childRunId)
    if (child && !TERMINAL.has(child.status)) {
      await this.cancelRun(child.id, `canceled: parent run ${t.runId} stopped waiting (timeoutMin)`)
    }
  }

}

/** Pick the most informative output bundle from a child run's history as
 *  the `output` field exposed to the parent's subProcess node. We prefer
 *  the last non-empty `ok` entry, which is typically the last meaningful
 *  step before `end`. */
function pickChildOutput(child: WorkflowRun): Record<string, unknown> {
  for (let i = child.history.length - 1; i >= 0; i--) {
    const h = child.history[i]
    if (h.status === "ok" && h.output && Object.keys(h.output).length > 0) {
      return h.output
    }
  }
  return {}
}

/** The last line of a reply that is not the RESULT token. */
function lastLine(text: string | undefined): string {
  if (!text) return ""
  const lines = text.split("\n").map((l) => l.trim()).filter((l) => l && !/^RESULT:/i.test(l))
  return (lines.at(-1) ?? "").slice(0, 300)
}

export { idempotencyKey } from "./run-store"
