// --- An agent rings the owner (#321) ---
//
// An agent that needs the owner directly asks for a call. It rings on the
// desktop widget (AgentX Voice), which polls `ringing()`. Answering starts
// the widget's hands-free conversation with that agent, which opens with
// its reason. When the widget is not running, `notify` stands in. While
// the widget is busy (a turn, the microphone, another call) the call waits
// for it: its ring time does not run, and the owner gets a call-waiting
// notice (#408), again every calls.busy.retryMinutes. The caller is told
// the owner is busy, with whom, and until when its call waits (#969). It
// rings by itself once the widget is free, oldest first; the caller may
// withdraw it meanwhile (`cancel`).
//
// Checked before anything rings, in this order:
//   0. the caller is that agent: a turn of it is running now, named by its
//      task id or by its channel and chat (see CallerProof),
//   1. the owner allows this agent (calls.allow; empty allows nobody),
//   2. the agent has no other call in progress,
//   3. it is under calls.maxPerHour,
//   4. Focus: a non-urgent call does not ring. It becomes a missed call,
//      and its notice goes through notify, which holds it until Focus
//      ends. Urgent calls ring through, as `notify --urgent` does.
//   5. Quiet hours (#3256, calls.quietHours, default 23:00–07:00 the owner's time):
//      a call an agent places, call-backs too, waits until they end and
//      rings then. Urgent does not pass; only critical with a reason
//      does, logged. A call the owner places is not held.
//
// The phone rings too (#1605): a voice call an agent places goes to the
// phone as a call push (`ring` on the notice), with the widget or, with
// calls.phone.ring "away", only when the widget is not running. The phone
// app answers it through the same `answer`, so the first to pick up takes
// the call and the other stops ringing. A missed call is marked, so the
// phone can replace its ringing notification.
//
// Presence (#2854): before an agent's voice call rings on the desk, the
// daemon reads where the owner is. The Mac is "active", "idle" or "away"
// from the seconds since the last keyboard or mouse input (the orb sends
// them with its poll; else the daemon reads them itself on macOS) and the
// screen lock, with the thresholds in calls.presence. The phone is
// "reachable" when the phone app was used within calls.presence.phoneMinutes.
// Mac away and the phone reachable: the phone rings, even with
// calls.phone.ring "away". Mac away and the phone not reachable: the call
// holds, without ringing, until the owner is back at the Mac or opens the
// phone app, for calls.busy.maxWaitMinutes at most, then counts as missed.
//
// A camera ask (#325 phase 3, kind "camera") goes through the same checks
// and the same table. It never rings the widget: the notice goes to the
// phone through notify, and the phone app polls `asking()` to show a
// Show / Decline bar. Answering it is the owner tapping Show; the camera
// opens only then, and the share ends the ask (see camera-api.ts).

import { randomUUID } from "crypto"
import { focusLabel, type FocusState } from "@/notify/focus"
import { ownerFocus } from "@/situations/sources/owner-busy"
import { callEndedSignal } from "@/situations/sources/calls"
import { publishSignal } from "@/situations/sources/hub"
import type { CallsConfig } from "@/daemon/config"
import { quietText, quietUntil } from "./quiet-hours"
import type { RingState } from "@/channels/types"
import { LIVE, type Call, type CallbackRef, type CallKind, type CallStore, type CallUrgency, type RingOn, type Waiting } from "./store"

export const REASON_MAX = 200
/** The widget polls every 2 s; missing this long means it is not running. */
export const WIDGET_FRESH_MS = 10_000
/** An answered call older than this holds nothing: one never marked ended
 *  must not hold the owner's notices forever. */
export const CALL_HOLD_MAX_MS = 2 * 3_600_000
export const LATER_DEFAULT_MINUTES = 10
export const LATER_MAX_MINUTES = 240

/** What a caller is told when the owner cannot take its call now (#969). */
export interface BusyInfo {
  /** "call": the owner is in a call; "talk": in a live talk with another
   *  agent (#2854); "ringing": another call is ringing; "voice": AgentX
   *  Voice is in a turn of the owner's, or recording; "away": away from
   *  the Mac, and the phone app not used lately (#2854). */
  why: "call" | "talk" | "ringing" | "voice" | "away"
  /** The agent the owner is in a call or talk with, or whose call is ringing. */
  with: string | null
  /** When the owner is told again that this call waits, if still busy
   *  then; null when the wait ends first. Ms since the epoch. */
  remindAt: number | null
  /** The call stops waiting then: still busy, it counts as missed. */
  waitsUntil: number
}

export type CallResult =
  | { ok: true; call: Call }
  | { ok: false; status: number; error: string }

/** What the request says about the turn placing it: the run's
 *  AGENTX_TASK_ID, or, for a warm process that has none, its
 *  AGENTX_CHANNEL and AGENTX_CHAT_ID. Loopback is not an identity. */
export interface CallerProof {
  taskId?: string
  channel?: string
  chatId?: string
}

/** The proof headers for a call placed from inside an agent's run. */
export function callerHeaders(env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  if (env.AGENTX_TASK_ID) return { "X-AgentX-Task": env.AGENTX_TASK_ID }
  if (env.AGENTX_CHANNEL && env.AGENTX_CHAT_ID) {
    return { "X-AgentX-Channel": env.AGENTX_CHANNEL, "X-AgentX-Chat": env.AGENTX_CHAT_ID }
  }
  return {}
}

/** Who polls for calls (#2854): "orb" the desktop app's orb, "widget"
 *  the old AgentX Voice widget. A poll that does not say is the widget. */
export type CallClient = "orb" | "widget"

/** What the widget says with its poll. A widget from before #408 says nothing. */
export interface WidgetState {
  /** Who polls. Unset: the old widget. */
  client?: CallClient
  /** It cannot ring a new call now. */
  busy?: boolean
  /** The call ringing on it. */
  showing?: string
  /** The Mac's screen is locked (#2265): the owner is away, so the phone
   *  rings even with calls.phone.ring "away". */
  locked?: boolean
  /** Seconds since the last keyboard or mouse input on the Mac (#2854). */
  idleSeconds?: number
}

/** The owner at the Mac (#2854): "active" and "idle" ring on the desk,
 *  "away" (screen locked, or no input for calls.presence.awaySeconds) goes
 *  to the phone, or holds. "unknown": no reading, treated as at the Mac. */
export type MacState = "active" | "idle" | "away" | "unknown"

/** Where the owner is, for the call's device choice and GET /calls/presence. */
export interface Presence {
  mac: { state: MacState; idleSeconds: number | null; locked: boolean; seenAt: number | null }
  phone: { reachable: boolean; seenAt: number | null }
  desk: CallClient | null
}

export interface CallDeps {
  store: CallStore
  config: () => CallsConfig
  /** The agent's display name, or null when there is no such agent here. */
  agentName: (agentId: string) => string | null
  /** True when `proof` names a running turn of `agentId`. */
  isRunningTurn: (agentId: string, proof: CallerProof) => boolean
  /** The channel and chat of that running turn, when it has one, so a
   *  camera ask is answered where it was asked. Unset: only a proof that
   *  names them itself is kept. */
  turnSession?: (agentId: string, proof: CallerProof) => { channel?: string; chatId?: string } | null
  /** Tell the owner through notify. `urgent` passes Focus, like notify
   *  --urgent. `ring`: the notice is a call on the phone (#1605). */
  alert: (notice: { title: string; message: string; urgent: boolean; from: string; ring?: PhoneRing }) => Promise<void>
  /** Ask the agent, in its voice session, to summarise the call. */
  summarize?: (call: Call) => Promise<string | null>
  /** File a finished summary where the dashboard shows it. */
  file?: (call: Call, summary: string) => void
  focus?: () => FocusState
  /** A call-back (#2265): one line on a request it is about, for the
   *  opener (its headline and the result, question or reason). Null when
   *  the request is gone. */
  callbackBrief?: (ref: CallbackRef) => string | null
  /** A call-back was answered: the owner heard about these requests, so
   *  the requests check does not tell him again. */
  callbackAnswered?: (call: Call) => void
  /** A call-back's request is still in the state it called about (#3079):
   *  waiting on the owner or stuck. False once it moved on, so the call
   *  does not ring about it. Unset: always true. */
  callbackLive?: (ref: CallbackRef) => boolean
  /** The request is critical (#3079): its call-back skips the pause after
   *  a hang-up. */
  callbackCritical?: (ref: CallbackRef) => boolean
  /** When the owner's last live talk (/voice/live) ended, or null (#3079):
   *  it starts the same pause as a hung-up call. */
  talkEndedAt?: () => number | null
  /** The owner's open live talks (/voice/live), with their agent (#2854):
   *  a call checks them before it rings. */
  talks?: () => Array<{ agentId: string; relay: (message: string, done: (said: boolean) => void) => boolean }>
  /** When the owner last used the phone app (the presence table), or null. */
  phoneSeenAt?: () => number | null
  /** The Mac's own idle seconds, for a desk that does not send them (the
   *  old widget). The daemon sets it on macOS only. */
  macIdleSeconds?: () => Promise<number | null>
  now?: () => number
  log?: (m: string) => void
}

/** A call-back's script asks for the gaps, not only a confident result
 *  (#2467 item 12): a call once said "live" of a page that was not. */
const NO_CONFIDENT_RESULT =
  "Claim no more than the proof shows; if nothing looked at the result itself, say that. " +
  "For work that is not done after all, or when a note below it goes against what they were told, first say what they were told that was wrong, then what is true. "

/** What the widget sends through /ask when the owner answers, so the
 *  agent speaks first and says why it called. */
export function openerPrompt(call: Pick<Call, "reason" | "placedBy" | "origin">, briefs: string[] = []): string {
  if (call.origin === "callback") {
    const about = briefs.length ? briefs.map((b) => `- ${b}`).join("\n") : `- ${call.reason}`
    return "[Call answered] You called the owner back about work they asked you for:\n" + about + "\n" +
      "Speak first: greet them in a few words. For work that is done, give the result in two or three sentences: what was checked, then what was not checked. " +
      NO_CONFIDENT_RESULT +
      "For work that waits on them, ask the one question. For work that is stuck, say where, why, and what would unblock it. " +
      "Then let them answer."
  }
  if (call.placedBy === "owner") {
    return "[Call answered] The owner called you to talk about this: " +
      `"${call.reason}". Speak first: greet them in a few words, say in a sentence or two where that work stands, ` +
      "then let them answer."
  }
  return "[Call answered] The owner just picked up the voice call you asked for. " +
    `You called because: "${call.reason}". Speak first: greet them in a few words ` +
    "and say why you called, then let them answer."
}

/** What an open live talk with the calling agent is given instead of a
 *  second ring (#2854): another run of that agent wanted the owner. */
export function inTalkPrompt(call: Pick<Call, "reason" | "origin">, briefs: string[] = []): string {
  const about = call.origin === "callback"
    ? "it was calling the owner back about work they asked for:\n" + (briefs.length ? briefs : [call.reason]).map((b) => `- ${b}`).join("\n")
    : `it wanted to call the owner because: "${call.reason}"`
  return "[Call during this talk] Another run of yours tried to call the owner while they are talking with you here, so it did not ring; " +
    about + "\n" + (call.origin === "callback" ? `For done work, say what was checked and what was not checked. ${NO_CONFIDENT_RESULT}` : "") +
    "When it fits, tell them in a sentence or two, then go back to what you were talking about."
}

/** The note on a call that was said in an open live talk instead of ringing. */
export const IN_TALK_NOTE = "said in the open live talk"
/** A call the open talk took but has not said yet (#2854). */
export const IN_TALK_WAIT_NOTE = "waits to be said in the open live talk"
/** The note on a call-back waiting for the pause after a hang-up. */
export const HANGUP_PAUSE_NOTE = "waits: the owner just hung up"
/** The note on a call-back waiting after the agent's last call rang unanswered (#2854). */
export const MISSED_PAUSE_NOTE = "waits: the owner just missed a call from this agent"
/** How a call that rang and was not answered is noted. */
const NOT_ANSWERED = ["not answered", "widget busy"]
/** The note on a call-back ended unrung: nothing it was about waits on the owner (#3079). */
export const NOTHING_WAITS_NOTE = "not rung: nothing waits on the owner any more"
/** A call held in quiet hours (#3256); it rings when they end. */
export const QUIET_NOTE = "held: quiet hours"
/** The note on an answered call the sweep ended. */
const NO_HANGUP_NOTE = "no hang-up"
/** If the talk never reports back, the call rings after this. */
const IN_TALK_SAFETY_MS = 10 * 60_000
/** A call the open talk already said is not said again for this long (#2891). */
export const IN_TALK_REPEAT_MS = 30 * 60_000
/** The note on a call that was already said in the open live talk. */
export const IN_TALK_REPEAT_NOTE = "already said in the open live talk"

export const SUMMARY_PROMPT =
  "[Call ended] The owner hung up. In two or three plain sentences, summarise what " +
  "was said and decided on this call, for your records. Reply with the summary only."

export class CallService {
  /** When each client last polled (#2854). */
  private seenAt: Record<CallClient, number> = { orb: 0, widget: 0 }
  /** What each client said with its last poll. */
  private said: Record<CallClient, WidgetState> = { orb: {}, widget: {} }
  /** Calls waiting for a busy widget: since when, and when the owner was
   *  last told. Written through to the store, so a restart keeps them. */
  private waiting: Map<string, Waiting>
  /** The phone app's own poll here (`asking`); the presence table has the rest. */
  private phonePolledAt = 0
  /** The daemon's own idle reading, kept a few seconds. */
  private nativeIdle: { at: number; seconds: number | null } | null = null
  /** What each open talk last said for a call, and when (#2891): the same
   *  news again within IN_TALK_REPEAT_MS ends without a model run. */
  private toldInTalk = new Map<string, number>

  constructor(private deps: CallDeps) {
    this.waiting = deps.store.waiting()
  }

  private setWaiting(id: string, w: Waiting | null): void {
    if (w) this.waiting.set(id, w)
    else if (!this.waiting.delete(id)) return
    this.deps.store.setWaiting(id, w)
  }

  private now(): number { return this.deps.now?.() ?? Date.now() }
  private name(agentId: string): string { return this.deps.agentName(agentId) ?? agentId }

  /** An agent asks for a call, or to see (kind "camera"). 201 ringing, or
   *  waiting for a busy owner (`rang: "waiting"`, with `busy`); 202 held
   *  as missed (Focus). */
  async request(input: { agentId?: unknown; reason?: unknown; urgency?: unknown; kind?: unknown }, proof: CallerProof = {}): Promise<CallResult & { rang?: Rang; busy?: BusyInfo }> {
    const agentId = String(input.agentId ?? "").trim()
    const reason = String(input.reason ?? "").replace(/\s+/g, " ").trim()
    const urgency: CallUrgency = input.urgency === "critical" ? "critical" : input.urgency === "urgent" ? "urgent" : "normal"
    // Critical is the only call that rings in quiet hours, and only with a reason (#3256).
    const criticalReason = String((input as { criticalReason?: unknown }).criticalReason ?? "").replace(/\s+/g, " ").trim()
    if (urgency === "critical" && !criticalReason) return { ok: false, status: 400, error: "urgency critical needs criticalReason: why this cannot wait" }
    if (criticalReason.length > REASON_MAX) return { ok: false, status: 413, error: `criticalReason is over ${REASON_MAX} characters` }
    const kind: CallKind = input.kind === "camera" ? "camera" : "voice"
    if (input.kind !== undefined && input.kind !== "voice" && input.kind !== "camera") return { ok: false, status: 400, error: "kind must be voice or camera" }
    if (!agentId || !reason) return { ok: false, status: 400, error: "Required: agentId and reason" }
    if (reason.length > REASON_MAX) return { ok: false, status: 413, error: `reason is over ${REASON_MAX} characters; keep it to one line` }
    if (this.deps.agentName(agentId) === null) return { ok: false, status: 404, error: `Unknown agent: ${agentId}` }
    if (!this.deps.isRunningTurn(agentId, proof)) {
      return { ok: false, status: 403, error: `No running turn of ${agentId} placed this call. An agent calls from inside its own run.` }
    }

    const cfg = this.deps.config()
    if (!cfg.allow.includes("*") && !cfg.allow.includes(agentId)) {
      const verb = kind === "camera" ? "may not ask to see through the owner's camera" : "may not call the owner"
      return { ok: false, status: 403, error: `${agentId} ${verb}. Add it to calls.allow in agentx.json (or: agentx call allow ${agentId}).` }
    }
    await this.sweep()
    const inProgress = this.deps.store.list({ status: LIVE, limit: 200 }).find((c) => c.agentId === agentId)
    if (inProgress) {
      const quiet = inProgress.note === QUIET_NOTE ? ` (${inProgress.id}, ${quietText(cfg.quietHours)})` : ""
      return { ok: false, status: 409, error: `${agentId} already has a call in progress${quiet}` }
    }
    const now = this.now()
    if (this.deps.store.countSince(agentId, now - 3_600_000) >= cfg.maxPerHour) {
      return { ok: false, status: 429, error: `${agentId} has placed ${cfg.maxPerHour} calls in the last hour (calls.maxPerHour)` }
    }

    // Where the ask came from, for kind "camera": the turn's own chat, or
    // the one the proof names. A task run has neither.
    const session: { channel?: string; chatId?: string } = kind === "camera" ? (this.deps.turnSession?.(agentId, proof) ?? proof) : {}
    const call: Call = {
      id: `call-${randomUUID().slice(0, 8)}`, agentId, kind, reason, urgency, status: "ringing", createdAt: now,
      ringingSince: now, answeredAt: null, endedAt: null, ringAgainAt: null,
      note: urgency === "critical" ? `critical: ${criticalReason}`.slice(0, REASON_MAX) : null, summary: null,
      channel: session.channel && session.chatId ? session.channel : null,
      chatId: session.channel && session.chatId ? session.chatId : null,
    }
    this.deps.store.insert(call)
    this.deps.log?.(`[calls] ${agentId} asks ${kind === "camera" ? "to see" : "for a call"} (${urgency}${urgency === "critical" ? `: ${criticalReason}` : ""}): ${reason}`)
    const rang = await this.ring(call)
    const saved = this.deps.store.get(call.id)!
    if (rang !== "waiting") return { ok: true, call: saved, rang }
    // The widget may have come free while the owner was being told.
    return this.waiting.has(call.id) ? { ok: true, call: saved, rang, busy: this.busyInfo(call) } : { ok: true, call: saved, rang: "widget" }
  }

  /** The owner asks an agent to talk (#1316, "Call" on a Wall post): a
   *  voice call that rings the owner's own widget, so answering opens the
   *  same hands-free conversation an agent's call does. The daemon checks
   *  the operator key before this runs; there is no running turn to prove,
   *  and calls.allow does not apply, since the owner chose to call. The
   *  agent still has one call at a time, and its calls this hour count
   *  toward calls.maxPerHour. Focus does not hold it: the owner asked. */
  async ownerCall(input: { agentId?: unknown; reason?: unknown }): Promise<CallResult & { rang?: Rang; busy?: BusyInfo }> {
    const agentId = String(input.agentId ?? "").trim()
    const reason = String(input.reason ?? "").replace(/\s+/g, " ").trim().slice(0, REASON_MAX)
    if (!agentId || !reason) return { ok: false, status: 400, error: "Required: agentId and reason" }
    if (this.deps.agentName(agentId) === null) return { ok: false, status: 404, error: `${agentId} does not run on this computer` }
    await this.sweep()
    if (this.deps.store.list({ status: LIVE, limit: 200 }).some((c) => c.agentId === agentId)) {
      return { ok: false, status: 409, error: `${agentId} already has a call in progress` }
    }
    const now = this.now()
    const cfg = this.deps.config()
    if (this.deps.store.countSince(agentId, now - 3_600_000) >= cfg.maxPerHour) {
      return { ok: false, status: 429, error: `${agentId} has had ${cfg.maxPerHour} calls in the last hour (calls.maxPerHour)` }
    }
    const call: Call = {
      id: `call-${randomUUID().slice(0, 8)}`, agentId, kind: "voice", reason, urgency: "normal", status: "ringing", createdAt: now,
      ringingSince: now, answeredAt: null, endedAt: null, ringAgainAt: null, note: null, summary: null, channel: null, chatId: null,
      placedBy: "owner",
    }
    this.deps.store.insert(call)
    this.deps.log?.(`[calls] the owner calls ${agentId}: ${reason}`)
    const rang = await this.ring(call)
    const saved = this.deps.store.get(call.id)!
    if (rang !== "waiting") return { ok: true, call: saved, rang }
    return this.waiting.has(call.id) ? { ok: true, call: saved, rang, busy: this.busyInfo(call) } : { ok: true, call: saved, rang: "widget" }
  }

  /** The daemon calls the owner back for an agent (#2265): a request he
   *  asked for himself is done, waits on him, or needs him. Never refused
   *  (C5): with a call-back of the same agent still ringing it joins that
   *  call; with another call of that agent in progress, or over
   *  calls.maxPerHour, it is kept as a missed call and the owner gets its
   *  notice. Each request and state calls back once. calls.allow does not
   *  apply: the owner asked for the work. */
  async callback(input: { agentId: string; ref: CallbackRef; headline: string; after?: CallbackRef }): Promise<CallbackOutcome> {
    const { agentId, ref } = input
    if (this.deps.agentName(agentId) === null) return { placed: "skipped", why: `${agentId} does not run on this computer` }
    if (this.deps.store.hasCallback(ref)) return { placed: "skipped", why: "already called back" }
    // A correction only follows the call it corrects (#2281).
    if (input.after && !this.deps.store.hasCallback(input.after)) return { placed: "skipped", why: `no ${input.after.state} call-back to follow` }
    if (!this.isLive(ref)) return { placed: "skipped", why: "the request no longer needs the owner" }
    await this.sweep()
    const reason = callbackReason(ref.state, input.headline)
    const live = this.deps.store.list({ status: LIVE, limit: 200 }).filter((c) => c.agentId === agentId)
    // A call waiting in the open talk already has its words: none join it.
    const joinable = live.find((c) => c.origin === "callback" && (c.status === "ringing" || c.status === "later") && c.note !== IN_TALK_WAIT_NOTE)
    if (joinable) {
      const n = (joinable.about?.length ?? 1) + 1
      const joined = this.deps.store.addAbout(joinable.id, [ref], `${n} of your requests need you or are done`.slice(0, REASON_MAX))
      if (joined) {
        this.deps.log?.(`[calls] call-back for ${ref.id} (${ref.state}) joins ${joined.id}`)
        return { placed: "joined", call: joined }
      }
    }
    const now = this.now()
    const cfg = this.deps.config()
    const held = live.length ? "the agent is on another call"
      : this.deps.store.countSince(agentId, now - 3_600_000) >= cfg.maxPerHour ? "over calls.maxPerHour" : null
    const call: Call = {
      id: `call-${randomUUID().slice(0, 8)}`, agentId, kind: "voice", reason, urgency: "normal",
      status: held ? "missed" : "ringing", createdAt: now, ringingSince: held ? null : now,
      answeredAt: null, endedAt: null, ringAgainAt: null, note: held, summary: null, channel: null, chatId: null,
      origin: "callback", about: [ref], ...(held ? { ringOn: "notice" as const, ringWhy: `held: ${held}` } : {}),
    }
    this.deps.store.insert(call)
    if (held) {
      this.deps.log?.(`[calls] call-back from ${agentId} for ${ref.id} (${ref.state}) kept as missed: ${held}`)
      await this.notice(call, `${this.name(agentId)}: ${callbackTitle(ref.state)}`)
      return { placed: "held", call: this.deps.store.get(call.id)! }
    }
    this.deps.log?.(`[calls] ${agentId} calls back for ${ref.id} (${ref.state}): ${input.headline}`)
    const rang = await this.ring(call)
    return { placed: rang === false ? "held" : "rang", rang, call: this.deps.store.get(call.id)! }
  }

  /** When the pause after the owner's last hang-up ends, or null when it
   *  is over (or off). A call ended by the sweep or said in a talk is no
   *  hang-up. */
  private hungUpPauseUntil(now: number): number | null {
    const pause = this.deps.config().callback.pauseAfterHangupSeconds * 1000
    if (!pause) return null
    const lastCall = this.deps.store.list({ status: ["ended"], kind: "voice", limit: 20 })
      .filter((c) => c.answeredAt !== null && c.endedAt !== null && c.note !== IN_TALK_NOTE && c.note !== NO_HANGUP_NOTE)
      .reduce((m, c) => Math.max(m, c.endedAt!), 0)
    // Ending a live talk is a hang-up too (#3079).
    let lastTalk = 0
    try { lastTalk = this.deps.talkEndedAt?.() ?? 0 } catch { /* no reading: no talk pause */ }
    const last = Math.max(lastCall, lastTalk)
    return now - last < pause ? last + pause : null
  }

  /** When the pause after this agent's last unanswered ring ends, or null
   *  when it is over (or off) (#2854). Held calls (Focus, another call)
   *  never rang, so they start no pause. */
  private missedPauseUntil(agentId: string, now: number): number | null {
    const pause = this.deps.config().callback.pauseAfterMissedSeconds * 1000
    if (!pause) return null
    const last = this.deps.store.list({ status: ["missed"], kind: "voice", limit: 50 })
      .filter((c) => c.agentId === agentId && NOT_ANSWERED.includes(c.note ?? ""))
      .reduce((m, c) => Math.max(m, c.endedAt ?? c.createdAt), 0)
    return now - last < pause ? last + pause : null
  }

  /** A call-back's request still needs the owner (#3079). */
  private isLive(ref: CallbackRef): boolean {
    try { return this.deps.callbackLive?.(ref) ?? true } catch { return true }
  }

  /** Before a call-back rings (#3079): it ends when none of its requests
   *  needs the owner any more, and waits out the pause after a hang-up
   *  (call or live talk) unless one is critical; call-backs placed
   *  meanwhile join it (call-21e7e2e5 rang 4 s after a hang-up). Returns
   *  false when it does not ring now, null when it may ring. */
  private async callbackGate(call: Call): Promise<false | null> {
    const about = call.about ?? []
    if (about.length && !about.some((r) => this.isLive(r))) {
      if (this.deps.store.transition(call.id, "ringing", { status: "ended", ringingSince: null, note: NOTHING_WAITS_NOTE })) {
        this.deps.log?.(`[calls] ${call.id} from ${call.agentId} not rung: ${about.map((r) => r.id).join(", ")} no longer needs the owner`)
      }
      return false
    }
    const critical = about.some((r) => { try { return this.deps.callbackCritical?.(r) ?? false } catch { return false } })
    // A live talk with this agent open: said there (sayInTalk), no pause.
    const inTalk = this.openTalks().some((t) => t.agentId === call.agentId)
    if (critical || inTalk) return null
    // The later of the two pauses holds it: after a hang-up, and after
    // this agent's last ring went unanswered (#2854).
    const now = this.now()
    const hungUp = this.hungUpPauseUntil(now)
    const missed = this.missedPauseUntil(call.agentId, now)
    if (hungUp === null && missed === null) return null
    const byMissed = (missed ?? 0) > (hungUp ?? 0)
    const pauseUntil = byMissed ? missed! : hungUp!
    if (this.deps.store.transition(call.id, "ringing", { status: "later", ringingSince: null, ringAgainAt: pauseUntil, note: byMissed ? MISSED_PAUSE_NOTE : HANGUP_PAUSE_NOTE })) {
      const why = byMissed ? "the owner just missed a call from this agent" : "the owner just hung up"
      this.deps.log?.(`[calls] call-back ${call.id} from ${call.agentId} waits until ${new Date(pauseUntil).toISOString()}: ${why}`)
    }
    return false
  }

  /** The caller withdraws its own voice call while it waits or rings, for
   *  example to send a message instead (#969). */
  async cancel(input: { agentId?: unknown }, proof: CallerProof = {}): Promise<CallResult> {
    const agentId = String(input.agentId ?? "").trim()
    if (!agentId) return { ok: false, status: 400, error: "Required: agentId" }
    if (!this.deps.isRunningTurn(agentId, proof)) {
      return { ok: false, status: 403, error: `No running turn of ${agentId} asked for this. An agent withdraws its own call from inside its run.` }
    }
    // No sweep first: a call back that is due must not ring just to be withdrawn.
    const mine = this.deps.store.list({ status: ["ringing", "later"], kind: "voice", limit: 200 }).find((c) => c.agentId === agentId)
    if (!mine) return { ok: false, status: 404, error: `${agentId} has no call waiting or ringing` }
    const ended = this.deps.store.transition(mine.id, ["ringing", "later"], { status: "ended", endedAt: this.now(), ringingSince: null, ringAgainAt: null, note: CANCELLED_NOTE })
    if (!ended) return { ok: false, status: 409, error: `call is ${this.deps.store.get(mine.id)?.status}` }
    this.setWaiting(mine.id, null)
    this.deps.log?.(`[calls] ${mine.id} withdrawn by ${agentId}`)
    return { ok: true, call: ended }
  }

  /** Quiet hours (#3256): a call an agent places inside calls.quietHours
   *  waits as "later" until they end, then the sweep rings it. Call-backs
   *  placed meanwhile join it. Only a critical call (with its reason) or a
   *  call-back for a critical request rings through, and is logged. A call
   *  the owner places is never held. Returns false when held. */
  private quietGate(call: Call): boolean {
    if (call.placedBy === "owner") return true
    const q = this.deps.config().quietHours
    const until = quietUntil(this.now(), q)
    if (until === null) return true
    const criticalRefs = (call.about ?? []).filter((r) => { try { return this.deps.callbackCritical?.(r) ?? false } catch { return false } })
    if (call.urgency === "critical" || criticalRefs.length) {
      const why = call.urgency === "critical" ? (call.note ?? "critical") : `critical request ${criticalRefs.map((r) => r.id).join(", ")}`
      this.deps.log?.(`[calls] ${call.id} from ${call.agentId} rings in quiet hours: ${why}`)
      return true
    }
    if (!this.deps.store.transition(call.id, "ringing", { status: "later", ringingSince: null, ringAgainAt: until, note: QUIET_NOTE })) return false
    this.rangOn(call, "notice", quietText(q))
    this.deps.log?.(`[calls] ${call.id} from ${call.agentId} held until ${new Date(until).toISOString()}: quiet hours`)
    return false
  }

  /** Ring now, wait for a busy widget, or hold as missed in Focus.
   *  Returns how it rang. */
  private async ring(call: Call): Promise<Rang> {
    if (call.origin === "callback") {
      const gate = await this.callbackGate(call)
      if (gate === false) return false
    }
    if (!this.quietGate(call)) return false
    const focus = (this.deps.focus ?? ownerFocus)()
    // A call-back has its own rule (#2265 C2): quiet in Focus unless
    // calls.callback.quietWhenFocus is off.
    const holds = call.origin === "callback"
      ? this.deps.config().callback.quietWhenFocus
      : call.urgency === "normal" && call.placedBy !== "owner"
    if (focus.active && holds) {
      if (!this.deps.store.transition(call.id, "ringing", { status: "missed", ringingSince: null, note: focusLabel(focus) })) return false
      this.rangOn(call, "notice", `held: ${focusLabel(focus)}`)
      await this.notice(call, this.missedTitle(call))
      return false
    }
    // A camera ask is answered on the phone, never on the widget.
    if (call.kind === "camera") {
      this.rangOn(call, "phone", "a camera ask is answered on the phone")
      await this.notice(call, `${this.name(call.agentId)} wants to see through your camera`,
        `Open the phone app and tap Show within ${this.deps.config().ringSeconds} s.`)
      return "notify"
    }
    // The owner is already in a live talk with this agent (#2854): another
    // run of it does not ring a second time; its reason is said in that talk.
    if (await this.sayInTalk(call)) return "in-talk"
    const desk = this.desk()
    if (desk) {
      const here = desk === "orb" ? "the desktop orb is open" : "the desktop orb is not open; AgentX Voice is running"
      const away = await this.whenAway(call, desk)
      if (away) return away
      // Busy by its last poll, by a call placed since that it will show
      // first, or by a live talk with another agent.
      if (!this.widget.busy && !this.otherCalls(call).length && !this.otherTalk(call)) {
        const phone = await this.ringPhone(call, true)
        this.rangOn(call, desk, phone ? `${here}; the phone rings too` : here)
        return "widget"
      }
      this.rangOn(call, desk, `${here}; it waits until the owner is free`)
      this.startWaiting(call)
      await this.callWaiting(call)
      return "waiting"
    }
    const phone = await this.ringPhone(call, false)
    this.rangOn(call, phone ? "phone" : "notice", "no desktop orb or AgentX Voice is open")
    return "notify"
  }

  /** The owner's open live talks; none when the daemon has no /voice/live. */
  private openTalks(): Array<{ agentId: string; relay: (message: string, done: (said: boolean) => void) => boolean }> {
    try { return this.deps.talks?.() ?? [] } catch { return [] }
  }

  /** An open live talk with an agent other than the caller: the owner is busy. */
  private otherTalk(call: Call): { agentId: string } | undefined {
    return this.openTalks().find((t) => t.agentId !== call.agentId)
  }

  /** An agent's voice call while the owner talks live with that same agent
   *  (#2854): the talk says why it called, once the answer under way is
   *  said. Until then the call waits as "later"; it ends as "in-talk" (and
   *  a call-back's requests count as told) only when the talk reports it
   *  said. If the talk ends first, it rings as usual; if the talk never
   *  answers, the "later" time rings it. A call the owner placed rings. */
  private async sayInTalk(call: Call): Promise<boolean> {
    if (call.kind !== "voice" || call.placedBy === "owner") return false
    const talk = this.openTalks().find((t) => t.agentId === call.agentId)
    if (!talk) return false
    const briefs = this.briefsOf(call)
    const key = this.toldKey(call, briefs)
    for (const [k, at] of this.toldInTalk) if (this.now() - at >= IN_TALK_REPEAT_MS) this.toldInTalk.delete(k)
    const toldAt = this.toldInTalk.get(key)
    if (toldAt !== undefined && this.now() - toldAt < IN_TALK_REPEAT_MS) return this.alreadyToldInTalk(call)
    const held = this.deps.store.transition(call.id, "ringing", {
      status: "later", ringingSince: null, ringAgainAt: this.now() + IN_TALK_SAFETY_MS, note: IN_TALK_WAIT_NOTE,
    })
    if (!held) return false
    this.rangOn(call, "in-talk", `the owner is already talking live with ${this.name(call.agentId)}; said there once the answer under way is said`)
    let taken = false
    try { taken = talk.relay(inTalkPrompt(call, briefs), (said) => { if (said) this.toldInTalk.set(key, this.now()); void this.saidInTalk(call, said) }) } catch (e: any) {
      this.deps.log?.(`[calls] ${call.id}: could not say it in the open talk: ${e?.message ?? e}`)
    }
    if (!taken) {
      // The talk refused it (closing): ring as if there were no talk.
      if (!this.deps.store.transition(call.id, "later", { status: "ringing", ringingSince: call.ringingSince ?? this.now(), ringAgainAt: null, note: null })) return true
      return false
    }
    this.deps.log?.(`[calls] ${call.id} from ${call.agentId} waits to be said in the open live talk, no ring`)
    return true
  }

  /** Same agent, same news: the first line of each brief (the request and
   *  its state, not its changing notes), or the reason of a plain call. */
  private toldKey(call: Call, briefs: string[]): string {
    const what = briefs.length ? briefs.map((b) => b.split("\n")[0]).sort().join("\n") : call.reason
    return `${call.agentId}\n${what}`
  }

  /** The open talk said this news lately (#2891): the call ends as said,
   *  with no relay turn, so no model run tells the owner the same again. */
  private alreadyToldInTalk(call: Call): boolean {
    const now = this.now()
    const over = this.deps.store.transition(call.id, "ringing", {
      status: "ended", ringingSince: null, ringAgainAt: null, answeredAt: now, endedAt: now, note: IN_TALK_REPEAT_NOTE,
    })
    if (!over) return false
    if (call.origin === "callback") {
      try { this.deps.callbackAnswered?.(over) } catch (e: any) { this.deps.log?.(`[calls] ${call.id}: could not mark its requests told: ${e?.message ?? e}`) }
    }
    this.deps.log?.(`[calls] ${call.id} from ${call.agentId} was already said in the open live talk; not said again`)
    return true
  }

  /** The open talk reports on a call it took (#2854): said, the call is
   *  over; not said (the talk ended first), it rings as usual. */
  private async saidInTalk(call: Call, said: boolean): Promise<void> {
    const now = this.now()
    if (said) {
      const over = this.deps.store.transition(call.id, "later", {
        status: "ended", ringAgainAt: null, answeredAt: now, endedAt: now, note: IN_TALK_NOTE,
      })
      if (!over) return
      if (call.origin === "callback") {
        try { this.deps.callbackAnswered?.(over) } catch (e: any) { this.deps.log?.(`[calls] ${call.id}: could not mark its requests told: ${e?.message ?? e}`) }
      }
      this.deps.log?.(`[calls] ${call.id} from ${call.agentId} said in the open live talk`)
      return
    }
    const again = this.deps.store.transition(call.id, "later", { status: "ringing", ringingSince: now, ringAgainAt: null, note: null })
    if (!again) return
    this.deps.log?.(`[calls] ${call.id} from ${call.agentId}: the talk ended before it was said; it rings`)
    try { await this.ring(again) } catch (e: any) { this.deps.log?.(`[calls] ${call.id}: could not ring after the talk ended: ${e?.message ?? e}`) }
  }

  /** Presence (#2854): an agent's voice call while the Mac is away rings
   *  the phone when the phone app was used lately, else holds until the
   *  owner is back. Null: the Mac is not away, or the desk is busy (a
   *  hands-free talk has no input, so it is not away): ring or wait on the desk as usual. */
  private async whenAway(call: Call, desk: RingOn): Promise<Rang | null> {
    if (call.placedBy === "owner") return null
    if (this.widget.busy || this.otherCalls(call).length || this.otherTalk(call)) return null
    const p = await this.presence()
    if (p.mac.state !== "away") return null
    const mac = `the Mac is away (${macWhy(p.mac)})`
    // A phone seen before still gets the ring when it was not used lately:
    // its push is the best chance to reach the owner (as a locked Mac did
    // before #2854). Only with no phone at all does the call hold.
    if (p.phone.seenAt !== null) {
      const rang = await this.ringPhone(call, true)
      const used = `the phone app was used ${ago(this.now() - p.phone.seenAt)}`
      this.rangOn(call, rang ? "phone" : desk, `${mac}; ${used}${p.phone.reachable ? "" : " (not lately, rung anyway)"}; the desktop orb rings too`)
      return "widget"
    }
    // Held: no phone to ring. It does not ring anywhere (no ring time) until the owner is back.
    if (!this.deps.store.transition(call.id, "ringing", { ringingSince: null })) return null
    const now = this.now()
    this.setWaiting(call.id, { since: now, toldAt: now })
    this.rangOn(call, "notice", `held: ${mac} and no phone app has been seen; it rings when the owner is back`)
    this.deps.log?.(`[calls] ${call.id} from ${call.agentId} holds: the owner is away`)
    await this.notice(call, `${this.name(call.agentId)} wants to talk`,
      `You are away from the Mac. The call rings when you are back, or when you open the phone app, within ${this.deps.config().busy.maxWaitMinutes} min.`)
    return "waiting"
  }

  /** A call held while the owner was away (`whenAway`): it waits, and has
   *  no ring time running. */
  private heldAway(call: Call): boolean {
    return call.kind === "voice" && call.status === "ringing" && call.ringingSince === null && this.waiting.has(call.id)
  }

  /** A held call rings now: on the desk and the phone, or on the phone. */
  private async release(call: Call, on: RingOn, why: string): Promise<void> {
    const again = this.deps.store.transition(call.id, "ringing", { ringingSince: this.now() })
    if (!again) return
    this.setWaiting(call.id, null)
    this.rangOn(call, on, why)
    this.deps.log?.(`[calls] ${call.id} from ${call.agentId} rings: ${why}`)
    await this.ringPhone(again, on !== "phone")
  }

  /** Where the owner is now (#2854): the Mac from the desk's last poll (or
   *  the daemon's own idle reading), the phone from the phone app's use. */
  async presence(): Promise<Presence> {
    const cfg = this.deps.config().presence
    const desk = this.desk()
    const said = desk ? this.said[desk] : {}
    const locked = said.locked === true
    let idleSeconds: number | null = typeof said.idleSeconds === "number" ? said.idleSeconds : null
    if (idleSeconds === null && this.deps.macIdleSeconds) idleSeconds = await this.readNativeIdle()
    const state: MacState = locked ? "away"
      : idleSeconds === null ? "unknown"
      : idleSeconds >= cfg.awaySeconds ? "away"
      : idleSeconds >= cfg.idleSeconds ? "idle" : "active"
    let phoneSeen = this.phonePolledAt || null
    try {
      const at = this.deps.phoneSeenAt?.() ?? null
      if (at !== null && (phoneSeen === null || at > phoneSeen)) phoneSeen = at
    } catch { /* no presence table: only the phone's own polls count */ }
    return {
      mac: { state, idleSeconds, locked, seenAt: desk ? this.seenAt[desk] : null },
      phone: { reachable: phoneSeen !== null && this.now() - phoneSeen < cfg.phoneMinutes * 60_000, seenAt: phoneSeen },
      desk,
    }
  }

  private async readNativeIdle(): Promise<number | null> {
    const now = this.now()
    if (this.nativeIdle && now - this.nativeIdle.at < 5_000) return this.nativeIdle.seconds
    let seconds: number | null = null
    try { seconds = (await this.deps.macIdleSeconds?.()) ?? null } catch { /* the OS could not tell */ }
    this.nativeIdle = { at: now, seconds }
    return seconds
  }

  /** Record where `call` rang and why (#2854). */
  private rangOn(call: Call, on: RingOn, why: string): void {
    this.deps.store.update(call.id, { ringOn: on, ringWhy: why })
  }

  /** The phone rings for an agent's voice call (#1605): with the widget
   *  (`withWidget`) unless calls.phone.ring is "away" and the Mac is not
   *  away, and always when the widget is not running. A call the owner placed rings the widget only;
   *  without it, the owner is told to open AgentX Voice, as before. */
  private async ringPhone(call: Call, withWidget: boolean): Promise<boolean> {
    const cfg = this.deps.config()
    if (call.placedBy === "owner") {
      if (!withWidget) await this.notice(call, `${this.name(call.agentId)} is calling`, `Open AgentX Voice to answer within ${cfg.ringSeconds} s.`)
      return false
    }
    // The Mac away (locked, or no input for a while) counts as away (#2265, #2854).
    if (withWidget && cfg.phone?.ring === "away" && (await this.presence()).mac.state !== "away") return false
    await this.notice(call, `${this.name(call.agentId)} is calling`,
      `Answer on your phone${withWidget ? " or in AgentX Voice" : ""} within ${cfg.ringSeconds} s.`,
      { callId: call.id, state: "ringing", since: call.ringingSince ?? this.now(), ...(withWidget ? { widget: true } : {}) })
    return true
  }

  private async notice(call: Call, title: string, extra?: string, ring?: PhoneRing): Promise<void> {
    try {
      await this.deps.alert({
        title, message: extra ? `${call.reason}\n${extra}` : call.reason,
        urgent: call.urgency !== "normal", from: call.agentId,
        ...(ring ? { ring } : {}),
      })
    } catch (e: any) {
      this.deps.log?.(`[calls] notice for ${call.id} failed: ${e?.message ?? e}`)
    }
  }

  /** The call starts waiting for the busy widget. */
  private startWaiting(call: Call): void {
    const now = this.now()
    this.setWaiting(call.id, { since: now, toldAt: now })
    this.deps.log?.(`[calls] ${call.id} from ${call.agentId} waits: the widget is busy`)
  }

  /** Voice calls ringing or answered other than `call`, oldest first. */
  private otherCalls(call: Call): Call[] {
    return this.deps.store.list({ status: ["ringing", "answered"], kind: "voice", limit: 200 }).filter((c) => c.id !== call.id).reverse()
  }

  private async callWaiting(call: Call): Promise<void> {
    const busy = this.deps.config().busy
    // Tagged as the call, so its ring later replaces this notice on the
    // phone: one notification per call (#2713).
    await this.notice(call, busy.title.replaceAll("{agent}", this.name(call.agentId)), busy.notice,
      call.kind === "voice" ? { callId: call.id, state: "waiting", since: this.now() } : undefined)
  }

  /** Why the owner cannot take `call` now, and how long it waits. */
  private busyInfo(call: Call): BusyInfo {
    const cfg = this.deps.config().busy
    const { since, toldAt } = this.waiting.get(call.id) ?? { since: this.now(), toldAt: this.now() }
    const others = this.otherCalls(call)
    const talking = others.find((c) => c.status === "answered")
    // The call on the pill, or the oldest one it has yet to show.
    const showing = others.find((c) => c.id === this.widget.showing) ?? others.find((c) => !this.waiting.has(c.id))
    const talk = talking ? undefined : this.otherTalk(call)
    // After the wait the ring time runs once more before it is missed.
    const waitsUntil = since + cfg.maxWaitMinutes * 60_000 + this.deps.config().ringSeconds * 1000
    const remindAt = toldAt + cfg.retryMinutes * 60_000
    const stopsWaiting = since + cfg.maxWaitMinutes * 60_000
    const held = this.deps.store.get(call.id)
    if (held && this.heldAway(held)) return { why: "away", with: null, remindAt: null, waitsUntil: stopsWaiting }
    return {
      why: talking ? "call" : talk ? "talk" : showing ? "ringing" : "voice",
      with: talking ? this.name(talking.agentId) : talk ? this.name(talk.agentId) : showing ? this.name(showing.agentId) : null,
      remindAt: remindAt < stopsWaiting ? remindAt : null,
      waitsUntil,
    }
  }

  private missedTitle(call: Call): string {
    return call.kind === "camera" ? `${this.name(call.agentId)} asked to see through your camera` : `Missed call from ${this.name(call.agentId)}`
  }

  /** Why the owner is in a call now, or null (#394, the call check): a
   *  voice call answered in the last two hours and not ended, or a live
   *  widget that says it is busy (a call, the microphone, a turn). */
  inCall(): string | null {
    if (this.widgetAlive() && this.widget.busy) return "the widget is busy"
    const talk = this.openTalks()[0]
    if (talk) return `in a live talk with ${this.name(talk.agentId)}`
    const since = this.now() - CALL_HOLD_MAX_MS
    const live = this.deps.store.list({ status: ["answered"], limit: 5 }).find((c) => (c.answeredAt ?? 0) >= since)
    return live ? `on a call with ${this.name(live.agentId)}` : null
  }

  /** True when the orb or the old widget polled recently. */
  widgetAlive(): boolean {
    return this.desk() !== null
  }

  private fresh(client: CallClient): boolean {
    return this.now() - this.seenAt[client] < WIDGET_FRESH_MS
  }

  /** Where a voice call rings on the computer (#2854): the desktop orb
   *  while it polls, else the old widget while it polls, else nowhere. */
  desk(): CallClient | null {
    return this.fresh("orb") ? "orb" : this.fresh("widget") ? "widget" : null
  }

  /** What the client calls ring on said with its last poll. */
  private get widget(): WidgetState {
    return this.said[this.desk() ?? "widget"]
  }

  /** The poll of the orb or the widget: voice calls ringing now, oldest
   *  first. Marks it alive. While the orb is open, the old widget gets no
   *  calls and its state counts for nothing (#2854). */
  async ringing(widget: WidgetState = {}): Promise<Call[]> {
    const client: CallClient = widget.client === "orb" ? "orb" : "widget"
    this.seenAt[client] = this.now()
    this.said[client] = widget
    if (client === "widget" && this.fresh("orb")) return []
    // A call that rang on the old widget moves to the orb once it opens.
    if (client === "orb") {
      for (const c of this.deps.store.list({ status: ["ringing"], kind: "voice", limit: 20 })) {
        if (c.ringOn === "widget") this.rangOn(c, "orb", "moved to the desktop orb when it opened")
      }
    }
    await this.hold(widget)
    await this.sweep()
    // A call waiting on a live talk with another agent (on the phone, say,
    // with the orb free) is not shown until the talk ends; a call held while
    // the owner is away does not ring on the desk (#2854).
    return this.deps.store.list({ status: ["ringing"], kind: "voice", limit: 20 }).reverse()
      .filter((c) => !(this.waiting.has(c.id) && this.otherTalk(c)) && !this.heldAway(c))
  }

  /** A busy widget cannot ring: the ring time of each call it is not
   *  showing starts over at every poll, for calls.busy.maxWaitMinutes at
   *  most. The owner is told that the call waits, and again every
   *  calls.busy.retryMinutes. The ring time starts over once more when the
   *  widget first shows a call that waited. */
  private async hold(widget: WidgetState): Promise<void> {
    const now = this.now()
    const busy = this.deps.config().busy
    // Told after the loop: a poll that overlaps a slow notice must not
    // carry on from a list and a widget state that are out of date.
    const tell: Call[] = []
    const shown: Call[] = []
    const live = this.deps.store.list({ status: ["ringing"], kind: "voice", limit: 20 })
    for (const id of [...this.waiting.keys()]) if (!live.some((c) => c.id === id)) this.setWaiting(id, null)
    // Held while the owner was away (#2854): back at the Mac, they ring.
    const back: Call[] = []
    if (live.some((c) => this.heldAway(c)) && (await this.presence()).mac.state !== "away") {
      back.push(...live.filter((c) => this.heldAway(c)))
    }
    for (const call of live) {
      if (this.heldAway(call)) continue
      if (call.id === widget.showing) {
        if (this.waiting.has(call.id)) {
          this.setWaiting(call.id, null)
          const again = this.deps.store.transition(call.id, "ringing", { ringingSince: now })
          // It rings now: on the phone too.
          if (again) shown.push(again)
        }
        continue
      }
      // A live talk with another agent holds it too (#2854).
      if (!widget.busy && !this.otherTalk(call)) continue
      const held = this.waiting.get(call.id)
      if (held && now - held.since >= busy.maxWaitMinutes * 60_000) continue
      if (!this.deps.store.transition(call.id, "ringing", { ringingSince: now })) continue
      if (!held) this.startWaiting(call)
      else if (now - held.toldAt >= busy.retryMinutes * 60_000) this.setWaiting(call.id, { since: held.since, toldAt: now })
      else continue
      tell.push(call)
    }
    for (const call of tell) await this.callWaiting(call)
    for (const call of shown) await this.ringPhone(call, true)
    for (const call of back) await this.release(call, this.desk() ?? "widget", "the owner is back at the Mac")
  }

  /** The phone app's poll: camera asks waiting for the owner, oldest first.
   *  Does not count as the widget being up; counts as the phone being used. */
  async asking(): Promise<Call[]> {
    this.phonePolledAt = this.now()
    await this.sweep()
    return this.deps.store.list({ status: ["ringing"], kind: "camera", limit: 20 }).reverse()
  }

  /** Unanswered calls become missed; "later" calls that came due ring
   *  again; answered calls nobody hung up end after calls.maxCallMinutes. */
  async sweep(): Promise<void> {
    const now = this.now()
    const ringFor = this.deps.config().ringSeconds * 1000
    const talkFor = this.deps.config().maxCallMinutes * 60_000
    const maxWait = this.deps.config().busy.maxWaitMinutes * 60_000
    for (const call of this.deps.store.list({ status: ["ringing", "later", "answered"], limit: 200 })) {
      // The list was read before any await below: each move re-checks the
      // status in the store, so a call answered meanwhile is left alone.
      if (this.heldAway(call)) {
        // Held while the owner was away (#2854): the phone app in use rings
        // it there; past calls.busy.maxWaitMinutes it is missed.
        const since = this.waiting.get(call.id)!.since
        if (now - since >= maxWait) {
          if (!this.deps.store.transition(call.id, "ringing", { status: "missed", note: "the owner was away" })) continue
          this.setWaiting(call.id, null)
          this.deps.log?.(`[calls] ${call.id} from ${call.agentId} missed: the owner was away`)
          await this.notice(call, this.missedTitle(call), undefined, { callId: call.id, state: "missed", since: now })
        } else if ((await this.presence()).phone.reachable) {
          await this.release(call, "phone", "the owner opened the phone app")
        }
      } else if (call.status === "ringing" && call.ringingSince !== null && now - call.ringingSince >= ringFor) {
        // endedAt: when it stopped ringing, which starts the pause after a missed call (#2854).
        if (!this.deps.store.transition(call.id, "ringing", { status: "missed", ringingSince: null, endedAt: now, note: this.waiting.has(call.id) ? "widget busy" : "not answered" })) continue
        this.deps.log?.(`[calls] ${call.id} from ${call.agentId} missed`)
        await this.notice(call, this.missedTitle(call), undefined, call.kind === "voice" ? { callId: call.id, state: "missed", since: now } : undefined)
      } else if (call.status === "answered" && call.answeredAt !== null && now - call.answeredAt >= talkFor) {
        const over = this.deps.store.transition(call.id, "answered", { status: "ended", endedAt: now, note: NO_HANGUP_NOTE })
        if (!over) continue
        this.left(over)
        this.deps.log?.(`[calls] ${call.id} from ${call.agentId} ended: no hang-up in ${this.deps.config().maxCallMinutes} min`)
      } else if (call.status === "later" && call.ringAgainAt !== null && now >= call.ringAgainAt) {
        const again = this.deps.store.transition(call.id, "later", {
          status: "ringing", ringingSince: now, ringAgainAt: null, ...(call.note === HANGUP_PAUSE_NOTE || call.note === MISSED_PAUSE_NOTE || call.note === QUIET_NOTE ? { note: null } : {}),
        })
        if (!again) continue
        // A wait from before the snooze does not carry over.
        this.setWaiting(call.id, null)
        await this.ring(again)
      }
    }
  }

  /** The owner picked up, or tapped Show. Returns the call and, for a
   *  voice call, the opener for /ask. */
  answer(id: string): CallResult & { opener?: string } {
    const call = this.deps.store.get(id)
    if (!call) return unknown(id)
    const answered = this.deps.store.transition(id, "ringing", { status: "answered", answeredAt: this.now(), ringingSince: null })
    if (!answered) return { ok: false, status: 409, error: `call is ${this.deps.store.get(id)?.status}, not ringing` }
    this.deps.log?.(`[calls] ${id} answered (${call.agentId})`)
    if (answered.kind === "camera") return { ok: true, call: answered }
    const opener = this.openerOf(answered)
    if (answered.origin === "callback") {
      try { this.deps.callbackAnswered?.(answered) } catch (e: any) { this.deps.log?.(`[calls] ${id}: could not mark its requests told: ${e?.message ?? e}`) }
    }
    return { ok: true, call: answered, opener }
  }

  /**
   * The opener of a voice call the owner has just answered, for a live talk
   * that opens on it (/voice/live?call=<id>): the orb and the phone answer
   * with /calls/:id/answer, then open the live talk, and the agent speaks
   * first there, so the owner can cut in as on a talk they started
   * (req-01M8R223P80M9HCC81BYYAEPJ1). Null when the call is not a voice
   * call in progress.
   */
  liveOpener(id: string): { agentId: string; opener: string } | null {
    const call = this.deps.store.get(id)
    if (!call || call.kind !== "voice" || call.status !== "answered") return null
    return { agentId: call.agentId, opener: this.openerOf(call) }
  }

  private openerOf(call: Call): string {
    return openerPrompt(call, this.briefsOf(call))
  }

  /** A call-back's one line per request it is about; none for other calls. */
  private briefsOf(call: Call): string[] {
    if (call.origin !== "callback") return []
    const briefs: string[] = []
    for (const ref of call.about ?? []) {
      if (!this.isLive(ref)) continue
      try {
        const b = this.deps.callbackBrief?.(ref)
        if (b) briefs.push(b)
      } catch { /* a brief that fails leaves the reason */ }
    }
    return briefs
  }

  decline(id: string): CallResult {
    const call = this.deps.store.get(id)
    if (!call) return unknown(id)
    const declined = this.deps.store.transition(id, ["ringing", "later"], { status: "declined", endedAt: this.now(), ringingSince: null, ringAgainAt: null })
    return declined ? { ok: true, call: declined } : { ok: false, status: 409, error: `call is ${this.deps.store.get(id)?.status}` }
  }

  /** "Call back in N min": it rings again then. */
  later(id: string, minutes?: unknown): CallResult {
    const call = this.deps.store.get(id)
    if (!call) return unknown(id)
    const n = minutes === undefined ? LATER_DEFAULT_MINUTES : Number(minutes)
    if (!Number.isInteger(n) || n < 1 || n > LATER_MAX_MINUTES) {
      return { ok: false, status: 400, error: `minutes must be a whole number from 1 to ${LATER_MAX_MINUTES}` }
    }
    const later = this.deps.store.transition(id, "ringing", { status: "later", ringingSince: null, ringAgainAt: this.now() + n * 60_000 })
    return later ? { ok: true, call: later } : { ok: false, status: 409, error: `call is ${this.deps.store.get(id)?.status}, not ringing` }
  }

  /** End an answered call. The summary is written in the background;
   *  `summarized` settles when it is filed (tests wait on it). */
  hangup(id: string, where?: { channel: string; chatId: string }): CallResult & { summarized?: Promise<void> } {
    const call = this.deps.store.get(id)
    if (!call) return unknown(id)
    // Answered on the phone (#1605): the conversation it had there is the
    // one the agent summarises.
    const session = where && call.kind === "voice" ? { channel: where.channel, chatId: where.chatId } : {}
    const ended = this.deps.store.transition(id, "answered", { status: "ended", endedAt: this.now(), ...session })
    if (!ended) return { ok: false, status: 409, error: `call is ${call.status}, not answered` }
    this.left(ended)
    this.deps.log?.(`[calls] ${id} ended (${call.agentId})`)
    const summarize = this.deps.summarize
    // What the agent saw is already its answer; only a voice call is summarised.
    if (ended.kind === "camera" || !this.deps.config().summary || !summarize) return { ok: true, call: ended }
    const summarized = (async () => {
      try {
        const text = (await summarize(ended))?.trim()
        if (!text) return
        const done = this.deps.store.update(id, { summary: text })!
        this.deps.file?.(done, text)
      } catch (e: any) {
        this.deps.log?.(`[calls] summary for ${id} failed: ${e?.message ?? e}`)
      }
    })()
    return { ok: true, call: ended, summarized }
  }

  /** A camera ask ends when the share ends; no summary. Only an answered
   *  ask ends this way, so a stop before Show leaves it ringing. */
  endCamera(id: string, note?: string): boolean {
    const call = this.deps.store.get(id)
    if (!call || call.kind !== "camera") return false
    const ended = this.deps.store.transition(id, "answered", { status: "ended", endedAt: this.now(), note: note ?? null })
    if (ended) {
      this.left(ended)
      this.deps.log?.(`[calls] ${id} ended (${call.agentId}): ${note ?? "share over"}`)
    }
    return !!ended
  }

  /** An answered call ended: the `calls` signal source says so on this
   *  node's signal hub (#1892 phase 3). Never throws. */
  private left(call: Call): void {
    try {
      const s = callEndedSignal(call, this.now())
      if (s) publishSignal(s)
    } catch { /* a signal never breaks a call */ }
  }

  get(id: string): Call | undefined { return this.deps.store.get(id) }

  list(opts: Parameters<CallStore["list"]>[0] = {}): Call[] { return this.deps.store.list(opts) }
}

/** A notice that is a call on the phone (#1605). `since`: when this ring
 *  started, so each ring is its own item for the told-the-owner record. */
export interface PhoneRing {
  callId: string
  state: RingState
  since: number
  /** It rings on the widget too: no banner or sound on this computer. */
  widget?: boolean
}

/** How a call reached the owner: on the widget, through notify, waiting
 *  for a busy widget, said in an open live talk with the same agent
 *  (#2854), or not at all (held as missed). */
export type Rang = "widget" | "notify" | "waiting" | "in-talk" | false

/** What `callback` did: rang (or waits for a busy widget), joined a
 *  call-back still ringing, kept as missed with a notice (Focus, another
 *  call, the hourly limit), or nothing (already called, unknown agent). */
export type CallbackOutcome =
  | { placed: "rang"; rang: Rang; call: Call }
  | { placed: "joined" | "held"; call: Call; rang?: Rang }
  | { placed: "skipped"; why: string }

/** A call-back's notice title, by the state its request reached. */
export function callbackTitle(state: CallbackRef["state"]): string {
  return state === "done" ? "your request is done" : state === "waiting_owner" ? "your request waits on you"
    : state === "reopened" ? "your request is not done after all" : "your request needs you"
}

/** A call-back's reason: the state, then the request's headline. */
export function callbackReason(state: CallbackRef["state"], headline: string): string {
  const lead = state === "done" ? "Done" : state === "waiting_owner" ? "Waits on you" : state === "reopened" ? "Not done after all" : "Needs you"
  const text = `${lead}: ${headline.replace(/\s+/g, " ").trim()}`
  return text.length > REASON_MAX ? `${text.slice(0, REASON_MAX - 1)}…` : text
}

/** Why the Mac reads away, in a few words. */
function macWhy(mac: Presence["mac"]): string {
  return mac.locked ? "locked" : `no input for ${ago((mac.idleSeconds ?? 0) * 1000, "")}`
}

/** "2 min ago", "40 s ago". */
function ago(ms: number, suffix = " ago"): string {
  const s = Math.max(0, Math.round(ms / 1000))
  return s < 60 ? `${s} s${suffix}` : `${Math.round(s / 60)} min${suffix}`
}

/** The note on a call its caller withdrew. */
export const CANCELLED_NOTE = "withdrawn by the caller"

/** What the caller reads when its call waits for a busy owner. Times are
 *  in the host's time zone (or `timeZone`), and say which one. */
export function busyText(busy: BusyInfo, now: number = Date.now(), timeZone?: string): string {
  const at = (ms: number) => `${new Date(ms).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false, timeZoneName: "short", timeZone })} (in ${Math.max(1, Math.round((ms - now) / 60_000))} min)`
  const why = busy.why === "call" ? `The owner is busy in another call${busy.with ? ` (with ${busy.with})` : ""}.`
    : busy.why === "ringing" ? `The owner is busy: another call${busy.with ? ` (from ${busy.with})` : ""} is ringing.`
    : busy.why === "talk" ? `The owner is busy in a live talk${busy.with ? ` with ${busy.with}` : ""}.`
    : busy.why === "away" ? "The owner is away from the Mac and has not used the phone app lately."
    : "The owner is busy on the voice widget."
  if (busy.why === "away") {
    return `${why} They were told you are calling, and why. Your call waits and rings by itself when they are back at the Mac or open the phone app: do not call again. ` +
      `It waits until ${at(busy.waitsUntil)} at most, then counts as a missed call.`
  }
  return `${why} They were told you are calling, and why. Your call waits and rings by itself as soon as they are free: do not call again. ` +
    (busy.remindAt !== null ? `Still busy at ${at(busy.remindAt)}, they are told again that you are waiting. ` : "") +
    `It waits until ${at(busy.waitsUntil)} at most, then counts as a missed call.`
}

const unknown = (id: string): CallResult => ({ ok: false, status: 404, error: `No such call: ${id}` })
