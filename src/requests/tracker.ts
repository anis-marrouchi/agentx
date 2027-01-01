import type { RootInitiator } from "@/a2a/initiator"
import { workHint } from "./work-hint.js"
import type { DriftSettings } from "./drift/check"
import type { AgentXEvents } from "@/events/bus"
import type { PlanSettings } from "./plans"
import type { CheckerSettings } from "./checkers"
import type { CatchSettings, PromiseCatcher } from "./catch"
import type { ResendSettings } from "./resend"
import type { FlowSettings } from "./flow"
import { openPromise, promiseSettingsOf, waitOnLoop, type PromiseSettings } from "./promise"
import type { OwnerCheckSettings } from "./owner-check"
import type { CloseProofSettings } from "./close-proof"
import type { ProofCheckSettings } from "./proof-check"
import type { JobWakeSettings } from "@/jobs/wake"
import { queueOwnerSubjectSignal } from "@/improve/bayan"
import { firstLink, HANDOFF_REASON, OPEN_STATES, OWED_TO_OWNER, OWNER_BY, type OpenState, type RequestStore } from "./store"

// --- Follow a person's request from the turn that received it (#356) ---
//
// Fed by signals the daemon already has; no model call, no waiting:
//   - a turn from a person starts          → a candidate, linked to its run
//   - that turn ends cleanly, nothing left → the candidate is deleted
//   - the turn started a delegation        → open, in progress
//   - a linked run fails or times out      → needs attention
//   - a delegation fails, times out, is lost → needs attention
//   - a restart cut a linked run           → resumed: in progress;
//                                            not resumed: needs attention
//
// Every entry point swallows its own errors: following requests must never
// break the run it is following.

export interface RequestSettings {
  enabled: boolean
  /** Channels to capture on. Empty: every channel a person writes on. */
  channels: string[]
  /** Who counts as the owner on channels other people can reach, as
   *  "channel:id": the login on a forge, the sender id elsewhere. */
  from: string[]
  staleAfterHours: number
  retentionDays: number
  /** Tracked plans (#788). Unset: the defaults (DEFAULT_PLAN_SETTINGS). */
  plans?: PlanSettings
  /** The checkers that close loops on evidence (#1039). Unset: the
   *  defaults (DEFAULT_CHECKER_SETTINGS). */
  checkers?: CheckerSettings
  /** Headlines written for requests the agent did not describe (#1126).
   *  Unset: on, with the defaults. */
  headlines?: { enabled: boolean; provider?: string; model?: string; timeoutSeconds: number; jobsWithinHours?: number }
  /** A quiet request whose handed work all came back done is settled,
   *  not raised to the owner (#1138). Unset: on. */
  settleHandedBack?: boolean
  /** Due times from the queue (#1909); here only `fillMissing` is read:
   *  the check asks each open item with no due time for one. */
  dueTimes?: { fillMissing?: boolean }
  /** A request whose last reply asks the owner with tap answers is not
   *  settled: "warn" leaves it open and logs it. Unset: warn. */
  settleOwnerWait?: "off" | "warn"
  /** A request whose active plan step waits until a later time
   *  (retro:01M8FPNNPQ9M0QZ7FPCKZR5TVY, #2544): "warn" logs the wake and
   *  still wakes; "enforce" holds it and moves its due time to the wait.
   *  Unset: warn. */
  stepWaitHold?: "warn" | "enforce"
  /** An open request whose issue or merge request home is merged or
   *  closed as completed closes as done (#1522). Unset: on. */
  homeCloses?: boolean
  /** The owner writing again in a chat sends that agent's requests
   *  waiting on the owner there back to work (#1520). Unset: on. */
  releaseOnOwnerTurn?: boolean
  /** Status follows the work (#1138 step F). Unset: the defaults
   *  (DEFAULT_DRIFT_SETTINGS), which read no project. */
  statusDrift?: DriftSettings
  /** One Promise (#1138 D): facts on close, cards as owner promises.
   *  Unset: the defaults (DEFAULT_PROMISE_SETTINGS). */
  promises?: Partial<PromiseSettings>
  /** Catch "I'll do X" in an owner-facing reply as a promise (#1138 E).
   *  Unset: off. */
  catchPromises?: Partial<CatchSettings>
  /** A request stopped by a usage limit or a restart is sent back to its
   *  agent once, on its own (#1542). Unset: the defaults (DEFAULT_RESEND). */
  autoResend?: ResendSettings
  /** The daily flow rate (#1542): whose day it counts by. Unset: the
   *  defaults (DEFAULT_FLOW). */
  flow?: FlowSettings
  /** The owner-words check (owner-check.ts). Unset: off. */
  ownerCheck?: Partial<OwnerCheckSettings>
  /** Proof per deliverable before a close by check (close-proof.ts,
   *  #692). Unset: off. */
  closeProof?: Partial<CloseProofSettings>
  /** Proof links opened on a close (proof-check.ts, #2122). Unset: off. */
  proofCheck?: Partial<ProofCheckSettings>
  /** The job ledger (#1861): a job for every run that is not the owner's
   *  turn. Unset: on. */
  jobs?: { enabled?: boolean; wake?: JobWakeSettings }
}

/** The chat of a card's promise when no turn names one: the card itself. */
export const CARD_CHANNEL = "approvals"

/** Channel of the turn that hands a request back to its agent. */
export const PICKUP_CHANNEL = "requests"

/** Marks the context of the pick-up turn the daemon starts. A symbol key
 *  cannot arrive in a JSON body, so a caller of /task cannot set it. */
const PICKUP_MARK = Symbol("requests.pickup")

/** The context of the turn that hands request `requestId` back. */
export function pickupContext(requestId: string): { channel: string; chatId: string; sender: string } {
  return Object.assign({ channel: PICKUP_CHANNEL, chatId: requestId, sender: "operator" }, { [PICKUP_MARK]: true })
}

/** Did the daemon itself start this turn as a pick-up? */
export function isPickup(ctx: object | undefined | null): boolean {
  return !!ctx && (ctx as Record<symbol, unknown>)[PICKUP_MARK] === true
}

/** This node's own surfaces: only its operator can reach them. */
export const OPERATOR_CHANNELS: ReadonlySet<string> = new Set(["voice", "app", "dashboard", "webrtc"])

/** Senders the daemon itself uses on those surfaces. Their turns are not
 *  something the owner asked for (a camera frame, say). */
const DAEMON_SENDERS: ReadonlySet<string> = new Set(["camera"])

const base = (channel: string) => channel.toLowerCase().split("@")[0]

/** Channels whose sender `id` is the thread, not the person. */
const FORGES: ReadonlySet<string> = new Set(["github", "gitlab"])

/** One comparable form. WhatsApp numbers compare on digits, so
 *  "+216 20 123 456" and "21620123456@s.whatsapp.net" are the same. */
const comparable = (ch: string, v: string) =>
  ch === "whatsapp" ? v.replace(/@.*$/, "").replace(/\D/g, "") : v.trim().toLowerCase().replace(/^@/, "")

/** Does a turn on this channel from this sender count as the owner's? */
export function isOwnerTurn(
  settings: Pick<RequestSettings, "channels" | "from">,
  channel: string,
  sender: { name?: string; id?: string; username?: string } | undefined,
  /** The daemon marked the turn as the owner's (requests/operator). A
   *  caller of /task can name any channel, so the name alone is not
   *  enough on this node's own surfaces (#393). */
  operator = false,
): boolean {
  const ch = base(channel)
  if (settings.channels.length && !settings.channels.map(base).includes(ch)) return false
  if (OPERATOR_CHANNELS.has(ch)) return operator && !DAEMON_SENDERS.has((sender?.name ?? "").toLowerCase())
  // Display names are not matched: anyone can pick one. Entries are
  // "channel:id": an id means nothing outside its own channel. One field
  // names the person: the login on a forge, the sender id elsewhere. A
  // username is never matched beside an id: it is the person's to choose,
  // so it could be set to someone else's id.
  const raw = FORGES.has(ch) ? sender?.username : sender?.id
  const who = raw ? comparable(ch, raw) : ""
  if (!who) return false
  return settings.from.some((entry) => {
    const e = entry.trim().toLowerCase()
    const i = e.indexOf(":")
    return i > 0 && e.slice(0, i) === ch && comparable(ch, e.slice(i + 1)) === who
  })
}

/** The sender fields of a task context, for the task:started event. */
export function senderOf(ctx: Record<string, unknown> | undefined | null): { name?: string; id?: string; username?: string } | undefined {
  if (!ctx) return undefined
  const pick = (v: unknown) => (typeof v === "string" && v ? v.slice(0, 120) : undefined)
  const sender = { name: pick(ctx.sender), id: pick(ctx.senderId), username: pick(ctx.senderUsername) }
  return sender.name || sender.id || sender.username ? sender : undefined
}

/** "timed out" for a timeout, "failed" otherwise. */
function failureWord(error: string): string {
  return /\btimed? ?out\b|timeout/i.test(error) ? "timed out" : "failed"
}

const clip = (s: string, n = 200) => {
  const flat = s.replace(/\s+/g, " ").trim()
  return flat.length > n ? `${flat.slice(0, n - 1)}…` : flat
}

const chatKey = (agentId: string, channel: string, chatId: string) => `${agentId}\u0000${channel}\u0000${chatId}`

export interface DelegationSignal {
  id: string
  caller: string
  callee: string
  peer?: string
  origin: { channel: string; chatId: string }
}

export class RequestTracker {
  constructor(
    private store: RequestStore,
    private settings: () => RequestSettings,
    private log: (msg: string) => void,
    private now: () => number = Date.now,
  ) {}

  /** Requests whose turn is running now, by agent and chat. A delegation
   *  is linked through this: it can only start from a running turn. */
  private live = new Map<string, { requestId: string; runId: string }>()

  /** Who started the chain of each running turn (#3341), recorded or not:
   *  what the turn opens keeps it. */
  private origins = new Map<string, { runId: string; origin: RootInitiator }>()

  /** Reads an owner-facing turn's reply for a promise (#1138 E). Unset:
   *  turns end as before. */
  private catcher: PromiseCatcher | null = null

  setCatcher(c: PromiseCatcher | null): void {
    this.catcher = c
  }

  private guard(what: string, fn: () => void): void {
    try { fn() } catch (e: any) { this.log(`[requests] ${what} failed: ${e?.message ?? e}`) }
  }

  /** A turn from a person listed in `people` with the owner role (#384),
   *  on a channel other people can reach. `from` keeps working beside it. */
  private isListedOwner(p: AgentXEvents["task:started"]): boolean {
    const ch = base(p.channel)
    const channels = this.settings().channels
    if (channels.length && !channels.map(base).includes(ch)) return false
    return p.person?.role === "owner" && !OPERATOR_CHANNELS.has(ch)
  }

  /** A recorded request's `owedTo` names the owner (#2079 review B1): "owner"
   *  itself, a sender the `from` setting names on that channel, or anyone on
   *  this node's own surfaces, where only the owner's turns are recorded.
   *  People with the owner role are checked by the caller. */
  isOwnerSender(channel: string, who: string): boolean {
    if (who === OWED_TO_OWNER) return true
    if (OPERATOR_CHANNELS.has(base(channel))) return true
    return isOwnerTurn({ channels: [], from: this.settings().from }, channel, { id: who, username: who })
  }

  /** The request of the turn this agent is running in this chat, if any. */
  liveRequestId(agentId: string, channel: string, chatId: string): string | null {
    return this.live.get(chatKey(agentId, channel, chatId))?.requestId ?? null
  }

  /** Who started the chain of the turn this agent is running in this chat. */
  liveOrigin(agentId: string, channel: string, chatId: string): RootInitiator | null {
    return this.origins.get(chatKey(agentId, channel, chatId))?.origin ?? null
  }

  taskStarted(p: AgentXEvents["task:started"]): void {
    if (!p.taskId) return
    if (p.origin) this.origins.set(chatKey(p.agentId, p.channel, p.chatId), { runId: p.taskId, origin: p.origin })
    this.guard("capture", () => {
      if (!this.settings().enabled) return
      const now = this.now()
      // A run that continues one a restart cut off belongs to its request.
      const earlier = p.resumedFrom ? this.store.byLink("run", p.resumedFrom) : null
      const key = chatKey(p.agentId, p.channel, p.chatId)
      if (earlier) {
        this.store.link(earlier.id, "run", p.taskId!, now)
        // A candidate stays one: if the resumed turn just answers and
        // ends, nothing is left to follow.
        if (earlier.state === "candidate") this.store.touch(earlier.id, now)
        else this.store.progress(earlier.id, now)
        this.live.set(key, { requestId: earlier.id, runId: p.taskId! })
        return
      }
      // The turn the daemon starts when the owner says "pick it up again".
      // Only the daemon's own: any caller of /task can name the channel.
      const pickup = p.pickup && p.channel === PICKUP_CHANNEL ? this.store.get(p.chatId) : null
      if (pickup && pickup.agentId === p.agentId) {
        this.store.link(pickup.id, "run", p.taskId!, now)
        this.store.touch(pickup.id, now)
        // Live like any other turn of the request: what it hands on or asks is linked.
        this.live.set(key, { requestId: pickup.id, runId: p.taskId! })
        return
      }
      // A plan step handed to another agent: its cost counts toward the
      // request's goal, but its end does not move the request (the plan
      // sweep follows the step).
      if (pickup) {
        this.store.link(pickup.id, "step_run", p.taskId!, now)
        return
      }
      if (!p.humanRoot || !(isOwnerTurn(this.settings(), p.channel, p.sender, p.operator === true) || this.isListedOwner(p))) return
      // The owner writing again answers a question caught in the last reply.
      const waitingQuestions = this.catcher?.ownerTurnStarted(p.agentId, p.channel, p.chatId, p.taskId!) ?? 0
      // "What is this about?" after the agent's reply (#1998): checked on a
      // later tick, never in this turn's way.
      queueOwnerSubjectSignal({
        taskId: p.taskId!, agentId: p.agentId, channel: p.channel, chatId: p.chatId,
        text: p.requestText ?? p.fullMessage ?? p.messagePreview, startedAt: now, waitingQuestions,
      })
      // So does a wait the agent set itself, with no caught question (#1520).
      if (this.settings().releaseOnOwnerTurn !== false) {
        for (const id of this.store.releaseOwnerWaits(p.agentId, p.channel, p.chatId, now)) {
          this.log(`[requests] ${id} back to work: the owner wrote again in the chat`)
        }
      }
      this.live.set(key, { requestId: `req-${p.taskId}`, runId: p.taskId! })
      this.store.addCandidate({
        id: `req-${p.taskId}`, runId: p.taskId!, channel: p.channel, chatId: p.chatId,
        sender: p.sender?.name ?? p.sender?.username ?? p.sender?.id ?? null,
        person: p.person?.id ?? null,
        agentId: p.agentId, text: p.requestText ?? p.fullMessage ?? p.messagePreview, now, origin: p.origin,
      })
    })
  }

  taskCompleted(p: AgentXEvents["task:completed"]): void {
    if (!p.taskId) return
    this.guard("run end", () => {
      const key = chatKey(p.agentId, p.channel, p.chatId)
      if (this.origins.get(key)?.runId === p.taskId) this.origins.delete(key)
      if (this.live.get(key)?.runId === p.taskId) this.live.delete(key)
      const req = this.store.byLink("run", p.taskId!)
      if (!req) return
      const now = this.now()
      // Cut by a shutdown: the next boot decides (resumeOutcome).
      if (p.interrupted) return
      // Stopped on purpose (cancel, or a stop signal, #857) is not a failure.
      if (p.error && p.errorKind !== "cancelled" && !p.stopped && p.errorKind !== "stopped") {
        const word = failureWord(p.error)
        if (this.store.needsAttention(req.id, `${p.agentId} ${word}: ${clip(p.error)}`, now)) {
          this.log(`[requests] ${req.id} needs attention: run ${p.taskId} ${word}`)
        }
        return
      }
      if (req.state !== "candidate") this.store.touch(req.id, now)
      // The reply may promise more, or ask the owner (#1138 E): the catcher
      // decides what becomes of a candidate once its one call is back.
      const caught = this.catcher?.turnEnded({ request: req, runId: p.taskId!, reply: p.finalResponse })
      if (caught) {
        caught.settled.catch((e: any) => this.log(`[requests] ${req.id}: promise catch failed: ${e?.message ?? e}`))
        return
      }
      if (req.state === "candidate") this.store.discardCandidate(req.id)
    })
  }

  delegationStarted(d: DelegationSignal): void {
    this.guard("delegation start", () => {
      if (!this.settings().enabled) return
      const turn = this.live.get(chatKey(d.caller, d.origin.channel, d.origin.chatId))
      if (!turn) return
      const now = this.now()
      // Who it went to: a later hand-off to the same agent is its retry (#1522).
      this.store.link(turn.requestId, "delegation", d.id, now, d.peer ? `${d.callee}@${d.peer}` : d.callee)
      this.store.progress(turn.requestId, now, "waiting_other")
    })
  }

  delegationDone(d: DelegationSignal, status: "done" | "waiting" | "error" | "timeout" | "lost", text: string, dueAt?: number): void {
    this.guard("delegation end", () => {
      const req = this.store.byLink("delegation", d.id)
      if (!req) return
      const now = this.now()
      const who = d.peer ? `${d.callee} on ${d.peer}` : d.callee
      // Kept on the link: the requests check settles a request once all
      // its handed work came back done and nobody closed it (#1138).
      this.store.endLink("delegation", d.id, status, status === "done" ? firstLink(text) : null, now, status === "done" ? text : null)
      if (status === "done") {
        // The answer is back with the asking agent. Still open: the agent
        // closes it, or the requests check settles it once it goes quiet.
        this.store.progress(req.id, now)
        return
      }
      if (status === "waiting") {
        // The callee's run ended to wait for something (#1100): the work
        // still waits on it, due when the callee said the wait ends.
        waitOnLoop(this.store, req.id, { dueAt, dueBy: d.callee, wake: promiseSettingsOf(this.settings()).acceptWake }, now)
        return
      }
      const what = { error: "failed", timeout: "did not answer in time", lost: "was lost in a restart" }[status]
      if (this.store.needsAttention(req.id, `${HANDOFF_REASON}${who} ${what}: ${clip(text)}`, now)) {
        this.log(`[requests] ${req.id} needs attention: delegation ${d.id} ${status}`)
      }
    })
  }

  /** A restart stopped the turn passing the delegation's answer on, and
   *  its one re-run failed too (#846): the answer never reached the owner. */
  relayFailed(d: DelegationSignal, text: string, reason: string): void {
    this.guard("delegation relay", () => {
      const req = this.store.byLink("delegation", d.id)
      if (!req) return
      const who = d.peer ? `${d.callee} on ${d.peer}` : d.callee
      if (this.store.needsAttention(req.id, `The answer from ${who} was not passed on after a restart (${clip(reason)}). It said: ${clip(text)}`, this.now())) {
        this.log(`[requests] ${req.id} needs attention: delegation ${d.id} answer not relayed`)
      }
    })
  }

  /** The agent raised a decision card from the turn of a request: the
   *  request now waits on the owner, with the card's question. The card's
   *  own reminders (inbox, Mac card, check-ins, digest) do the reminding.
   *  `turn` is the running turn the call proved, never the chat the card
   *  names: anyone can write another agent's id and chat on a card.
   *  A card raised outside a request's turn is a promise owed by the owner
   *  (#1138 D), when `promises.cards` is on: it closes when the card is
   *  decided. */
  cardRaised(card: { id: string; raised_by: string; ask: string; title?: string }, turn: { channel: string; chatId: string } | null): void {
    this.guard("card", () => {
      if (!this.settings().enabled) return
      const requestId = turn ? this.live.get(chatKey(card.raised_by, turn.channel, turn.chatId))?.requestId : undefined
      const now = this.now()
      if (requestId) {
        this.store.link(requestId, "card", card.id, now)
        this.store.waitOnOwner(requestId, card.ask, now)
        return
      }
      if (!promiseSettingsOf(this.settings()).cards || this.store.byLink("card", card.id)) return
      // No due time: the card's own reminders and expiry do the chasing.
      openPromise(this.store, {
        agentId: card.raised_by, owedTo: card.raised_by, owedBy: OWED_TO_OWNER, text: card.ask,
        channel: turn?.channel ?? CARD_CHANNEL, chatId: turn?.chatId ?? card.id,
        link: { kind: "card", ref: card.id },
        origin: turn ? this.liveOrigin(card.raised_by, turn.channel, turn.chatId) : null,
        ...(card.title ? { headline: card.title.slice(0, 80) } : {}), now,
      })
    })
  }

  /** A linked card was answered or expired. An answer lets the work go
   *  on. An expiry means the answer never came (no card approves itself,
   *  #741): the request needs attention, whatever an earlier
   *  card's answer moved it to. It does not close. A card that is itself
   *  the owner's promise closes with it: done with the answer as its
   *  proof, or dropped on expiry (the card already applied its default). */
  cardResolved(card: { id: string; status: string; ask: string; if_silent?: string; outcome?: string; verdict?: string; choice?: string; decided_at?: string }): void {
    this.guard("card result", () => {
      const req = this.store.byLink("card", card.id)
      if (!req) return
      const now = this.now()
      // Kept so the owner's next message no longer waits on it (#1520).
      this.store.endLink("card", card.id, card.status, null, now)
      const applied = card.outcome ?? card.if_silent
      // "resolved": the agent closed it because the owner answered in chat.
      const answered = card.status === "decided" || card.status === "resolved"
      if (req.promise && req.owedBy === OWED_TO_OWNER) {
        if (!answered) {
          this.store.close(req.id, "dropped", `the card expired unanswered; "${applied}" was applied`, now, null, "card-expired")
          return
        }
        const said = card.status === "resolved" ? "answered in chat" : `${card.verdict ?? "decided"}${card.choice ? `: ${card.choice}` : ""}`
        const at = card.decided_at ? Date.parse(card.decided_at) : NaN
        const ranAt = Number.isFinite(at) ? Math.min(at, now) : now
        this.store.close(req.id, "done", `card ${card.id}: ${said}`, now, { kind: "output", value: said, ranAt }, OWNER_BY)
        return
      }
      if (answered) {
        if (req.state === "waiting_owner") this.store.progress(req.id, now)
      } else if (this.store.needsAttention(req.id, `Your answer did not come before the card expired (${clip(card.ask)}); "${applied}" was applied`, now)) {
        this.log(`[requests] ${req.id} needs attention: card ${card.id} expired unanswered`)
      }
    })
  }

  /** Added to the turn that brings a delegated answer back: the request
   *  stays on the owner's list until the agent closes it. */
  closingNote(delegationId: string): string | undefined {
    try {
      const req = this.store.byLink("delegation", delegationId)
      if (!req || !OPEN_STATES.includes(req.state as OpenState)) return undefined
      // The kind of work is needed on a done or accept until the request has one.
      const kind = workHint(req)
      return `This is part of the owner's open request ${req.id}. It stays on their list until it is closed. If it is finished now, close it with agentx_request: {action:"done", id:"${req.id}", evidence:"<link to the proof>"${kind}}. If you will not do it, use decline with the reason. If work goes on, give it a due time with {action:"accept", id:"${req.id}", due:"<when>"${kind}}: without one, it is closed as done once it goes quiet, with this answer's link as its proof.`
    } catch {
      return undefined
    }
  }

  /** What the boot-time resume step did with a run the restart cut off.
   *  "already-claimed" is left alone: the process that claimed it decides. */
  resumeOutcome(o: { taskId: string; decision: string; reason: string }): void {
    this.guard("restart", () => {
      const req = this.store.byLink("run", o.taskId)
      if (!req) return
      const now = this.now()
      if (o.decision === "resumed") {
        if (req.state === "candidate") this.store.touch(req.id, now)
        else this.store.progress(req.id, now)
      } else if (o.decision === "reported" || o.decision === "resume-failed" || o.decision === "skipped") {
        if (this.store.needsAttention(req.id, `Cut off by a restart and not picked up again (${clip(o.reason)})`, now)) {
          this.log(`[requests] ${req.id} needs attention: run ${o.taskId} cut off by a restart`)
        }
      }
    })
  }
}
