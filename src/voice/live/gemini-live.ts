// --- Gemini Live Duplex: a full-duplex voice session on Google's Live Interactions API (#3449) ---
//
// One WebSocket to wss://generativelanguage.googleapis.com/v1beta/interactions/live,
// with the same face as QwenLive so a LiveSession can run on either. Event
// names are from aistudio.google.com/docs/live-api/live-interactions and
// /duplex (read 2026-12-17); the docs show the SDK, so the raw wrapper
// ({"event_type": …}) is read off their event examples.
//
// What Duplex 1 does differently from Qwen, and how it is met here:
//   - work is handed over as a function call (hand_over); its result goes
//     back as the function_result. Calls are async: the voice keeps talking.
//   - it takes no text turns mid-talk, so words for it with no open call
//     (a call to relay, a task we handed over ourselves) wait as news, and
//     the voice hears them by calling task_news.
//   - it sends no "interrupted" event: a cut-in is seen from the person's
//     first interim words (cutIn), so the orb drops its queue at once.
//   - it needs audio all the time: silence is sent while the mic is quiet,
//     or the session ends after 60 s.
//   - the person comes first (#3510): while they talk, and until the voice
//     has answered them, the agent's updates are held, never dropped, then
//     given whole on the next task_news call.
//
// The key is sent only in the x-goog-api-key header of the upgrade. It is
// never logged, and every error message is passed through mask() first.

import type { Delegation, QwenLiveEvents, WsFactory, WsLike } from "./qwen-live"
import { defaultWs, LIVE_INSTRUCTIONS } from "./qwen-live"

export const GEMINI_LIVE_URL = "wss://generativelanguage.googleapis.com/v1beta/interactions/live"
export const GEMINI_LIVE_DUPLEX_MODEL = "gemini-live-duplex-1"
export const GEMINI_LIVE_MODEL = "gemini-live-1"
/** The voice Gemini speaks when none is picked (the docs' default). */
export const GEMINI_DEFAULT_VOICE = "Fola"

export interface GeminiLiveConfig {
  apiKey: string
  model: string
  instructions?: string
  voice?: string
}

export class GeminiLiveError extends Error {
  constructor(message: string, readonly kind: "auth" | "rate" | "config" | "network" | "server") { super(message) }
}

/** What the voice is told on top of the talk's own instructions. */
export const GEMINI_TOOL_RULES =
  "To hand a task over, call hand_over with the user's request in full; its result comes back as the call's answer. " +
  "When you told the user something is still running, or after a pause, call task_news to hear what came in since. " +
  "While a hand_over call has not returned, keep calling task_news: each answer is the agent's newest steps as it works. " +
  "Tell the user each one in a few words, then call task_news again. " +
  "The user comes first: when they speak, stop and answer them, then go back to calling task_news; their updates are kept for you meanwhile."

const OPEN_MS = 10_000
/** Silence sent while the mic is quiet: 250 ms of 16 kHz PCM16 every 250 ms
 *  (the docs ask for audio every 100–500 ms). */
const KEEPALIVE_MS = 250
const SILENCE = Buffer.alloc(16_000 * 2 * KEEPALIVE_MS / 1000)
/** Longest a task_news call waits for news before it answers "nothing yet"
 *  (the docs: keep calls under 15–20 s). */
const NEWS_WAIT_MS = 12_000
/** More updates than this in one task_news answer are given whole, with a
 *  word to sum them up (#3510: queued, never dropped). */
const SUM_UP_OVER = 6
/** The person's words heard this recently: they are still talking (#3510). */
const OWNER_TALKING_MS = 800
/** The voice quiet this long after answering the person: their turn is over. */
const ANSWER_DONE_MS = 1_200
/** Longest the agent's updates wait for the person's turn to end: a voice
 *  that never answers must not hold them forever. */
const OWNER_HOLD_MAX_MS = 8_000
/** The voice's audio: 24 kHz 16-bit mono PCM, 48 bytes per ms of speech. */
const PCM_BYTES_PER_MS = 48

const TOOLS = [
  {
    type: "function", name: "hand_over",
    description: "Hand real work to the agent's own run: something to do, or a fact you do not already know from the talk or your memory. " +
      "The run sees and acts on the user's screen (look, point, click, type, keys, open apps and pages, play games): hand every screen request over here.",
    parameters: { type: "object", properties: { task: { type: "string", description: "The user's request, in full." } }, required: ["task"] },
  },
  {
    type: "function", name: "task_news",
    description: "Hear what the agent sent since: more of a result, or a message for the user.",
    parameters: { type: "object", properties: {} },
  },
]

export class GeminiLive {
  readonly label = "Gemini Live"
  /** One result per task: the whole answer goes as the call's answer. */
  readonly wholeAnswer = true
  /** Results go back at once: calls are async, so the voice picks when to
   *  say them. Its audio has almost no gaps, so waiting for a quiet floor
   *  held every result 60 s (#3476, live-483c846a). */
  readonly ownsFloor = true
  private ws: WsLike | null = null
  private closedReason: string | null = null
  private done = false
  private openedAt = 0
  private lastAudioAt = 0
  private keepalive: ReturnType<typeof setInterval> | null = null
  /** hand_over calls not answered yet: call id to when it was made. */
  private calls = new Map<string, number>()
  /** Words for the voice with no call to answer; task_news reads them.
   *  Nothing is dropped (#3510): many are given whole, to sum up. */
  private news: string[] = []
  /** The person's turn (#3510): when it began (0: none), when their last
   *  words came, and when the voice last spoke after them. */
  private ownerSince = 0
  private ownerAt = 0
  private answeredAt = 0
  /** When the voice's audio sent so far ends playing. */
  private voiceUntil = 0
  /** Results of calls made before the person spoke, held for their turn. */
  private heldResults: Array<{ callId: string; content: string }> = []
  /** A task_news call waiting for news. */
  private newsCall: { id: string; timer: ReturnType<typeof setTimeout> } | null = null

  constructor(private cfg: GeminiLiveConfig, private on: QwenLiveEvents = {}, private makeWs: WsFactory = defaultWs, private now: () => number = Date.now) {}

  open(): Promise<void> {
    const ws = this.makeWs(GEMINI_LIVE_URL, { "x-goog-api-key": this.cfg.apiKey })
    // Gemini sends its events as binary frames: read them as bytes, not Blobs.
    ;(ws as { binaryType?: string }).binaryType = "arraybuffer"
    this.ws = ws
    return new Promise((resolve, reject) => {
      let settled = false
      const fail = (e: GeminiLiveError) => { if (!settled) { settled = true; clearTimeout(timer); reject(e) } }
      const timer = setTimeout(() => { fail(new GeminiLiveError("Gemini Live did not answer within 10 seconds.", "network")); this.close() }, OPEN_MS)
      ws.onopen = () => ws.send(JSON.stringify({
        event_type: "interaction.create",
        model: this.cfg.model || GEMINI_LIVE_DUPLEX_MODEL,
        store: false,
        system_instruction: `${this.cfg.instructions || LIVE_INSTRUCTIONS}\n\n${GEMINI_TOOL_RULES}`,
        tools: TOOLS,
        generation_config: {
          thinking_level: "low",
          // A one-element list: the live endpoint rejects the flat { voice } object (checked 2026-12-17).
          speech_config: [{ voice: this.cfg.voice || GEMINI_DEFAULT_VOICE }],
          audio_config: { input_stream: "audio/pcm;rate=16000" },
        },
      }))
      ws.onerror = () => fail(new GeminiLiveError("Could not reach Gemini Live.", "network"))
      ws.onclose = (e) => {
        const why = this.mask(e?.reason || "")
        if (!settled) {
          fail(e?.code === 1008 || /401|403|unauthori|forbidden|api.?key|permission/i.test(why)
            ? new GeminiLiveError("Gemini Live refused the key.", "auth")
            : new GeminiLiveError(`Gemini Live closed before the session started${why ? `: ${why}` : ""}.`, "network"))
          return
        }
        this.finish("connection_lost")
      }
      ws.onmessage = (m) => {
        const ev = parse(m.data)
        if (!ev) return
        const type = ev.event_type ?? ev.type
        if (!settled && (type === "interaction.created" || type === "interaction.connected")) {
          settled = true; clearTimeout(timer)
          this.openedAt = this.now()
          this.startKeepalive()
          resolve()
          return
        }
        if (type === "error") {
          const err = errorOf(ev, (s) => this.mask(s))
          if (!settled) { fail(err); this.close(); return }
          this.on.error?.(err.message)
          if (err.kind === "rate" || err.kind === "server") { this.closedReason ??= err.kind === "rate" ? "rate_limited" : "server_error"; this.close() }
          return
        }
        this.handle(type, ev)
      }
    })
  }

  /** 16 kHz mono PCM16LE from the microphone. */
  sendAudio(pcm16k: Buffer): void {
    this.lastAudioAt = this.now()
    this.send({ event_type: "input.audio.append", data: pcm16k.toString("base64") })
  }

  /** A task's result: the answer of its hand_over call, else news. */
  sendResult(callId: string, content: string): void {
    const madeAt = this.calls.get(callId)
    if (madeAt === undefined) { this.addNews(content); return }
    this.calls.delete(callId)
    // Work handed over before the person spoke waits for their turn; the
    // answer to their own words goes at once.
    if (this.ownerTurn() && madeAt < this.ownerSince) { this.heldResults.push({ callId, content }); return }
    this.sendHandOver(callId, content)
  }

  private sendHandOver(callId: string, content: string): void {
    this.send({ event_type: "function_result", call_id: callId, name: "hand_over", is_error: false, result: content })
  }

  /** Words with no call to answer: Duplex takes no text turns, so they wait for task_news. */
  sendCommentary(content: string): void { this.addNews(content) }
  sendText(content: string): void { this.addNews(content) }

  /** A step of running work (#3476): news at once, answering a waiting
   *  task_news call unless the person is talking (#3510). */
  sendProgress(content: string): void { this.addNews(content) }

  close(): void {
    if (!this.ws) return
    this.closedReason ??= "close_requested"
    this.stopTimers()
    try { this.send({ event_type: "interaction.disconnect" }); this.ws.close(1000) } catch { /* already gone */ }
  }

  get isOpen(): boolean { return !!this.ws && this.ws.readyState === 1 && !this.closedReason }

  private handle(type: string, ev: any): void {
    switch (type) {
      case "output.audio.append":
        if (typeof ev.data === "string") { const pcm = Buffer.from(ev.data, "base64"); this.voiced(pcm.length); this.on.audio?.(pcm) }
        break
      case "output.transcript.delta": {
        // Interim words are guesses that the final ones repeat, but the
        // person's first ones are the earliest sign of a cut-in: the voice
        // runs 2–3 s ahead, so the orb's queue must go now, not at the end.
        if (ev.transcription_type === "interim") { if (ev.source === "user") { this.ownerSpoke(); this.on.cutIn?.() } break }
        if (typeof ev.text !== "string") break
        if (ev.source === "user") { this.ownerSpoke(); this.on.userSpeech?.(ev.text) }
        else { this.voiced(0); this.on.voiceSpeech?.(ev.text) }
        break
      }
      case "function_call":
        this.call(String(ev.call_id ?? ""), String(ev.name ?? ""), ev.arguments)
        break
      case "interaction.status_update":
        this.on.usage?.(Math.round((this.now() - this.openedAt) / 1000))
        if (ev.status === "failed") { this.closedReason ??= "server_error"; this.close() }
        break
      case "interaction.requires_reconnection":
        this.closedReason ??= "connection_lost"; this.close()
        break
      case "interaction.completed":
      case "interaction.cancelled":
        this.closedReason ??= "remote_hangup"
        break
    }
  }

  private call(id: string, name: string, args: unknown): void {
    if (!id) return
    if (name === "task_news") {
      if (this.news.length && !this.ownerTurn()) { this.answerNews(id); return }
      if (this.newsCall) this.answerNews(this.newsCall.id)
      const timer = setTimeout(() => this.answerNews(id), NEWS_WAIT_MS)
      timer.unref?.()
      this.newsCall = { id, timer }
      return
    }
    const a = typeof args === "string" ? parse(args) ?? { task: args } : (args ?? {}) as Record<string, unknown>
    const task = String((a as any).task ?? "").trim()
    this.calls.set(id, this.now())
    // A hand-over after the person's words is the voice answering them.
    this.voiced(0)
    const d: Delegation = { id, summary: task, context: "" }
    this.on.delegation?.(d)
  }

  private addNews(content: string): void {
    this.news.push(content)
    if (this.newsCall && !this.ownerTurn()) this.answerNews(this.newsCall.id)
  }

  private answerNews(id: string): void {
    if (this.newsCall?.id === id) { clearTimeout(this.newsCall.timer); this.newsCall = null }
    // The person is talking: the news stays for the next call.
    const result = this.ownerTurn()
      ? "The user is talking: answer them first. The agent's updates are kept for your next task_news call."
      : this.news.length ? newsText(this.news.splice(0)) : "Nothing new yet."
    this.send({ event_type: "function_result", call_id: id, name: "task_news", is_error: false, result })
  }

  /** The person's words, interim or final: their turn starts or goes on. */
  private ownerSpoke(): void {
    const at = this.now()
    if (!this.ownerSince) this.ownerSince = at
    this.ownerAt = at
    this.answeredAt = 0
  }

  /** The voice speaks (or hands over) after the person's words: it is answering them. */
  private voiced(bytes: number): void {
    const at = this.now()
    this.voiceUntil = Math.max(this.voiceUntil, at) + bytes / PCM_BYTES_PER_MS
    if (this.ownerSince && at >= this.ownerAt) this.answeredAt = at
  }

  /** True while the person's turn holds the agent's updates (#3510): they
   *  are talking, or the voice has not finished answering them. Ends the
   *  turn, and lets what was held go, once it is over. */
  private ownerTurn(): boolean {
    if (!this.ownerSince) return false
    const at = this.now()
    if (at - this.ownerAt < OWNER_TALKING_MS) return true
    const answered = this.answeredAt > 0 && at - this.answeredAt >= ANSWER_DONE_MS && at >= this.voiceUntil
    if (!answered && at - this.ownerAt < OWNER_HOLD_MAX_MS) return true
    this.endOwnerTurn(answered)
    return false
  }

  private endOwnerTurn(answered: boolean): void {
    this.ownerSince = 0
    this.answeredAt = 0
    const results = this.heldResults.splice(0)
    const held = results.length + this.news.length
    if (held) this.on.note?.(`held ${held} update(s) while the person spoke; ${answered ? "the voice answered them" : "the hold ran out"}, they go now`)
    for (const r of results) this.sendHandOver(r.callId, r.content)
    if (this.newsCall && this.news.length) this.answerNews(this.newsCall.id)
  }

  private startKeepalive(): void {
    this.lastAudioAt = this.now()
    this.keepalive = setInterval(() => {
      if (this.now() - this.lastAudioAt >= KEEPALIVE_MS) this.send({ event_type: "input.audio.append", data: SILENCE.toString("base64") })
      // The person's turn ends on the clock too, so held updates go.
      this.ownerTurn()
    }, KEEPALIVE_MS)
    this.keepalive.unref?.()
  }

  private stopTimers(): void {
    if (this.keepalive) clearInterval(this.keepalive)
    this.keepalive = null
    if (this.newsCall) clearTimeout(this.newsCall.timer)
    this.newsCall = null
  }

  private finish(fallback: string): void {
    if (this.done) return
    this.done = true
    this.stopTimers()
    if (this.openedAt) this.on.usage?.(Math.round((this.now() - this.openedAt) / 1000))
    this.on.closed?.(this.closedReason ?? fallback)
  }

  private send(ev: Record<string, unknown>): void {
    if (this.ws?.readyState === 1) this.ws.send(JSON.stringify(ev))
  }

  private mask(s: string): string {
    return this.cfg.apiKey ? s.split(this.cfg.apiKey).join("[key]") : s
  }
}

/** The news for one task_news answer: every update, oldest first, repeats
 *  counted; many are marked to sum up (#3510: none dropped). */
export function newsText(items: string[]): string {
  const lines: string[] = []
  let last = "", times = 0
  const flush = () => { if (times) lines.push(times > 1 ? `${last} (${times} times)` : last) }
  for (const t of items) {
    if (t === last) { times++; continue }
    flush(); last = t; times = 1
  }
  flush()
  const text = lines.join(" ")
  return items.length > SUM_UP_OVER ? `${items.length} updates since you last asked, oldest first; sum them up in a sentence or two: ${text}` : text
}

function parse(data: unknown): any {
  try { return JSON.parse(typeof data === "string" ? data : Buffer.from(data as ArrayBuffer).toString("utf8")) } catch { return null }
}

function errorOf(ev: any, mask: (s: string) => string): GeminiLiveError {
  const code = String(ev.error?.code ?? "")
  const msg = mask(String(ev.error?.message ?? "unknown error"))
  if (/resource_exhausted|rate|quota|429/i.test(code + " " + msg)) return new GeminiLiveError("Gemini Live is at its request limit. Try again in a minute.", "rate")
  if (/unauthenticated|permission|api.?key|401|403/i.test(code + " " + msg)) return new GeminiLiveError("Gemini Live refused the key.", "auth")
  if (/invalid_argument|400|not.?found|404/i.test(code)) return new GeminiLiveError(`Gemini Live refused the settings: ${msg}`, "config")
  return new GeminiLiveError(`Gemini Live failed: ${msg}`, "server")
}
