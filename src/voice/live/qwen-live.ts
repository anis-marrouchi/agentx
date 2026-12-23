// --- Qwen Live: the upstream full-duplex voice session (#2796 PR 2) ---
//
// One WebSocket to Model Studio's Live endpoint, in client mode: the voice
// model talks with the person, and when it needs work done it hands the
// task to us (session.delegation.created). We run it as an agent run and
// send the result back (session.commentary.append); the voice then tells
// the person, without the talk stopping. Event names are from the Live
// reference (help.aliyun.com/en/model-studio/qwen-audio-live-client-events
// and -server-events, read 2026-11-30).
//
// The key is sent only in the Authorization header of the upgrade. It is
// never logged, and every error message is passed through mask() first.

import { WebSocket } from "ws"
import type { QwenLiveRegion } from "@/voice/live-settings"

export interface QwenLiveConfig {
  apiKey: string
  workspace: string
  region: QwenLiveRegion
  model: string
  /** Who the voice is and what was said before (context.ts); the
   *  generic LIVE_INSTRUCTIONS when left out (the Settings test). */
  instructions?: string
  /** The Qwen voice that speaks (voice-live-wiring.ts liveVoiceOf); left
   *  out, Qwen's own default. */
  voice?: string
  /** The voice model named in session.update (#2859, Settings › Voice);
   *  left out, QWEN_LIVE_VOICE_MODEL. */
  voiceModel?: string
}

/** The WebSocket the client needs: Node 22's global one fits. */
export interface WsLike {
  readyState: number
  send(data: string): void
  close(code?: number, reason?: string): void
  onopen: ((e: unknown) => void) | null
  onmessage: ((e: { data: unknown }) => void) | null
  onerror: ((e: unknown) => void) | null
  onclose: ((e: { code: number; reason: string }) => void) | null
  /** Drops the connection without waiting for the other side. */
  terminate?(): void
}
export type WsFactory = (url: string, headers: Record<string, string>) => WsLike

export const defaultWs: WsFactory = (url, headers) =>
  new (globalThis as any).WebSocket(url, { headers }) as WsLike

/** Qwen's own socket: Node's global one cannot be dropped, and Qwen never
 *  answers the close of a session it refused. Each such socket stayed open and
 *  counted, until every new talk was refused with
 *  Throttling.ConcurrentConnectionQuota (#3767). A refused upgrade (a wrong
 *  key) is told as a close, as the global one does. */
export const qwenWs: WsFactory = (url, headers) => {
  const ws = new WebSocket(url, { headers })
  const like = ws as unknown as WsLike
  ws.on("unexpected-response", (req, res) => {
    req.destroy()
    like.onclose?.({ code: 1008, reason: `${res.statusCode} ${res.statusMessage ?? ""}`.trim() })
  })
  return like
}
/** How long Qwen has to answer our close before the socket is dropped. */
const CLOSE_MS = 2_000

export interface Delegation { id: string; summary: string; context: string }

/** What kind of outbound message Qwen refused (#3775). */
export type QwenSentKind = "text" | "result" | "commentary" | "screen"

/** A message Qwen refused (#3775), handed back to the talk, which alone decides
 *  when it goes again: the engine cannot see when Qwen's reply is over. */
export interface QwenRefused {
  kind: QwenSentKind
  /** Task id (delegation id, guard task id, or screen call id), when known. */
  task?: string
  content: string
  /** Qwen's error message (key masked). */
  reason: string
  /** The delegation is closed: Qwen never takes this id again, so the result
   *  must go another way. False when Qwen is only busy with its reply. */
  closed: boolean
  /** How many times this message was refused, this time included. */
  tries: number
  /** Sends the same message once more. */
  resend: () => void
}

export interface QwenLiveEvents {
  audio?: (pcm24k: Buffer) => void
  /** The person's words as heard: the first one while the voice talks means a cut-in. */
  userSpeech?: (text: string, standIn?: { standIn: true; heardAt: number }) => void
  /** The person started speaking, before their words are final (Gemini Live, #3449). */
  cutIn?: () => void
  /** The voice's own words as it says them. */
  voiceSpeech?: (text: string) => void
  delegation?: (d: Delegation) => void
  /** Seconds of audio billed so far in this session. */
  usage?: (seconds: number) => void
  closed?: (reason: string) => void
  /** An error Live sent after the session opened, key masked. */
  error?: (message: string) => void
  /** A line for the talk's log: what the engine saw that is no error (#3476). */
  note?: (message: string) => void
  /** A tracked message was refused (#3775): the talk holds it until Qwen
   *  finishes its reply, or sends it another way. */
  refused?: (info: QwenRefused) => void
  /** Qwen started or finished a reply (`response.created` / `response.done`, #3775). */
  replyStart?: () => void
  replyDone?: () => void
  /** The voice passes a question or an instruction to the running work
   *  (Gemini Live's tell_run, #3565): what to tell the voice back. */
  toRun?: (message: string) => Promise<string>
  /** A direct screen action (the screen tool: Gemini #3590, Qwen #3756): done
   *  on the Mac with no run; what to tell the voice once it returned. Qwen is
   *  offered the tool only when this is set. */
  screen?: (command: string) => Promise<string>
  /** Whether handed-over work still runs, the session's own hand-overs
   *  included (#3476): an empty task_news answer says so. */
  working?: () => boolean
}

/** Why a session could not open, in words a person can act on. */
export class QwenLiveError extends Error {
  constructor(message: string, readonly kind: "auth" | "rate" | "billing" | "config" | "network" | "server", readonly code = "", readonly detail = "") { super(message) }
}

export function qwenLiveUrl(c: Pick<QwenLiveConfig, "workspace" | "region" | "model">): string {
  return `wss://${c.workspace}.${c.region}.maas.aliyuncs.com/api-ws/v1/live?model=${encodeURIComponent(c.model)}`
}

/** What the voice is told about itself, and that it hands work over. */
export const LIVE_INSTRUCTIONS =
  "You are the voice of the user's AgentX assistant. Keep replies short and spoken. " +
  "Hand every real question or request over as a task at once: anything about their agents, work, files, issues, status or the web, anything to see or do on their screen, and anything you are not sure of. Never say you cannot see or act on the screen: the task does it. While a task runs, say only a few words that you are on it. " +
  "When a task's result arrives, tell it plainly; a result can come in parts, tell each new part without repeating. Never invent figures or status."

/** Direct screen actions (#3756), after the talk's own instructions, which
 *  say to hand every screen request over. */
export const QWEN_SCREEN_RULE =
  "There is one exception to handing screen requests over: for one short screen command (click a control by its name, type exact words, scroll, press a key, next tab, open or switch to an app, minimize or close the window), call the screen tool with the user's words instead, and hand nothing over for it. " +
  "Say it is done only when the tool's answer says so. When the answer says it is no quick screen action, hand the request over as a task at once."

/** The screen tool's answer for words that are no quick screen action. */
export const QWEN_NOT_A_SCREEN_ACTION = "Not a quick screen action, and nothing was done: hand it over as a task now."

/** The screen tool's answer when the person has not asked for anything new (#3775). */
export const QWEN_NO_NEW_REQUEST = "Nothing was done: the user has not asked for anything new. Do not hand this over as a task."

const SCREEN_TOOL = {
  type: "function", name: "screen",
  description: "Do one quick screen action on the user's Mac at once: click a button, link or field by its name, type exact words where the cursor is, " +
    "scroll, press a key (back, next tab, reload, arrows), open or switch to an app, minimize, close or maximize the window, copy, paste, undo. " +
    "Its answer comes when it is done. One call per action. Anything else on the screen is a task to hand over.",
  parameters: { type: "object", properties: { command: { type: "string", description: "The screen command in the user's words, e.g. 'click Submit', 'type hello world', 'scroll down'." } }, required: ["command"] },
}

const OPEN_MS = 10_000
/** Qwen's words for a result on a delegation it has closed (talk live-ca68d407,
 *  #3775). It has the same code as a busy refusal, so only the words tell. */
const DELEGATION_CLOSED = /delegation is closed/i
/** How many of our own messages are told apart from the person's words. */
const OWN_KEPT = 200

/**
 * The voice model inside a Live session. session.update must name it
 * (without it Live answers "Invalid client event"), and the endpoint
 * accepts only qwen-audio-3.1-realtime-flash or
 * qwen-audio-4.0-realtime-preview here, not the URL's qwen-audio-3.1-live
 * (live endpoint's own error, 2026-11-30). 3.1 flash is Anis's 3.1 pick;
 * the 4.0 preview failed at TTS setup with the provider's GPU out of memory.
 */
export const QWEN_LIVE_VOICE_MODEL = "qwen-audio-3.1-realtime-flash"
/** The turn mode each voice model takes (#3767). 3.1 flash refuses "duplex"
 *  ("does not support the requested turn mode"); the 4.0 real-time preview
 *  refuses "server_vad" ("Unsupported value", talk live-ec26754c) and takes
 *  "duplex", as its docs say:
 *  https://help.aliyun.com/en/model-studio/qwen-audio-live-client-events */
export const qwenTurnMode = (model: string): "duplex" | "server_vad" =>
  model.startsWith("qwen-audio-4.0-") ? "duplex" : "server_vad"

/** The voices the 4.0 real-time preview takes, from the page above. It refuses
 *  every 3.1 voice ("Unsupported value 'daniel' for 'session.voice'", talk
 *  live-846233f7), and the page does not say which are men's or women's. */
export const QWEN_40_VOICES = ["zhixia", "yunshu", "xiaoman", "wanfeng", "qingyou", "poxiao", "maiya", "wulong", "xuesong"]

/** The voice to send: a 3.1 voice is left out on 4.0, so its default speaks
 *  and the talk opens; a 4.0 voice is left out on 3.1 (#3767). */
export const qwenVoiceFor = (model: string, voice?: string): string | undefined =>
  voice && model.startsWith("qwen-audio-4.0-") === QWEN_40_VOICES.includes(voice) ? voice : undefined

let seq = 0
/** session.update and session.close need a non-empty event_id (max 128 chars). */
const eventId = (): string => `evt_${Date.now().toString(36)}_${(++seq).toString(36)}`

export class QwenLive {
  private ws: WsLike | null = null
  /** Why it ended, once known: the server's session.closed reason, ours, or an error. */
  private closedReason: string | null = null
  private done = false
  /** Messages sent, by event id: a refusal names the one it is about (#3597, #3775). */
  private sent = new Map<string, { kind: QwenSentKind; task?: string; content: string; event: Record<string, unknown>; tries: number }>()

  /** What we sent for the voice to tell: Qwen lists it as the person's words (#3740). */
  private own: string[] = []
  /** Tool calls taken: Live says to run each at most once per call_id. */
  private calls = new Set<string>()

  constructor(private cfg: QwenLiveConfig, private on: QwenLiveEvents = {}, private makeWs: WsFactory = qwenWs) {}

  /** Connect and configure. Resolves once the session is set up. */
  open(): Promise<void> {
    const model = this.cfg.voiceModel || QWEN_LIVE_VOICE_MODEL
    const voice = qwenVoiceFor(model, this.cfg.voice)
    const ws = this.makeWs(qwenLiveUrl(this.cfg), { Authorization: `Bearer ${this.cfg.apiKey}` })
    this.ws = ws
    return new Promise((resolve, reject) => {
      let settled = false
      const fail = (e: QwenLiveError) => { if (!settled) { settled = true; clearTimeout(timer); reject(e) } }
      const timer = setTimeout(() => { fail(new QwenLiveError("Qwen Live did not answer within 10 seconds.", "network")); this.close() }, OPEN_MS)
      ws.onopen = () => ws.send(JSON.stringify({
        type: "session.update",
        event_id: eventId(),
        session: {
          model,
          instructions: `${this.cfg.instructions || LIVE_INSTRUCTIONS}${this.on.screen ? `\n\n${QWEN_SCREEN_RULE}` : ""}`,
          ...(voice ? { voice } : {}),
          turn_detection: { type: qwenTurnMode(model) },
          input_audio_format: "pcm",
          output_audio_format: "pcm",
          delegation: { type: "client" },
          ...(this.on.screen ? { tools: [SCREEN_TOOL] } : {}),
        },
      }))
      ws.onerror = () => fail(new QwenLiveError("Could not reach Qwen Live. Check the workspace and region.", "network"))
      ws.onclose = (e) => {
        const why = this.mask(e?.reason || "")
        if (!settled) {
          // The upgrade's 401/403 (a wrong key) reaches a WebSocket client only as a close.
          fail(e?.code === 1008 || /401|403|unauthori|forbidden|apikey|api key/i.test(why)
            ? new QwenLiveError("Qwen Live refused the key. Check it is from the same region.", "auth")
            : new QwenLiveError(`Qwen Live closed before the session started${why ? `: ${why}` : ""}.`, "network"))
          return
        }
        this.finish("connection_lost")
      }
      ws.onmessage = (m) => {
        const ev = parse(m.data)
        if (!ev) return
        if (!settled && (ev.type === "session.updated" || ev.type === "session.created")) {
          if (ev.type === "session.updated") { settled = true; clearTimeout(timer); resolve() }
          return
        }
        if (ev.type === "error") {
          if (settled && this.refusal(ev)) return
          const eid = typeof ev.error?.event_id === "string" ? ev.error.event_id : ""
          const tracked = settled && eid ? this.sent.get(eid) : undefined
          if (tracked) this.sent.delete(eid)
          const err = errorOf(ev, (s) => this.mask(s), settled)
          // The provider's own words, kept: the spoken line only says what we made of them (#3797).
          this.on.note?.(`provider error ${err.kind}: code "${err.code}", message "${err.detail}"`)
          if (!settled) { fail(err); this.close(); return }
          if (tracked) {
            const label = sentLabel(tracked)
            const msg = this.mask(String(ev.error?.message ?? "unknown error"))
            this.on.note?.(`refused ${label}: ${msg}`)
            this.on.error?.(tracked.task ? `Qwen Live refused ${label}: ${msg}` : err.message)
          } else {
            this.on.error?.(err.message)
          }
          // A client error keeps the connection open; a server error ends it.
          if (err.kind === "rate" || err.kind === "server") { this.closedReason ??= err.kind === "rate" ? "rate_limited" : "server_error"; this.close() }
          if (err.kind === "billing") { this.closedReason ??= "no_balance"; this.close() }
          return
        }
        this.handle(ev)
      }
    })
  }

  /** 16 kHz mono PCM16LE from the microphone. */
  sendAudio(pcm16k: Buffer): void {
    this.send({ type: "session.input_audio.append", audio: pcm16k.toString("base64") })
  }

  /** A task's result, for the voice to tell. */
  sendResult(delegationId: string, content: string): void {
    this.keepOwn(content)
    this.sendTracked("result", content, { type: "session.commentary.append", delegation_id: delegationId, content }, delegationId)
  }

  /** More for the voice to tell, with no task id: Qwen takes one result per
   *  task, and refuses a second append on the same id (CONFLICT, live
   *  endpoint 12-01), but takes and tells one without an id. */
  sendCommentary(content: string, task?: string): void {
    this.keepOwn(content)
    this.sendTracked("commentary", content, { type: "session.commentary.append", content }, task)
  }

  /** Words for the voice to answer, as a message in the talk. A result of a
   *  task Qwen never handed over goes this way: commentary without a
   *  delegation id is taken and never said, and a made-up id is refused
   *  with CONFLICT (live endpoint 12-03); this one is said. */
  sendText(content: string, task?: string): void {
    this.keepOwn(content)
    this.sendTracked("text", content, { type: "session.item.create", item: { type: "message", role: "user", content: [{ type: "input_text", text: content }] } }, task)
  }

  private keepOwn(content: string): void {
    this.own.push(content)
    if (this.own.length > OWN_KEPT) this.own.shift()
  }

  private sendTracked(kind: QwenSentKind, content: string, event: Record<string, unknown>, task?: string, tries = 0): string {
    const id = this.send(event)
    this.sent.set(id, { kind, task, content, event, tries })
    if (this.sent.size > OWN_KEPT) {
      const oldest = this.sent.keys().next().value
      if (oldest !== undefined) this.sent.delete(oldest)
    }
    return id
  }

  /** Qwen refuses a message (invalid_value) that comes while it makes up its
   *  own reply, after the person's words and before its first one, and takes
   *  the same message once that is over (live endpoint 12-22, #3597). It
   *  refuses a result on a closed delegation with the same code, for good.
   *  Nothing is sent again from here: that is the talk's to time (#3775). */
  private refusal(ev: any): boolean {
    const eid = typeof ev.error?.event_id === "string" ? ev.error.event_id : ""
    const t = ev.error?.code === "invalid_value" && eid ? this.sent.get(eid) : undefined
    if (!t) return false
    this.sent.delete(eid)
    const reason = this.mask(String(ev.error?.message ?? "unknown error"))
    const tries = t.tries + 1
    this.on.note?.(`refused ${sentLabel(t)} (${tries}): ${reason}`)
    this.on.refused?.({
      kind: t.kind, task: t.task, content: t.content, reason, tries,
      closed: t.kind === "result" && DELEGATION_CLOSED.test(reason),
      resend: () => { if (this.isOpen) this.sendTracked(t.kind, t.content, t.event, t.task, tries) },
    })
    return true
  }

  close(): void {
    if (!this.ws) return
    this.closedReason ??= "close_requested"
    const ws = this.ws
    try { this.send({ type: "session.close" }); ws.close(1000) } catch { /* already gone */ }
    setTimeout(() => { if (ws.readyState !== 3) ws.terminate?.() }, CLOSE_MS).unref?.()
  }

  get isOpen(): boolean { return !!this.ws && this.ws.readyState === 1 && !this.closedReason }

  private handle(ev: any): void {
    switch (ev.type) {
      case "session.output_audio.delta":
        if (typeof ev.delta === "string") this.on.audio?.(Buffer.from(ev.delta, "base64"))
        break
      case "session.input_transcript.delta":
        if (typeof ev.delta === "string") this.on.userSpeech?.(ev.delta)
        break
      case "session.output_transcript.delta":
        if (typeof ev.delta === "string") this.on.voiceSpeech?.(ev.delta)
        break
      case "session.delegation.created":
        if (ev.delegation_id) this.on.delegation?.({ id: String(ev.delegation_id), summary: String(ev.summary ?? ""), context: contextText(ev.context, this.own) })
        break
      case "session.event":
        // The voice model's own events come wrapped; a call is whole once its item is done.
        if (ev.event?.type === "response.output_item.done" && ev.event.item?.type === "function_call") this.call(ev.event.item)
        else if (ev.event?.type === "response.created") this.on.replyStart?.()
        else if (ev.event?.type === "response.done") this.on.replyDone?.()
        break
      case "response.created":
      case "session.response.created":
        this.on.replyStart?.()
        break
      case "response.done":
      case "session.response.done":
        this.on.replyDone?.()
        break
      case "session.usage.updated":
        if (typeof ev.usage?.seconds === "number") this.on.usage?.(ev.usage.seconds)
        break
      case "session.closed":
        this.closedReason = String(ev.reason ?? "closed")
        break
    }
  }

  private call(item: any): void {
    const callId = String(item.call_id ?? "")
    if (!callId || this.calls.has(callId)) return
    this.calls.add(callId)
    // The voice tells the output by itself: nothing more to send.
    const answer = (output: string) => {
      this.keepOwn(output)
      this.sendTracked("screen", output, { type: "session.item.create", item: { type: "function_call_output", call_id: callId, output } }, callId)
    }
    const command = String(parse(item.arguments)?.command ?? "").trim()
    if (item.name !== "screen" || !this.on.screen) { answer(QWEN_NOT_A_SCREEN_ACTION); return }
    if (!command) { answer("Nothing was done: say the screen command."); return }
    this.on.screen(command).then(answer, (e) => answer(`Could not do it: ${e instanceof Error ? e.message : String(e)}`))
  }

  private finish(fallback: string): void {
    if (this.done) return
    this.done = true
    this.on.closed?.(this.closedReason ?? fallback)
  }

  private send(ev: Record<string, unknown>): string {
    const event_id = eventId()
    if (this.ws?.readyState === 1) this.ws.send(JSON.stringify({ ...ev, event_id }))
    return event_id
  }

  /** Takes the key out of any text before it is shown or logged. */
  private mask(s: string): string {
    return this.cfg.apiKey ? s.split(this.cfg.apiKey).join("[key]") : s
  }
}

/** A delegation's context as text. Live sends an object ({summary,
 *  messages:[{role, content}]}, live endpoint 12-03), which String() made
 *  "[object Object]"; its summary and the person's own words are kept.
 *  `own` is what AgentX sent: Qwen lists it under the person's role too, and
 *  it must not reach the agent as their words (#3740). */
export function contextText(ctx: unknown, own: readonly string[] = []): string {
  if (typeof ctx === "string") return ctx
  if (!ctx || typeof ctx !== "object") return ""
  const c = ctx as { summary?: unknown; messages?: Array<{ role?: unknown; content?: unknown }> }
  const words = (Array.isArray(c.messages) ? c.messages : [])
    .filter((m) => m?.role === "user" && typeof m.content === "string" && m.content.trim())
    .map((m) => withoutOwn(String(m.content), own))
    .filter(Boolean)
  return [typeof c.summary === "string" ? c.summary.trim() : "", words.length ? `The user said: ${words.join(" ")}` : ""]
    .filter(Boolean).join("\n")
}

/** Our text shorter than this is taken out only as a whole message: the
 *  person can say "Done." too. */
const OWN_MIN_CHARS = 20

/** A message of the person without the text AgentX sent; line breaks may differ. */
function withoutOwn(message: string, own: readonly string[]): string {
  const flat = (s: string) => s.replace(/\s+/g, " ").trim()
  let left = flat(message)
  // The longest first: one text can hold another.
  for (const o of own.map(flat).sort((a, b) => b.length - a.length)) {
    if (left === o) return ""
    if (o.length >= OWN_MIN_CHARS) left = flat(left.split(o).join(" "))
  }
  return left
}

function sentLabel(t: { kind: QwenSentKind; task?: string }): string {
  return t.task ? `${t.kind} for task ${t.task}` : `${t.kind} message`
}

function parse(data: unknown): any {
  try { return JSON.parse(typeof data === "string" ? data : Buffer.from(data as ArrayBuffer).toString("utf8")) } catch { return null }
}

/** A request limit is recognised by documented codes or the HTTP status only
 *  (#3797): a message that merely contains "limit" or "quota" is not one, and
 *  an unpaid account is its own case. The provider's code and message stay on
 *  the error, for the log. */
const RATE_CODES = /^(?:Throttling(?:\.\w+)?|RateLimit\w*|rate_limit(?:_exceeded)?|too_many_requests|limit_requests|429)$/i
const BILLING_CODES = /^(?:Arrearage|AccountOverdue\w*|Overdue\w*|InsufficientBalance\w*|insufficient_(?:quota|balance|funds)|BillingNotActivated\w*|NoBalance\w*)$/i

export function errorOf(ev: any, mask: (s: string) => string, opened: boolean): QwenLiveError {
  const code = String(ev.error?.code ?? "")
  const msg = mask(String(ev.error?.message ?? "unknown error"))
  const status = String(ev.error?.status ?? ev.status ?? "")
  if (/ConcurrentConnection/i.test(code)) return new QwenLiveError("Qwen Live has too many talks open at once. Close one, or try again in a minute.", "rate", code, msg)
  if (BILLING_CODES.test(code)) return new QwenLiveError("Qwen Live refused: the account has no balance. Add credit and try again.", "billing", code, msg)
  if (RATE_CODES.test(code) || status === "429") return new QwenLiveError("Qwen Live is at its request limit. Try again in a minute.", "rate", code, msg)
  if (/auth|api.?key|forbidden|401|403/i.test(code) || /^(?:401|403)$/.test(status)) return new QwenLiveError("Qwen Live refused the key. Check it is from the same region.", "auth", code, msg)
  if (ev.error?.type === "invalid_request_error") return new QwenLiveError(`Qwen Live refused ${opened ? "a message" : "the settings"}: ${msg}`, "config", code, msg)
  return new QwenLiveError(`Qwen Live failed: ${msg}`, "server", code, msg)
}
