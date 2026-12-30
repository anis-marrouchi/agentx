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
//     the voice hears them by calling task_news. When it does not call, a
//     short spoken cue in its input asks it to (#3476).
//   - a result is taken only on a call that is still open (a second one is
//     refused), so a hand_over call stays open until its result.
//   - it sends no "interrupted" event: a cut-in is seen from the person's
//     first interim words (cutIn), so the orb drops its queue at once.
//   - it needs audio all the time: silence is sent while the mic is quiet,
//     or the session ends after 60 s.
//
// The key is sent only in the x-goog-api-key header of the upgrade. It is
// never logged, and every error message is passed through mask() first.

import type { Delegation, QwenLiveEvents, WsFactory, WsLike } from "./qwen-live"
import { defaultWs, LIVE_INSTRUCTIONS } from "./qwen-live"
import { NEWS_CUE } from "./news-cue"
import { endReasonOf, liveCloseKind, liveErrorKind, maskKeys, rawClose, rawError, type LiveErrorKind } from "./provider-error"

/** Payload when Gemini misses a task_news cue and the short fallback takes over (#3779). */
export interface MissedCuePayload {
  newest: { text: string; task?: string; at: number }
  older: Array<{ text: string; task?: string; at: number }>
  waitedMs: number
  cues: number
}

export interface GeminiLiveEvents extends QwenLiveEvents {
  /** Looks through the camera the owner shares (#3429): the newest picture,
   *  or why there is none. Only offered when the talk can look. */
  camera?: () => Promise<{ answer: string; png?: Buffer }>
  /** Fired when a finished answer still waits CUE_FALLBACK_MS after a cue (#3779). */
  missedCue?: (payload: MissedCuePayload) => void
  /** Fired when older waiting answers are merged behind a newer one, so the session can keep them in the chat (#3779). */
  mergedOlder?: (older: Array<{ text: string; task?: string }>) => void
}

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
  /** The front window is streamed into the talk (#3624): the voice is told it sees it. */
  screen?: boolean
  /** How long after Cue 1 before the missed-cue fallback runs (#3779). */
  cueFallbackMs?: number
}

export class GeminiLiveError extends Error {
  constructor(message: string, readonly kind: LiveErrorKind) { super(message) }
}

/** What the voice is told on top of the talk's own instructions. */
export const GEMINI_TOOL_RULES =
  "To hand a task over, call hand_over with the user's request in full; its result comes back as the call's answer, however long the work takes. " +
  "When a result comes, as that answer or in a task_news answer, tell the user what it says right away, in your own words, and never say that you are still waiting for it. " +
  "When task_news brings more than one result, tell the newest result first; briefly summarize older results after, or skip them if the user has moved on. " +
  "Say that you are still waiting or checking at most once per task; after that say nothing about it until its result comes, and once a result has arrived never say you are still working on it or waiting for confirmation. " +
  "The words \"Call task news now\" are a signal from the system, not the user: never answer or mention them, call task_news at once without a word, then tell the user what it brings. " +
  "When you told the user something is still running, or after a pause, call task_news to hear what came in since. " +
  "For a short screen command (click a control by its name, type exact words, scroll, an arrow key, next tab, open or switch to an app, minimize or close the window), call screen with the user's words, " +
  "and say it is done only when its answer says so; when it answers that it is no quick screen action, call hand_over instead. " +
  "While a hand_over call has not returned, keep calling task_news: each answer is the agent's newest steps as it works. " +
  "Tell the user each one in a few words, then call task_news again. " +
  "The user always comes first: when they speak, stop telling steps and answer them, then go back to task_news. " +
  "Each update starts with the time it reached you. When the user asks what is going on, what the agent did or found, or what you received and when, " +
  "call received and answer only from it, with its times: never guess or invent a step, a result or a time it does not show. " +
  "When the user asks you to look at something through the camera (what is in my hand, how many fingers, what do you see), call camera, then say what the picture shows; if it answers that no camera is shared, tell the user to start the camera on their phone. " +
  "To ask the running work a question or give it a new instruction while it works, call tell_run; its answer comes back as news."

/** The line the voice gets when it sees the front window live (#3624). */
export const GEMINI_SCREEN_RULE =
  "You see the user's front window live: a new picture comes about once a second while it changes. " +
  "After a screen action, say what you see now; never take or ask for an extra screenshot just to check that an action worked."

/** The screen tool's answer for words that are no quick screen action (#3590). */
export const NOT_A_SCREEN_ACTION = "Not a quick screen action: hand it over with hand_over."

/** Before the result of a request that was already done. */
export const ALREADY_ANSWERED = "This was already handed over and done; its result was sent to you. Say it only if you have not yet: "

const OPEN_MS = 10_000
/** Silence sent while the mic is quiet: 250 ms of 16 kHz PCM16 every 250 ms
 *  (the docs ask for audio every 100–500 ms). */
const KEEPALIVE_MS = 250
const SILENCE = Buffer.alloc(16_000 * 2 * KEEPALIVE_MS / 1000)
/** Longest a task_news call waits for news before it answers "nothing yet"
 *  (the docs: keep calls under 15–20 s). */
const NEWS_WAIT_MS = 12_000
/** While the person has the floor or work runs, the call stays open this long
 *  instead: closed early, Gemini did not call again and the answers waited
 *  (live-95e667c7, #3476). Calls open up to 87 s were still taken. */
const NEWS_OPEN_MAX_MS = 60_000
/** News that is not a step (an answer, a relayed call) with no task_news call
 *  to take it: Gemini gets this long to call by itself, then hears the cue
 *  (#3476). In live-ab8430e8 it did not call for 80 s. */
export const CUE_GRACE_MS = 1_500
/** The cue waits for the voice to have said nothing this long (its audio has
 *  no gaps, its words do), but no longer than CUE_WAIT_MAX_MS. */
const CUE_PAUSE_MS = 1_500
const CUE_WAIT_MAX_MS = 5_000
/** "Call task news now", said twice 0.3 s apart: said once after a long
 *  silence, Gemini let it pass on real talks (2026-12-22). */
const CUE = Buffer.concat([NEWS_CUE, Buffer.alloc(9_600), NEWS_CUE])
/** The cue goes out again after this. Gemini called about 5 s after a cue;
 *  a 3 s gap only used them up. */
export const CUE_AGAIN_MS = 8_000
/** After CUES_FAST cues with no new answer it goes out this rarely, but it
 *  never stops: in live-95e667c7 it did, and 20 answers were never told. */
const CUES_FAST = 3
export const CUE_SLOW_MS = 30_000
/** If Gemini still has not called task_news this long after Cue 1, the short
 *  fallback delivers the newest answer directly instead of waiting 15–56 s (#3779). */
export const CUE_FALLBACK_MS = 6_000
/** Opens the answers that go along on another call's answer (#3476). */
export const ALSO_NEWS = "Also not told to the user yet, from earlier work: "
/** The cue's own transcript comes back as the person's words, 1–4 s after it
 *  was sent; words like it are the cue's for this long. */
const CUE_HEARD_MS = 8_000
/** One word like the cue's waits this long for the next: they came at most
 *  0.5 s apart on a real talk (2026-12-22). */
const CUE_WORD_MS = 1_500
/** A task_news answer with nothing new while handed-over work runs (#3620). */
export const STILL_RUNNING_NEWS = "Nothing new yet; the work is still running. Say nothing about it to the user, and call task_news again."
/** A task_news answer while the person has the floor (#3510). */
export const HELD_NEWS = "The user is talking: answer them first. The agent's updates are kept for your next task_news call."
/** Before the answer the fallback already spoke, in a task_news answer (#3783). */
export const TOLD_DIRECT = "That work is finished and the user already heard this answer. Do not repeat it or say it is still running: "
/** Updates kept for the received tool (#3565), and how many it gives back. */
const RECEIVED_KEPT = 200
const RECEIVED_SHOWN = 40
/** Longest one update in the received tool's answer. */
const RECEIVED_LINE_MAX = 400
/** The received tool's answer when nothing came in yet. */
export const NOTHING_RECEIVED = "Nothing has reached you from the agent in this talk yet."
/** Steps of running work said one by one in a task_news answer (#3476);
 *  older ones are summed up in one line with their counts, never dropped (#3510). */
const STEPS_KEPT = 6

const TOOLS = [
  {
    type: "function", name: "hand_over",
    description: "Hand real work to the agent's own run: something to do, or a fact you do not already know from the talk or your memory. " +
      "The run sees and acts on the user's screen (look, point, click, type, keys, open apps and pages, play games): hand every screen request over here, except one quick screen command (such as 'click Submit' or 'type hello'), which goes to screen.",
    parameters: { type: "object", properties: { task: { type: "string", description: "The user's request, in full." } }, required: ["task"] },
  },
  {
    type: "function", name: "screen",
    description: "Do a quick screen action on the user's Mac at once, with no run: click a button, link or field by its name, type exact words where the cursor is, " +
      "minimize, close, maximize or fullscreen the window, " +
      "open or switch to an app, scroll (a little, a page, to the top), press a key (back, forward, next tab, reload, arrows, " +
      "or keys by name such as 'command shift 4'), select all, copy, cut, paste, undo, redo. One call per action; its answer comes when it is done. " +
      "For anything else on the screen, use hand_over.",
    parameters: { type: "object", properties: { command: { type: "string", description: "The screen command in the user's words, e.g. 'click Submit', 'type hello world', 'scroll down', 'open Safari'." } }, required: ["command"] },
  },
  {
    type: "function", name: "camera",
    description: "Look through the camera the user is sharing from their phone, right now: one picture. Its answer says when there is none.",
    parameters: { type: "object", properties: {} },
  },
  {
    type: "function", name: "task_news",
    description: "Hear what the agent sent since: more of a result, or a message for the user.",
    parameters: { type: "object", properties: {} },
  },
  {
    type: "function", name: "received",
    description: "Everything the agent sent you in this talk, oldest first, each with the time it reached you: its steps, what each found, results and other runs that finished. " +
      "Answer what is going on, what was done or found, and what you received and when only from this.",
    parameters: { type: "object", properties: {} },
  },
  {
    type: "function", name: "tell_run",
    description: "Pass a question or a new instruction to the work running now (handed over with hand_over). It reads it after its current step; its answer comes back as news.",
    parameters: { type: "object", properties: { message: { type: "string", description: "The question or instruction, in full." } }, required: ["message"] },
  },
]

/** A time of day as the voice says it: 14:05:09, local time. */
export function clockOf(at: number): string {
  const d = new Date(at)
  return [d.getHours(), d.getMinutes(), d.getSeconds()].map((n) => String(n).padStart(2, "0")).join(":")
}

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
  /** hand_over calls not answered yet, by call id. Each stays open until its
   *  result: Gemini said results that came 19 to 87 s after the call (5 of 5
   *  real runs, 2026-12-22, #3476), and refuses one on an answered call. */
  private calls = new Set<string>()
  /** Words for the voice with no call to answer; task_news reads them.
   *  Steps of running work (#3476) are marked, so older ones can be summed up.
   *  `sent` is called once they really went to Gemini. */
  private news: Array<{ text: string; step?: boolean; at?: number; task?: string; sent?: () => void }> = []
  /** Tasks whose finished answer already arrived: late steps for them are ignored (#3779). */
  private finishedTasks = new Set<string>()
  /** What is left to send of the cue, when it last started, and how often it
   *  was said for the news waiting now (#3476). */
  private cueLeft: Buffer = Buffer.alloc(0)
  private cueAt = 0
  /** When the last cue started, kept across queue drains for CUE_HEARD_MS echo filtering. */
  private cueEchoAt = 0
  private cues = 0
  /** Final words heard so far that can be the cue's, and when the last came. */
  private cueWords = ""
  private cueWordAt = 0
  /** When the voice last said a word. */
  private wordAt = 0
  /** Every update the voice was given in this talk, with its time (#3565):
   *  the received tool answers from it, so the voice never invents one. */
  private received: Array<{ at: number; text: string }> = []
  /** A task_news call waiting for news. */
  private newsCall: { id: string; timer: ReturnType<typeof setTimeout>; at: number } | null = null
  /** The person has the floor (#3510): results and news wait, so the voice
   *  answers them first. Set by the session; no held result is dropped,
   *  only a task's older steps (#3476). */
  private held = false
  private heldResults: Array<{ callId: string; content: string; sent?: () => void }> = []
  /** Calls open when the person started speaking: their results wait. A
   *  call made since is the voice's answer to the person, so it goes. */
  private heldCalls = new Set<string>()
  /** Nobody hears Gemini now: results of every call wait, a call made since too (#3783). */
  private heldAll = false
  /** An answer the fallback spoke, for Gemini's next task_news call (#3783). */
  private toldDirect = ""

  constructor(private cfg: GeminiLiveConfig, private on: GeminiLiveEvents = {}, private makeWs: WsFactory = defaultWs, private now: () => number = Date.now) {}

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
        system_instruction: `${this.cfg.instructions || LIVE_INSTRUCTIONS}\n\n${GEMINI_TOOL_RULES}${this.cfg.screen ? `\n${GEMINI_SCREEN_RULE}` : ""}`,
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
          if (!this.closedReason) this.on.note?.(rawClose(e, (t) => this.mask(t)))
          fail(liveCloseKind(why) === "billing" ? new GeminiLiveError(NO_BALANCE, "billing") : e?.code === 1008 || /401|403|unauthori|forbidden|api.?key|permission/i.test(why)
            ? new GeminiLiveError("Gemini Live refused the key.", "auth")
            : new GeminiLiveError(`Gemini Live closed before the session started${why ? `: ${why}` : ""}.`, "network"))
          return
        }
        if (!this.closedReason) this.on.note?.(rawClose(e, (t) => this.mask(t)))
        this.finish(endReasonOf(liveCloseKind(why)) ?? "connection_lost")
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
          this.on.note?.(rawError(ev.error, (t) => this.mask(t)))
          if (!settled) { fail(err); this.close(); return }
          this.on.error?.(err.message)
          const reason = endReasonOf(err.kind)
          // Told at once, not when the socket has gone: the talk can open a new one (#3797).
          if (reason) { this.closedReason ??= reason; this.close(); this.finish(reason) }
          return
        }
        this.handle(type, ev)
      }
    })
  }

  /** 16 kHz mono PCM16LE from the microphone. */
  sendAudio(pcm16k: Buffer): void {
    this.lastAudioAt = this.now()
    this.send({ event_type: "input.audio.append", data: this.withCue(pcm16k).toString("base64") })
  }

  /** One whole JPEG frame of the front window (#3624). The docs' shape:
   *  {event_type, mime_type, data} with the JPEG in base64. */
  sendVideo(img: Buffer, mime = "image/jpeg"): void {
    this.send({ event_type: "input.video.append", mime_type: mime, data: img.toString("base64") })
  }

  /** A task's result: the answer of its hand_over call, else news. True
   *  when it went to the voice now, as that call's answer (#3666). `sent` is
   *  called when it goes, now or later (#3476). */
  sendResult(callId: string, content: string, sent?: () => void, task?: string): boolean {
    const id = task ?? callId
    if (!this.calls.has(callId)) { this.addNews(content, sent, task); return false }
    if (this.held && (this.heldAll || this.heldCalls.has(callId))) { this.heldResults.push({ callId, content, sent }); return false }
    this.finishedTasks.add(id)
    this.dropSteps(id)
    this.calls.delete(callId)
    this.keep(`Result of the work: ${content}`)
    this.reply(callId, "hand_over", content)
    sent?.()
    return true
  }

  /** Words with no call to answer: Duplex takes no text turns, so they wait for task_news. */
  sendCommentary(content: string, sent?: () => void, task?: string): void { this.addNews(content, sent, task) }
  sendText(content: string, sent?: () => void, task?: string): void { this.addNews(content, sent, task) }

  /** Answers a hand_over call with what still waits as news of this task, so
   *  it is not told twice (#3476). False when nothing waits. */
  sendWaiting(callId: string, task: string): boolean {
    const mine = this.news.filter((n) => !n.step && n.task === task)
    if (!mine.length) return false
    this.news = this.news.filter((n) => !mine.includes(n))
    this.sendResult(callId, mine.map((n) => n.text).join(" "), () => { for (const n of mine) n.sent?.() })
    return true
  }

  /** A step of running work (#3476): news at once, answering a waiting
   *  task_news call unless the person has the floor. Ignored if that task
   *  already finished (#3779). */
  sendProgress(content: string, task?: string): void {
    if (task && this.finishedTasks.has(task)) return
    this.news.push({ text: content, step: true, at: this.now(), task })
    this.keep(content)
    if (this.newsCall && !this.held) this.answerNews(this.newsCall.id)
  }

  /** Whether any finished (non-step) answer is waiting for Gemini (#3779). */
  hasWaitingAnswer(): boolean {
    return this.news.some((n) => !n.step)
  }

  /** Immediately delivers waiting answers via an open task_news call, the
   *  missed-cue fallback, or an immediate cue when no fallback handler is wired (#3779). */
  deliverNow(): "news" | "fallback" | "cue" | false {
    if (this.held || !this.news.some((n) => !n.step)) return false
    if (this.newsCall) { this.answerNews(this.newsCall.id); return "news" }
    if (this.on.missedCue) return this.runFallback() ? "fallback" : false
    if (!this.cueLeft.length) {
      const at = this.now()
      this.cues++
      this.cueAt = at
      this.cueEchoAt = at
      this.cueLeft = CUE
      this.cueWords = ""
      this.on.note?.(`stale working line cut: immediate cue ${this.cues} sent`)
      return "cue"
    }
    return false
  }

  /** The person is hearing this answer from the fallback, not from Gemini:
   *  its next task_news call says so (#3783). */
  toldByFallback(answer: string): void { this.toldDirect = answer }

  /** Drops the steps not told yet of a task that ended or was stopped
   *  (#3476, live-25cfd3e1: 8, 14 and 18 held steps replayed up to 45 s
   *  late): its result or the stop says where it stands. Returns how many. */
  dropSteps(task: string): number {
    const before = this.news.length
    this.news = this.news.filter((n) => !(n.step && n.task === task))
    return before - this.news.length
  }

  /** The person speaks (#3510, the owner 12-18: "she gives priority to me"):
   *  while held, no result or news reaches the voice, so it answers the
   *  person instead of the agent's steps. On release everything held goes
   *  at once, but of each task's steps only the newest: the older ones are
   *  stale by then (#3476). The counts come back for the log. `all`: the
   *  missed-cue fallback speaks, so nothing at all goes to Gemini (#3783);
   *  the person speaking over it makes it a hold for them. */
  hold(on: boolean, all = false): { steps: number; other: number; dropped: number } {
    const counts = { steps: this.news.filter((n) => n.step).length, other: this.news.filter((n) => !n.step).length + this.heldResults.length, dropped: 0 }
    if (on === this.held && (!on || all === this.heldAll)) return counts
    this.held = on
    this.heldAll = on && all
    this.heldCalls = on ? new Set(this.calls) : new Set()
    // The person speaks over the cue: the rest of it is not said (#3476).
    if (on) { this.cueLeft = Buffer.alloc(0); return counts }
    const newest = new Map<string | undefined, object>()
    for (const n of this.news) if (n.step) newest.set(n.task, n)
    const kept = this.news.filter((n) => !n.step || newest.get(n.task) === n)
    counts.dropped = this.news.length - kept.length
    counts.steps -= counts.dropped
    this.news = kept
    if (this.newsCall && this.news.length) this.answerNews(this.newsCall.id)
    for (const r of this.heldResults.splice(0)) this.sendResult(r.callId, r.content, r.sent)
    return counts
  }

  /** Results still held when the talk ends: never sent to the voice, so
   *  the session hands them on another way (#3510). */
  takeHeld(): string[] {
    return this.heldResults.splice(0).map((r) => r.content)
  }

  /** Everything not yet given to Gemini, for the connection that replaces
   *  this one (#3797): held results, and news no task_news call took. */
  takeUntold(): Array<{ text: string; task?: string; sent?: () => void }> {
    return [
      ...this.heldResults.splice(0).map((r) => ({ text: r.content, sent: r.sent })),
      ...this.news.splice(0).filter((n) => !n.step).map((n) => ({ text: n.text, task: n.task, sent: n.sent })),
    ]
  }

  close(): void {
    if (!this.ws) return
    this.closedReason ??= "close_requested"
    this.stopTimers()
    try { this.send({ event_type: "interaction.disconnect" }); this.ws.close(1000) } catch { /* already gone */ }
  }

  get isOpen(): boolean { return !!this.ws && this.ws.readyState === 1 && !this.closedReason }

  /** The person's newest interim words, kept until final ones replace them.
   *  In talk live-483c846a no final words ever came, so every turn was
   *  logged `heard ""` (#3476): the voice's first sign of an answer now
   *  stands in for the missing final words. */
  private interim = ""
  /** When the last interim words came: the nearest the log has to the end of speech. */
  private interimAt = 0
  /** Event shapes already noted, so each is logged once (words never). */
  private seen = new Set<string>()
  /** Whose words each transcript holds. Gemini names the source only on
   *  `output.transcript.start`, not on its deltas (#3533). */
  private sources = new Map<string, string>()

  private handle(type: string, ev: any): void {
    if (type === "output.transcript.start" && ev.transcript_id != null && ev.source) this.sources.set(String(ev.transcript_id), String(ev.source))
    if (type === "output.transcript.delta" && !ev.source && ev.transcript_id != null) {
      const source = this.sources.get(String(ev.transcript_id))
      if (source) ev = { ...ev, source }
    }
    this.note(type, ev)
    if (type === "output.transcript.delta" && ev.source === "user" && this.cueEchoAt && this.now() - this.cueEchoAt < CUE_HEARD_MS) {
      // Final words come one at a time ("Call", " task", " news"), so they are
      // read together with the cue's words before them.
      const final = ev.transcription_type !== "interim"
      const text = (final ? this.cueWords : "") + String(ev.text ?? "")
      const rest = cueRest(text)
      // Only the cue's own words: nobody spoke (#3476).
      if (rest === "") { if (final && text) { this.cueWords = text; this.cueWordAt = this.now() } return }
      if (final) this.cueWords = ""
      ev = { ...ev, text: rest ?? text }
    }
    switch (type) {
      case "output.audio.append":
        this.answering()
        if (typeof ev.data === "string") this.on.audio?.(Buffer.from(ev.data, "base64"))
        break
      case "output.transcript.delta": {
        // Interim words are guesses that the final ones repeat, but the
        // person's first ones are the earliest sign of a cut-in: the voice
        // runs 2–3 s ahead, so the orb's queue must go now, not at the end.
        if (ev.transcription_type === "interim") {
          if (ev.source === "user") { if (typeof ev.text === "string" && ev.text) { this.interim = ev.text; this.interimAt = this.now() } this.on.cutIn?.() }
          break
        }
        if (typeof ev.text !== "string") break
        // An empty final event says nothing: it must not drop the interim words.
        if (ev.source === "user") { if (ev.text) { this.interim = ""; this.on.userSpeech?.(ev.text) } }
        else { this.wordAt = this.now(); this.answering(); this.on.voiceSpeech?.(ev.text) }
        break
      }
      case "function_call":
        this.answering()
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

  /** The voice starts answering: interim words of the person with no final
   *  ones after them are the best record of what was asked. */
  private answering(): void {
    if (!this.interim) return
    const words = this.interim
    this.interim = ""
    this.on.note?.("no final words from the person: used the last interim words")
    this.on.userSpeech?.(words, { standIn: true, heardAt: this.interimAt })
  }

  /** Logs each kind of event once with its field names (never the words or
   *  the audio), so what Gemini really sends can be read from the log. */
  private note(type: string, ev: any): void {
    if (type === "output.audio.append") return
    const shape = `${type}${ev.source ? `/${ev.source}` : ""}${ev.transcription_type ? `/${ev.transcription_type}` : ""}`
    if (this.seen.has(shape)) return
    this.seen.add(shape)
    const keys = Object.keys(ev).filter((k) => k !== "data" && k !== "text").join(",")
    this.on.note?.(`first event ${shape} (fields: ${keys})`)
  }

  private call(id: string, name: string, args: unknown): void {
    if (!id) return
    if (name === "received") {
      const shown = this.received.slice(-RECEIVED_SHOWN)
      const skipped = this.received.length - shown.length
      const result = shown.length
        ? `${skipped ? `(${skipped} earlier updates not shown.) ` : ""}${shown.map((r) => `[${clockOf(r.at)}] ${r.text}`).join("\n")}\nNow: ${clockOf(this.now())}.`
        : NOTHING_RECEIVED
      this.send({ event_type: "function_result", call_id: id, name, is_error: false, result })
      return
    }
    if (name === "tell_run") {
      const a = typeof args === "string" ? parse(args) ?? { message: args } : (args ?? {}) as Record<string, unknown>
      const message = String((a as any).message ?? "").trim()
      const answer = (r: string) => this.reply(id, name, r)
      if (!message) { answer("Say what to tell the run."); return }
      if (!this.on.toRun) { answer("The running work cannot take messages in this talk."); return }
      this.on.toRun(message).then(answer, () => answer("Could not reach the running work."))
      return
    }
    if (name === "screen") {
      const a = typeof args === "string" ? parse(args) ?? { command: args } : (args ?? {}) as Record<string, unknown>
      const command = String((a as any).command ?? "").trim()
      const answer = (r: string) => this.reply(id, name, r)
      if (!command) { answer("Say the screen command."); return }
      if (!this.on.screen) { answer(NOT_A_SCREEN_ACTION); return }
      this.on.screen(command).then(answer, (e) => answer(`Could not do it: ${e instanceof Error ? e.message : String(e)}`))
      return
    }
    if (name === "camera") {
      const answer = (r: string) => this.reply(id, name, r)
      if (!this.on.camera) { answer("No camera is shared in this talk."); return }
      this.on.camera().then((r) => {
        if (r.png) this.sendVideo(r.png, "image/png")
        answer(r.answer)
      }, (e) => answer(`No picture: ${e instanceof Error ? e.message : String(e)}`))
      return
    }
    if (name === "task_news") {
      if (this.news.length && !this.held) { this.answerNews(id); return }
      if (this.newsCall) this.answerNews(this.newsCall.id)
      this.newsCall = { id, timer: this.newsTimer(id), at: this.now() }
      return
    }
    const a = typeof args === "string" ? parse(args) ?? { task: args } : (args ?? {}) as Record<string, unknown>
    const task = String((a as any).task ?? "").trim()
    this.calls.add(id)
    const d: Delegation = { id, summary: task, context: "" }
    this.on.delegation?.(d)
  }

  /** Answers a task_news call that got no news: after NEWS_WAIT_MS, or while
   *  the person speaks or work runs, after NEWS_OPEN_MAX_MS (#3476). */
  private newsTimer(id: string): ReturnType<typeof setTimeout> {
    const timer = setTimeout(() => {
      const call = this.newsCall
      if (call?.id !== id) return
      if ((this.held || this.working()) && this.now() - call.at + NEWS_WAIT_MS <= NEWS_OPEN_MAX_MS) { call.timer = this.newsTimer(id); return }
      this.answerNews(id)
    }, NEWS_WAIT_MS)
    timer.unref?.()
    return timer
  }

  private working(): boolean { return this.calls.size > 0 || !!this.on.working?.() }

  /** Answers a call. Answers still waiting as news go along: an open call is
   *  the sure way to Gemini, which may not ask for them (#3476). */
  private reply(id: string, name: string, result: string): void {
    const along = !this.held && this.news.some((n) => !n.step) ? this.news.splice(0) : []
    if (along.length) {
      this.cueLeft = Buffer.alloc(0)
      if (!this.news.some((n) => !n.step)) { this.cues = 0; this.cueAt = 0 }
      this.on.note?.(`${along.length} waiting update(s) went along on the ${name} answer`)
      const older = along.filter((n) => !n.step)
      if (older.length) this.on.mergedOlder?.(older.map((n) => ({ text: n.text, task: n.task })))
    }
    // An update that already has this result in it: said once, not twice.
    const own = along.some((n) => n.text.includes(result.replace(ALREADY_ANSWERED, ""))) ? "" : `${result}\n${ALSO_NEWS}`
    this.send({ event_type: "function_result", call_id: id, name, is_error: false, result: along.length ? own + newsText(along) : result })
    for (const n of along) n.sent?.()
  }

  /** An answer waits as news and Gemini does not ask for it: at the voice's
   *  next pause the cue is mixed into its input, and it calls task_news
   *  (#3476). If Gemini ignores the cue past CUE_FALLBACK_MS and a fallback
   *  handler is wired, deliver directly instead of waiting 15–56 s (#3779).
   *  Steps never cue: they are told only when it asks. */
  private cueCheck(): void {
    const answers = this.news.filter((n) => !n.step)
    if (!answers.length || this.held || this.newsCall) return
    const at = this.now()
    const oldest = answers[0]!
    const waited = at - (oldest.at ?? at)
    const fallbackMs = this.cfg.cueFallbackMs ?? CUE_FALLBACK_MS
    // Time the fallback from the oldest untold answer and never reset it when
    // newer answers arrive close together (#3779).
    if (this.on.missedCue && waited >= CUE_GRACE_MS + fallbackMs) {
      this.runFallback()
      return
    }
    if (this.cueLeft.length) return
    if (waited < CUE_GRACE_MS || (this.cueAt && at - this.cueAt < (this.cues < CUES_FAST ? CUE_AGAIN_MS : CUE_SLOW_MS))) return
    // Wait for a pause in the voice's speech, capped at CUE_WAIT_MAX_MS from the oldest waiting answer.
    if (at - this.wordAt < CUE_PAUSE_MS && waited < CUE_WAIT_MAX_MS) return
    this.cues++
    this.cueAt = at
    this.cueEchoAt = at
    this.cueLeft = CUE
    this.cueWords = ""
    this.on.note?.(`an answer waited ${waited}ms with no task_news call: cue ${this.cues} sent`)
  }

  /** Missed-cue short fallback (#3779): delivers the newest finished answer
   *  directly via `on.missedCue` and archives older waiting answers, clearing
   *  them from `news` so Gemini never repeats them later. */
  private runFallback(): boolean {
    if (!this.on.missedCue) return false
    const answers = this.news.filter((n) => !n.step)
    if (!answers.length) return false
    const at = this.now()
    const oldest = answers[0]!
    const newest = answers[answers.length - 1]!
    const older = answers.slice(0, -1)
    const waitedMs = at - (oldest.at ?? at)
    const drained = this.news.splice(0)
    this.cueLeft = Buffer.alloc(0)
    const cues = this.cues
    this.cues = 0
    this.cueAt = 0
    this.keep(`Already told the user directly: ${newest.text}`)
    this.on.note?.(`missed cue ${cues} after ${waitedMs}ms: falling back to direct delivery (${older.length} older archived)`)
    for (const n of drained) n.sent?.()
    this.on.missedCue({
      newest: { text: newest.text, task: newest.task, at: newest.at ?? at },
      older: older.map((n) => ({ text: n.text, task: n.task, at: n.at ?? at })),
      waitedMs,
      cues,
    })
    return true
  }

  /** One word like the cue's with no more of it after ("Call"): the person
   *  said it, so it goes on as theirs. Two or more were the cue. */
  private releaseCueWord(): void {
    if (!this.cueWords || this.now() - this.cueWordAt < CUE_WORD_MS) return
    const words = this.cueWords
    this.cueWords = ""
    if (words.trim().split(/\s+/).length === 1) this.on.userSpeech?.(words)
  }

  /** The next piece of the cue over this audio; the audio as it is when no
   *  cue is being said. The person's sound is kept: the two are added. */
  private withCue(pcm: Buffer): Buffer {
    const n = Math.min(pcm.length, this.cueLeft.length) & ~1
    if (!n) return pcm
    const out = Buffer.from(pcm)
    for (let i = 0; i < n; i += 2) out.writeInt16LE(Math.max(-32768, Math.min(32767, pcm.readInt16LE(i) + this.cueLeft.readInt16LE(i))), i)
    this.cueLeft = this.cueLeft.subarray(n)
    return out
  }

  /** Keeps one update for the received tool, with its time. */
  private keep(text: string): void {
    const t = text.length > RECEIVED_LINE_MAX ? text.slice(0, RECEIVED_LINE_MAX - 1) + "…" : text
    this.received.push({ at: this.now(), text: t })
    if (this.received.length > RECEIVED_KEPT) this.received.splice(0, this.received.length - RECEIVED_KEPT)
  }

  private addNews(content: string, sent?: () => void, task?: string): void {
    if (task) {
      this.finishedTasks.add(task)
      this.dropSteps(task)
    }
    // Restore quick cues only if cues had already slowed down after CUES_FAST (#3476),
    // without resetting the fallback clock or active cue count (#3779).
    if (this.cues >= CUES_FAST) this.cues = 0
    this.news.push({ text: content, at: this.now(), sent, task })
    this.keep(content)
    if (this.newsCall && !this.held) this.answerNews(this.newsCall.id)
  }

  private answerNews(id: string): void {
    const askedAt = this.newsCall?.id === id ? this.newsCall.at : 0
    if (this.newsCall?.id === id) { clearTimeout(this.newsCall.timer); this.newsCall = null }
    // How long news waited for the voice to ask for it: the last hop (#3476).
    if (!this.held && this.news.length) {
      const waited = this.now() - Math.min(...this.news.map((n) => n.at ?? this.now()))
      this.on.note?.(`task_news answered with ${this.news.length} update(s), the oldest ${waited}ms old${askedAt ? `, the call waited ${this.now() - askedAt}ms` : ""}`)
    }
    if (this.held) this.on.note?.(`task_news answered with no news: the person has the floor, ${this.news.length} update(s) kept`)
    // The person has the floor: the news stays for the next call (#3510).
    const told = this.held ? [] : this.news.splice(0)
    const answers = told.filter((n) => !n.step)
    if (new Set(answers.map((n) => n.task).filter(Boolean)).size >= 2) {
      this.on.mergedOlder?.(answers.slice(0, -1).map((n) => ({ text: n.text, task: n.task })))
    }
    const result = this.held
      ? HELD_NEWS
      : told.length ? newsText(told) : this.working() ? STILL_RUNNING_NEWS : "Nothing new yet."
    // Else Gemini goes on saying that work still runs (#3783).
    const direct = !this.held && this.toldDirect ? `${TOLD_DIRECT}${this.toldDirect}\n` : ""
    if (direct) this.toldDirect = ""
    this.send({ event_type: "function_result", call_id: id, name: "task_news", is_error: false, result: direct + result })
    // It asked: what is left of the cue is not needed.
    if (told.length) {
      this.cueLeft = Buffer.alloc(0)
      if (!this.news.some((n) => !n.step)) { this.cues = 0; this.cueAt = 0 }
    }
    for (const n of told) n.sent?.()
  }

  private startKeepalive(): void {
    this.lastAudioAt = this.now()
    this.keepalive = setInterval(() => {
      this.releaseCueWord()
      this.cueCheck()
      if (this.now() - this.lastAudioAt >= KEEPALIVE_MS) this.send({ event_type: "input.audio.append", data: this.withCue(SILENCE).toString("base64") })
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
    return maskKeys(s, this.cfg.apiKey)
  }
}

/** The cue's words in order, each with how it can be misheard. */
const CUE_WORDS = [["call", "called", "cool"], ["task", "tasks", "test", "tasknews"], ["news", "new", "nose"], ["now", "no"]]

/** What the person said in a transcript that may open with the cue: "" when
 *  it is the cue alone, the words after it when they spoke too, null when it
 *  is not the cue. One word ("Call") can be its start; with more words it
 *  must carry "call task" or "task news", so "Call Sam" stays the person's. */
export function cueRest(text: string): string | null {
  const words = text.trim().split(/\s+/).filter(Boolean)
  let next = 0, used = 0
  for (const w of words) {
    const bare = w.toLowerCase().replace(/[^\p{L}]/gu, "")
    let at = CUE_WORDS.findIndex((forms, i) => i >= next && forms.includes(bare))
    // The cue is said twice: after two of its words it can start again.
    if (at < 0 && used >= 2) at = CUE_WORDS.findIndex((forms, i) => i < 2 && forms.includes(bare))
    if (at < 0) break
    used++
    next = at + 1
  }
  const rest = words.slice(used).join(" ")
  if (!used || (used < 2 && rest)) return null
  return rest
}

/** Longest snippet kept per older merged answer in newsText (#3779). */
const OLDER_SNIPPET_MAX = 180

/** The news as one answer. Past the newest STEPS_KEPT steps, the older
 *  ones are summed up in one line with their counts: every step is still
 *  told, but a long hold does not become a long recital (#3510).
 *  When answers from multiple distinct tasks wait together (#3779), the
 *  newest task's answer comes FIRST so the voice speaks it right away, and
 *  older answers are merged into one brief trailing summary. */
export function newsText(news: Array<{ text: string; step?: boolean; at?: number; task?: string }>): string {
  const steps = news.filter((n) => n.step)
  const old = new Set(steps.slice(0, Math.max(0, steps.length - STEPS_KEPT)))
  // Each update opens with the time it came (#3565).
  const said = (n: { text: string; at?: number }) => (n.at != null ? `[${clockOf(n.at)}] ${n.text}` : n.text)
  const answers = news.filter((n) => !n.step)
  const distinctTasks = new Set(answers.map((n) => n.task).filter(Boolean))
  if (distinctTasks.size >= 2) {
    const newest = answers[answers.length - 1]!
    const older = answers.slice(0, -1)
    const clip = (t: string) => (t.length > OLDER_SNIPPET_MAX ? `${t.slice(0, OLDER_SNIPPET_MAX - 1)}…` : t)
    const mergedOlder = older.map((n) => (n.at != null ? `[${clockOf(n.at)}] ${clip(n.text)}` : clip(n.text))).join("; ")
    const parts = [
      `${said(newest)} (Newest result: tell the user this first.)`,
      `Earlier finished work (also in the chat; summarize briefly after only if still relevant, or skip): ${mergedOlder}`,
    ]
    const keptSteps = steps.filter((n) => !old.has(n))
    if (keptSteps.length) parts.push(...keptSteps.map(said))
    return parts.join(" ")
  }
  if (!old.size) return news.map(said).join(" ")
  const counts = new Map<string, number>()
  for (const n of old) {
    // Summed up by their label: what each acted on and found stays in `received` (#3565).
    const text = n.text.replace(/[.\s]+$/, "")
    const label = text.split(/: | \(| returned/)[0]!
    const line = / did not work/.test(text) && !/ did not work/.test(label) ? `${label} did not work` : label
    counts.set(line, (counts.get(line) ?? 0) + 1)
  }
  const summary = `Earlier steps: ${[...counts].map(([line, n]) => (n > 1 ? `${line} (${n} times)` : line)).join("; ")}.`
  const out: string[] = []
  for (const n of news) {
    if (!old.has(n)) out.push(said(n))
    else if (!out.includes(summary)) out.push(summary)
  }
  return out.join(" ")
}

function parse(data: unknown): any {
  try { return JSON.parse(typeof data === "string" ? data : Buffer.from(data as ArrayBuffer).toString("utf8")) } catch { return null }
}

const NO_BALANCE = "Gemini Live is stopped by billing: the account has no credit left. Check it in Google AI Studio."

function errorOf(ev: any, mask: (s: string) => string): GeminiLiveError {
  const kind = liveErrorKind(ev.error)
  const msg = mask(String(ev.error?.message ?? "unknown error"))
  switch (kind) {
    case "billing": return new GeminiLiveError(NO_BALANCE, kind)
    case "rate": return new GeminiLiveError("Gemini Live is at its request limit. Try again in a minute.", kind)
    case "auth": return new GeminiLiveError("Gemini Live refused the key.", kind)
    case "config": return new GeminiLiveError(`Gemini Live refused the settings: ${msg}`, kind)
    default: return new GeminiLiveError(`Gemini Live failed: ${msg}`, kind)
  }
}
