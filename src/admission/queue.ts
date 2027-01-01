// --- Admission queue: one gate in front of every new session (#1521) ---
//
// Plain code, no model. Every run that would start an agent session asks
// here first (AgentRegistry.executeInternal). A run starts only when:
//   1. the node has room: available memory, swap, disk and load inside the
//      configured limits (see gateReasons);
//   2. fewer than maxSessions runs are going on this node, and fewer than
//      its class's cap (e.g. one browser job);
//   3. its agent has a free slot (canStart), checked and taken in the same
//      step, so a waiting run never holds its agent's slot and a later,
//      higher-priority message to the same agent still reaches this queue;
//   4. the start pace allows it: a gap between any two starts, and a few
//      starts per interval in the warm-up window after boot, so a restart
//      does not bring every queued run up at once.
// Otherwise it waits in one queue, ordered by priority (owner > critical >
// normal > background), then by age. The queue is read by GET /api/queue
// and `agentx queue`.
//
// Two ways past a closed gate, both on purpose and both settings:
//   - allowOneWhenIdle: with nothing of ours running, one run starts even
//     when resources are short. The pressure is not ours.
//   - owner turns skip the pace and may go ownerExtraSessions over the cap.
//   - critical runs (an alert, a /send/agent with priority "critical") and
//     owner turns are not held by swap or load (#1807). macOS keeps swap in
//     use long after memory pressure ends, so a swap hold can last an hour.
//     Short memory, short disk and the session cap still hold them, and the
//     pace still holds a critical run. A critical run is held by the disk
//     only under LIVE_MIN_DISK_FREE_MB, the voice floor (#3009): a low-disk
//     alert must not wait for the disk it reports. Owner runs keep the full
//     minDiskFreeMB limit.
// A live voice turn (a person talking, AdmissionRequest.live) is held only by
// short memory or a disk under LIVE_MIN_DISK_FREE_MB: voice always has
// access, in parallel to any other work (the owner, 12-02, see liveHolds).
// A helper run started by a running session (a delegation) may go
// delegationHeadroom over the cap: its parent holds a place while it
// waits for the helper, so without headroom a full node deadlocks.
//
// Start hold (#2360, #2436): `agentx daemon upgrade` holds every new start
// while it waits for the running count to reach 0, so a busy node gets
// there without --force. Held runs stay queued and the held time does not
// count toward maxWaitMinutes. Owner and critical runs are held too. Only
// delegated helpers start: their parent is running and waits on them, so
// holding them could never end. At the switch chat messages are kept for
// replay on boot (keepOnClose); a run its caller can park (park) is stored
// for the next daemon; every other one is answered "closed". The hold ends
// when released or at its own deadline, so a dead upgrade job cannot leave
// the queue shut. A repeat hold never moves that deadline later, and the
// queue wakes at it.

//
// Idle sessions give their memory back: while a run waits
// only because memory or swap is short, the queue asks the process pool to
// close a few idle sessions, reads again after settleSeconds, and repeats
// until the gate opens.

import { processKeyToString, type CloseIdleRequest, type ProcessKey } from "../agents/process-registry"
import type { ResourceSample, ResourceSampler } from "../native/resources"
import type { RunPriority } from "../agents/plan-priority"
import type { RunFacts } from "./card"
import { estimateStarts, RunTimes } from "./estimate"
import { agentStatuses, type AgentStatus } from "./status"
import { GateMemory } from "./gate-memory"
import { reservedOf, roomReasons, type HeavyReserve, type Reserved } from "./heavy"

export type AdmissionPriority = "owner" | "critical" | "normal" | "background"
export const PRIORITY_ORDER: AdmissionPriority[] = ["owner", "critical", "normal", "background"]

export interface AdmissionClass {
  /** Most runs of this class at once on the node. */
  max: number
  /** Agents whose runs belong to the class. */
  agents?: string[]
  /** Channels whose runs belong to the class. */
  channels?: string[]
}

export interface AdmissionSettings {
  enabled: boolean
  /** "observe" logs what it would hold but starts everything. */
  mode: "enforce" | "observe"
  /** Agent tiers whose runs go through the queue (the ones that start a
   *  local process); other tiers start at once and are not counted. */
  tiers: string[]
  /** Node-wide most live sessions; 0 = one per GB of memory above the
   *  first 2 GB (kept for the system), at least 2. */
  maxSessions: number
  /** Owner runs may go this many over maxSessions (never over resources). */
  ownerExtraSessions: number
  /** Delegated helper runs may go this many over maxSessions. */
  delegationHeadroom: number
  /** Hold below this much available memory: the larger of the two. */
  minAvailableMemoryMB: number
  minAvailableMemoryPercent: number
  /** Hold above this much swap in use. 0 = half the swap size, or three
   *  quarters of the memory size where swap grows on demand (macOS). */
  maxSwapUsedMB: number
  /** Hold below this much free disk where the daemon keeps its data; 0 = off. */
  minDiskFreeMB: number
  /** Hold above this 1-minute load average per CPU; 0 = off. */
  maxLoadPerCpu: number
  /** Least time between two starts, any time. A session takes several
   *  seconds to reach its full memory, so the next reading must see it. */
  minStartGapSeconds: number
  /** Warm-up after the daemon starts: at most `startsPerInterval` starts
   *  every `intervalSeconds`, for `windowSeconds`. */
  boot: { windowSeconds: number; startsPerInterval: number; intervalSeconds: number }
  allowOneWhenIdle: boolean
  /** A run still waiting after this long is refused in plain words; 0 = never. */
  maxWaitMinutes: number
  /** One written line to the person whose chat message has waited this
   *  long (admission/wait-notice.ts). afterSeconds 0 = off; only the
   *  listed channels get it. Separate from any later "join the waiting
   *  run" setting, so either can be off alone. */
  waitNotice?: { afterSeconds: number; channels: string[] }
  /** Seconds between resource re-reads while work is waiting. */
  sampleSeconds: number
  classes: Record<string, AdmissionClass>
  /** Close idle sessions while runs wait on memory or swap. */
  closeIdle: {
    enabled: boolean
    /** Most sessions closed per round. */
    maxPerRound: number
    /** Never close a session quiet for less than this. */
    minQuietSeconds: number
    /** Wait this long after a round: swap keeps falling for a while. */
    settleSeconds: number
  }
  priority: {
    ownerChannels: string[]
    /** People ids (config.people) whose turns run at owner priority. */
    ownerPeople: string[]
    criticalAgents: string[]
    backgroundChannels: string[]
  }
}

export const DEFAULT_ADMISSION_SETTINGS: AdmissionSettings = {
  enabled: true,
  mode: "enforce",
  tiers: ["claude-code", "codex-cli", "opencode", "antigravity-cli"],
  maxSessions: 0,
  ownerExtraSessions: 1,
  delegationHeadroom: 2,
  minAvailableMemoryMB: 512,
  minAvailableMemoryPercent: 10,
  maxSwapUsedMB: 0,
  minDiskFreeMB: 2048,
  maxLoadPerCpu: 2,
  minStartGapSeconds: 10,
  boot: { windowSeconds: 300, startsPerInterval: 2, intervalSeconds: 30 },
  allowOneWhenIdle: true,
  maxWaitMinutes: 60,
  waitNotice: { afterSeconds: 120, channels: ["gitlab"] },
  sampleSeconds: 5,
  classes: {},
  closeIdle: { enabled: true, maxPerRound: 3, minQuietSeconds: 60, settleSeconds: 30 },
  priority: {
    ownerChannels: ["voice", "app"],
    ownerPeople: [],
    criticalAgents: [],
    backgroundChannels: ["cron", "heartbeat", "routine"],
  },
}

export interface AdmissionRequest {
  agentId: string
  channel: string
  chatId?: string
  /** The person behind the turn (config.people id), when known. */
  person?: string | null
  /** The person behind the turn has the owner role. */
  owner?: boolean
  /** The owner's own turn started the chain this run belongs to (#3341):
   *  it waits in the owner's place. See gatePriority for what it does not get. */
  ownerAskedFirst?: boolean
  /** A helper run started from inside another run (delegation). */
  delegated?: boolean
  /** A person is in a live talk, waiting on this turn (#2839): only short
   *  memory and a disk under LIVE_MIN_DISK_FREE_MB hold it (see liveHolds). */
  live?: boolean
  /** Set by the caller to override the computed priority. */
  priority?: AdmissionPriority
  /** Raise the computed priority to at least this one, never lower it: a
   *  /send/agent marked critical (#1807) still runs as owner when an owner
   *  sent it. */
  atLeast?: AdmissionPriority
  /** Set by the caller to override the class computed from config. */
  class?: string
  /** Gate reasons ("memory:", "disk:", "swap:") this run is about: the
   *  owner's wake for a machine.* incident (src/incidents). It is not held
   *  by the shortage it reports, except a disk under LIVE_MIN_DISK_FREE_MB
   *  (see reportsThrough). */
  reports?: string[]
  /** Short text for the queue view (never the full message). */
  label?: string
  /** What kind of run it is (priorityOfTask): the past runs of its agent
   *  with the same class say how long it may take (estimate.ts). */
  runClass?: RunPriority
  /** Who asked, what it is about and, once it runs, which run and step
   *  (#3267). Read each time the queue is shown, so it is current. */
  facts?: () => RunFacts
  /** The caller's own condition, e.g. "the agent has a free slot". When
   *  false the run keeps waiting, without holding up the runs behind it. */
  canStart?: () => boolean
  /** Called in the same step as admission, before anything else can run:
   *  the place to take the agent's slot. A throw stops the start, as a
   *  throwing claim does. */
  onStart?: () => void
  /** What the run takes when it starts (#3288), run in this order in the
   *  same step as admission. Each claim is a plain memory write that
   *  returns its undo. If one throws, the undos of the ones before it run
   *  in reverse, the run does not start and the answer is "start-failed". */
  claims?: AdmissionClaim[]
  /** When the run gives up (ms since epoch) while one of its claims or
   *  canStart still holds it: "timeout" with the kind that held it. Time
   *  held by the node alone never drops it here (that is maxWaitMinutes). */
  dropAt?: number | null
  /** The message was already answered by a running turn, so nothing is
   *  left to start: answered "delivered". Read on every pass. */
  delivered?: () => boolean
  /** The run starts no local process (its tier is not in `tiers`): it
   *  waits only for its claims, never for the machine, and takes no
   *  session seat, class seat or place in the start pace. */
  ungated?: boolean
  /** On close, leave this run unanswered (a chat message the router
   *  replays on boot) instead of answering "closed". */
  keepOnClose?: boolean
  /** On close, store this run so the next daemon starts it (#2436), and
   *  return true when stored. Called once, synchronously, before the run
   *  is answered "closed". Not called for keepOnClose runs. */
  park?: () => boolean
  /** Called once when the run has been held this long. Never awaited and
   *  never retried: a slow or failing caller cannot hold up the queue.
   *  No timer of its own: the re-check every sampleSeconds while work
   *  waits is what sees the time pass. */
  longWait?: { afterMs: number; notify: (w: HeldWait) => void }
  /** Heavy work (#3026): the memory and disk it books while it runs. It
   *  waits until that fits next to the room other heavy work booked, takes
   *  no session seat, is not paced, and never holds back other runs. */
  reserve?: HeavyReserve
  /** Called on every pass that holds the run, with why and its place
   *  (1 = next). Errors are logged, never thrown. */
  onHeld?: (w: HeldWait) => void
  signal?: AbortSignal
}

/** The runs a start hold keeps waiting (#2360, #2436): all but delegated
 *  helpers, which start because their running parent waits on them. */
function heldByStartHold(e: Entry): boolean {
  return !e.delegated
}

/** A start hold (#2360) as GET /daemon/restart and /api/queue show it. */
export interface StartHold {
  by: string
  since: string
  until: string
  /** Runs waiting in the queue right now. */
  waiting: number
  /** Runs going right now. */
  running: number
}

/** What a long-waiting run is told: how long, what holds it, and where it
 *  stands in the queue (1 = next; #2334). */
export interface HeldWait { waitedMs: number; blockedBy: string[]; position?: number; of?: number }

/** Why a run waits for something another run holds (#3288). */
export interface WaitReason {
  /** The claim's kind: "slot", "home". */
  kind: string
  /** In plain words, as the queue shows it. */
  text: string
  /** Who holds it, when known. */
  behind?: string
  /** The run starts anyway once this wait's own limit passes, so it is not
   *  dropped at dropAt for this alone. */
  goesAhead?: boolean
}

/** A run that waits before it is in line (the agent's rate limit): shown in
 *  the queue, but it holds no place and claims nothing. */
export interface PendingRun {
  agentId: string
  channel: string
  chatId?: string
  label?: string
  facts?: () => RunFacts
  runClass?: RunPriority
  /** What holds it, read each time the queue is shown. */
  wait: () => WaitReason
  /** When it gives up. */
  dropAt?: number | null
}

/** Chat messages held behind the turn running in their chat; that turn's
 *  end answers them together. Never dropped by a clock. */
export interface HeldMessages {
  agentId: string
  channel: string
  chatId: string
  pending: number
  /** When the oldest one came. */
  since: number
}

/** One thing a run takes at admission (#3288): its agent's slot, its home,
 *  its request lane, its chat. `claim` returns the undo, which runs once:
 *  when a later claim throws, or when the ticket is released. */
export interface AdmissionClaim {
  kind: string
  /** What holds it now, null when it is free. Runs on every pass, so it
   *  reads memory only and never awaits. */
  check?: () => WaitReason | null
  claim: () => () => void
}

/** Thrown by a claim that found its thing taken after a clear check (a
 *  home row taken from outside this process): the run keeps waiting. */
export class ClaimTaken extends Error {
  constructor(readonly wait: WaitReason) {
    super(wait.text)
    this.name = "ClaimTaken"
  }
}

export interface AdmissionTicket {
  id: string
  /** Gives back every claim, last taken first. Idempotent. */
  release(): void
}

export type AdmissionRefusal = "caller-gone" | "closed" | "timeout" | "cancelled" | "start-failed" | "delivered"

export type AdmissionOutcome =
  | { ok: true; ticket: AdmissionTicket }
  /** `kind`: on a timeout at dropAt, the claim that held the run. */
  | { ok: false; reason: AdmissionRefusal; waitedMs: number; blockedBy: string[]; kind?: string }

interface Entry {
  id: string
  seq: number
  agentId: string
  channel: string
  chatId?: string
  priority: AdmissionPriority
  cls: string | null
  delegated: boolean
  label: string
  runClass?: RunPriority
  facts?: () => RunFacts
  reserve?: HeavyReserve
  enqueuedAt: number
  /** Since when the node (not its own agent or class) has held it; the
   *  maxWaitMinutes clock. Null while only its own limits hold it. */
  nodeHeldSince: number | null
  /** Why it is still waiting, from the last pass. */
  blockedBy: string[]
  /** The claims that hold it, from the last pass. */
  waits: WaitReason[]
  /** The machine limits do not apply to it (AdmissionRequest.ungated). */
  ungated: boolean
  /** longWait.notify was called (at most once per entry). */
  noticed: boolean
  /** Every kind of thing that held it so far: claim kinds, "class", "node",
   *  "hold". Goes on its one log line when it leaves the queue. */
  heldBy: Set<string>
  req: AdmissionRequest
  resolve: (o: AdmissionOutcome) => void
  onAbort?: () => void
}

/** At most this long before its dropAt, a run goes first in its agent's line. */
const NEAR_DROP_MS = 5 * 60_000
/** ... and at most this share of the time it was given to wait. */
const NEAR_DROP_SHARE = 0.2

/** Is the run's time to wait nearly over, or over? Also when no claim holds
 *  it right now: if a later run took its slot first, it would be dropped. */
function nearDrop(e: Entry, now: number): boolean {
  const dropAt = e.req.dropAt
  return dropAt != null && dropAt - now <= Math.min(NEAR_DROP_MS, (dropAt - e.enqueuedAt) * NEAR_DROP_SHARE)
}

interface Running {
  id: string
  agentId: string
  channel: string
  chatId?: string
  priority: AdmissionPriority
  cls: string | null
  label: string
  runClass?: RunPriority
  facts?: () => RunFacts
  startedAt: number
  waitedMs: number
  reserve?: HeavyReserve
  /** Takes no session seat (AdmissionRequest.ungated). */
  ungated: boolean
}

const baseChannel = (c: string) => (c || "").toLowerCase().split("@")[0]

export function priorityOf(req: AdmissionRequest, s: AdmissionSettings): AdmissionPriority {
  if (req.priority) return req.priority
  const computed = computedPriority(req, s)
  if (req.atLeast && PRIORITY_ORDER.indexOf(req.atLeast) < PRIORITY_ORDER.indexOf(computed)) return req.atLeast
  return computed
}

function computedPriority(req: AdmissionRequest, s: AdmissionSettings): AdmissionPriority {
  const ch = baseChannel(req.channel)
  if (req.owner || req.ownerAskedFirst || s.priority.ownerChannels.includes(ch)) return "owner"
  if (req.person && s.priority.ownerPeople.includes(req.person)) return "owner"
  if (s.priority.criticalAgents.includes(req.agentId)) return "critical"
  if (s.priority.backgroundChannels.includes(ch)) return "background"
  return "normal"
}

export function classOf(req: AdmissionRequest, s: AdmissionSettings): string | null {
  if (req.class) return req.class
  const ch = baseChannel(req.channel)
  for (const [name, c] of Object.entries(s.classes)) {
    if (c.agents?.includes(req.agentId) || c.channels?.includes(ch)) return name
  }
  return null
}

export function effectiveMaxSessions(s: AdmissionSettings, memTotalMB: number): number {
  return s.maxSessions > 0 ? s.maxSessions : Math.max(2, Math.round((memTotalMB - 2048) / 1024))
}

export interface ResourceLimits {
  minAvailableMemoryMB: number
  maxSwapUsedMB: number
  minDiskFreeMB: number
  maxLoad1: number
}

export function limitsFor(s: AdmissionSettings, r: ResourceSample): ResourceLimits {
  const autoSwap = r.swapGrows ? (r.memTotalMB * 3) / 4 : r.swapTotalMB / 2
  return {
    minAvailableMemoryMB: Math.max(s.minAvailableMemoryMB, Math.round((r.memTotalMB * s.minAvailableMemoryPercent) / 100)),
    maxSwapUsedMB: s.maxSwapUsedMB > 0 ? s.maxSwapUsedMB : Math.round(autoSwap),
    minDiskFreeMB: s.minDiskFreeMB,
    maxLoad1: s.maxLoadPerCpu > 0 ? Math.round(s.maxLoadPerCpu * r.cpuCount * 100) / 100 : 0,
  }
}

/** Why the node has no room for one more session, in plain words; empty
 *  when it has room. */
export function gateReasons(r: ResourceSample, s: AdmissionSettings): string[] {
  const lim = limitsFor(s, r)
  const out: string[] = []
  if (r.memAvailableMB < lim.minAvailableMemoryMB) out.push(`memory: ${r.memAvailableMB} MB available, needs ${lim.minAvailableMemoryMB} MB`)
  if (r.swapTotalMB > 0 && r.swapUsedMB > lim.maxSwapUsedMB) out.push(`swap: ${r.swapUsedMB} MB used, limit ${lim.maxSwapUsedMB} MB`)
  if (lim.minDiskFreeMB > 0 && r.diskFreeMB !== null && r.diskFreeMB < lim.minDiskFreeMB) out.push(`disk: ${r.diskFreeMB} MB free, needs ${lim.minDiskFreeMB} MB`)
  if (lim.maxLoad1 > 0 && r.load1 > lim.maxLoad1) out.push(`load: ${r.load1}, limit ${lim.maxLoad1}`)
  return out
}

/** Gate reasons a critical run is not held by (#1807): swap in use stays
 *  high on macOS long after memory pressure ends, and load is not memory. */
export const CRITICAL_SKIPS = ["swap:", "load:"]

/** Below this much free disk even a live voice turn or a critical run
 *  waits: the session's own files and logs need somewhere to go. */
export const LIVE_MIN_DISK_FREE_MB = 500

/** The gate reasons that hold a live voice turn: a person is talking and
 *  waits on it, so voice always has access (the owner, 12-02). Only short memory
 *  and a disk under LIVE_MIN_DISK_FREE_MB hold it; swap, load, the disk
 *  limit above that floor, the start pace, earlier held work and the
 *  session cap do not. */
export function liveHolds(reasons: string[], r: Pick<ResourceSample, "diskFreeMB">): string[] {
  const diskShort = r.diskFreeMB !== null && r.diskFreeMB < LIVE_MIN_DISK_FREE_MB
  return reasons.filter((x) => x.startsWith("memory:") || (diskShort && x.startsWith("disk:")))
}

/** Priorities that go past the soft reasons above. The owner's own turn is
 *  one: a person is waiting on it, and it ranks above critical, so it must
 *  not sit an hour behind a swap reading an alert walks past. Short memory
 *  and a full disk still hold both; for a critical run "full" means under
 *  LIVE_MIN_DISK_FREE_MB (#3009), for an owner run minDiskFreeMB. */
export function skipsSoftHolds(priority: AdmissionPriority): boolean {
  return priority === "owner" || priority === "critical"
}

/** A gate reason that holds a run of this priority. A critical run is
 *  held by the disk only under LIVE_MIN_DISK_FREE_MB (#3009): a low-disk
 *  alert must not wait for the disk it reports. */
export function holdsPriority(reason: string, priority: AdmissionPriority, r: Pick<ResourceSample, "diskFreeMB">): boolean {
  if (!skipsSoftHolds(priority)) return true
  if (CRITICAL_SKIPS.some((p) => reason.startsWith(p))) return false
  if (priority === "critical" && reason.startsWith("disk:")) return r.diskFreeMB !== null && r.diskFreeMB < LIVE_MIN_DISK_FREE_MB
  return true
}

/** True when a run that reports this shortage goes past its gate reason:
 *  the owner woken by machine.memory_low must not wait for the memory it
 *  is woken to free (#3177). Disk still holds under LIVE_MIN_DISK_FREE_MB,
 *  where the session itself has nowhere to write. */
export function reportsThrough(reason: string, reports: string[] | undefined, r: Pick<ResourceSample, "diskFreeMB">): boolean {
  if (!reports?.length) return false
  const p = reports.find((x) => reason.startsWith(x))
  if (!p) return false
  if (p === "disk:") return r.diskFreeMB === null || r.diskFreeMB >= LIVE_MIN_DISK_FREE_MB
  return true
}

/** A disk reason as it holds a run under the voice floor: names the
 *  LIVE_MIN_DISK_FREE_MB it needs, not minDiskFreeMB. */
export function atDiskFloor(reason: string): string {
  return reason.startsWith("disk:") ? reason.replace(/needs \d+ MB$/, `needs ${LIVE_MIN_DISK_FREE_MB} MB (floor for live and critical runs)`) : reason
}

/** When a held run's caller is told (ms, 0 = never): the caller's own time
 *  (a workflow step, #2334), else admission.waitNotice. */
export function heldNoticeMsOf(task: { heldNoticeMs?: number }, s: Pick<AdmissionSettings, "waitNotice">): number {
  if (typeof task.heldNoticeMs === "number") return Math.max(0, task.heldNoticeMs)
  return Math.max(0, (s.waitNotice?.afterSeconds ?? 0) * 1000)
}

/** The priority a caller may ask for on a task (#1807): only "critical".
 *  Anything else is ignored, so a caller can never lower a run's priority
 *  or claim owner. */
export function requestedPriorityOf(v: unknown): "critical" | undefined {
  return v === "critical" ? "critical" : undefined
}

/** The gate reasons a task may say it reports (context.admissionReports):
 *  only the three machine shortages; anything else is dropped. */
export function reportsOf(v: unknown): string[] | undefined {
  if (!Array.isArray(v)) return undefined
  const out = v.filter((x): x is string => x === "memory:" || x === "disk:" || x === "swap:")
  return out.length ? out : undefined
}

/** A /task body whose top-level `priority` (a mesh peer's /send/agent)
 *  joins its context as `admissionPriority`, where the registry reads it. */
export function contextWithAdmissionPriority(body: Record<string, unknown>): Record<string, unknown> | undefined {
  const ctx = body.context && typeof body.context === "object" ? body.context as Record<string, unknown> : undefined
  const top = requestedPriorityOf(body.priority)
  if (!top) return ctx
  return { ...(ctx ?? {}), admissionPriority: top }
}

export class AdmissionQueue {
  private waiting: Entry[] = []
  private running = new Map<string, Running>()
  private pending = new Map<string, PendingRun & { since: number }>()
  /** How long past runs took, for the estimates in the snapshot. */
  readonly times: RunTimes
  private starts: number[] = []
  private seq = 0
  private pumping = false
  private again = false
  private kicked = false
  private timer: ReturnType<typeof setTimeout> | null = null
  private closedAt: number | null = null
  private lastReasons: string[] = []
  private gateMemory = new GateMemory()
  private lastCloseRoundAt: number | null = null
  private saidNothingToClose = false
  private hold: { by: string; since: number; until: number } | null = null
  /** Called once each time a start hold ends, released or expired (#2502). */
  onHoldEnd: ((how: "released" | "expired") => void) | null = null
  private readonly bootAt: number

  constructor(
    private readonly settings: () => AdmissionSettings,
    private readonly sampler: ResourceSampler,
    private readonly log: (msg: string) => void = () => {},
    private readonly now: () => number = Date.now,
    private readonly closeIdle: (req: CloseIdleRequest) => ProcessKey[] = () => [],
  ) {
    this.bootAt = now()
    this.times = new RunTimes(log)
  }

  /** Shows a run that waits before it gets in line. Returns what takes the
   *  row away. */
  showPending(run: PendingRun): () => void {
    const id = `adm-${++this.seq}`
    this.pending.set(id, { ...run, since: this.now() })
    return () => { this.pending.delete(id) }
  }

  get closed(): boolean {
    return this.closedAt !== null
  }

  /** Waits until the run may start. A run with keepOnClose is never
   *  answered once the daemon is stopping. */
  admit(req: AdmissionRequest): Promise<AdmissionOutcome> {
    const s = this.settings()
    const id = `adm-${++this.seq}`
    const base = {
      id, agentId: req.agentId, channel: req.channel || "api", chatId: req.chatId,
      // Heavy work takes no class slot, as it takes no session seat (#3026).
      priority: priorityOf(req, s), cls: req.reserve || req.ungated ? null : classOf(req, s),
      ungated: !!req.ungated,
      label: (req.label || "").replace(/\s+/g, " ").slice(0, 80),
      runClass: req.runClass,
      facts: req.facts,
      reserve: req.reserve,
    }
    if (this.closed) {
      if (req.keepOnClose) return new Promise(() => {})
      return Promise.resolve({ ok: false, reason: "closed", waitedMs: 0, blockedBy: [] })
    }
    if (req.signal?.aborted) return Promise.resolve({ ok: false, reason: "caller-gone", waitedMs: 0, blockedBy: [] })
    return new Promise((resolve) => {
      const entry: Entry = {
        ...base, seq: this.seq, delegated: !!req.delegated, enqueuedAt: this.now(), nodeHeldSince: null, blockedBy: [], waits: [], noticed: false, heldBy: new Set(), req, resolve,
      }
      if (req.signal) {
        entry.onAbort = () => {
          if (!this.waiting.includes(entry)) return
          this.logLeft(entry, "gone", "its caller went away")
          this.refuse(entry, "caller-gone")
        }
        req.signal.addEventListener("abort", entry.onAbort, { once: true })
      }
      this.waiting.push(entry)
      // A run the machine does not hold starts in this same step when its
      // claims are free: it never waits for a resource reading.
      if (!this.gated(entry, s)) this.sweep(s)
      if (this.waiting.length) void this.pump()
    })
  }

  /** Something a waiting run may be held by was given back: look again, once
   *  the caller's own step is over. */
  kick(): void {
    if (!this.waiting.length || this.kicked) return
    this.kicked = true
    queueMicrotask(() => { this.kicked = false; void this.pump() })
  }

  /** The daemon is stopping: nothing starts any more. Runs marked
   *  keepOnClose (chat messages) are left unanswered on purpose, so they
   *  keep their unfinished entry in the router's inflight log and are
   *  replayed on boot. A run whose caller parks it (#2436) is stored for
   *  the next daemon, oldest first; it and every other waiting run are
   *  answered "closed", so a scheduled job logs its run and a calling
   *  agent gets a reply. */
  close(): { kept: number; refused: number; parked: number } {
    this.closedAt = this.now()
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    let kept = 0, refused = 0, parked = 0
    for (const e of [...this.waiting].sort((a, b) => a.enqueuedAt - b.enqueuedAt || a.seq - b.seq)) {
      if (e.req.keepOnClose) {
        this.drop(e)
        kept++
        continue
      }
      let stored = false
      try { stored = !!e.req.park?.() } catch (err) {
        this.log(`[admission] ${e.agentId} could not be parked for the next daemon: ${(err as Error)?.message ?? err}`)
      }
      if (stored) parked++
      else refused++
      this.refuse(e, "closed")
    }
    return { kept, refused, parked }
  }

  /** Drops a waiting entry by id (#3483); its caller is answered "cancelled".
   *  False when no such entry waits (it may have started). */
  cancel(id: string): boolean {
    const e = this.waiting.find((w) => w.id === id)
    if (!e) return false
    this.logLeft(e, "cancelled", "by an operator")
    this.refuse(e, "cancelled")
    return true
  }

  get waitingCount(): number {
    return this.waiting.length
  }

  /** Holds new starts until `untilMs` or releaseHold() (#2360). A second
   *  call while the hold is on keeps the first start time and may only
   *  bring the deadline nearer, so repeating the call cannot keep the
   *  queue shut. */
  holdStarts(by: string, untilMs: number): StartHold {
    const now = this.now()
    if (!this.holding(now)) {
      this.hold = { by, since: now, until: untilMs }
      this.log(`[admission] new starts held for ${by} until ${new Date(untilMs).toISOString()}; ${this.waiting.length} waiting, ${this.sessionCount()} running`)
    } else this.hold = { ...this.hold!, until: Math.min(this.hold!.until, untilMs) }
    void this.pump()
    return this.startHold!
  }

  /** Ends the hold and starts what may start; null when none was on. */
  releaseHold(): StartHold | null {
    const state = this.startHold
    if (!state) return null
    this.endHold(this.now(), "released")
    void this.pump()
    return state
  }

  get startHold(): StartHold | null {
    if (!this.holding(this.now())) return null
    const h = this.hold!
    return { by: h.by, since: new Date(h.since).toISOString(), until: new Date(h.until).toISOString(), waiting: this.waiting.length, running: this.sessionCount() }
  }

  /** The hold is on; one past its deadline ends here. */
  private holding(now: number): boolean {
    if (!this.hold) return false
    if (now < this.hold.until) return true
    this.endHold(now, "expired")
    return false
  }

  /** The held time does not count toward maxWaitMinutes: the node clock of
   *  each run the hold keeps waiting moves forward by it. Runs it does not
   *  hold (waiting on the cap or memory) keep their clock. */
  private endHold(now: number, how: "released" | "expired"): void {
    const h = this.hold
    if (!h) return
    this.hold = null
    const heldMs = Math.max(0, Math.min(now, h.until) - h.since)
    for (const e of this.waiting) if (heldByStartHold(e) && e.nodeHeldSince !== null) e.nodeHeldSince = Math.min(now, e.nodeHeldSince + heldMs)
    this.log(`[admission] start hold for ${h.by} ${how} after ${Math.round(heldMs / 1000)}s; ${this.waiting.length} waiting`)
    try { this.onHoldEnd?.(how) } catch (err) { this.log(`[admission] hold-end hook failed: ${(err as Error).message}`) }
  }

  private drop(e: Entry): void {
    const i = this.waiting.indexOf(e)
    if (i !== -1) this.waiting.splice(i, 1)
    if (e.req.signal && e.onAbort) e.req.signal.removeEventListener("abort", e.onAbort)
  }

  private refuse(e: Entry, reason: AdmissionRefusal, kind?: string): void {
    this.drop(e)
    e.resolve({ ok: false, reason, waitedMs: this.now() - e.enqueuedAt, blockedBy: e.blockedBy, ...(kind ? { kind } : {}) })
  }

  private start(e: Omit<Running, "startedAt" | "waitedMs">, waitedMs: number, undos: Array<() => void>): AdmissionTicket {
    const at = this.now()
    this.running.set(e.id, { ...e, startedAt: at, waitedMs })
    // Heavy work is not a session start: it does not move the pace.
    if (!e.reserve && !e.ungated) this.starts.push(at)
    let done = false
    return {
      id: e.id,
      release: () => {
        if (done) return
        done = true
        this.running.delete(e.id)
        this.undo(undos, e.agentId)
        this.kick()
      },
    }
  }

  /** Gives claims back, last taken first. One that fails is logged and the
   *  others still run: a leaked slot must not leak the home too. */
  private undo(undos: Array<() => void>, agentId: string): void {
    for (const u of [...undos].reverse()) {
      try { u() } catch (err) { this.log(`[admission] giving back a claim of ${agentId} failed: ${(err as Error)?.message ?? err}`) }
    }
  }

  /** The machine limits apply to this run. */
  private gated(e: Entry, s: AdmissionSettings): boolean {
    return s.enabled && !e.ungated
  }

  /** What other runs hold that this one needs; empty when all is free. A
   *  check that throws holds the run: starting on an unknown could put two
   *  runs on one slot. */
  private waitsOf(e: Entry): WaitReason[] {
    const out: WaitReason[] = []
    const look = (kind: string, check: () => WaitReason | null) => {
      try {
        const w = check()
        if (w) out.push(w)
      } catch (err) {
        const text = `${kind}: could not check: ${(err as Error)?.message ?? err}`
        if (!e.waits.some((w) => w.text === text)) this.log(`[admission] ${e.agentId} ${e.id} ${text}`)
        out.push({ kind, text })
      }
    }
    const { canStart, claims } = e.req
    if (canStart) look("slot", () => (canStart() ? null : { kind: "slot", text: "agent busy" }))
    for (const c of claims ?? []) if (c.check) look(c.kind, c.check)
    return out
  }

  /** Reads what holds the run and ends its wait when there is nothing left
   *  to start or it is past dropAt; true when it left the queue. */
  private settled(e: Entry, now: number): boolean {
    if (e.req.delivered?.()) {
      this.logLeft(e, "delivered", "a running turn took the message")
      this.refuse(e, "delivered")
      return true
    }
    e.waits = this.waitsOf(e)
    for (const w of e.waits) e.heldBy.add(w.kind)
    const drops = e.waits.find((w) => !w.goesAhead)
    if (!drops || e.req.dropAt == null || now < e.req.dropAt) return false
    e.blockedBy = e.waits.map((w) => w.text)
    this.logLeft(e, "dropped", e.blockedBy.join("; "))
    this.refuse(e, "timeout", drops.kind)
    return true
  }

  /** The one log line for a run that leaves the queue. The kinds after
   *  "reasons:" are a fixed list, so waits can be counted by reason. */
  private logLeft(e: Entry, to: "started" | "dropped" | "delivered" | "cancelled" | "gone", detail = ""): void {
    const waited = Math.round((this.now() - e.enqueuedAt) / 1000)
    this.log(`[admission] ${e.agentId} ${e.id} waiting→${to} after ${waited}s (reasons: ${[...e.heldBy].join(", ") || "none"})${detail ? `: ${detail}` : ""}`)
  }

  /** The part of a pass that needs no resource reading: ends waits that are
   *  over, and starts the runs the machine does not hold. */
  private sweep(s: AdmissionSettings): void {
    const now = this.now()
    for (const e of this.ordered()) {
      if (!this.waiting.includes(e) || this.settled(e, now) || this.gated(e, s)) continue
      const waitedMs = now - e.enqueuedAt
      if (!e.waits.length) { this.admitEntry(e, waitedMs); continue }
      e.nodeHeldSince = null
      e.blockedBy = e.waits.map((w) => w.text)
      this.noticeLongWait(e, waitedMs)
      this.tellHeld(e, waitedMs)
    }
  }

  /** By priority, then age. Within the places one agent's runs hold, a run
   *  close to its dropAt goes first: a stream of higher runs would
   *  otherwise keep it out until it is dropped. Other agents' places do
   *  not move. Interim (#3288): the lanes issue replaces this rule with
   *  proper aging. */
  private ordered(): Entry[] {
    const rank = (p: AdmissionPriority) => PRIORITY_ORDER.indexOf(p)
    const list = [...this.waiting].sort((a, b) => rank(a.priority) - rank(b.priority) || a.enqueuedAt - b.enqueuedAt || a.seq - b.seq)
    const now = this.now()
    const pressed = new Set(list.filter((e) => nearDrop(e, now)))
    for (const agentId of new Set([...pressed].map((e) => e.agentId))) {
      const places = list.flatMap((e, i) => (e.agentId === agentId ? [i] : []))
      const own = places.map((i) => list[i])
      const next = [...own.filter((e) => pressed.has(e)), ...own.filter((e) => !pressed.has(e))]
      places.forEach((place, i) => { list[place] = next[i] })
    }
    return list
  }

  /** What the run may pass at the gate. Work handed on from the owner's ask
   *  keeps the owner's place in line (#3341), but not the seat, the pace or
   *  the load limits kept open for the owner's own turns. */
  private gatePriority(e: { req: AdmissionRequest; priority: AdmissionPriority }, s: AdmissionSettings): AdmissionPriority {
    return e.req.ownerAskedFirst ? priorityOf({ ...e.req, ownerAskedFirst: false }, s) : e.priority
  }

  /** Ms until the pace allows one more start of `priority` (0 = now). */
  private paceWait(priority: AdmissionPriority, s: AdmissionSettings, now: number): number {
    if (priority === "owner") return 0
    const last = this.starts[this.starts.length - 1]
    let wait = last !== undefined ? Math.max(0, last + s.minStartGapSeconds * 1000 - now) : 0
    if (now - this.bootAt < s.boot.windowSeconds * 1000 && s.boot.startsPerInterval > 0) {
      const span = s.boot.intervalSeconds * 1000
      const recent = this.starts.filter((t) => t > now - span)
      if (recent.length >= s.boot.startsPerInterval) wait = Math.max(wait, recent[0] + span - now)
    }
    return wait
  }

  /** Runs that take a session seat: heavy work (#3026) does not, nor does
   *  a run that starts no local process. */
  private sessionCount(): number {
    let n = 0
    for (const r of this.running.values()) if (!r.reserve && !r.ungated) n++
    return n
  }

  private classCount(cls: string): number {
    let n = 0
    for (const r of this.running.values()) if (r.cls === cls) n++
    return n
  }

  /** Starts every waiting run that may start now, in queue order. */
  async pump(): Promise<void> {
    if (this.pumping) { this.again = true; return }
    this.pumping = true
    try {
      do {
        this.again = false
        if (!this.waiting.length || this.closed) break
        // Before the reading, so a failing or slow one holds no deadline
        // and no run the machine does not hold.
        const s = this.settings()
        this.sweep(s)
        if (!this.waiting.some((e) => this.gated(e, s))) continue
        let sample: ResourceSample
        try { sample = await this.sampler.read(this.now()) } catch { break }
        if (this.closed) break
        this.pass(this.settings(), sample)
      } while (this.again)
      // Drop pace entries nothing reads any more.
      const keep = Math.max(60_000, this.settings().boot.intervalSeconds * 1000)
      const cut = this.now() - keep
      while (this.starts.length > 1 && this.starts[0] < cut) this.starts.shift()
    } finally {
      this.pumping = false
    }
    this.arm()
  }

  private pass(s: AdmissionSettings, sample: ResourceSample): void {
    const now = this.now()
    const cap = effectiveMaxSessions(s, sample.memTotalMB)
    const raw = gateReasons(sample, s)
    const reasons = this.gateMemory.apply(raw, sample)
    if (reasons.join() !== this.lastReasons.join()) {
      this.log(reasons.length ? `[admission] gate closed: ${reasons.join("; ")}` : `[admission] gate open`)
      this.lastReasons = reasons
    }
    // What an earlier held run holds back the runs behind it with, so order
    // is kept: "all" (pace, memory, disk under the floor), or "soft" when
    // only reasons a critical run is not held by held it: swap, load
    // (#1807), disk above LIVE_MIN_DISK_FREE_MB (#3009).
    let holdAll = "none" as "none" | "soft" | "all"
    // The holds that made it "all": a run that reports one of them (an
    // incident owner's wake) is not held behind it (#3177).
    const hardHolds: string[] = []
    let heldByResources = false
    const hold = this.holding(now) ? this.hold : null
    for (const e of this.ordered()) {
      if (!this.waiting.includes(e) || !this.gated(e, s) || this.settled(e, now)) continue
      const waitedMs = now - e.enqueuedAt
      const waits = e.waits.map((w) => w.text)
      // Start hold (#2360, #2436): the run stays in the queue with its node
      // clock stopped; if the switch comes first it is replayed or parked.
      if (hold && heldByStartHold(e)) {
        e.heldBy.add("hold")
        e.blockedBy = [`start hold: ${hold.by}`, ...waits]
        this.noticeLongWait(e, waitedMs)
        this.tellHeld(e, waitedMs)
        continue
      }
      // Only time the node held it counts here: waiting for its own busy
      // agent ends at its dropAt (settled).
      if (s.maxWaitMinutes > 0 && e.nodeHeldSince !== null && now - e.nodeHeldSince >= s.maxWaitMinutes * 60_000) {
        this.logLeft(e, "dropped", `held by the node for ${Math.round((now - e.nodeHeldSince) / 60_000)}m, ${e.blockedBy.join("; ") || "no room"}`)
        this.refuse(e, "timeout")
        continue
      }
      // Held only by its own limits (class, agent): the runs behind it move on.
      const own: string[] = []
      const clsCap = e.cls ? s.classes[e.cls]?.max : undefined
      if (clsCap !== undefined && this.classCount(e.cls!) >= clsCap) own.push(`class ${e.cls}: ${this.classCount(e.cls!)}/${clsCap} running`)
      own.push(...waits)
      // Held by the node. Resources and pace hold the runs behind it too,
      // so order is kept; the session cap does not, since a run behind it
      // with more headroom (owner, delegated helper) may still fit.
      const node: string[] = []
      const gate = this.gatePriority(e, s)
      const skipsSoft = skipsSoftHolds(gate)
      const reports = e.req.reports
      const behindHard = holdAll === "all" && (!reports?.length || hardHolds.some((h) => holdsPriority(h, gate, sample) && !reportsThrough(h, reports, sample)))
      if (!e.req.live && (behindHard || (holdAll === "soft" && !skipsSoft))) node.push("behind earlier work")
      const extra = gate === "owner" ? s.ownerExtraSessions : 0
      const sessionCap = cap + Math.max(extra, e.delegated ? s.delegationHeadroom : 0)
      const sessions = this.sessionCount()
      if (!e.req.live && !e.reserve && sessions >= sessionCap) node.push(`session cap: ${sessions}/${sessionCap} running`)
      const holds: string[] = []
      const mine = e.req.live ? liveHolds(reasons, sample) : reasons.filter((r) => holdsPriority(r, gate, sample) && !reportsThrough(r, reports, sample))
      // Heavy work never starts past the gate when idle: it must fit.
      const idlePass = s.allowOneWhenIdle && sessions === 0 && !e.reserve
      if (mine.length && !idlePass) {
        holds.push(...(e.req.live || gate === "critical" ? mine.map(atDiskFloor) : mine))
        if (!own.length) heldByResources = true
      }
      if (e.reserve) holds.push(...roomReasons(sample, limitsFor(s, sample), reservedOf(this.running.values()), e.reserve))
      // Gate reasons this run went past, for the start line.
      const passed = mine.length === reasons.length || idlePass
        ? [] : reasons.filter((r) => !mine.includes(r))
      const pace = e.req.live || e.reserve ? 0 : this.paceWait(gate, s, now)
      if (pace > 0) holds.push(`start pace: next start in ${Math.ceil(pace / 1000)}s`)
      node.push(...holds)

      if (s.mode === "observe") {
        // Observe never holds for the node; a busy agent or home still
        // waits, since two runs on one slot would be a real double start.
        if (node.some((n) => n !== "behind earlier work")) this.log(`[admission] observe: would hold ${e.agentId} (${e.priority}) — ${node.join("; ")}`)
        if (waits.length) { e.blockedBy = own; continue }
        this.admitEntry(e, waitedMs)
        continue
      }
      if (own.length || node.length) {
        e.blockedBy = [...node, ...own]
        if (node.length) e.heldBy.add("node")
        if (own.length > waits.length) e.heldBy.add("class")
        // While another run holds what it needs it would not start on an
        // empty machine either: that time is not the node's, and it holds
        // no place in front of the runs behind it.
        if (node.length && !waits.length) e.nodeHeldSince ??= now
        else e.nodeHeldSince = null
        // Held heavy work does not hold the runs behind it (#3026).
        if (holds.length && !e.reserve && !waits.length) {
          const soft = holds.every((h) => !holdsPriority(h, "critical", sample))
          holdAll = soft && holdAll !== "all" ? "soft" : "all"
          if (!soft) hardHolds.push(...holds.filter((h) => holdsPriority(h, "critical", sample)))
        }
        this.noticeLongWait(e, waitedMs)
        this.tellHeld(e, waitedMs)
        continue
      }
      this.admitEntry(e, waitedMs, passed)
    }
    // Raw reasons: while the gate only waits for calm readings, memory is
    // already back, so no session is closed for it (#3846).
    this.closeIdleRound(s, heldByResources ? raw : [], now)
  }

  /** Tells the caller once that its run has waited long (longWait). The
   *  mark is set before the call, so a throwing caller is not called again. */
  private noticeLongWait(e: Entry, waitedMs: number): void {
    const lw = e.req.longWait
    if (!lw || e.noticed || lw.afterMs <= 0 || waitedMs < lw.afterMs) return
    e.noticed = true
    const order = this.ordered()
    try {
      lw.notify({ waitedMs, blockedBy: [...e.blockedBy], position: order.indexOf(e) + 1, of: order.length })
    } catch (err) {
      this.log(`[admission] ${e.agentId} long-wait notice failed: ${(err as Error)?.message ?? err}`)
    }
  }

  private tellHeld(e: Entry, waitedMs: number): void {
    if (!e.req.onHeld) return
    const order = this.ordered()
    try {
      e.req.onHeld({ waitedMs, blockedBy: [...e.blockedBy], position: order.indexOf(e) + 1, of: order.length })
    } catch (err) {
      this.log(`[admission] ${e.agentId} held notice failed: ${(err as Error)?.message ?? err}`)
    }
  }

  /** One round of closing idle sessions, when memory or swap holds a run. */
  private closeIdleRound(s: AdmissionSettings, reasons: string[], now: number): void {
    const memory = reasons.filter((r) => r.startsWith("memory:") || r.startsWith("swap:"))
    if (!memory.length) { this.saidNothingToClose = false; return }
    const c = s.closeIdle
    if (!s.enabled || !c.enabled) return
    if (this.lastCloseRoundAt !== null && now - this.lastCloseRoundAt < c.settleSeconds * 1000) return
    // A chat with a run waiting or going needs its process: closing it
    // would only make that run start another.
    const needed = new Set([...this.waiting, ...this.running.values()].map((e) => processKeyToString({ agentId: e.agentId, channel: e.channel, chatId: e.chatId ?? "" })))
    const observe = s.mode === "observe"
    const keys = this.closeIdle({
      max: c.maxPerRound,
      minQuietMs: c.minQuietSeconds * 1000,
      reason: `gate shut (${memory.join("; ")})`,
      skip: (key) => needed.has(processKeyToString(key)),
      dryRun: observe,
    })
    if (!keys.length) {
      if (!this.saidNothingToClose) this.log(`[admission] gate shut (${memory.join("; ")}): no idle session to close`)
      this.saidNothingToClose = true
      return
    }
    this.saidNothingToClose = false
    this.lastCloseRoundAt = now
    if (observe) this.log(`[admission] observe: would close ${keys.length} idle session(s) — ${keys.map(processKeyToString).join(", ")}`)
    else this.log(`[admission] gate shut (${memory.join("; ")}): closed ${keys.length} idle session(s), ${this.waiting.length} waiting`)
  }

  /** Takes what the run claims, in order (#3288), and returns the undos. On
   *  a throw, undoes the claims already taken and returns why. Nothing here
   *  awaits, so no other run can look in between. */
  private claim(req: AdmissionRequest, agentId: string): { undos: Array<() => void> } | { taken: WaitReason } | { failed: string } {
    const steps: AdmissionClaim[] = [
      ...(req.onStart ? [{ kind: "start", claim: () => { req.onStart!(); return () => {} } }] : []),
      ...(req.claims ?? []),
    ]
    const undos: Array<() => void> = []
    for (const c of steps) {
      try {
        undos.push(c.claim())
      } catch (err) {
        this.undo(undos, agentId)
        if (err instanceof ClaimTaken) return { taken: err.wait }
        const why = `${c.kind} claim: ${(err as Error)?.message ?? err}`
        this.log(`[admission] start of ${agentId} failed at ${why}`)
        return { failed: why }
      }
    }
    return { undos }
  }

  private admitEntry(e: Entry, waitedMs: number, passed: string[] = []): void {
    // Same step as the check: the agent's slot is taken before anything
    // else can look at it. A claim that throws stops the start (#3288):
    // a run with half its claims would leak a slot or a home.
    const got = this.claim(e.req, e.agentId)
    if ("taken" in got) {
      e.waits = [got.taken]
      e.heldBy.add(got.taken.kind)
      e.blockedBy = [got.taken.text]
      e.nodeHeldSince = null
      return
    }
    this.drop(e)
    if ("failed" in got) {
      e.resolve({ ok: false, reason: "start-failed", waitedMs, blockedBy: [got.failed] })
      return
    }
    const ticket = this.start(e, waitedMs, got.undos)
    // A run that went straight through changed no state: it says something
    // only when it went past the gate.
    const past = passed.length ? `started ${e.agentId} (${e.priority}) past the gate (${passed.join("; ")})` : ""
    if (e.heldBy.size || waitedMs >= 1000) this.logLeft(e, "started", past)
    else if (past) this.log(`[admission] ${past}`)
    e.resolve({ ok: true, ticket })
  }

  /** Re-checks while work waits: resources change without any release. */
  private arm(): void {
    if (this.timer) { clearTimeout(this.timer); this.timer = null }
    if (!this.waiting.length || this.closed) return
    const s = this.settings()
    const now = this.now()
    let ms = Math.max(1, s.sampleSeconds) * 1000
    for (const e of this.waiting) {
      const pace = this.paceWait(this.gatePriority(e, s), s, now)
      if (pace > 0) ms = Math.min(ms, pace + 50)
      // Wake at the deadline of a run another run holds.
      const dropAt = e.req.dropAt
      if (dropAt != null && e.waits.some((w) => !w.goesAhead)) ms = Math.min(ms, Math.max(0, dropAt - now) + 50)
    }
    // Wake at the start hold's deadline, so held runs start when it ends.
    if (this.hold && this.hold.until > now) ms = Math.min(ms, this.hold.until - now + 50)
    this.timer = setTimeout(() => { this.timer = null; void this.pump() }, ms)
    this.timer.unref?.()
  }

  /** An entry's facts as read now; a failing read only loses them. */
  private factsOf(e: { id: string; facts?: () => RunFacts }, drop: Partial<RunFacts> = {}): RunFacts {
    try {
      const all = { ...e.facts?.(), ...drop }
      return Object.fromEntries(Object.entries(all).filter(([, v]) => v !== undefined))
    } catch (err) {
      this.log(`[admission] ${e.id}: could not read what it is: ${err instanceof Error ? err.message : String(err)}`)
      return {}
    }
  }

  /** When each waiting run may start, from how long past runs took. */
  private estimates(ordered: Entry[], now: number): Map<string, number> {
    for (const agentId of new Set(ordered.map((e) => e.agentId))) void this.times.want(agentId)
    const running = [...this.running.values()].filter((x) => !x.reserve)
      .map((x) => ({ agentId: x.agentId, channel: x.channel, chatId: x.chatId, runId: this.factsOf(x).runId, runClass: x.runClass, startedAt: x.startedAt }))
    return estimateStarts(ordered, running, this.times, now)
  }

  /** The runs that wait before they get in line, after the ones in it. */
  private pendingRows(from: number, now: number): AdmissionSnapshot["waiting"] {
    const s = this.settings()
    return [...this.pending].map(([id, p], i) => {
      const wait = p.wait()
      return {
        position: from + i + 1, id, agentId: p.agentId, channel: p.channel, chatId: p.chatId ?? null,
        priority: priorityOf(p, s), class: null, label: (p.label || "").replace(/\s+/g, " ").slice(0, 80),
        ...this.factsOf({ id, facts: p.facts }, { runId: undefined, step: undefined }),
        queuedAt: new Date(p.since).toISOString(), waitingSeconds: Math.round((now - p.since) / 1000),
        blockedBy: [wait.text], waits: [wait],
        dropAt: p.dropAt != null ? new Date(p.dropAt).toISOString() : null, estimate: null,
        ...(p.runClass ? { runClass: p.runClass } : {}),
      }
    })
  }

  /** What GET /api/queue and `agentx queue` show. `agentIds`: agents to give
   *  a status line even when they have no run here. `messages`: chat messages
   *  held behind a running turn. */
  snapshot(also: { agentIds?: readonly string[]; messages?: readonly HeldMessages[] } = {}): AdmissionSnapshot {
    const s = this.settings()
    const now = this.now()
    const r = this.sampler.latest()
    const cap = r ? effectiveMaxSessions(s, r.memTotalMB) : s.maxSessions || null
    const ordered = this.ordered()
    const starts = this.estimates(ordered, now)
    const inLine: AdmissionSnapshot["waiting"] = ordered.map((e, i) => ({
      position: i + 1, id: e.id, agentId: e.agentId, channel: e.channel, chatId: e.chatId ?? null,
      priority: e.priority, class: e.cls, label: e.label,
      // A waiting run has not started, so it has no run or step yet.
      ...this.factsOf(e, { runId: undefined, step: undefined }),
      queuedAt: new Date(e.enqueuedAt).toISOString(),
      waitingSeconds: Math.round((now - e.enqueuedAt) / 1000), blockedBy: e.blockedBy,
      ...(e.nodeHeldSince !== null ? { heldSeconds: Math.round((now - e.nodeHeldSince) / 1000) } : {}),
      waits: e.waits, dropAt: e.req.dropAt != null ? new Date(e.req.dropAt).toISOString() : null,
      estimate: starts.has(e.id) ? new Date(starts.get(e.id)!).toISOString() : null,
      ...(e.runClass ? { runClass: e.runClass } : {}),
      ...(e.reserve ? { reserve: e.reserve } : {}),
    }))
    const waiting = [...inLine, ...this.pendingRows(inLine.length, now)]
    const messages = (also.messages ?? []).map((m) => ({
      agentId: m.agentId, channel: m.channel, chatId: m.chatId, pending: m.pending,
      queuedAt: new Date(m.since).toISOString(), waitingSeconds: Math.max(0, Math.round((now - m.since) / 1000)),
      blockedBy: ["the turn running in this chat"], dropAt: null,
    }))
    const classes: AdmissionSnapshot["caps"]["classes"] = {}
    for (const [name, c] of Object.entries(s.classes)) classes[name] = { max: c.max, running: this.classCount(name) }
    const warmUntil = this.bootAt + s.boot.windowSeconds * 1000
    // Plus the holds the gate keeps past one reading (swap not yet calm, disk falling).
    const raw = r ? gateReasons(r, s) : []
    const reasons = r ? [...raw, ...this.lastReasons.filter((x) => !raw.some((y) => y.startsWith(x.slice(0, 5))))] : []
    return {
      enabled: s.enabled,
      mode: s.mode,
      checkedAt: r ? new Date(r.at).toISOString() : null,
      resources: r,
      limits: r ? limitsFor(s, r) : null,
      gate: { open: reasons.length === 0, reasons },
      caps: { maxSessions: cap, ownerExtraSessions: s.ownerExtraSessions, delegationHeadroom: s.delegationHeadroom, classes },
      warmUp: { active: now < warmUntil, until: new Date(warmUntil).toISOString(), startsPerInterval: s.boot.startsPerInterval, intervalSeconds: s.boot.intervalSeconds },
      running: [...this.running.values()].filter((x) => !x.ungated).map((x) => ({
        id: x.id, agentId: x.agentId, channel: x.channel, chatId: x.chatId ?? null, priority: x.priority, class: x.cls,
        label: x.label, ...this.factsOf(x),
        startedAt: new Date(x.startedAt).toISOString(), waitedSeconds: Math.round(x.waitedMs / 1000),
        ...(x.reserve ? { reserve: x.reserve } : {}),
      })),
      reserved: reservedOf(this.running.values()),
      waiting,
      messages,
      agents: agentStatuses(also.agentIds ?? [], [...this.running.values()], waiting, messages),
      next: inLine[0] ?? null,
      hold: this.startHold,
    }
  }

  /** True while the node gate holds, by a fresh enough reading (#3846). */
  async gateClosed(): Promise<boolean> {
    const r = await this.sampler.read(this.now())
    return this.gateMemory.apply(gateReasons(r, this.settings()), r).length > 0
  }

  /** Reads resources now (the snapshot shows the last reading). */
  async refresh(): Promise<void> {
    await this.sampler.read(this.now())
  }
}

export interface AdmissionSnapshot {
  enabled: boolean
  mode: AdmissionSettings["mode"]
  /** When the resources shown were read. */
  checkedAt: string | null
  resources: ResourceSample | null
  limits: ResourceLimits | null
  gate: { open: boolean; reasons: string[] }
  caps: { maxSessions: number | null; ownerExtraSessions: number; delegationHeadroom: number; classes: Record<string, { max: number; running: number }> }
  warmUp: { active: boolean; until: string; startsPerInterval: number; intervalSeconds: number }
  running: Array<{ id: string; agentId: string; channel: string; chatId: string | null; priority: AdmissionPriority; class: string | null; label: string; startedAt: string; waitedSeconds: number; reserve?: HeavyReserve } & RunFacts>
  waiting: Array<{ position: number; id: string; agentId: string; channel: string; chatId: string | null; priority: AdmissionPriority; class: string | null; label: string; queuedAt: string; waitingSeconds: number; blockedBy: string[]; /** How long the machine itself has held it. */ heldSeconds?: number; /** What other runs hold that it needs (#3288). */ waits?: WaitReason[]; /** When it gives up while a wait holds it. */ dropAt?: string | null; /** About when it starts, a guess; null when there is too little to go by. */ estimate?: string | null; runClass?: RunPriority; reserve?: HeavyReserve } & RunFacts>
  /** Chat messages held behind the turn running in their chat (#3288). */
  messages?: Array<{ agentId: string; channel: string; chatId: string; pending: number; queuedAt: string; waitingSeconds: number; blockedBy: string[]; dropAt: null }>
  /** One status line per agent (#3288). */
  agents?: AgentStatus[]
  /** Room booked by heavy work running now (#3026). */
  reserved?: Reserved
  next: AdmissionSnapshot["waiting"][number] | null
  /** New starts held for a daemon upgrade (#2360); null when not. */
  hold?: StartHold | null
}
