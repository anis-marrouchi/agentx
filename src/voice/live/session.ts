// --- One live talk: the orb on one side, Qwen Live on the other (#2796 PR 2) ---
//
// The orb (Electron main, PR 3) holds a local WebSocket to /voice/live:
//
//   orb → daemon   binary: 16 kHz mono PCM16LE from the microphone
//                  text:   {"type":"stop"}
//   daemon → orb   binary: 24 kHz mono PCM16LE to play
//                  text:   {"type":"ready"}            the voice is listening
//                          {"type":"flush"}            the person cut in: drop queued audio
//                          {"type":"working","tasks":n} agent runs under way
//                          (Claude voice adds "doing": the step line, #2838)
//                          {"type":"said","text":…}    Claude voice: the line whose audio comes next (#2950)
//                          {"type":"turn","n":n,"you":…,"agent":…} phone only: the words of exchange n so far (#3269)
//                          {"type":"note","text":…}    something went wrong, to say aloud
//                          {"type":"end","reason":…,"fallback":bool}
//
// A talk left open with work running and the owner silent for IDLE_END_MS
// is ended by the agent (#3076, the owner 12-05): reason "agent_ended". Its
// tasks are not stopped: they finish and their answers go to `deliver`
// (the Hub chat and a push). The owner's own end still stops them.
//
// A task Qwen hands over (client mode) runs as an agent run through `ask`,
// the same path as the orb's calls (/ask), and its answer goes back for the
// voice to tell. Every failure is said: a run that fails or times out is
// told by the voice itself; a lost connection or a refused open is sent as
// a note the orb speaks with the classic voice, and "fallback" tells the
// orb to carry on turn by turn.
//
// Late results (#3346 PR 3): an answer that lands after the person moved
// on is sent with a note to start with a short name for what was asked
// ("About the deploy:"). An answer the work run starts with `URGENT: <why>`
// goes ahead of the other parts waiting and waits only for the person, not
// for the voice to finish. The work run is told when it may use URGENT.

import { randomUUID } from "crypto"
import { LIVE_INSTRUCTIONS, QWEN_NO_NEW_REQUEST, QWEN_NOT_A_SCREEN_ACTION, QwenLive, QwenLiveError, type Delegation, type QwenLiveConfig, type QwenRefused, type WsFactory } from "./qwen-live"
import { ALREADY_ANSWERED, GeminiLive, GeminiLiveError, NOT_A_SCREEN_ACTION, type GeminiLiveConfig, type GeminiLiveEvents, type MissedCuePayload } from "./gemini-live"
import { claimOnly, claimsAction, resumeInstructions, saysWithAgent } from "./context"
import { asksWhatRuns } from "./running"
import { careful, correction, instantCommand, type InstantCommand } from "../instant"
import { queueLine, type InstantQueue } from "../instant-queue"
import type { HeldVoice } from "@/daemon/held-input"
import { FalseStart, MicClock, timingLine } from "./command-timing"
import { wavOf } from "./endpointer"
import { Echoes, SideEar, type SideEarOptions } from "./side-ear"
import type { LiveUsageStore } from "./usage-store"
import { progressLine, progressLog, progressNews, type WorkProgress } from "./work-progress"
import { DrawTap } from "../draw-tap"
import { chatAnswer } from "@/channels/ui-directive"
import { onWheelTurned } from "../../computer-use/wheel"
import { TALK_OWNER, TalkLog, type TalkRecordStore } from "./talk-records"
import { URGENT, WORK_URGENT_RULE, urgentOf } from "./late-results"

export interface OrbSocket {
  send(data: string | Buffer): void
  close(code?: number, reason?: string): void
  on(event: "message", fn: (data: Buffer, isBinary: boolean) => void): void
  on(event: "close", fn: () => void): void
}

export interface LiveSessionDeps {
  /** The engine: Qwen Live, or Gemini Live Duplex (#3449). One is set. */
  qwen?: QwenLiveConfig
  gemini?: GeminiLiveConfig
  /** The agent tasks go to: the orb's chosen one. */
  agent: string
  /** Where the talk came from, for the usage count (#2823). */
  via?: "orb" | "phone"
  /** Runs one task as an agent run and gives its answer. */
  ask: (agent: string, message: string, signal: AbortSignal) => Promise<string>
  /** The same, streaming the answer's text as it is written and each tool
   *  call (the Claude voice engine's runs). Used instead of `ask` when set,
   *  so the voice can tell the first sentence while the agent works on. */
  askStream?: (agent: string, message: string, on: { onText: (delta: string) => void; onTool: () => void; onProgress?: (p: WorkProgress) => void; onChat?: (chatId: string) => void }, signal: AbortSignal, opts?: { rule?: string }) => Promise<string>
  usage: LiveUsageStore
  /** Where the talk is saved when it ends (#2979); absent: not saved. */
  records?: TalkRecordStore
  /** The agent's display name, for the saved talk. */
  name?: string
  log: (line: string) => void
  ws?: WsFactory
  /** Keeps one exchange (the person's words, the voice's answer) in the
   *  agent's chat, so the Hub and the next talk know what was said. */
  record?: (said: string, answer: string) => void
  /** Puts misheard words back in their written form (voice.pronunciations
   *  `heard`, #2996): in a hand-over brief and the exchange kept in the chat. */
  hear?: (text: string) => string
  /** A whole short screen command in the hand-over or the person's words
   *  ("scroll down"), done now with no agent run (#3410): the line the
   *  voice hears as the result. Null: not one, or not allowed; the agent
   *  runs the task. */
  instant?: (words: string[]) => Promise<string | null>
  /** A second try at words the rules do not read (#3802): one phrase they
   *  do read, or null. Off unless voice.live.appleModel is on. */
  pick?: (words: string) => Promise<string | null>
  /** The order those run in (#3612): "cancel all" empties it, "what's queued" reads it. */
  instantQueue?: InstantQueue
  /** Keys and mouse held on this screen (#3718): "stop" and the talk's end let go. */
  held?: HeldVoice
  /** Called once when the talk ends (e.g. clear marks drawn during it, #3776). */
  onEnd?: () => void
  /** Our own speech-to-text for short speech, so a clear screen command is
   *  done before the provider's words for it come (#3615). Needs `instant`. */
  ear?: SideEarOptions
  /** How long the voice has to answer such a command itself before its
   *  result is told to it (EAR_TELL_MS). */
  earTellMs?: number
  /** Longest a task may run before the voice says it gave up. */
  taskLimitMs?: number
  /** A task's answer after the agent ended the talk (#3076): it reaches
   *  the owner another way. Without it the talk is never ended for idling.
   *  `only: "chat"` writes to the Hub chat without a push (#3346, #3779). */
  deliver?: (agent: string, answer: string, only?: "chat" | "push") => void
  /** Owner silence, with work running, after which the agent ends the talk. */
  idleEndMs?: number
  /** Quiet after the voice's words before a claim with no hand-over is
   *  handed over by us (CLAIM_GUARD_MS). */
  claimGuardMs?: number
  /** After the voice's first claim with no hand-over, before we hand the
   *  words over however long it talks on (CLAIM_EARLY_MS). */
  claimEarlyMs?: number
  /** Qwen's silence after a part before it is sent again; tests set their own. */
  unsaidMs?: number
  /** How long a message Qwen refused once waits when no reply is heard (VOICE_START_MS, #3775); tests set their own. */
  refusedWaitMs?: number
  /** The wait before each try to open a lost connection again (RECONNECT_MS, #3797); empty never tries. */
  reconnectMs?: number[]
  /** Gemini: after its voice starts answering, before we hand the person's
   *  words over in parallel (EARLY_MS, #3666). */
  earlyHandOverMs?: number
  /** Passes the voice's words to the agent's running hand-over (Gemini's
   *  tell_run, #3565): read after its current step. Null: it cannot take
   *  them (another runtime, or mid-run messages are off). `chatId`: the
   *  chat of the run meant, when several go side by side (#3767). */
  tellRun?: (agent: string, message: string, chatId?: string) => RunOffer | null
  /** What the agents are running now, from the daemon's own list (#3767):
   *  the answer to "what is running?", so the voice never makes one up. */
  runs?: () => string
  /** The owner's other runs and jobs finishing during the talk, one short
   *  line each (#3565); gives back the unsubscribe. */
  otherRuns?: (on: (line: string) => void) => () => void
  /** Gemini only (#3624): streams the front window into the talk while it
   *  is open. Given where to send each JPEG frame and the log; started once
   *  the session is open, stopped when the talk ends. */
  /** Gemini only (#3429): the newest picture of the camera the owner shares
   *  with this agent, or why there is none. */
  camera?: () => Promise<{ answer: string; png?: Buffer }>
  screenFeed?: (send: (jpeg: Buffer) => void, log: (line: string) => void) => { start(): void; stop(): void }
  /** The front app, window title and active browser tab at the time the
   *  person spoke (#3779): attached to hand-overs so "close that" knows
   *  exactly what is in front. */
  screenContext?: () => Promise<ScreenContext | null>
  /** Gemini missed-cue fallback (#3779): speaks the newest finished answer
   *  directly as 24 kHz PCM to the orb when Gemini ignores task_news cues. */
  speakFallback?: (text: string, onPcm: (pcm: Buffer) => void, signal?: AbortSignal) => Promise<void>
  now?: () => number
}

/** What is on screen at the time the person spoke (#3779). */
export interface ScreenContext {
  app: string
  window?: string | null
  tab?: { title?: string | null; url?: string | null } | null
}

/** Formats screen context as a compact one-line note appended to a hand-over. */
export function formatScreenContext(ctx: ScreenContext | null | undefined): string {
  if (!ctx?.app) return ""
  const parts = [`app "${ctx.app}"`]
  if (ctx.window) parts.push(`window "${ctx.window}"`)
  if (ctx.tab?.title || ctx.tab?.url) {
    const t = [ctx.tab.title ? `"${ctx.tab.title}"` : "", ctx.tab.url ? `(${ctx.tab.url})` : ""].filter(Boolean).join(" ")
    parts.push(`active tab ${t}`)
  }
  return `[On screen when the owner spoke: ${parts.join(", ")}]`
}

/** Max wait for the turn's screen context before a hand-over starts (#3779). */
const SCREEN_CONTEXT_MS = 600
/** Reuse a turn's screen context captured within this window. */
const SCREEN_CONTEXT_MAX_AGE_MS = 15_000

/** A message passed to the running work (#3565). `onTaken` pushes the
 *  moment the run reads it (#3590) and gives back the unsubscribe. */
export interface RunOffer {
  taken: () => boolean
  withdraw: () => void
  onTaken?: (fn: () => void) => () => void
}

/** How often a message passed to the run is checked for being read, when
 *  the run gives no event for it. */
const TELL_POLL_MS = 1_000
/** The safety-net check beside the event (#3590): it logs when it fires. */
const TELL_SAFETY_MS = 5_000

/** Longest task answer handed to the voice; the rest is on the Hub. */
export const RESULT_MAX_CHARS = 2000
const TASK_LIMIT_MS = 10 * 60_000
/** Owner silence, with work still running, before the agent ends the talk
 *  and keeps working (#3076). */
export const IDLE_END_MS = 2 * 60_000
/** What the orb says as the agent ends an idle talk. */
export const AGENT_END_NOTE = "I'm closing the talk and carrying on with the work. You'll get the answer in the chat."
/** Audio sent this recently means the voice is still talking. */
const TALKING_MS = 700
/** The person's words heard this recently mean they are still talking:
 *  a result waits (the owner 12-01: "hold it until I finish talking"). */
const HEARING_MS = 800
/** Longest a result waits for the person; room noise must not hold it forever. */
const HOLD_MAX_MS = 8_000
/** Gemini (#3510): after the person's words, how long the agent's steps
 *  and results wait for the voice to start its answer. */
const REPLY_WAIT_MS = 8_000
/** The voice's answer is over once it said no word this long. Its audio goes
 *  on without gaps, so waiting for silence held every answer 10–26 s
 *  (live-95e667c7, #3476). */
const REPLY_PAUSE_MS = 1_500
/** Its answer's first word can come this long after its audio. */
const REPLY_WORD_MS = 3_000
/** Longest they then wait while the voice is telling that answer. */
const REPLY_HOLD_MS = 15_000
/** Longest a hold lasts in all; room noise must not hold the news forever. */
const PERSON_HOLD_MAX_MS = 45_000
/** The voice's audio: 24 kHz 16-bit mono PCM, 48 bytes per ms of speech.
 *  Qwen sends it faster than it plays, so the time it ends is counted. */
const PCM_BYTES_PER_MS = 48
/** A part sent and not yet voiced holds the next one this long at most:
 *  a part sent before the voice starts would cut its own sentence. */
const VOICE_START_MS = 2_000
/** Qwen: a part sent and no sound of the voice since for this long was not
 *  taken up (#3740, live-6d67478f: 10 s of silence); it goes once more as a
 *  message. The voice started 1.3–3.3 s after a part in those talks. */
const UNSAID_MS = 5_000
/** Longest a part waits for the voice to finish what it says. */
const VOICE_HOLD_MAX_MS = 60_000
/** A part held for the floor shorter than this is not logged. */
const HOLD_POLL_MS = 50
/** Qwen takes one result per task (a second append on the same id is
 *  refused with CONFLICT, live endpoint 12-01); what the agent says after
 *  its first part goes as plain commentary, opened with this. */
export const MORE_PREFIX = "More from the agent on that task: "
/** Opens the line that a task has not started (#3767): no result to tell. */
export const WAITING_PREFIX = "(That task has no result yet; tell me only this, in a few words.) "
/** Leads an answer that lands after the person moved on (#3346): the voice
 *  names what it answers first, in the talk's language. */
export const lateNote = (asked: string): string =>
  `This answer comes late: the talk has moved on since it was asked (${asked}). Start with a short name for what it answers, such as "About the deploy:", then tell it. `
/** Leads an answer the work run marked urgent (#3346). */
export const urgentNote = (why: string): string => `Urgent (${why}): tell this now, before anything else. `
/** The end of a sentence in streamed text: the first part goes at the first one. */
const SENTENCE_END = /[.!?…](?=\s)|\n/g

/** Quiet after the voice's last words (and the person's) before a "checking"
 *  answer with no hand-over is handed over by us. Qwen's own hand-over came
 *  1.9 s after the last words heard (live-8620e9b0, 12-03). */
const CLAIM_GUARD_MS = 4_000
/** After the voice first claims it is doing something with nothing handed
 *  over ("I'll pass that window minimization request along"), the words go
 *  to the agent this soon, however long the voice talks on (#3476,
 *  live-4713c99f: its filler re-armed the 4 s guard for 31 s). */
const CLAIM_EARLY_MS = 1_000
/** Gemini (#3476, live-8837b613): quiet after the person's words before a
 *  whole screen command in them ("minimize this window") is done by us,
 *  not after the voice's own hand-over or the claim guard (8.4 s there).
 *  the reviewer's 2 s target (12-19) gives the end of speech about 0.5 s; the
 *  words come one by one, each 0.2–0.8 s after the last (live-8837b613). */
const QUICK_MS = 500
/** A simple command (a key, a scroll, a window that comes back) is done
 *  once the microphone itself has been quiet this long, not QUICK_MS after
 *  the words (#3597 fix b): the engine's words came 0.5–0.8 s after the
 *  person went quiet (live-f0c12d8a, 12-20), so the quiet is often already
 *  there. With no microphone audio, QUICK_MS as before. */
const QUIET_MS = 300
/** The same quiet before a command that cannot be taken back by the next
 *  word: closing a window, typing, clicking. A pause of 0.5 s mid-sentence
 *  ("close the window… on the left") would act early (review of
 *  #3584). 1 s still leaves the action and the spoken result under 2 s. */
const CAREFUL_QUICK_MS = 1_000
/** Qwen (#3740): its hand-over can come before the words it is for (0.8 s
 *  before, live talk of 12-22). Words heard this long after it, spoken
 *  before it, belong to it. A voice claim this old still counts for them. */
const WORDS_LATE_MS = 5_000
/** The person's last sound can reach us a little after the hand-over. */
const HAND_OVER_SLACK_MS = 1_000
/** A break this long in the voice's words starts a new line of its own. */
const VOICE_BREAK_MS = 800
/** Fewer words heard than this are not a question ("thanks", "ok"). */
const GUARD_MIN_WORDS = 3
/** Gemini (#3666): after its voice starts answering the person, before the
 *  session hands their words over itself. Gemini's own hand_over in that
 *  time takes them; later it is answered from the session's task (#3568).
 *  Gemini's voice starts a median 383 ms after the last words (63 turns in
 *  the Mac's daemon log, 12-21); the claim guard came seconds after it spoke. */
const EARLY_MS = 250
/** Gemini (#3410, live-e243f695): it answers "Right." in the middle of a
 *  sentence, so half of it was handed over, and the rest as a second run.
 *  Words this soon after the last ones go on with what was just handed over:
 *  both go as one run. Waiting for them instead would slow every request, and
 *  miss 21 of the 47 such pauses in the Mac's daemon logs (12-21 to 12-24)
 *  even at 2 s. */
const GOES_ON_MS = 3_000
/** The person paused in that sentence once: quiet before it goes, when its
 *  words do not end one. */
const JOINED_QUIET_MS = 1_000
/** After a whole sentence, only words that carry on from it join it: a person
 *  who just keeps talking must not stop the work again and again. */
const CARRIES_ON = /^\W*(and|then|also|but|or|with)\b/i
const SENTENCE_OVER = /[.!?…]["'”’)]*\s*$/
/** Said to the run that takes the whole sentence, after a stopped start on its first half. */
const JOINED_NOTE = "\n\n[Note from the voice session, not the owner's words: a run may have begun on the first part of this. Look at what is already done before you do it again.]"
/** Words that only greet, thank or agree: not a request for the agent. */
const SMALL_TALK = new Set(("ok okay yes yeah yep yup no nope sure right alright fine cool great nice perfect good " +
  "thanks thank you hi hello hey morning afternoon evening night bye goodbye see later got it uh um so well and " +
  "how are doing today the oh ah wow").split(" "))

/** The person only greets, thanks or agrees ("Okay, Sam, good morning."):
 *  the voice answers it by itself, nothing goes to the agent (#3666). */
export function smallTalk(words: string, name = ""): boolean {
  const own = new Set(name.toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? [])
  const all = words.toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? []
  return all.every((w) => SMALL_TALK.has(w) || own.has(w))
}
/** Ids of the tasks we hand over ourselves: Qwen never made them, so their
 *  result goes as a message (QwenLive.sendText), not under a delegation id. */
const GUARD_TASK = "guard-"
/** After a command the side ear did: the provider hears it later and may ask
 *  for it itself; that call is answered with the result, which is then not
 *  told a second time. */
const EAR_TELL_MS = 2_500
/** Opens a guard task's result, so Qwen tells it as the answer it promised. */
export const GUARD_RESULT_PREFIX = "(The result of the check you said you were doing; tell it to me now, and correct anything you said before that it does not confirm.) "
/** Opens a part sent again because the voice stayed silent after it (#3740). */
export const UNSAID_PREFIX = "(A result you have but have not told me; tell me now what you have not said yet, without repeating the rest.) "
/** Opens a result whose delegation Qwen has closed, sent as a message instead (#3775). */
export const CLOSED_PREFIX = "(The result of a task you handed over; tell it to me now.) "
/** Opens what the person did not hear, or not whole, because the connection dropped (#3797). */
export const RESUMED_PREFIX = "(The connection dropped and is back. I have not heard all of this; tell me it now, without a greeting.) "
/** The voice's own answer that broke off, as a part to say again (#3797). */
const RESUME_TASK = "resumed"
/** The waits before the tries to open a lost connection again: the first for a
 *  dropped line, the later ones for a request limit to pass (#3797). */
const RECONNECT_MS = [500, 3_000, 10_000]
/** A new connection that held this long is healthy: the tries count anew. */
const HEALTHY_MS = 60_000
/** Ends worth a new connection. A time limit, an unpaid account or the provider
 *  ending the talk itself are not. */
const RECONNECTS = new Set(["connection_lost", "rate_limited", "server_error"])
/** Opens a failure told again: the voice spoke and did not say it (#3740). */
export const FAILED_PREFIX = "(You have not told me yet that this did not work. Tell me now in one short sentence, and take back anything you said that sounds as if it was done.) "
/** The voice's words say that something did not work (English, French, Arabic). */
const SAYS_FAILED = /\b(?:fail(?:ed|ure|s)?|unable|cannot|not able|error|(?:did|could|was|is|has|have|would)(?: not|n['’]?t)|can['’]?t|went wrong)\b|échou|(?:a|est|ai|ont) pas|impossible|erreur|فشل|لم |خطأ|تعذر/i
/** A model error the agent's run prints as if it were its answer. */
const API_ERROR = "API Error:"
/** Why a run failed, for the voice: never the provider's own error text. */
const failureOf = (e: any): string => {
  const why = String(e?.message ?? e)
  return why.includes(API_ERROR) || /safeguards/i.test(why) ? "the AI model refused the request or gave an error" : why.slice(0, 200)
}
/** The voice hands over words the guard already handed over (#3568): the
 *  answer to its call, instead of a second run. */
export const ALREADY_RUNNING = "This was already handed over and is running now; its result comes as soon as it is ready. Do not hand it over again."
/** What the person hears when their "stop" cancelled the running work (#3476). */
export const STOPPED_SAID = "Stopped: the running work was cancelled."
/** The answer of a hand_over call whose work the person stopped. */
export const STOPPED_RESULT = "The user stopped this work and it was cancelled. Do not start it again unless they ask."
const isStop = (words: string): boolean => instantCommand(words)?.kind === "stop"
export { ALREADY_ANSWERED }

/** A short line that only narrates a step, no result in it: "Okay,
 *  double-clicking banana...", "Still clicking on that word..." (#3533:
 *  Gemini said this for a first line and handed nothing over). */
const NARRATES = /^(?:(?:ok(?:ay)?|sure|right|alright)[,.!]?\s+)?(?:still\s+|now\s+|just\s+)?(?!(?:no|some|any|every)?thing\b|being\b|morning\b|evening\b)[a-z]+(?:-[a-z]+)?ing\b[^.!?…\d]{0,60}[.!?…]*$/i
/** A narrated line that reports an outcome is an answer, not a claim:
 *  "Scrolling is done.", "Saving worked." */
const REPORTS_RESULT = /\b(?:is|was|are|were|has been|have been)\s+(?:done|finished|complete|completed|over|ready|open|selected|saved|sent)\b|\b(?:done|finished|completed|worked|failed|succeeded)\b/i

/** The voice says it is checking or doing something: a claim the guard
 *  hands over when nothing else was (#2796, #3476). */
const claimed = (said: string): boolean => onlyClaims(said) || claimsAction(said)

function narratesOnly(sentence: string): boolean {
  return NARRATES.test(sentence) && !REPORTS_RESULT.test(sentence)
}

/** Phrases where the voice says work is still running or waiting for
 *  confirmation (#3779): once the run has answered, these are stale and
 *  must be cut instead of played out to the user. */
const STALE_WORKING = /\b(?:still (?:working|waiting|checking|running|closing|loading|looking|processing|on it)|waiting (?:for|on) (?:confirmation|the (?:agent|result|answer|response|window))|working on (?:it|that|closing|getting)|taking a (?:moment|second|bit|while)|staying on it|bear with me)\b/i

/** How long in-flight Gemini audio after a cut stale line is suppressed (#3779). */
const STALE_MUTE_MS = 2_000
/** The rest of a line Gemini began while it was silenced is dropped until it
 *  pauses, this long at most (#3783): it must not stay silent for good. */
const LINE_REST_MAX_MS = 10_000
/** A fallback that sends no speech for this long, with none left to play, has
 *  failed (#3783): Gemini may speak again. */
const FALLBACK_STALL_MS = 8_000

/** True when the voice says it is still working / waiting without reporting a result (#3779). */
export function staleWorking(said: string): boolean {
  const clean = said.replace(/\s+/g, " ").trim()
  if (!clean || REPORTS_RESULT.test(clean)) return false
  return STALE_WORKING.test(clean)
}

/** Strips internal delivery prefixes before speaking directly or archiving to chat (#3779). */
export function stripPrefixes(text: string): string {
  let t = text.trim()
  for (const p of [GUARD_RESULT_PREFIX, UNSAID_PREFIX, CLOSED_PREFIX, RESUMED_PREFIX, FAILED_PREFIX, ALREADY_ANSWERED, MORE_PREFIX, WAITING_PREFIX]) {
    if (t.startsWith(p)) t = t.slice(p.length).trim()
  }
  t = t.replace(/^Urgent \([^)]*\): tell this now, before anything else\.\s*/i, "")
  t = t.replace(/^This answer comes late: the talk has moved on since it was asked \([^)]*\)\. Start with a short name for what it answers, such as "About the deploy:", then tell it\.\s*/i, "")
  return t.trim()
}

/** True when every sentence said is a "checking" line ("On it, checking the
 *  count now. Working on it.") or narrates a step. */
export function onlyClaims(said: string): boolean {
  const sentences = said.replace(/\s+/g, " ").trim().match(/[^.!?…]+[.!?…]*/g) ?? []
  return sentences.length > 0 && sentences.every((x) => !x.trim() || claimOnly(x.trim()) || narratesOnly(x.trim()))
}

/** A sentence that states how work stands: "nothing went through yet",
 *  "it's merged", "3 PRs are open" (#3533 turn 3 of live-4f376ecc). */
const STATES_STATUS = /\b(?:went through|got through|arrived|merged|deployed|released|shipped|(?:is|are|went) live|pending|not yet|nothing (?:has |have )?(?:gone|went|come|came|arrived|changed|moved)|no (?:new )?(?:updates?|changes?|news|progress))\b|\b\d+\s+(?:open|issues?|tasks?|prs?|pull requests?|jobs?|tests?|errors?|messages?)\b/i

/** True when the voice states a result of its own: a sentence after a
 *  "checking" line ("Looking into that... So no, nothing went through yet."),
 *  or one that states how work stands. With nothing handed over and no
 *  result told, that answer was never checked (#3533). */
export function answersUnchecked(said: string): boolean {
  const sentences = said.replace(/\s+/g, " ").trim().match(/[^.!?…]+[.!?…]*/g) ?? []
  let claimed = false
  for (const raw of sentences) {
    const x = raw.trim()
    if (!x) continue
    if (claimOnly(x) || narratesOnly(x) || claimsAction(x)) claimed = true
    else if (claimed || STATES_STATUS.test(x)) return true
  }
  return false
}

/** Words that ask how the running work stands: "which step is it on?",
 *  "what is the run doing?", "any news?", "is it done yet?" (#3570),
 *  "where we stand now" (#3767). */
const ASKS_ABOUT_RUN = /\b(?:steps?|doing|progress|status|updates?|news|going on|happening|how far|found|done yet|finished|still (?:working|running|going)|where (?:do |are )?(?:we|you|things) (?:now|at|stand))\b/i

export function asksAboutRun(words: string): boolean {
  return ASKS_ABOUT_RUN.test(words)
}

/** Longest words kept in one log line. */
const LOG_WORDS_MAX = 300
/** ", wheel turned N ms after the last words", for a timings line (#3410):
 *  "" when no wheel turned. */
export const wheelTimings = (wordsAt: number, wheelAt: number): string =>
  !wheelAt ? "" : wordsAt ? `, wheel turned ${wheelAt - wordsAt}ms after the last words` : ", wheel turned"

/** A part of an answer on its way: ready, then sent to the voice (`sentAt`;
 *  on Gemini it can wait for a call to go on, #3476), then voiced. */
interface Unvoiced {
  task: string; readyAt: number; sentAt?: number; words: Set<string>; content: string; said: string
  started?: boolean; why?: string
}

/** Screen commands done directly that are remembered, and how long a screen
 *  call for one may come late (#3756: Gemini's came up to 17 s after). */
const HANDLED_KEPT = 5
const LATE_CALL_MS = 30_000
/** Words that ask for the last command once more without naming it (#3756). */
const ONCE_MORE = /(?<!\p{L})(?:again|twice|another|further|repeat|continue[rz]?|carry on|go on(?! (?:to|with)(?!\p{L}))|keep(?: on)? \p{L}+ing|(?:once|one|two|three|four|five|\d+|some|a few|a bit|a little) more|encore|une autre|refais|répète|مرة (?:أخرى|اخرى|ثانية|تانية)|كمان|زيد|تابع|واصل|كمل)(?!\p{L})/iu
/** A screen command that failed, or that could not be confirmed. */
const notDone = (said: string | undefined): boolean => !!said?.startsWith("Could not ")
/** Parts kept for the voiced log (#3620). */
const UNVOICED_KEPT = 20
const COMMON = new Set(["that", "this", "with", "from", "have", "were", "will", "your", "what", "they", "there", "their", "about", "into", "been", "then", "than", "them", "just", "also", "result", "work"])

/** The words that mark a part as said: four letters or more, or a number (#3620). */
export function keyWords(text: string): Set<string> {
  const all = text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []
  const key = all.filter((w) => /\d/.test(w) || (w.length >= 4 && !COMMON.has(w)))
  return new Set(key.length ? key : all)
}

/** The voice said the part: three of its key words (all, when it has fewer)
 *  are in the voice's words. A guess by words, not by meaning. */
export function voices(part: Set<string>, said: string): boolean {
  if (!part.size) return true
  const heard = keyWords(said)
  let n = 0
  for (const w of part) if (heard.has(w) && ++n >= Math.min(3, part.size)) return true
  return false
}

/** Whether these words ask for the screen command already done (#3756). */
function sameCommand(words: string, done: string): boolean {
  const a = instantCommand(words), b = instantCommand(done)
  return a && b ? JSON.stringify(a) === JSON.stringify(b) : voices(keyWords(words), done)
}

/** Whether a hand-over asks for the done screen command and nothing more
 *  (#3756): one word that is not in it can be a second request ("type hello
 *  world, and go up"), which the agent then gets with what was done. */
function onlyCommand(summary: string, done: string): boolean {
  if (instantCommand(summary)) return sameCommand(summary, done)
  const has = new Set([...allWords(done), "the", "a", "an", "please"])
  return allWords(summary).every((w) => has.has(w))
}

/** Whether a hand-over says the done command again and then more (#3756).
 *  "Type hello world, and then press Enter" also reads as one text to type:
 *  such a hand-over goes to the agent, never to the short path. */
function commandAndMore(summary: string, done: string): boolean {
  const all = allWords(summary), first = allWords(done)
  return all.length > first.length && first.every((w, i) => all[i] === w)
}

/** How long two hand-overs with no transcript yet can come from the same turn (#3775). */
const SAME_TURN_MS = 2_000
/** How long a hand-over with no mic audio and no new words waits for late words (#3775). */
const PENDING_DELEGATION_MS = 1_500

const FILLER_WORDS = new Set([
  "the", "and", "then", "also", "please", "now", "just", "for", "with", "that", "this",
  "from", "into", "onto", "over", "about", "what", "tell", "say", "can", "you", "could",
  "would", "will", "are", "was", "were", "have", "has", "had", "our", "your", "their",
])

/** Words that carry meaning in a request (length >= 3 or a digit, not filler), #3775. */
function requestWords(text: string): Set<string> {
  const all = allWords(text)
  const meaningful = all.filter((w) => /\d/.test(w) || (w.length >= 3 && !FILLER_WORDS.has(w)))
  return new Set(meaningful.length ? meaningful : all)
}

const allWords = (t: string): string[] => t.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []

/** Which of the runs going side by side a message is for (#3767): the newest
 *  one it shares the words of, else the newest. `runs`: oldest first. */
export function runMeant<T>(runs: T[], about: (run: T) => string, message: string): T | undefined {
  const named = runs.filter((r) => about(r) && voices(keyWords(about(r)), message))
  return named.at(-1) ?? runs.at(-1)
}

/** The voice's words without its "still checking" sentences: filler does not
 *  count as telling the answer (#3476). */
const withoutClaims = (said: string): string =>
  (said.match(/[^.!?…]+[.!?…]*/g) ?? []).filter((x) => !claimOnly(x.trim())).join(" ")

const clipLog = (s: string): string => {
  const t = s.replace(/\s+/g, " ").trim()
  return t.length > LOG_WORDS_MAX ? t.slice(0, LOG_WORDS_MAX - 1) + "…" : t
}

const closedNotes = (engine: string): Record<string, string> => ({
  connection_lost: `${engine} dropped the connection. I'll carry on turn by turn.`,
  rate_limited: `${engine} is at its request limit, so I'll carry on turn by turn. Try live again in a minute.`,
  no_balance: `${engine} is stopped by billing: its account has no balance or an unpaid bill. Trying again will not help until that is settled. I'll carry on turn by turn.`,
  expired: "The live session reached its time limit. I'll carry on turn by turn.",
  server_error: `${engine} failed on its side. I'll carry on turn by turn.`,
  remote_hangup: `${engine} ended the session. I'll carry on turn by turn.`,
})

export class LiveSession {
  readonly id = `live-${randomUUID().slice(0, 8)}`
  private q!: QwenLive | GeminiLive
  /** Makes a connection whose events count only while it is this talk's (#3797). */
  private readonly connect: (instructions?: string) => QwenLive | GeminiLive
  /** The connection opened to replace a lost one, until it stands. */
  private opening: QwenLive | GeminiLive | null = null
  /** Set while the connection is lost: resolves once it is back or the talk ended. */
  private back: Promise<void> | null = null
  /** Ends the wait before the next try. */
  private wakeReconnect: (() => void) | null = null
  private tries = 0
  private opened = false
  /** When the connection last came back. */
  private backAt = 0
  /** Tasks handed over on a connection that is gone: Qwen no longer knows their ids. */
  private oldCalls = new Set<string>()
  /** The last part the voice said: a break can still cut its end off. */
  private lastVoiced: Unvoiced | null = null
  private readonly engine: string
  private readonly engineId: "gemini" | "qwen"
  private startedAt: number
  private seconds = 0
  private lastAudioAt = 0
  private flushed = false
  private tasks = new Map<string, AbortController>()
  /** Tasks the person stopped (#3476): they end saying nothing. */
  private stopped = new Set<string>()
  /** Tasks whose run already produced its answer (#3779): no longer live. */
  private answered = new Set<string>()
  /** Screen context captured when the person spoke for this turn (#3779). */
  private turnScreen: { at: number; promise: Promise<ScreenContext | null> } | null = null
  /** Drops trailing Gemini audio chunks after cutting a stale "still working" line (#3779). */
  private mutedUntil = 0
  /** The missed-cue fallback that speaks now, until it has played out, not
   *  only been sent (#3783). Aborted on cut-in, stop and talk end (#3779). */
  private fallbackAc: AbortController | null = null
  private fallbackTimer: ReturnType<typeof setTimeout> | null = null
  /** The fallback told the last answer and the person has not spoken since:
   *  Gemini may still think that work runs (#3783). */
  private fallbackTold = false
  /** Gemini's line that began while it was silenced: its last sound or word,
   *  and until when the rest of it is dropped (#3783). */
  private unheardAt = 0
  private unheardUntil = 0
  /** Tasks whose run began; the daemon still holds the rest (#3612). */
  private begun = new Set<string>()
  /** The chat each task runs in, to reach the right one (#3767). */
  private chats = new Map<string, string>()
  /** Called when a task leaves or the talk ends (#3590: tell_run waits on it). */
  private onTaskGone = new Set<() => void>()
  private ended = false
  /** The agent ended the talk: its tasks run on and deliver (#3076). */
  private detached = false
  private idleTimer: ReturnType<typeof setInterval> | null = null
  /** The exchange being heard and said, until the person speaks again. */
  private heard = ""
  private said = ""
  /** When the exchange's words and answer started, for the saved talk. */
  private heardAt = 0
  private saidAt = 0
  /** Who said what, saved when the talk ends (#2979). */
  private talk: TalkLog
  /** Tasks handed over in this exchange, for the turn log. */
  private handed = 0
  private turnNo = 0
  /** For the claim guard (#2796): the person's words not yet handed over,
   *  and the voice's answer to them. Qwen copied "On it, checking…" from
   *  the history and handed nothing over (lead-agent's real-time test on
   *  0.375.4, 12-03: 0 of 2), so we hand the words over ourselves. */
  private ask = ""
  private reply = ""
  private replyOpen = false
  /** Qwen handed a task over and the voice has not told a real answer
   *  since: a claim now is about that task. Its hand-over can come before
   *  the transcript of the question (probe live-dfdb0978, 12-03). */
  private delegated = false
  /** A task's part or a relayed call went to the voice since the person's
   *  last words: what it says now may come from it. */
  private told = false
  private guardTimer: ReturnType<typeof setTimeout> | null = null
  private guardNo = 0
  /** The person's words since the voice last spoke, for the short path on
   *  Gemini (#3476); a new set starts after the voice's words. */
  private quick = ""
  private quickReset = false
  private quickTimer: ReturnType<typeof setTimeout> | null = null
  private claimTimer: ReturnType<typeof setTimeout> | null = null
  /** Gemini (#3666): hands the person's words over once its voice answers. */
  private earlyTimer: ReturnType<typeof setTimeout> | null = null
  /** The words last handed over early: the person may go on with them (#3410). */
  private early: { id: string; words: string } | null = null
  /** `ask` starts with words taken back from a task: it must go, whole. */
  private joining = false
  /** Tasks whose words went on in a later one. */
  private readonly joined = new Set<string>()
  /** What the voice said in the exchange before, as the context of words
   *  the session hands over itself ("yes, go ahead"). */
  private lastAnswer = ""
  /** The task the guard handed over for the person's last words, and its
   *  answer once told (#3568: Gemini handed the same words over 44 s
   *  later). Cleared when the person speaks again or the task fails. */
  private guarded: {
    id: string; answer?: string
    /** The words it took, to tell a new request from the same one (#3740). */
    words?: string
    /** Its screen action, while it runs: null when it was none (#3590). */
    done?: Promise<string | null>
    /** The voice's screen call answers with it, so it is not told again as news. */
    byTool?: boolean
    /** The one command a screen call did, and when: another command in the
     *  same sentence is not covered by it (#3756). */
    did?: { command: string; at: number }
  } | null = null
  /** Gemini's own hand_over call of words a guard task already runs, by that
   *  task: it stays open and ends with the task's answer (#3476). Duplex
   *  takes a result only on an open call; live-ab8430e8 closed it with
   *  "already running" and the answer then waited 80 s for a task_news call. */
  private tied = new Map<string, string>()
  /** Words waiting for the on-device model (#3802), each with why it is not done after all. */
  private readonly picking = new Set<{ words: string; dropped?: string }>()
  /** The last screen commands done with no agent run, each with its result
   *  (#3756): told once to a hand-over, and a late screen call for one is
   *  answered from it. */
  private handled: Array<{ id: string; command: string; /** The person's own words, when a model read them (#3802). */ asked?: string; said: string; at: number; told?: boolean }> = []
  /** Tasks a screen call of the voice was already answered from: one more
   *  call is one more action, not the same one late (#3756). */
  private called = new Set<string>()
  /** How often "stop" was heard. */
  private stops = 0
  /** What Qwen last handed over, so a screen call for the same words does
   *  not do them a second time (#3756). */
  private tookOver: { words: string; at: number } | null = null
  /** Qwen handed over words we have not heard yet: when (#3740). */
  private owedAt = 0
  /** The voice's words since its last break: what it says before the
   *  person's words are heard can be the claim for them (#3740). */
  private line = { words: "", from: 0, at: 0, before: 0 }
  /** A failure sent and not yet said by the voice (#3740). */
  private failure: { task: string; content: string; said: string } | null = null
  private failureTimer: ReturnType<typeof setTimeout> | null = null
  /** When the person's last words were heard. */
  private lastHeardAt = 0
  /** When the microphone last heard speech, for the timing lines (#3615). */
  private mic!: MicClock
  private falseStart!: FalseStart
  /** Hears short commands before the provider's words come (#3615). */
  private ear: SideEar | null = null
  private echoes!: Echoes
  /** When the provider last took words of the person itself: words, or a call. */
  private providerAt = 0
  /** Parts waiting to be told, in order; one goes when nobody is talking. */
  private parts: Array<{ task: string; content: string; asResult: boolean; urgent?: boolean; failed?: boolean; taken?: boolean; resumed?: boolean; done?: (sent: boolean) => void }> = []
  /** Each task's exchange number and what was asked, at its hand-over:
   *  a later exchange when its answer lands makes it late (#3346). */
  private askedIn = new Map<string, { turn: number; asked: string }>()
  /** Ends floorFree's sleep early: an urgent part came in (#3346). */
  private wakeFloor: (() => void) | null = null
  /** Sends the waiting parts; done when none is left. */
  private outbox: Promise<void> = Promise.resolve()
  private draining = false
  /** When the audio the voice has sent ends playing. */
  private playsUntil = 0
  /** When the last part was sent, until the voice starts telling it. */
  private partSentAt = 0
  /** The person's floor on Gemini (#3510): since when the agent's steps
   *  and results are held, when the person's last words were heard (interim
   *  ones too), and when the voice started answering them. */
  private holdFrom = 0
  /** Interim words came and no final ones yet, nor a new answer of the voice (#3666). */
  private personOn = false
  private personAt = 0
  private replyAt = 0
  private holdTimer: ReturnType<typeof setTimeout> | null = null
  /** Relayed calls sent while held: told only once the hold ends (#2854). */
  private heldDone: Array<(sent: boolean) => void> = []
  /** Parts sent and not yet voiced, for the latency log: voiced only when the
   *  voice's words carry the part's words, not when it next makes a sound (#3620). */
  private unvoiced: Unvoiced[] = []
  /** Qwen: checks that the voice took up the last part sent (#3740). */
  private unsaidTimer: ReturnType<typeof setTimeout> | null = null
  /** Qwen is currently making/speaking a reply (`response.created` without `response.done`, #3775). */
  private qwenReplying = false
  /** Qwen told us of a reply at least once in this talk. */
  private replySeen = false
  /** When Qwen last emitted `response.done`; 0 once it refused a message after that (#3775). */
  private replyFinishedAt = 0
  /** Messages Qwen refused, waiting for Qwen to finish its reply (#3775). */
  private refusedQueue: Array<{ info: QwenRefused; at: number }> = []
  private refusedTimer: ReturnType<typeof setTimeout> | null = null
  /** The last hand-over on Qwen (#3775): a later screen call or hand-over with no
   *  new words from the person starts nothing, unless it is a second request in the
   *  same sentence. */
  private lastHandOver: {
    at: number
    micAt: number | null
    sentence: string
    taken: string[]
    outputSent: boolean
  } | null = null
  /** Every user word heard so far in this talk, to spot new user words in delegation context (#3775). */
  private allHeardWords = new Set<string>()
  /** A Qwen hand-over received with no mic audio and no new words yet: waits briefly for late words (#3775). */
  private pendingDelegation: { t: Delegation; timer: ReturnType<typeof setTimeout> } | null = null
  private readonly now: () => number
  /** Stops hearing the owner's other runs (#3565). */
  private unOtherRuns: (() => void) | null = null
  /** The front window streamed into a Gemini talk (#3624). */
  private feed: { start(): void; stop(): void } | null = null

  constructor(private orb: OrbSocket, private d: LiveSessionDeps) {
    const now = this.now = d.now ?? Date.now
    this.mic = new MicClock(now)
    this.falseStart = new FalseStart(now, (l) => this.d.log(l))
    this.echoes = new Echoes(now)
    this.startedAt = now()
    this.talk = new TalkLog({ id: d.agent, name: d.name || d.agent }, now)
    this.engine = d.gemini ? "Gemini Live" : "Qwen Live"
    this.engineId = d.gemini ? "gemini" : "qwen"
    // The person spoke over the voice: the orb drops what it has queued.
    const cutIn = () => {
      // The person's hold first: it takes over from the fallback's (#3783).
      this.personSpeaks()
      this.abortFallback()
      this.hearGemini()
      // Their words are not whole yet: no early hand-over of a part of them.
      // Joined words wait on, but still go if no final words follow (#3410).
      if (this.joining) this.armJoined(true)
      else this.stopEarlyTimer()
      // Audio still playing counts too: Gemini sends it faster than it plays.
      if (!this.flushed && (now() - this.lastAudioAt < TALKING_MS || now() < this.playsUntil)) {
        this.flushed = true; this.playsUntil = now(); this.text({ type: "flush" })
      }
    }
    const events: GeminiLiveEvents = {
      // Interim words: the person is speaking until their final words come.
      cutIn: () => { this.personOn = true; cutIn() },
      audio: (pcm) => {
        const at = now()
        if (this.unheard(at) || at < this.mutedUntil) return
        if (at - this.lastAudioAt > TALKING_MS) { this.voiceStarts(at); this.personOn = false; this.armEarly() }
        this.lastAudioAt = at; this.flushed = false; this.orb.send(pcm)
        if (this.holdFrom && !this.replyAt && at - this.personAt >= HEARING_MS) this.replyStarts(at)
        this.playsUntil = Math.max(this.playsUntil, at) + pcm.length / PCM_BYTES_PER_MS
        this.partSentAt = 0
        this.checkRefused()
      },
      userSpeech: (heard, standIn) => {
        const words = this.ear ? this.echoes.rest(heard, this.ear.startedAt) : heard
        if (words !== heard) this.d.log(`[voice-live] ${this.id} the provider's words for a command already done: "${clipLog(heard)}"${words ? `, left: "${clipLog(words)}"` : ""}`)
        if (!words && heard) { this.personOn = false; return }
        this.providerAt = now()
        // Stand-in words (no final ones came) are not a new turn of the person:
        // the voice is already answering, so no cut-in or exchange reset, and
        // the time is that of their last interim words, not of the answer.
        const gap = now() - this.lastHeardAt
        this.lastHeardAt = standIn?.heardAt ?? now()
        // The end of the person's speech, as the clock of every hop after it (#3476).
        this.d.log(`[voice-live] ${this.id} heard "${clipLog(words)}" at +${this.lastHeardAt - this.startedAt}ms into the talk`)
        if (!standIn) { cutIn(); this.captureScreen() }
        // The person speaks again after an answer: that exchange is over.
        if (!standIn && this.said.trim()) this.keepExchange()
        // Stand-in words are a whole turn, not a delta: keep them apart from the words before.
        const part = standIn ? ` ${words}` : words
        if (!this.heard) this.heardAt = this.lastHeardAt
        this.heard += part
        this.showTurn()
        // The voice already answered something real: these words are new.
        // An unchecked answer waits for its question, as a claim does. Read
        // before `told` resets: a told result is checked (live-75e994f9).
        // So are words after a hand-over whose result went to the voice, said
        // or not: that hand-over does not cover them (#3740).
        const over = !standIn && this.delegated && this.told
        // A hand-over arrived before these words with no mic audio (#3740, #3775).
        let pendingTaken = false
        if (!standIn && this.pendingDelegation) {
          const pending = this.pendingDelegation
          clearTimeout(pending.timer)
          this.pendingDelegation = null
          pendingTaken = true
          this.lastHandOver = null
          for (const w of requestWords(words)) this.allHeardWords.add(w)
          this.runDelegation(pending.t, words)
        }
        // Qwen already handed these words over, before we heard them (#3740).
        const taken = pendingTaken || (!standIn && this.takenEarly())
        // What the voice said just now can be its claim for these words.
        const claim = standIn || taken ? "" : this.claimBefore()
        const begun = standIn || taken ? "" : this.goesOn(words, gap)
        if (begun) { this.ask = `${begun} `; this.reply = ""; this.replyOpen = false; this.delegated = false; this.joining = true }
        else if (!taken && !this.joining && (over || (this.reply && !claimed(this.reply) && !this.uncheckedReply()))) { this.ask = ""; this.reply = claim; this.replyOpen = !!claim; this.delegated = false }
        // What the voice had not begun to say gives way to the new words (#3740).
        if (!standIn && !taken) for (const u of this.unvoiced) if (u.sentAt !== undefined && !u.started) u.why ??= "the person spoke before the voice said it"
        if (!standIn) {
          for (const w of requestWords(words)) this.allHeardWords.add(w)
          if (!taken) { this.told = false; this.guarded = null; this.lastHandOver = null }
          else if (this.lastHandOver && !this.lastHandOver.sentence) this.lastHandOver.sentence = words
          this.clearClaim(); this.personOn = false
        }
        if (!taken) this.ask += part
        if (this.joining) this.armJoined()
        // Words first (#3590): a whole screen command is done as soon as the
        // person is quiet, whether or not the voice calls its screen tool.
        if (!standIn && !taken && d.instant) this.armQuick(words)
        // Held keys (#3718) do not wait for the pause, a task or the voice.
        if ([words, this.quick].some(isStop)) {
          if (this.joining) { this.ask = ""; this.clearEarly() }
          this.letGo()
        }
        else d.held?.heard(d.agent, this.speechEndAt())
        // A question about the run (#3570): what is held goes now, so the
        // voice answers it with the latest step, not the one before.
        if (!standIn && this.holdFrom && /\?\s*$/.test(words) && asksAboutRun(this.ask)) this.releaseHold("the person asked about the run")
        // The words can come after the voice's answer: wait for the rest.
        if (this.reply) this.armGuard()
        if (claim) this.armClaim()
      },
      voiceSpeech: (words) => {
        // Nobody hears these: they told nothing and claim nothing (#3783).
        if (this.unheard(now())) return
        // The voice talking over the person mid-command does not cut their words (live-4713c99f).
        if (this.now() - this.lastHeardAt >= HEARING_MS) this.quickReset = true
        if (!this.said) this.saidAt = now()
        this.said += words
        this.voicedCheck(words)
        if (now() - this.line.at >= VOICE_BREAK_MS) this.line = { words: "", from: now(), at: 0, before: this.line.at }
        this.line.words += words; this.line.at = now()
        if (this.d.gemini && this.cutStaleWorking(this.line.words)) {
          this.line.words = ""
          return
        }
        this.showTurn()
        if (this.mutedUntil && !staleWorking(this.line.words)) this.mutedUntil = 0
        if (this.failure) { this.failure.said += words; this.armFailure() }
        if (!this.replyOpen) { this.reply = ""; this.replyOpen = true }
        this.reply += words
        // The tail of an answer the person cut into does not answer their new words.
        if (!this.personOn) this.armEarly()
        this.checkRefused()
        this.armGuard()
        this.armClaim()
      },
      delegation: (t) => this.runDelegation(t),
      error: (msg) => this.d.log(`[voice-live] ${this.id} ${this.engine} error: ${msg}`),
      note: (msg) => this.d.log(`[voice-live] ${this.id} ${this.engine}: ${msg}`),
      refused: (info) => this.onQwenRefused(info),
      replyStart: () => {
        // Proof for the log that Qwen reports its replies at all (#3775).
        if (!this.replySeen) { this.replySeen = true; this.d.log(`[voice-live] ${this.id} ${this.engine} reports its replies`) }
        this.qwenReplying = true
        this.replyFinishedAt = 0
      },
      replyDone: () => {
        this.qwenReplying = false
        this.replyFinishedAt = now()
        if (this.refusedQueue.length) this.partSentAt = 0
        this.checkRefused()
      },
      toRun: (message) => Promise.resolve(this.tellRun(message)),
      // Without a Mac to act on, Qwen is not offered the tool (#3756).
      ...(d.gemini || d.instant ? { screen: (command: string) => this.screenTool(command) } : {}),
      working: () => this.liveTasks() > 0,
      ...(d.gemini && d.camera ? { camera: d.camera } : {}),
      ...(d.gemini && d.speakFallback ? { missedCue: (p: MissedCuePayload) => this.handleMissedCue(p) } : {}),
      ...(d.gemini && d.deliver ? {
        mergedOlder: (older: Array<{ text: string; task?: string }>) => {
          for (const item of older) {
            const clean = stripPrefixes(item.text)
            if (clean) this.d.deliver?.(this.d.agent, clean, "chat")
          }
        },
      } : {}),
    }
    const billed: number[] = []
    this.connect = (instructions) => {
      const n = billed.push(0) - 1
      let q: QwenLive | GeminiLive
      const mine = () => q === this.q || q === this.opening
      const own = Object.fromEntries(Object.entries(events).map(([name, fn]) =>
        [name, (...args: unknown[]) => (mine() ? (fn as (...a: unknown[]) => unknown)(...args) : Promise.resolve(""))])) as GeminiLiveEvents
      const on: GeminiLiveEvents = {
        ...own, error: events.error, note: events.note,
        closed: (reason) => { if (q === this.q) this.upstreamClosed(reason) },
        // Each connection counts from zero: the talk's audio is their sum.
        usage: (s) => { billed[n] = s; this.seconds = billed.reduce((a, b) => a + b, 0) },
      }
      q = d.gemini ? new GeminiLive({ ...d.gemini, ...(instructions ? { instructions } : {}) }, on, d.ws, now)
        : new QwenLive({ ...d.qwen!, ...(instructions ? { instructions } : {}) }, on, d.ws)
      return q
    }
    this.q = this.connect()
    if (d.ear && d.instant) this.ear = new SideEar(d.ear, wavOf,
      (words, startedAt) => {
        if (!this.earTakes(words, startedAt)) return false
        cutIn()
        this.earActs(words)
        return true
      },
      (l) => this.d.log(`[voice-live] ${this.id} ${l}`), now)
    // The owner's other runs finishing reach the voice too (#3565, Gemini only:
    // its news waits for the voice; Qwen would cut in with each).
    if (d.gemini && d.otherRuns) this.unOtherRuns = d.otherRuns((line) => {
      if (this.ended) return
      this.d.log(`[voice-live] ${this.id} other run news (${line.length} chars)`)
      this.q.sendText(line)
    })
    orb.on("message", (data, isBinary) => {
      if (isBinary) {
        const loud = this.now() < this.playsUntil
        if (this.mic.push(data, loud)) this.falseStart.heard()
        this.q.sendAudio(data)
        if (!this.ended) this.ear?.push(data, loud)
        return
      }
      try { if (JSON.parse(data.toString("utf8"))?.type === "stop") this.stop("close_requested") } catch { /* not ours */ }
    })
    orb.on("close", () => this.stop("close_requested"))
  }

  async start(): Promise<boolean> {
    try {
      await this.q.open()
      this.opened = true
      this.text({ type: "ready" })
      this.d.log(`[voice-live] ${this.id} open (agent ${this.d.agent}, ${this.d.gemini?.model ?? this.d.qwen?.region})`)
      this.watchIdle()
      this.watchScreen()
      return true
    } catch (e) {
      const msg = e instanceof QwenLiveError || e instanceof GeminiLiveError ? e.message : `${this.engine} could not start.`
      this.d.log(`[voice-live] ${this.id} open failed: ${msg}`)
      this.text({ type: "note", text: `${msg} I'll carry on turn by turn.` })
      this.end("open_failed", true)
      return false
    }
  }

  /** The provider ended the connection. A lost one is opened again, with what
   *  the person has not heard; after the last try the talk ends as it did (#3797). */
  private upstreamClosed(reason: string): void {
    if (this.ended || this.back) return
    const waits = this.d.reconnectMs ?? RECONNECT_MS
    if (this.now() - this.backAt >= HEALTHY_MS) this.tries = 0
    if (!this.opened || !RECONNECTS.has(reason) || this.tries >= waits.length) { this.end(reason, true); return }
    this.back = this.reconnect(reason, waits)
  }

  private async reconnect(reason: string, waits: number[]): Promise<void> {
    this.feed?.stop()
    this.feed = null
    this.keepUnheard()
    this.dropConnectionState()
    let last = reason
    while (!this.ended && this.tries < waits.length) {
      const wait = waits[this.tries++]!
      this.d.log(`[voice-live] ${this.id} connection ended (${reason}): try ${this.tries} of ${waits.length} to open it again in ${wait}ms`)
      await new Promise<void>((r) => {
        const timer = setTimeout(r, wait)
        this.wakeReconnect = () => { clearTimeout(timer); r() }
      })
      this.wakeReconnect = null
      if (this.ended) return
      const q = this.opening = this.connect(resumeInstructions(this.d.gemini?.instructions || this.d.qwen?.instructions || LIVE_INSTRUCTIONS, this.talk.said))
      try {
        await q.open()
        if (!q.isOpen) throw new Error("it closed again at once")
      } catch (e: any) {
        this.opening = null
        this.d.log(`[voice-live] ${this.id} try ${this.tries} of ${waits.length} failed: ${e?.message ?? e}`)
        const kind = e instanceof QwenLiveError || e instanceof GeminiLiveError ? e.kind : undefined
        if (kind === "billing") last = "no_balance"
        // Another try gets the same answer.
        if (kind === "billing" || kind === "auth" || kind === "config") break
        continue
      }
      this.opening = null
      if (this.ended) { q.close(); return }
      this.resumeOn(q)
      return
    }
    this.end(last, true)
  }

  /** The new connection stands: the talk goes on with it. */
  private resumeOn(q: QwenLive | GeminiLive): void {
    this.keepUntold()
    this.dropConnectionState()
    this.q = q
    this.back = null
    this.backAt = this.now()
    this.d.log(`[voice-live] ${this.id} connection is back on try ${this.tries}, ${this.parts.length} part(s) to tell`)
    // What was held for the person is among the parts now.
    for (const done of this.heldDone.splice(0)) done(true)
    // The missed-cue fallback still speaks: Gemini waits for it here too (#3783).
    if (this.fallbackAc && q instanceof GeminiLive) q.hold(true, true)
    this.watchScreen()
    this.startDrain()
  }

  /** Forgets what only the lost connection knew. */
  private dropConnectionState(): void {
    for (const id of [...this.tasks.keys(), ...this.parts.map((p) => p.task)]) this.oldCalls.add(id)
    if (this.pendingDelegation) this.oldCalls.add(this.pendingDelegation.t.id)
    this.tied.clear()
    if (this.unsaidTimer) clearTimeout(this.unsaidTimer)
    if (this.failureTimer) clearTimeout(this.failureTimer)
    if (this.refusedTimer) clearTimeout(this.refusedTimer)
    if (this.holdTimer) clearTimeout(this.holdTimer)
    this.unsaidTimer = this.failureTimer = this.refusedTimer = this.holdTimer = null
    this.failure = null
    this.qwenReplying = false
    this.personOn = false
    this.replyFinishedAt = this.partSentAt = this.holdFrom = this.replyAt = this.mutedUntil = 0
  }

  /** The connection just broke: what the person has not heard, or heard only
   *  the start of, goes first in line for the new one. */
  private keepUnheard(): void {
    const at = this.now()
    const playing = at - this.lastAudioAt < TALKING_MS || at < this.playsUntil
    const cut = this.qwenReplying || (playing && this.replyFinishedAt < this.lastAudioAt)
    const telling = (u: Unvoiced) => cut && u.sentAt !== undefined && u.sentAt >= this.lastHeardAt
    const again = this.unvoiced.filter((u) => u.sentAt === undefined || this.lastAudioAt < u.sentAt || telling(u))
    this.unvoiced = this.unvoiced.filter((u) => !again.includes(u))
    if (this.lastVoiced && telling(this.lastVoiced)) again.unshift(this.lastVoiced)
    this.lastVoiced = null
    const parts = again.map((u) => ({ task: u.task, content: u.content, asResult: false, resumed: true }))
    const heard = this.heard.trim(), said = this.said.trim()
    // The voice's own answer, or the person's words it had not answered yet;
    // work that runs for them brings its own.
    const broke = cut && !again.some(telling) && !!withoutClaims(said).trim()
    const unanswered = !!heard && !said && !this.handed && !this.tasks.size && !again.length
    if (broke || unanswered) parts.push({
      task: RESUME_TASK, asResult: false, resumed: true,
      content: `${heard ? `I had said: "${heard}". ` : ""}${broke ? `Your answer broke off after: "${said}". Say that answer again, to its end.` : "You had not answered yet. Answer it now."}`,
    })
    this.parts.unshift(...parts)
    this.keepExchange()
    this.keepUntold()
  }

  /** What the lost connection still held and never took: Qwen's refused
   *  messages, Gemini's held results and news. */
  private keepUntold(): void {
    const left = [
      ...this.refusedQueue.splice(0).map((r) => r.info).filter((i) => i.kind !== "screen" && !i.content.startsWith(WAITING_PREFIX)).map((i) => ({ task: i.task, text: i.content })),
      ...(this.q instanceof GeminiLive ? this.q.takeUntold() : []),
    ]
    for (const { task, text } of left) {
      const content = stripPrefixes(text)
      if (!content || this.parts.some((p) => p.content.includes(content) || content.includes(stripPrefixes(p.content)))) continue
      this.parts.push({ task: task ?? "news", content, asResult: false, resumed: true })
    }
  }

  /** Ends the talk from our side: the person stopped, or the settings changed (C5). */
  stop(reason: string): void {
    if (this.ended) return
    this.q.close()
    this.end(reason, false)
  }

  /** Gemini sees the front window while the talk is open (#3624). */
  private watchScreen(): void {
    const q = this.q
    if (!this.d.screenFeed || !(q instanceof GeminiLive) || this.ended) return
    this.feed = this.d.screenFeed(
      (jpeg) => { if (!this.ended) q.sendVideo(jpeg) },
      (line) => this.d.log(`[voice-live] ${this.id} ${line}`),
    )
    this.feed.start()
  }

  /** Checks now and then whether the owner left the talk open with work running. */
  private watchIdle(): void {
    if (!this.d.deliver) return
    const idleMs = this.d.idleEndMs ?? IDLE_END_MS
    this.idleTimer = setInterval(() => this.idleCheck(idleMs), Math.min(1_000, Math.max(10, idleMs / 4)))
    this.idleTimer.unref?.()
  }

  /** Work is running, nothing waits to be said, nobody talks, and the owner
   *  has been quiet for `idleMs`: the agent ends the talk, the work goes on. */
  private idleCheck(idleMs: number): void {
    if (this.ended || this.back || !this.tasks.size || this.parts.length || this.talking()) return
    const quietFor = this.now() - Math.max(this.startedAt, this.lastHeardAt, this.playsUntil, this.partSentAt)
    if (quietFor < idleMs) return
    this.d.log(`[voice-live] ${this.id} owner quiet ${quietFor}ms with ${this.tasks.size} task(s) running: the agent ends the talk, the work goes on`)
    this.detached = true
    this.text({ type: "note", text: AGENT_END_NOTE })
    this.q.close()
    this.end("agent_ended", false)
  }

  get open(): boolean { return !this.ended }

  /** The agent this talk is with. */
  get agent(): string { return this.d.agent }

  /** Another run of this agent wants the owner (#2854): Qwen says it in
   *  this talk, once the person is not talking, instead of a second ring.
   *  `done` says whether it reached Qwen: false when the talk ended first,
   *  so the call can ring instead. */
  relay(message: string, done?: (said: boolean) => void): boolean {
    if (this.ended) return false
    this.d.log(`[voice-live] ${this.id} a call of ${this.d.agent} is said in this talk`)
    this.toQwen("call", message, false, done)
    return true
  }

  private armGuard(): void {
    this.clearGuard()
    this.guardTimer = setTimeout(() => this.guard(), this.d.claimGuardMs ?? CLAIM_GUARD_MS)
  }

  private clearGuard(): void {
    if (this.guardTimer) clearTimeout(this.guardTimer)
    this.guardTimer = null
  }

  /** The voice claims it is doing the words, nothing handed over: soon ours. */
  private armClaim(): void {
    if (this.claimTimer || this.delegated || !this.ask.trim() || !claimed(this.reply)) return
    this.claimTimer = setTimeout(() => {
      this.claimTimer = null
      if (!this.delegated && claimed(this.reply)) this.guard()
    }, this.d.claimEarlyMs ?? CLAIM_EARLY_MS)
  }

  /** The person spoke after the last words we heard: those are still on
   *  their way. Null when the microphone cannot tell. */
  private wordsComing(): boolean | null {
    const at = this.mic.lastBefore(this.now())
    return at === null ? null : at > this.lastHeardAt
  }

  /** The person spoke after `at` (Qwen only: Gemini's words come first). */
  private spokenSince(at: number): boolean {
    return !this.d.gemini && (this.mic.lastBefore(this.now()) ?? this.lastHeardAt) > at
  }

  /** The words heard now were spoken before Qwen's hand-over, so they are
   *  the ones it took (#3740): once per hand-over. */
  private takenEarly(): boolean {
    const at = this.owedAt
    this.owedAt = 0
    if (!at || this.now() - at > WORDS_LATE_MS) return false
    const spoken = this.mic.lastBefore(this.now())
    // With no microphone, words after its result went to the voice are new.
    return spoken === null ? !this.told : spoken <= at + HAND_OVER_SLACK_MS
  }

  /** Qwen answers before it sends the person's words (#3740): its last line,
   *  when it only claims to do something and came after they spoke. */
  private claimBefore(): string {
    const { words, from, before } = this.line
    if (this.d.gemini || !claimed(words) || this.now() - from > WORDS_LATE_MS) return ""
    if (this.mic.lastBefore(this.now()) !== null && (this.mic.lastBefore(from) ?? 0) <= before) return ""
    return words
  }

  private clearClaim(): void {
    if (this.claimTimer) clearTimeout(this.claimTimer)
    this.claimTimer = null
  }

  /** Gemini's voice starts answering the person's words (#3666): they go to
   *  the agent EARLY_MS later, while it talks, not once a "checking" line
   *  has ended and the claim guard waited 4 s after it. */
  private armEarly(): void {
    if (!this.d.gemini || this.earlyTimer || this.ended || !this.ask.trim()) return
    this.earlyTimer = setTimeout(() => { this.earlyTimer = null; this.earlyHandOver() }, this.d.earlyHandOverMs ?? EARLY_MS)
  }

  private stopEarlyTimer(): void {
    if (this.earlyTimer) clearTimeout(this.earlyTimer)
    this.earlyTimer = null
  }

  private clearEarly(): void {
    this.stopEarlyTimer()
    this.joining = false
  }

  /** The person goes on with words handed over a moment ago (#3410): that
   *  task is stopped and its words come back, so the whole goes as one run.
   *  "" when these words are their own: the task answered or acted already,
   *  Gemini asked for it too, or they are "stop", thanks or a question about it. */
  private goesOn(words: string, gap: number): string {
    const e = this.early
    if (!e || gap > GOES_ON_MS || isStop(words) || smallTalk(words, this.d.name || this.d.agent) || asksAboutRun(words)) return ""
    this.early = null
    if (SENTENCE_OVER.test(e.words) && !CARRIES_ON.test(words)) return ""
    const task = this.tasks.get(e.id)
    const pick = [...this.picking].find((p) => p.words === e.words)
    if ((!task && !pick) || this.answered.has(e.id) || this.stopped.has(e.id) || this.tied.has(e.id)) return ""
    this.joined.add(e.id)
    if (pick) pick.dropped = "joined"
    if (task) {
      this.stopped.add(e.id)
      task.abort()
      this.parts = this.parts.filter((p) => { if (p.task === e.id) p.done?.(false); return p.task !== e.id })
      if ("dropSteps" in this.q) this.q.dropSteps(e.id)
    }
    this.handed--
    this.d.log(`[voice-live] ${this.id} the person goes on ${gap}ms after task ${e.id}'s words: stopped, its words go with the rest as one task`)
    return e.words
  }

  /** Words joined to a stopped task's go once the person is quiet, whether
   *  or not the voice says something. `speaking`: more may be on its way. */
  private armJoined(speaking = false): void {
    this.stopEarlyTimer()
    const wait = this.d.earlyHandOverMs ?? EARLY_MS
    this.earlyTimer = setTimeout(() => { this.earlyTimer = null; this.earlyHandOver(); this.joining = false },
      !speaking && SENTENCE_OVER.test(this.ask) ? wait : Math.max(wait, JOINED_QUIET_MS))
  }

  /** Hands the person's words over in parallel with the voice's answer; its
   *  result is told as the answer once ready, and a later hand_over of the
   *  same words is answered from it (#3568). Left to the voice: small talk,
   *  "stop", screen commands (the short path), a question about the running
   *  work, and words while the voice tells a result. */
  private earlyHandOver(): void {
    const words = this.ask.replace(/\s+/g, " ").trim()
    const joined = this.joining
    if (this.ended || this.guarded || (this.told && !joined) || !words) return
    if (words.split(" ").length < GUARD_MIN_WORDS || smallTalk(words, this.d.name || this.d.agent)) return
    const lists = !!this.d.runs && asksWhatRuns(words)
    if (!joined && (instantCommand(words) || (!lists && this.liveTasks() && asksAboutRun(words)))) return
    this.ask = ""; this.delegated = true
    this.clearEarly()
    this.clearClaim()
    this.dropQuick()
    const id = `${GUARD_TASK}${++this.guardNo}`
    this.guarded = { id }
    this.handed++
    const runs = this.runsAnswer(id, words)
    if (runs) { this.guarded.answer = runs; this.toQwen(id, runs, true); return }
    this.d.log(`[voice-live] ${this.id} task ${id} handed over by the session as the voice answers, ${this.now() - this.lastHeardAt}ms after the last words: ${clipLog(words)}`)
    this.early = { id, words }
    const before = this.lastAnswer ? `\n\nWhat you said just before these words: "${clipLog(this.lastAnswer)}"` : ""
    const brief = words + before + (joined ? JOINED_NOTE : "")
    const message = this.d.hear ? this.d.hear(brief) : brief
    // Words the short path did not take can still be a screen action (#3476).
    if (this.d.instant) void this.instantOr(id, [words], message)
    else this.queueTask(id, message)
  }

  /** The voice went quiet after its answer. When that answer only said it
   *  is checking and Qwen handed nothing over, the person's words go to the
   *  agent from here, so the question is never lost (#2796). */
  private guard(): void {
    this.guardTimer = null
    if (this.ended) return
    this.replyOpen = false
    if (!this.reply.trim()) return
    const unchecked = this.uncheckedReply()
    // What runs is never the voice's to know, however it put its answer (#3767).
    const lists = !!this.d.runs && !this.delegated && asksWhatRuns(this.ask)
    if (!unchecked && !lists && !claimed(this.reply)) {
      // The voice answered by itself (a greeting, a result told).
      this.ask = ""; this.reply = ""; this.delegated = false
      return
    }
    // The claim is about the task Qwen handed over.
    // Consumed: the next words' claim is guarded again (#3666).
    if (this.delegated) { this.ask = ""; this.reply = ""; this.delegated = false; return }
    const words = this.ask.replace(/\s+/g, " ").trim()
    // No words heard yet: they may still come, and re-arm the guard.
    if (!words) return
    this.ask = ""
    if (words.split(" ").length < GUARD_MIN_WORDS) { this.reply = ""; return }
    const said = this.reply.replace(/\s+/g, " ").trim()
    this.reply = ""
    // "I'm still waiting on the agent" is true while its work runs: only new
    // words that are not about that work are lost with it (#3767).
    if (this.liveTasks() && saysWithAgent(said) && !lists && (asksAboutRun(words) || smallTalk(words, this.d.name || this.d.agent))) return
    const id = `${GUARD_TASK}${++this.guardNo}`
    this.guarded = { id, words }
    if (!this.d.gemini) this.lastHandOver = { at: this.now(), micAt: this.mic.lastBefore(this.now()), sentence: words, taken: [words], outputSent: false }
    this.handed++
    this.dropQuick()
    const runs = this.runsAnswer(id, words)
    if (runs) { this.guarded.answer = runs; this.toQwen(id, runs, true); return }
    if (isStop(words) && this.liveTasks()) { this.toQwen(id, this.stopWork(id, "the claim guard", words), true); return }
    this.d.log(unchecked
      ? `[voice-live] ${this.id} unconfirmed claim: the voice stated "${clipLog(said)}" with nothing handed over or told: task ${id} handed over by the session: ${clipLog(words)}`
      : `[voice-live] ${this.id} voice said "${clipLog(said)}" and handed nothing over: task ${id} handed over by the session: ${clipLog(words)}`)
    // A screen command the voice only said it would do is still done at once (#3476).
    if (this.d.instant) void this.instantOr(id, [words], words)
    else this.queueTask(id, words)
  }

  private armQuick(words: string): void {
    if (this.quickReset) { this.quick = ""; this.quickReset = false }
    this.quick += words
    if (this.quickTimer) clearTimeout(this.quickTimer)
    this.quickTimer = setTimeout(() => this.quickCheck(), this.quickWait())
  }

  /** How long before the words so far are checked as a command: a simple
   *  one once the microphone has been quiet QUIET_MS, never later than
   *  QUICK_MS after the words; anything else QUICK_MS. */
  private quickWait(armed = true): number {
    const cmd = instantCommand(this.quick.replace(/\s+/g, " ").trim())
    const quiet = this.micQuiet()
    const left = Math.max(0, QUICK_MS - (this.now() - this.lastHeardAt))
    if (cmd && careful(cmd)) return this.carefulWait(quiet)
    if (!cmd || quiet === null) return armed ? QUICK_MS : left
    return Math.min(Math.max(0, QUIET_MS - quiet), left)
  }

  /** What is left of CAREFUL_QUICK_MS for a command the next word could
   *  change: counted from the microphone's quiet, as the provider's words
   *  come up to two seconds after it, with QUIET_MS after the words for the
   *  rest of them. From the words when the microphone heard nothing. */
  private carefulWait(quiet: number | null): number {
    const sinceWords = this.now() - this.lastHeardAt
    if (quiet === null) return Math.max(0, CAREFUL_QUICK_MS - sinceWords)
    return Math.max(0, Math.min(CAREFUL_QUICK_MS - sinceWords, Math.max(CAREFUL_QUICK_MS - quiet, QUIET_MS - sinceWords)))
  }

  /** Quiet microphone up to now; null with no microphone audio heard. */
  private micQuiet(): number | null {
    const at = this.now()
    const last = this.mic.lastBefore(at)
    return last === null ? null : at - last
  }

  private dropQuick(): void {
    if (this.quickTimer) clearTimeout(this.quickTimer)
    this.quickTimer = null
    this.quick = ""
  }

  /** The person went quiet and their words are one whole screen command
   *  ("minimize the window I have open"): it is done now, not once Gemini
   *  hands it over or the claim guard does (#3476, live-8837b613: 8.4 s to
   *  the guard's hand-over, then a full agent turn). A later hand-over of
   *  the same words is answered from it (#3568). */
  private quickCheck(): void {
    this.quickTimer = null
    const words = this.quick.replace(/\s+/g, " ").trim()
    if (this.ended || this.guarded || !words) return
    const cmd = instantCommand(words)
    // The end of a longer sentence goes with it (#3410).
    if (!cmd || (this.joining && cmd.kind !== "stop")) return
    // Nothing running: the voice itself stops talking. Its words are
    // used up, so the next command is not read after them (#3612 soak).
    if (cmd.kind === "stop" && !this.liveTasks()) { this.quick = ""; return }
    if (cmd.kind !== "stop" && cmd.kind !== "queue") {
      const wait = this.quickWait(false)
      if (wait > 0) { this.quickTimer = setTimeout(() => this.quickCheck(), wait); return }
      const quiet = this.micQuiet()
      // Done before QUICK_MS: if the person goes on talking, it was early.
      if (!careful(cmd) && quiet !== null && this.now() - this.lastHeardAt < QUICK_MS) this.falseStart.acted(this.engineId, this.id, cmd, quiet, "short quiet")
    }
    this.runQuick(cmd, words, "the short path")
  }

  /** Whether the side ear's words are a command to do now. Not one the next
   *  word could change, nor one the provider's own words already brought. */
  private earTakes(words: string, startedAt: number): boolean {
    const cmd = instantCommand(words)
    if (this.ended || !cmd || careful(cmd) || this.providerAt >= startedAt) return false
    return cmd.kind !== "stop" || this.liveTasks() > 0 || !!this.d.held?.active
  }

  /** Does the command the side ear heard, as if the provider's words had
   *  come (#3615): theirs come later and are only its echo. */
  private earActs(words: string): void {
    const cmd = instantCommand(words)!
    const quiet = this.micQuiet()
    this.lastHeardAt = this.now()
    this.d.log(`[voice-live] ${this.id} side ear heard "${clipLog(words)}" at +${this.lastHeardAt - this.startedAt}ms into the talk`)
    if (this.said.trim()) this.keepExchange()
    if (!this.heard) this.heardAt = this.lastHeardAt
    this.heard += ` ${words}`
    this.showTurn()
    this.told = false; this.guarded = null; this.delegated = false
    this.clearClaim()
    this.dropQuick()
    this.echoes.did(words, cmd)
    if (quiet !== null) this.falseStart.acted(this.engineId, this.id, cmd, quiet, "side ear")
    this.runQuick(cmd, words, "the side ear", this.d.earTellMs ?? EAR_TELL_MS)
  }

  /** Does one whole command now. `tellMs`: how long the voice may answer it
   *  itself before the result is told. */
  private runQuick(cmd: InstantCommand, words: string, by: string, tellMs = 0): void {
    if (cmd.kind === "stop") {
      this.quick = ""
      this.ask = ""; this.reply = ""; this.replyOpen = false
      this.clearGuard()
      const id = `${GUARD_TASK}${++this.guardNo}`
      this.handed++
      this.toQwen(id, this.stopWork(id, by, words), true)
      return
    }
    if (cmd.kind === "queue") {
      this.quick = ""
      this.ask = ""; this.reply = ""; this.replyOpen = false
      this.clearGuard()
      const id = `${GUARD_TASK}${++this.guardNo}`
      const said = this.queueSaid()
      this.guarded = { id, answer: said }
      this.handed++
      this.d.log(`[voice-live] ${this.id} what's queued, answered by the session: ${clipLog(said)}`)
      this.d.log(timingLine(this.engineId, this.id, cmd, this.now() - this.lastHeardAt, "", this.micMs(this.lastHeardAt)))
      this.toQwen(id, said, true)
      return
    }
    this.quick = ""
    this.ask = ""; this.reply = ""; this.replyOpen = false
    this.clearGuard()
    this.newestWins(words, by)
    const id = `${GUARD_TASK}${++this.guardNo}`
    this.guarded = { id }
    this.handed++
    this.d.log(`[voice-live] ${this.id} heard a screen command: task ${id} handed over by the session ${this.now() - this.lastHeardAt}ms after the last words: ${clipLog(words)}`)
    void this.instantOr(id, [words], words, tellMs)
  }

  /** From the last loud microphone audio up to `wordsAt` to now (#3615);
   *  from `wordsAt` when the microphone heard nothing before it. */
  private micMs(wordsAt: number): number {
    return this.now() - (this.mic.lastBefore(wordsAt) ?? wordsAt)
  }

  /** How long the engine took from the microphone's quiet to its words. */
  private micParts(wordsAt: number): string {
    const at = wordsAt ? this.mic.lastBefore(wordsAt) : null
    return at === null ? "" : `mic quiet to words ${wordsAt - at} ms, `
  }

  /** The voice's answer states a result nobody checked: nothing handed
   *  over and nothing told to it since the person spoke (#3533). */
  private uncheckedReply(): boolean {
    return !this.delegated && !this.told && answersUnchecked(this.reply)
  }

  /** The person speaks (#3510, the owner 12-18: "she gives priority to me"):
   *  on Gemini the agent's steps and results are held from now until the
   *  voice has answered them, then go all together. Qwen holds its own
   *  results for the floor (floorFree). */
  private personSpeaks(): void {
    if (this.ended || !("hold" in this.q)) return
    this.personAt = this.now()
    this.replyAt = 0
    if (!this.holdFrom) {
      this.holdFrom = this.personAt
      this.q.hold(true)
    }
    this.holdCheck()
  }

  /** The voice started answering the person: the hold now ends with its words. */
  private replyStarts(at: number): void {
    this.replyAt = at
    this.holdCheck()
  }

  /** Releases the hold once the person is quiet and the voice answered:
   *  it said something and has stopped, or it took too long. Checked at
   *  the next moment one of these can end, not polled (#3590). */
  private holdCheck(): void {
    if (this.holdTimer) clearTimeout(this.holdTimer)
    this.holdTimer = null
    if (!this.holdFrom) return
    const at = this.now()
    const cap = this.holdFrom + PERSON_HOLD_MAX_MS
    const ends = [
      this.personAt + HEARING_MS,
      this.replyAt ? 0 : this.personAt + REPLY_WAIT_MS,
      this.replyAt ? Math.min(this.lastAudioAt + TALKING_MS, this.line.at > this.personAt ? this.line.at + REPLY_PAUSE_MS : this.replyAt + REPLY_WORD_MS, this.replyAt + REPLY_HOLD_MS) : 0,
    ].filter((end) => end > at)
    if (this.ended || at >= cap || !ends.length) { this.releaseHold(); return }
    // Audio and words that go on move its end later: the check then sleeps again.
    this.holdTimer = setTimeout(() => this.holdCheck(), Math.min(cap, Math.max(...ends)) - at)
    this.holdTimer.unref?.()
  }

  private releaseHold(why?: string): void {
    if (!this.holdFrom) return
    if (this.holdTimer) clearTimeout(this.holdTimer)
    this.holdTimer = null
    const held = this.now() - this.holdFrom
    const answered = why ?? (this.replyAt ? `answered ${this.replyAt - this.personAt}ms after the last words` : "not answered")
    this.holdFrom = 0
    if (!("hold" in this.q)) return
    const n = this.q.hold(false)
    if (n.steps || n.other) this.told = true
    for (const done of this.heldDone.splice(0)) done(true)
    if (n.steps || n.other || n.dropped) this.d.log(`[voice-live] ${this.id} held ${n.steps} step(s) and ${n.other} other update(s) ${held}ms while the person spoke (${answered}), now sent; ${n.dropped} older step(s) dropped`)
  }

  /** "Scroll down", "next tab": the words already say what to press, so
   *  it is pressed now and its result goes back, with no agent run
   *  (#3410). Anything else goes to the agent as usual. */
  private async instantOr(id: string, words: string[], message: string, tellMs = 0): Promise<void> {
    if (words.some((w) => instantCommand(w)?.kind === "queue")) { if (!this.ended) this.toQwen(id, this.queueSaid(), true); return }
    const done = this.runInstant(id, words)
    const mine = this.guarded?.id === id ? this.guarded : null
    if (mine) mine.done = done
    const said = await done
    // Its words went on: they are another task's now (#3410).
    if (this.joined.has(id)) return
    if (said !== null && this.early?.id === id) this.early = null
    if (said === null) { this.queueTask(id, message); return }
    const open = this.tied.get(id)
    if (tellMs && !mine?.byTool && !open) await new Promise((r) => { setTimeout(r, tellMs).unref?.() })
    // The voice's own call took this result as its answer: not told twice.
    if (mine?.byTool) {
      this.tied.delete(id)
      if (open && !this.ended) this.toQwen(open, ALREADY_ANSWERED + said, true)
      return
    }
    if (!this.ended) this.toQwen(id, said, true)
  }

  /** Runs the words as a screen action on the Mac; what is done, or null
   *  when they are none or it failed. `coming`: the engine called for it
   *  before its words came, so the last words heard are of the sentence
   *  before and time nothing here (#3597). */
  private async runInstant(id: string, words: string[], coming = false): Promise<string | null> {
    const wordsAt = coming ? 0 : this.lastHeardAt
    let asked: string | undefined
    if (this.d.pick && !words.some((w) => instantCommand(w))) {
      // Only the hand-over's own words: two from one sentence are two requests.
      const wait: { words: string; dropped?: string } = { words: words[0] ?? "" }
      this.picking.add(wait)
      const phrase = await this.d.pick(wait.words).catch(() => null)
      this.picking.delete(wait)
      if (wait.dropped) return wait.dropped
      if (!phrase) return null
      this.d.log(`[voice-live] ${this.id} task ${id} read by the on-device model as "${phrase}": ${clipLog(wait.words)}`)
      asked = wait.words
      words = [phrase]
    }
    const t0 = this.now()
    const called = coming ? `mic quiet to call ${this.micMs(t0)} ms (words not in yet), ` : ""
    let wheelAt = 0
    const unwheel = onWheelTurned(() => { wheelAt ||= this.now() })
    let said: string | null = null
    try { said = await this.d.instant!(words) } catch (e: any) {
      this.d.log(`[voice-live] ${this.id} task ${id} instant failed: ${e?.message ?? e}`)
    } finally { unwheel() }
    if (said === null) return null
    const cmd = words.map((w) => instantCommand(w)).find(Boolean)
    if (cmd) this.d.log(timingLine(this.engineId, this.id, cmd, this.now() - (wordsAt || t0), `${called}${this.micParts(wordsAt)}${wordsAt ? `heard to start ${t0 - wordsAt} ms, ` : ""}action ${this.now() - t0} ms`, this.micMs(wordsAt || t0)))
    this.d.log(`[voice-live] ${this.id} task ${id} done at once in ${this.now() - t0} ms` +
      `${wordsAt ? `, ${this.now() - wordsAt}ms after the last words` : ""}${wheelTimings(wordsAt, wheelAt)}: ${clipLog(said)}`)
    if (this.guarded?.id === id) { this.guarded.answer = said; this.cutFiller(id) }
    if (cmd) this.handled = [...this.handled, { id, command: words.find((w) => instantCommand(w))!, ...(asked ? { asked } : {}), said, at: this.now() }].slice(-HANDLED_KEPT)
    return said
  }

  /** The done command this Gemini call is late for (#3756): it is not the
   *  guard's own, and the person's words now do not ask for it again. */
  private lateCall(command: string) {
    const g = this.guarded, own = g?.did?.command ?? g?.words
    if (g && (!own || sameCommand(command, own))) return undefined
    if (ONCE_MORE.test(this.ask)) return undefined
    const now = new Set(allWords(this.ask))
    const again = allWords(command).every((w) => now.has(w)) || (!!this.ask.trim() && sameCommand(command, this.ask))
    return again ? undefined : this.handled.findLast((h) => !this.called.has(h.id) && this.now() - h.at < LATE_CALL_MS && sameCommand(command, h.command))
  }

  /** Checks whether a Qwen screen call or hand-over has new words from the
   *  person since the last hand-over, or is a second request from the same
   *  sentence (#3775). Returns "yes", "no", or "wait" (no mic audio yet). */
  private hasNewWordsSinceHandOver(request: string, context?: string): "yes" | "wait" | "no" {
    if (this.d.gemini || !this.lastHandOver) return "yes"
    if (this.ask.trim()) return "yes"
    const micAt = this.mic.lastBefore(this.now())
    if (micAt !== null && micAt > Math.max(this.lastHandOver.micAt ?? 0, this.lastHandOver.at)) return "yes"
    if (this.sameSentenceRequest(request)) {
      this.lastHandOver.taken.push(request)
      return "yes"
    }
    if (context && this.hasNewContextWords(context)) return "yes"
    if (micAt === null) {
      if (this.lastHeardAt === 0 && !this.lastHandOver.outputSent) return "yes"
      return "wait"
    }
    return "no"
  }

  /** True when `request` matches an unconsumed part of the person's sentence
   *  from the last hand-over, or arrives right beside it before words come (#3775). */
  private sameSentenceRequest(request: string): boolean {
    const lo = this.lastHandOver
    if (!lo) return false
    if (!lo.sentence) {
      return !lo.outputSent && this.now() - lo.at <= SAME_TURN_MS
    }
    const sentenceWords = requestWords(lo.sentence)
    const takenWords = new Set<string>()
    for (const t of lo.taken) for (const w of requestWords(t)) takenWords.add(w)
    const leftover = new Set([...sentenceWords].filter((w) => !takenWords.has(w)))
    if (!leftover.size) return false
    const req = requestWords(request)
    let hits = 0
    for (const w of req) if (leftover.has(w)) hits++
    if (!hits) return false
    return lo.outputSent ? hits >= Math.ceil(req.size / 2) : true
  }

  /** True when Qwen's delegation context contains user words not yet heard (#3775). */
  private hasNewContextWords(context: string): boolean {
    const marker = "The user said:"
    const idx = context.indexOf(marker)
    if (idx < 0) return false
    const userPart = context.slice(idx + marker.length)
    for (const w of requestWords(userPart)) {
      if (!this.allHeardWords.has(w)) return true
    }
    return false
  }

  /** Handles a delegation from Qwen or Gemini (#2796, #3756, #3775). */
  private runDelegation(t: Delegation, wordsOverride?: string): void {
    const now = this.now
    this.handed++
    // Handing the person's words over is the voice answering them.
    if (this.holdFrom && !this.replyAt) this.replyStarts(now())
    const words = (wordsOverride ?? this.ask).trim()
    const coming = words || this.d.gemini ? false : this.wordsComing()
    const before = this.delegated
    // Check for duplicate of guard/screen first so late duplicates still get answered.
    const did = this.guarded?.did
    const since = did && this.spokenSince(did.at)
    const same = did ? !since && onlyCommand(t.summary, did.command)
      : !coming || !this.guarded?.words || voices(keyWords(t.summary), this.guarded.words)
    const dup = same ? this.guarded : null
    if (dup) {
      this.ask = ""; this.reply = ""; this.replyOpen = false; this.delegated = true
      this.clearGuard(); this.clearClaim(); this.clearEarly(); this.dropQuick()
      this.handed--
      this.d.log(`[voice-live] ${this.id} task ${t.id} not run: task ${dup.id} already took the same words (${dup.answer === undefined ? "running" : "answered"}): ${clipLog(t.summary)}`)
      if (dup.answer !== undefined) dup.byTool = true
      if (this.q instanceof GeminiLive) {
        // Still running: the call stays open for its answer.
        if (dup.answer === undefined && !this.tied.has(dup.id)) { this.tied.set(dup.id, t.id); return }
        // Done, and its answer still waits to be asked for: it goes on this call.
        if (dup.answer !== undefined && this.q.sendWaiting(t.id, dup.id)) return
      }
      this.toQwen(t.id, dup.answer === undefined ? ALREADY_RUNNING : ALREADY_ANSWERED + dup.answer, true)
      return
    }
    // Qwen (#3775): a hand-over with no new words from the person since the last
    // hand-over starts nothing (two real requests in one sentence still both run).
    const hadHandOver = this.lastHandOver
    const allow = wordsOverride !== undefined ? "yes" : this.hasNewWordsSinceHandOver(t.summary, t.context)
    if (allow === "no") {
      this.handed--
      this.d.log(`[voice-live] ${this.id} task ${t.id} ignored (no new words from the person since the last hand-over): ${clipLog(t.summary)}`)
      return
    }
    if (allow === "wait") {
      this.handed--
      if (this.pendingDelegation) clearTimeout(this.pendingDelegation.timer)
      const timer = setTimeout(() => {
        if (this.pendingDelegation?.t !== t) return
        this.pendingDelegation = null
        this.d.log(`[voice-live] ${this.id} task ${t.id} ignored (no new words arrived since the last hand-over): ${clipLog(t.summary)}`)
      }, PENDING_DELEGATION_MS)
      timer.unref?.()
      this.pendingDelegation = { t, timer }
      return
    }
    // Qwen handed it over itself: nothing for the guard to do.
    this.ask = ""; this.reply = ""; this.replyOpen = false; this.delegated = true
    this.clearGuard()
    this.clearClaim()
    this.clearEarly()
    // The voice took the words: the short path must not do them again.
    this.dropQuick()
    // "Stop" handed over: the running work is cancelled now, never queued behind it.
    const stop = [words, t.summary].some(isStop)
    if (stop) this.letGo()
    if (stop && this.liveTasks()) {
      this.toQwen(t.id, this.stopWork(t.id, "the hand-over", words), true)
      return
    }
    // Its words are not heard yet: they belong to it when they come. With
    // no microphone, a hand-over whose result is not told yet had them.
    if (!words && !this.d.gemini && (coming ?? (!before || this.told))) { this.owedAt = now(); this.told = false }
    this.providerAt = now()
    if (!this.d.gemini) {
      if (hadHandOver && this.lastHandOver === hadHandOver && !words && !coming) {
        this.lastHandOver.at = now()
      } else {
        this.lastHandOver = { at: now(), micAt: this.mic.lastBefore(now()), sentence: words, taken: [t.summary], outputSent: false }
      }
    }
    const runs = this.runsAnswer(t.id, t.summary || words)
    if (runs) { this.guarded = { id: t.id, answer: runs }; this.toQwen(t.id, runs, true); return }
    this.tookOver = { words: t.summary, at: now() }
    this.d.log(`[voice-live] ${this.id} task ${t.id} handed over: ${clipLog(t.summary)}`)
    // Qwen's context quotes earlier words too: what was done of them is said (#3756).
    const news = this.handled.filter((h) => !h.told && now() - h.at < LATE_CALL_MS)
    for (const h of news) h.told = true
    const part = news.length ? `Screen commands already handled, only do what is still asked: ${news.map((h) => `"${h.asked ?? h.command}" (${h.said})`).join("; ")}` : ""
    const brief = [t.summary, t.context, part].filter(Boolean).join("\n\n")
    const message = this.d.hear ? this.d.hear(brief) : brief
    if (message !== brief) this.d.log(`[voice-live] ${this.id} task ${t.id} brief: heard names put in their written form`)
    const more = !!did && !since && !same && commandAndMore(t.summary, did.command)
    if (this.d.instant && !more) void this.instantOr(t.id, [t.summary, words], message)
    else this.queueTask(t.id, message)
  }

  /** The voice's screen tool (Gemini #3590, Qwen #3756): the command runs on the Mac with no
   *  agent run, and the call is answered only once it returned, so the
   *  voice says "done" when it is. Words the session already acts on
   *  (the quick path, the guard) are answered from that task, never run twice.
   *  Qwen can call before we hear the words the call is for. */
  private async screenTool(command: string): Promise<string> {
    const notOne = this.d.gemini ? NOT_A_SCREEN_ACTION : QWEN_NOT_A_SCREEN_ACTION
    const by = `${this.engine}'s screen call`
    // "Stop" is never answered from the task it stops.
    if (isStop(command)) {
      if (!this.d.gemini && this.hasNewWordsSinceHandOver(command) !== "yes") {
        this.d.log(`[voice-live] ${this.id} screen call ignored (no new words from the person since the last hand-over): ${clipLog(command)}`)
        return QWEN_NO_NEW_REQUEST
      }
      this.letGo()
    }
    if (isStop(command) && this.liveTasks()) {
      const id = `screen-${++this.guardNo}`
      this.handed++
      const said = this.stopWork(id, by, command)
      this.guarded = { id, answer: said, byTool: true }
      this.told = true
      return said
    }
    const coming = !this.d.gemini && !this.ask.trim() && !!this.wordsComing()
    const late = this.d.gemini && this.lateCall(command)
    if (late) {
      this.called.add(late.id)
      this.d.log(`[voice-live] ${this.id} screen call not run: already done ${this.now() - late.at}ms ago: ${clipLog(command)}`)
      return ALREADY_ANSWERED + late.said
    }
    const g = this.guarded
    // Not the same request: spoken since, the next command of the sentence, or
    // one more of the same ("twice"). One that was not done is not tried again.
    let next = !!g && ((coming && this.spokenSince(g.did?.at ?? 0)) || (!!g.did && !(notDone(g.answer) && sameCommand(command, g.did.command))))
    if (g && !next && !g.did && g.done && this.called.has(g.id)) {
      const stops = this.stops, before = await g.done
      if (this.stops !== stops) return STOPPED_SAID
      next = before !== null && !notDone(before)
    }
    const dup = next ? null : g
    if (dup) {
      this.called.add(dup.id)
      dup.byTool = true
      const said = dup.answer ?? (dup.done ? await dup.done : null)
      if (said !== null && !this.d.gemini) for (const p of this.parts) if (p.task === dup.id && p.asResult) p.taken = true
      this.d.log(`[voice-live] ${this.id} screen call answered from task ${dup.id} (${said === null ? "running" : "done"}): ${clipLog(command)}`)
      return said ?? ALREADY_RUNNING
    }
    const cmd = instantCommand(command)
    const took = this.tookOver
    if (!this.d.gemini && took && !this.spokenSince(took.at) && sameCommand(command, took.words)) {
      this.d.log(`[voice-live] ${this.id} screen call not run: its words were just handed over as a task: ${clipLog(command)}`)
      return ALREADY_RUNNING
    }
    if (!this.d.gemini && this.hasNewWordsSinceHandOver(command) !== "yes") {
      this.d.log(`[voice-live] ${this.id} screen call ignored (no new words from the person since the last hand-over): ${clipLog(command)}`)
      return QWEN_NO_NEW_REQUEST
    }
    if (cmd?.kind === "queue") {
      const said = this.queueSaid()
      this.told = true
      this.d.log(`[voice-live] ${this.id} screen call what's queued: ${clipLog(said)}`)
      return said
    }
    if (cmd && !this.ended) this.newestWins(command, by)
    if (this.ended || !this.d.instant || !cmd || cmd.kind === "stop") {
      this.d.log(`[voice-live] ${this.id} screen call is no quick screen action: ${clipLog(command)}`)
      return notOne
    }
    this.providerAt = this.now()
    // The words are not heard yet: they belong to this call when they come.
    if (coming) this.owedAt = this.now()
    this.dropQuick()
    this.ask = ""; this.reply = ""; this.replyOpen = false
    this.clearGuard()
    this.clearClaim()
    const id = `screen-${++this.guardNo}`
    this.called.add(id)
    const done = this.runInstant(id, [command], coming)
    this.guarded = { id, done, byTool: true, did: { command, at: this.now() } }
    this.handed++
    this.d.log(`[voice-live] ${this.id} screen call: task ${id} run on the Mac ${coming ? "before its words came" : `${this.now() - this.lastHeardAt}ms after the last words`}: ${clipLog(command)}`)
    const said = await done
    this.told = true
    if (said === null) {
      if (this.guarded?.id === id) this.guarded = null
      // Kept for the claim guard, should Qwen say it does it and hand nothing over.
      if (!this.d.gemini) this.ask ||= command
      return notOne
    }
    return said
  }

  /** The person's screen command is done: what the voice is saying meanwhile
   *  ("I'll hand that window minimization over") is stale, so the orb drops
   *  what it has queued and the result is heard next (#3476, review 12-19). */
  private cutFiller(id: string): void {
    const at = this.now()
    // What plays is an answer, not filler (#3783).
    if (this.fallbackAc) return
    if (this.ended || (at - this.lastAudioAt >= TALKING_MS && at >= this.playsUntil)) return
    this.d.log(`[voice-live] ${this.id} task ${id} done: the voice's filler cut, ${Math.max(0, this.playsUntil - at)}ms of it queued`)
    this.flushed = true; this.playsUntil = at; this.text({ type: "flush" })
  }

  /** How many tasks run or wait that the person has not stopped and that have not answered. */
  private liveTasks(): number {
    let n = 0
    for (const t of this.tasks.keys()) if (!this.stopped.has(t) && !this.answered.has(t)) n++
    return n
  }

  /** Captures the front app, window title and browser tab when the person speaks (#3779). */
  private captureScreen(): void {
    if (!this.d.screenContext || this.ended) return
    this.turnScreen = { at: this.now(), promise: this.d.screenContext().catch(() => null) }
  }

  /** Appends the turn's screen context to a hand-over message, bounded by SCREEN_CONTEXT_MS (#3779). */
  private async withScreenContext(message: string): Promise<string> {
    if (!this.d.screenContext) return message
    const fresh = this.turnScreen && this.now() - this.turnScreen.at <= SCREEN_CONTEXT_MAX_AGE_MS
      ? this.turnScreen.promise
      : this.d.screenContext().catch(() => null)
    let timer: ReturnType<typeof setTimeout> | null = null
    const ctx = await Promise.race([
      fresh,
      new Promise<null>((r) => { timer = setTimeout(() => r(null), SCREEN_CONTEXT_MS); timer.unref?.() }),
    ]).finally(() => { if (timer) clearTimeout(timer) })
    const note = formatScreenContext(ctx)
    return note ? `${message}\n\n${note}` : message
  }

  /** Aborts the missed-cue fallback immediately, still being sent or only
   *  still playing (#3779, #3783). The caller drops what the orb has queued. */
  private abortFallback(): void {
    this.fallbackAc?.abort()
    this.fallbackOver()
  }

  /** The fallback is over: Gemini gets what was kept from it meanwhile,
   *  unless the person has the floor or the talk ended (#3783). */
  private fallbackOver(): void {
    if (!this.fallbackAc) return
    this.fallbackAc = null
    if (this.fallbackTimer) clearTimeout(this.fallbackTimer)
    this.fallbackTimer = null
    if (this.ended || this.holdFrom || !(this.q instanceof GeminiLive)) return
    const n = this.q.hold(false)
    if (n.steps || n.other) this.told = true
    for (const done of this.heldDone.splice(0)) done(true)
  }

  /** Ends the fallback once its speech has played out, or stalled. Checked
   *  at the next moment one of these can happen. */
  private fallbackCheck(ac: AbortController, sent: boolean, lastPcmAt: number): void {
    if (this.fallbackAc !== ac) return
    if (this.fallbackTimer) clearTimeout(this.fallbackTimer)
    const end = sent ? this.playsUntil : Math.max(this.playsUntil, lastPcmAt) + FALLBACK_STALL_MS
    const left = Math.ceil(end - this.now())
    if (left > 0) {
      this.fallbackTimer = setTimeout(() => this.fallbackCheck(ac, sent, lastPcmAt), left)
      this.fallbackTimer.unref?.()
      return
    }
    if (!sent) {
      this.d.log(`[voice-live] ${this.id} missed-cue fallback speech failed: no sound for ${FALLBACK_STALL_MS}ms`)
      this.abortFallback()
      return
    }
    // A line Gemini is in the middle of is not picked up halfway.
    this.unheardUntil = this.now() + LINE_REST_MAX_MS
    this.fallbackOver()
  }

  /** Whether what Gemini says now is not for the person's ears (#3783): the
   *  fallback speaks, or this is the rest of a line that began meanwhile. */
  private unheard(at: number): boolean {
    if (!this.fallbackAc && (at >= this.unheardUntil || at - this.unheardAt >= TALKING_MS)) { this.unheardUntil = 0; return false }
    this.unheardAt = at
    return true
  }

  /** The person spoke: whatever Gemini says next is for them. */
  private hearGemini(): void {
    this.mutedUntil = 0
    this.unheardUntil = 0
    this.fallbackTold = false
  }

  /** Once a run has answered, the voice cannot say it is still working on it (#3779).
   *  Cuts stale filler audio immediately and triggers immediate delivery of any waiting answer. */
  private cutStaleWorking(line: string): boolean {
    if (this.ended || this.liveTasks() > 0) return false
    const hasPending = this.q instanceof GeminiLive && this.q.hasWaitingAnswer()
    // Told by the fallback, and nothing went to Gemini since (#3783).
    const byFallback = this.fallbackTold && !hasPending && !this.unvoiced.length
    if (!hasPending && !this.unvoiced.length && !byFallback) return false
    if (!staleWorking(line)) return false
    const at = this.now()
    this.flushed = true
    this.playsUntil = at
    this.text({ type: "flush" })
    this.d.log(`[voice-live] ${this.id} cut stale "still working" after work already answered: "${clipLog(line)}"`)
    const delivered = this.q instanceof GeminiLive ? this.q.deliverNow() : false
    // Do not mute Gemini when the answer went to Gemini (via an open task_news call or earlier),
    // so the start of Gemini's own spoken reply is never dropped.
    // The fallback silences Gemini by itself while it speaks (#3783).
    if (delivered === "cue") this.mutedUntil = at + STALE_MUTE_MS
    if (byFallback) { this.unheardAt = at; this.unheardUntil = at + LINE_REST_MAX_MS }
    return true
  }

  /** Missed-cue short fallback (#3779): flushes stale Gemini audio, speaks the
   *  newest answer directly to the orb, marks it voiced, and archives older results to chat.
   *  Until it has played out Gemini is silenced and gets no news, which it
   *  would speak unheard (#3783). */
  private handleMissedCue(payload: MissedCuePayload): void {
    if (this.ended) return
    this.abortFallback()
    const clean = stripPrefixes(payload.newest.text)
    const at = this.now()
    this.flushed = true
    this.playsUntil = at
    this.text({ type: "flush" })
    // Remove covered tasks from unvoiced so they are not logged as never voiced.
    const covered = new Set([payload.newest.task, ...payload.older.map((o) => o.task)].filter(Boolean))
    this.unvoiced = this.unvoiced.filter((u) => !covered.has(u.task))
    this.d.log(`[voice-live] ${this.id} task ${payload.newest.task ?? "?"} delivered by missed-cue fallback ${payload.waitedMs}ms after oldest ready (${payload.older.length} older archived to chat)`)
    for (const item of payload.older) {
      const olderClean = stripPrefixes(item.text)
      if (olderClean) this.d.deliver?.(this.d.agent, olderClean, "chat")
    }
    if (!clean) return
    this.told = true
    if (!this.said) this.saidAt = at
    this.said += (this.said ? " " : "") + clean
    this.showTurn()
    this.text({ type: "said", text: clean })
    if (!this.d.speakFallback) return
    const ac = new AbortController()
    this.fallbackAc = ac
    this.fallbackTold = true
    this.unheardAt = 0
    if (this.q instanceof GeminiLive) this.q.hold(true, true)
    this.fallbackCheck(ac, false, at)
    void this.d.speakFallback(clean, (pcm) => {
      if (this.ended || ac.signal.aborted || this.fallbackAc !== ac) return
      const now = this.now()
      if (this.q instanceof GeminiLive) this.q.toldByFallback(clean)
      this.lastAudioAt = now
      this.flushed = false
      this.playsUntil = Math.max(this.playsUntil, now) + pcm.length / PCM_BYTES_PER_MS
      this.orb.send(pcm)
      this.fallbackCheck(ac, false, now)
    }, ac.signal).catch((e: any) => {
      if (ac.signal.aborted) return
      this.d.log(`[voice-live] ${this.id} missed-cue fallback speech failed: ${e?.message ?? e}`)
    }).finally(() => this.fallbackCheck(ac, true, 0))
  }

  /** The person said "stop" (#3476, live-25cfd3e1: guard-4 waited 2945 ms
   *  behind guard-3 and the scroll went on): every task, running or
   *  queued, is aborted now; their untold parts and steps are dropped and
   *  the voice's audio is cut. A hand_over call still gets its answer.
   *  Returns what the person hears. */
  private stopWork(id: string, by: string, words: string): string {
    this.letGo()
    const ids = [...this.tasks.keys()].filter((t) => !this.stopped.has(t))
    for (const t of ids) { this.stopped.add(t); this.tasks.get(t)!.abort() }
    const gone = new Set(ids)
    let parts = 0
    this.parts = this.parts.filter((p) => {
      if (!gone.has(p.task)) return true
      // A hand_over call's answer still goes, as the stop.
      if (p.asResult && this.hasCall(p.task)) { p.content = STOPPED_RESULT; return true }
      parts++
      p.done?.(false)
      return false
    })
    this.refusedQueue = this.refusedQueue.filter((r) => !r.info.task || !gone.has(r.info.task))
    let steps = 0
    if ("dropSteps" in this.q) for (const t of ids) steps += this.q.dropSteps(t)
    this.flushed = true; this.playsUntil = this.now(); this.text({ type: "flush" })
    this.guarded = { id, answer: STOPPED_SAID }
    this.d.log(`[voice-live] ${this.id} stop heard: task ${id} by ${by} stopped ${ids.length} task(s) (${ids.join(", ")}) ${this.now() - this.lastHeardAt}ms after the last words, dropped ${parts} part(s) and ${steps} step(s): ${clipLog(words)}`)
    return STOPPED_SAID
  }

  /** The task has a hand_over call of the voice to answer: its own, or one tied to it. */
  private hasCall(task: string): boolean {
    return !task.startsWith(GUARD_TASK) || this.tied.has(task)
  }

  /** When the person's last words ended, by the microphone when it heard them. */
  private speechEndAt(): number {
    return this.mic.lastBefore(this.lastHeardAt) ?? this.lastHeardAt
  }

  /** Words waiting for the on-device model (#3802) are not done after all. */
  private dropPicking(why: string, except = ""): void {
    for (const p of this.picking) if (p.words !== except) p.dropped = why
  }

  /** "Stop": held keys and the mouse up (#3718), and the screen commands still
   *  waiting dropped, with or without an agent task running (#3756). */
  private letGo(): void {
    this.stops++
    this.dropPicking(STOPPED_SAID)
    const wasFallback = !!this.fallbackAc
    this.abortFallback()
    this.hearGemini()
    if (wasFallback && !this.flushed) { this.flushed = true; this.playsUntil = this.now(); this.text({ type: "flush" }) }
    void this.d.held?.release("stop said", this.speechEndAt())
    const presses = this.d.instantQueue?.cancel() ?? []
    if (presses.length) this.d.log(`[voice-live] ${this.id} stop dropped ${presses.length} waiting screen command(s): ${presses.join(", ")}`)
  }

  /** "No, scroll up" (#3612): the newest words win. Tasks not started yet
   *  and screen commands still waiting are dropped; a running task goes on
   *  (only "stop" ends it). */
  private newestWins(words: string, by: string): void {
    if (!correction(words)) return
    this.dropPicking("Cancelled: the person said something else.", words)
    const waiting = [...this.tasks.keys()].filter((t) => !this.begun.has(t) && !this.stopped.has(t))
    for (const t of waiting) { this.stopped.add(t); this.tasks.get(t)!.abort() }
    const presses = this.d.instantQueue?.cancel() ?? []
    if (waiting.length || presses.length) this.d.log(`[voice-live] ${this.id} newest words win on ${by}: ${waiting.length} waiting task(s) (${waiting.join(", ")}) and ${presses.length} waiting screen command(s) (${presses.join(", ")}) dropped`)
  }

  /** "What's queued" (#3612): screen commands, then the tasks handed over. */
  private queueSaid(): string {
    const q = this.d.instantQueue?.list() ?? { doing: null, waiting: [] }
    const work = [...this.tasks.keys()].filter((t) => !this.stopped.has(t)).map((t) => this.begun.has(t) ? `task ${t} running` : `task ${t} waiting`)
    return queueLine(q, work)
  }

  /** "What is running?" (#3767): the answer from the daemon's run list, with
   *  no agent run. Null when it is another question, or there is no list. */
  private runsAnswer(id: string, words: string): string | null {
    if (!this.d.runs || !asksWhatRuns(words)) return null
    const answer = this.d.runs()
    this.d.log(`[voice-live] ${this.id} task ${id} answered from the run list (${answer.length} chars): ${clipLog(words)}`)
    return answer
  }

  /** A task handed over: it starts at once, beside the ones before it. The
   *  conversation comes first (the owner, #3767): nothing waits for a long job. */
  private queueTask(id: string, message: string): void {
    const ac = new AbortController()
    this.tasks.set(id, ac)
    this.text({ type: "working", tasks: this.tasks.size })
    const handedAt = this.now()
    const asked = message.split("\n")[0].trim()
    this.askedIn.set(id, { turn: this.turnNo, asked: asked.length > 120 ? `${asked.slice(0, 120)}…` : asked })
    void this.runTask(id, message, ac, handedAt)
  }

  private async runTask(id: string, message: string, ac: AbortController, handedAt: number): Promise<void> {
    const clock = this.now
    const startedAt = clock()
    // The words before the hand-over: how long Qwen took to hand it over.
    const wordsAt = this.lastHeardAt
    let firstTextAt = 0, firstSentAt = 0
    let wheelAt = 0
    let pending = ""
    let sentChars = 0
    let first = true
    // Sends what is pending up to its last sentence end (all of it when
    // `all`): the first part as the task's result, later ones as commentary.
    const send = (all: boolean, last = false): void => {
      // An URGENT line waits for a sentence of the answer after it.
      if (first && !all && pending.trimStart().startsWith(URGENT)) {
        const nl = pending.indexOf("\n")
        if (nl < 0 || ![...pending.slice(nl + 1).matchAll(SENTENCE_END)].length) return
      }
      let cut = pending.length
      if (!all) {
        cut = 0
        for (const m of pending.matchAll(SENTENCE_END)) cut = m.index! + 1
      }
      // A model error is no result (#3740): it waits for how the run ends.
      const error = last ? -1 : pending.indexOf(API_ERROR)
      if (error >= 0) cut = Math.min(cut, error)
      const part = pending.slice(0, cut).trim()
      pending = pending.slice(cut)
      if (!part || sentChars >= RESULT_MAX_CHARS) return
      const room = RESULT_MAX_CHARS - sentChars
      let text = part.length > room ? part.slice(0, room) + " … (the rest is on the Hub)" : part
      sentChars += part.length
      let urgent = false
      if (first) {
        const u = urgentOf(text)
        const at = this.askedIn.get(id)
        const late = !!at && this.turnNo > at.turn
        if (u.why) { urgent = true; this.d.log(`[voice-live] ${this.id} task ${id} answer is urgent (${clipLog(u.why)}): it goes first, after the person`) }
        if (late) this.d.log(`[voice-live] ${this.id} task ${id} answer is late (exchange ${at!.turn} asked it, now ${this.turnNo}): the voice names it first`)
        text = (u.why ? urgentNote(u.why) : "") + (late ? lateNote(at!.asked) : "") + u.text
      }
      this.toQwen(id, first ? text : MORE_PREFIX + text, first, undefined, urgent)
      if (first) { first = false; firstSentAt = clock() }
    }
    let outcome: string
    const stopped = () => this.stopped.has(id)
    // A hand_over call is answered even when its work never started.
    const sayStopped = () => { if (first && this.hasCall(id) && !this.ended) this.toQwen(id, STOPPED_RESULT, true) }
    this.begun.add(id)
    let heldAt = 0, heldMs = 0
    // Held by the daemon (low memory, a full disk): not begun until its first sign.
    const goes = (): void => {
      if (heldAt) { heldMs += clock() - heldAt; heldAt = 0 }
      if (this.tasks.has(id)) this.begun.add(id)
    }
    const onProgress = (p: WorkProgress): void => {
      if (p.kind !== "waiting") goes()
      else { this.begun.delete(id); heldAt ||= clock() }
      // Gemini hears each step as it lands (#3476): see progress(). Qwen
      // hears only that the work waits, and behind what (#3767).
      if ("wholeAnswer" in this.q || p.kind === "waiting") this.progress(id, startedAt, p)
    }
    // The talk is over: the answer reaches the owner another way (#3076).
    const handOn = (text: string): void => {
      try { this.d.deliver?.(this.d.agent, text) } catch (e: any) {
        this.d.log(`[voice-live] ${this.id} task ${id} answer not delivered: ${e?.message ?? e}`)
      }
    }
    const unwheel = onWheelTurned(() => { wheelAt ||= clock() })
    const limit = setTimeout(() => ac.abort(), this.d.taskLimitMs ?? TASK_LIMIT_MS)
    try {
      const brief = await this.withScreenContext(message)
      let streamed = false
      const whole = "wholeAnswer" in this.q
      // A block is never words for the voice (#3967). These voices say the
      // answer in their own words, so a drawing could not follow them.
      const words = new DrawTap()
      const answer = this.d.askStream
        ? await this.d.askStream(this.d.agent, brief, {
          onText: (delta) => {
            if (!delta || this.detached || stopped()) return
            goes()
            streamed = true
            if (!firstTextAt) firstTextAt = clock()
            pending += words.push(delta)
            // The first sentence goes as soon as it is written: the voice
            // tells it while the agent works on. Gemini takes one result
            // per call, so it gets the whole answer at the end.
            if (first && !whole) send(false)
          },
          // A tool call is a pause in the text: what came before it goes now.
          onTool: () => { goes(); if (!this.detached && !whole && !stopped()) send(true) },
          onProgress,
          onChat: (chatId) => { this.chats.set(id, chatId) },
        }, ac.signal, { rule: WORK_URGENT_RULE })
        : await this.d.ask(this.d.agent, brief, ac.signal)
      if (answer.trimStart().startsWith(API_ERROR)) throw new Error(answer)
      // Mark answered before sending so liveTasks() / working() immediately drop it (#3779).
      this.answered.add(id)
      if (this.detached) {
        handOn(chatAnswer(answer).trim() || "The agent finished the work from your voice talk but gave no answer.")
        outcome = `answered in ${clock() - startedAt}ms after the talk ended, delivered`
      } else if (stopped()) {
        // It ended anyway: the person stopped it, so its answer is not told.
        sayStopped()
        outcome = `stopped by the person after ${clock() - startedAt}ms`
      } else {
        pending += streamed ? words.flush() : words.push(answer) + words.flush()
        if (!firstTextAt && pending.trim()) firstTextAt = clock()
        send(true, true)
        if (first) this.toQwen(id, "The agent finished but gave no answer.", true)
        if (this.guarded?.id === id) this.guarded.answer = chatAnswer(answer).trim().slice(0, RESULT_MAX_CHARS)
        outcome = `answered in ${clock() - startedAt}ms (${sentChars} chars)`
      }
    } catch (e: any) {
      // It failed: a later hand-over of the same words is a real retry.
      this.answered.add(id)
      if (this.guarded?.id === id) this.guarded = null
      if (stopped()) {
        sayStopped()
        outcome = `stopped by the person after ${clock() - startedAt}ms`
      } else {
        const why = ac.signal.aborted
          ? "The agent did not finish in time, so this task was stopped. Tell the user it did not work and that they can ask again."
          : `The agent's run failed (${failureOf(e)}). Tell the user it did not work; never say it was done.`
        if (this.detached) handOn(ac.signal.aborted
          ? "The work from your voice talk did not finish in time, so it was stopped. Ask again if you still need it."
          : `The work from your voice talk failed (${failureOf(e)}).`)
        else if (!this.ended) this.toQwen(id, first ? why : MORE_PREFIX + why, first, undefined, false, true)
        // Aborted with the talk over: stopped by the end, not by the limit.
        outcome = `${ac.signal.aborted ? (this.ended && !this.detached ? "stopped, talk ended" : "timed out") : "failed"} after ${clock() - startedAt}ms`
      }
    } finally {
      clearTimeout(limit)
      unwheel()
    }
    // How long the person waited, phase by phase: the numbers #2796 cuts.
    const ms = (at: number) => (at ? `${at - startedAt}ms` : "none")
    this.d.log(`[voice-live] ${this.id} task ${id} ${outcome}; ` +
      `handed over ${wordsAt ? `${handedAt - wordsAt}ms` : "?"} after the last words, held ${heldMs + (heldAt ? clock() - heldAt : 0)}ms before it started, ` +
      `first text ${ms(firstTextAt)}, first part sent ${ms(firstSentAt)}${wheelTimings(wordsAt, wheelAt)}`)
    await this.outbox
    this.tasks.delete(id)
    this.askedIn.delete(id)
    this.stopped.delete(id)
    this.answered.delete(id)
    this.begun.delete(id)
    this.chats.delete(id)
    this.taskGone()
    this.text({ type: "working", tasks: this.tasks.size })
  }

  /** A task left: what waits on the running work hears it now (#3590). */
  private taskGone(): void {
    for (const fn of [...this.onTaskGone]) fn()
  }

  /** A step of a task Gemini handed over (#3476, the owner 12-17: "the stream of
   *  the agent response while it's acting"). It goes to Gemini at once,
   *  never held for the floor: Duplex takes it as news, which the voice
   *  hears on its next task_news call and says in its own time, so it cuts
   *  no sentence. Each step is logged with its time since the task started. */
  private progress(task: string, startedAt: number, p: WorkProgress): void {
    if (this.ended || this.detached || !this.tasks.has(task) || this.stopped.has(task)) return
    this.d.log(`[voice-live] ${this.id} task ${task} step +${this.now() - startedAt}ms: ${progressLog(p)}`)
    // A step that went fine with nothing found is news only to the log, as
    // on Claude voice: the next step says the work moved on (#3481 review).
    // What it found (#3565) or a screen action's safe result is said.
    if (p.kind === "done" && !p.failed && !p.said && !p.found) return
    if ("sendProgress" in this.q) this.q.sendProgress(progressNews(p), task)
    else this.toQwen(task, WAITING_PREFIX + progressLine(p), false)
  }

  /** The voice's question or instruction for the running work (#3565,
   *  the owner 12-19: "two-way, like a team"). It is offered to the run, which
   *  reads it after its current step; the voice hears when it was read, or
   *  that the run ended first. The run's answer comes as its next steps. */
  private tellRun(message: string): string {
    if (!this.tasks.size) return "No work is running now: hand it over with hand_over instead."
    // Several can go side by side (#3767): the one the message is about, else the newest.
    const task = runMeant([...this.tasks.keys()].filter((t) => !this.stopped.has(t)), (t) => this.askedIn.get(t)?.asked ?? "", message)
    const offer = this.d.tellRun?.(this.d.agent, message, task && this.chats.get(task)) ?? null
    if (!offer) return "The running work cannot take messages while it runs: hand it over again with hand_over once it is done."
    this.d.log(`[voice-live] ${this.id} told the run (${message.length} chars)`)
    const t0 = this.now()
    let over = false
    let unTaken: (() => void) | undefined
    let safety: ReturnType<typeof setInterval> | null = null
    const finish = (read: boolean, by: string): void => {
      if (over) return
      over = true
      this.onTaskGone.delete(gone)
      unTaken?.()
      if (safety) clearInterval(safety)
      if (!read) offer.withdraw()
      this.d.log(`[voice-live] ${this.id} message to the run ${read ? "read" : "never read"} ${this.now() - t0}ms after it was passed (${by})`)
      if (this.ended) return
      this.q.sendText(read
        ? "The run read your message; its answer comes with its next steps."
        : "The run ended before it read your message: hand it over with hand_over if it still matters.")
    }
    // The task it went to is over: the message was never read.
    const check = (by: string): void => {
      if (offer.taken()) finish(true, by)
      else if (this.ended || !task || !this.tasks.has(task)) finish(false, by)
    }
    const gone = (): void => check("event")
    // Pushed, not polled (#3590): the run taking it, a task leaving, the talk ending.
    this.onTaskGone.add(gone)
    unTaken = offer.onTaken?.(() => finish(true, "event"))
    // A poll stays only as a safety net, and says so when it catches what no event told.
    safety = setInterval(() => {
      const was = over
      check("safety-net poll")
      if (!was && over) this.d.log(`[voice-live] ${this.id} safety-net poll caught the message to the run: no event came`)
    }, unTaken ? TELL_SAFETY_MS : TELL_POLL_MS)
    safety.unref?.()
    if (!unTaken) this.d.log(`[voice-live] ${this.id} the run gives no event for its messages: polling every ${TELL_POLL_MS}ms`)
    return "Passed to the running work: it reads it after its current step."
  }

  /** Queues one part of a task's result; it goes once nobody is talking. */
  private toQwen(task: string, content: string, asResult: boolean, done?: (sent: boolean) => void, urgent = false, failed = false): void {
    // Urgent goes ahead of every part that is not urgent (#3346).
    const at = urgent ? this.parts.findIndex((p) => !p.urgent) : -1
    if (at < 0) this.parts.push({ task, content, asResult, urgent, failed, done })
    else this.parts.splice(at, 0, { task, content, asResult, urgent, done })
    // A wait for the voice on a part behind it ends now.
    if (urgent) this.wakeFloor?.()
    this.startDrain()
  }

  private startDrain(): void {
    if (this.draining || !this.parts.length) return
    this.draining = true
    this.outbox = this.drain()
  }

  /** Sends the parts one at a time, each when the floor is free, so the
   *  voice never cuts its own sentence for the next one (the owner 12-01: "he
   *  cuts himself and talks about something else"). Later parts of the same
   *  task that came in while it waited go in the same breath. */
  private async drain(): Promise<void> {
    try {
      while (this.parts.length && !this.ended) {
        // Gemini takes a result without cutting itself (#3476).
        // An urgent part waits for the person only, not for the voice (#3346).
        if (!("ownsFloor" in this.q)) {
          // An urgent part that came in while waiting waits again, for the person only.
          let head
          do { head = this.parts[0]; await this.floorFree(head.task, !!head.urgent) } while (!this.ended && this.parts[0] !== head)
        }
        if (this.ended) break
        // The connection is lost: the parts wait for the new one (#3797).
        if (this.back) { await this.back; continue }
        // The answer to the person's own words is what the hold waits for:
        // it goes now, not after the voice's 15 s reply hold (#3476).
        if (this.holdFrom && this.parts[0].asResult && this.guarded?.id === this.parts[0].task) this.releaseHold("the answer to their words is ready")
        const p = this.parts.shift()!
        // The answer came, or the work began, while the line waited (#3476).
        if (this.staleWait(p.task, p.content)) { p.done?.(true); continue }
        // Qwen's own call took it while it waited: not told twice (#3756).
        if (p.taken) { p.done?.(true); this.told = true; continue }
        let content = p.content
        const sent = [p.done]
        while (this.parts[0]?.task === p.task && !this.parts[0].asResult && !this.parts[0].failed && !this.parts[0].resumed === !p.resumed) {
          const next = this.parts.shift()!
          const more = next.content
          sent.push(next.done)
          content += " " + (more.startsWith(MORE_PREFIX) ? more.slice(MORE_PREFIX.length) : more)
        }
        // Ready is not sent: Gemini may get it only later (#3476).
        const asked = keyWords(this.askedIn.get(p.task)?.asked ?? "")
        const all = keyWords(content)
        // Words of the question are in the voice's filler too: they prove nothing.
        const own = new Set([...all].filter((w) => !asked.has(w)))
        const part: Unvoiced = { task: p.task, readyAt: this.now(), words: own.size ? own : all, content, said: "" }
        // "No result yet" is no answer: never sent twice, never missed (#3476).
        const waitLine = content.startsWith(WAITING_PREFIX)
        if (!waitLine) this.unvoiced.push(part)
        if (this.unvoiced.length > UNVOICED_KEPT) this.unvoiced.splice(0, this.unvoiced.length - UNVOICED_KEPT)
        let answered = false
        const again = RESUMED_PREFIX + content
        if (this.q instanceof GeminiLive) {
          const got = () => {
            part.sentAt = this.now()
            this.d.log(`[voice-live] ${this.id} task ${p.task} delivered to Gemini ${part.sentAt - part.readyAt}ms after its answer was ready`)
          }
          const call = p.asResult ? this.tied.get(p.task) ?? (p.task.startsWith(GUARD_TASK) ? undefined : p.task) : undefined
          this.d.log(`[voice-live] ${this.id} task ${p.task} answer ready (${content.length} chars), queued for Gemini ${call ? `on its open call ${call}` : "as news"}`)
          if (p.asResult) {
            this.tied.delete(p.task)
            // If Gemini is mid-"still working" filler when the answer arrives, cut it now (#3779).
            if (this.line.words && staleWorking(this.line.words)) { this.cutFiller(p.task); this.line.words = "" }
          }
          if (call) answered = this.q.sendResult(call, content, got, p.task)
          else if (p.resumed) this.q.sendText(again, got, p.task)
          else if (p.task.startsWith(GUARD_TASK)) this.q.sendText(p.asResult ? GUARD_RESULT_PREFIX + content : content, got, p.task)
          else this.q.sendCommentary(content, got, p.task)
        } else {
          part.sentAt = part.readyAt
          if (this.lastHandOver) this.lastHandOver.outputSent = true
          if (p.resumed) this.q.sendText(again, p.task)
          else if (p.task.startsWith(GUARD_TASK)) this.q.sendText(p.asResult ? GUARD_RESULT_PREFIX + content : content, p.task)
          // Handed over on a connection that is gone: its id means nothing here (#3797).
          else if (p.asResult && this.oldCalls.has(p.task)) this.q.sendText(CLOSED_PREFIX + content, p.task)
          else if (p.asResult) this.q.sendResult(p.task, content)
          // Qwen can stay silent on commentary; a failure must be said (#3740).
          else if (p.failed) this.q.sendText(content, p.task)
          else this.q.sendCommentary(content, p.task)
        }
        // While the person has the floor, or the fallback speaks, Gemini holds it: not said yet.
        const holding = !!this.holdFrom || !!this.fallbackAc
        for (const done of sent) if (done) { if (holding) this.heldDone.push(done); else done(true) }
        // Held is not told: the voice has not got it yet (#3666). The
        // answer of a call made after the hold began is not held.
        if (!holding || answered) this.told = true
        this.partSentAt = this.now()
        if (!("ownsFloor" in this.q)) {
          if (!waitLine) this.armUnsaid(p.task, this.partSentAt)
          if (p.failed) this.failure = { task: p.task, content, said: "" }
        }
      }
    } finally {
      this.draining = false
    }
  }

  /** A line that a task waits, once the task has begun, answered or left. */
  private staleWait(task: string, content: string): boolean {
    return content.startsWith(WAITING_PREFIX) && (this.begun.has(task) || !this.tasks.has(task))
  }

  /** A message Qwen refused (#3775): does not count as told. It waits until
   *  Qwen finishes its reply, for as long as the talk lasts, or until the
   *  floor is free when it only has to go another way (a closed delegation). */
  private onQwenRefused(info: QwenRefused): void {
    this.told = false
    // Busy: Qwen is making up a reply, so nothing else goes right behind it.
    this.partSentAt = info.closed ? 0 : this.now()
    if (!info.closed) this.replyFinishedAt = 0
    if (this.unsaidTimer) { clearTimeout(this.unsaidTimer); this.unsaidTimer = null }
    if (info.task && !info.content.startsWith(WAITING_PREFIX)) {
      const u = this.unvoiced.findLast((x) => x.task === info.task)
      if (u) { u.sentAt = undefined; u.started = false; u.why = "refused by Qwen" }
    }
    if (this.ended) return
    this.refusedQueue.push({ info, at: this.now() })
    this.d.log(`[voice-live] ${this.id} task ${info.task ?? "?"} (${info.kind}) refused ${info.closed
      ? "for good, its delegation is closed: it goes as a message instead"
      : `${info.tries} time(s): waiting for Qwen to finish its reply`}`)
    this.checkRefused()
  }

  /** When a refused message may go again (#3775). Qwen can make up a reply for
   *  seconds without a sound, and new words of the person start another one, so
   *  silence is no proof that it is free. */
  private refusedDue(r: { info: QwenRefused; at: number }): number {
    if (r.info.closed) return r.at
    const heard = this.lastHeardAt
    if (this.replyFinishedAt && this.replyFinishedAt >= heard) return this.replyFinishedAt
    // The voice spoke since the person's last words, and at or after the refusal: that was the reply.
    const voiceAt = Math.max(this.lastAudioAt, this.line.at)
    if (voiceAt && voiceAt >= heard && (voiceAt >= r.at - TALKING_MS || this.playsUntil > r.at)) return Math.max(voiceAt, this.playsUntil) + TALKING_MS
    // No sign of a reply: twice as long after each refusal, so the tries never
    // add up to the request limit, and a silent talk still reaches its idle end.
    return Math.max(r.at, heard) + (this.d.refusedWaitMs ?? VOICE_START_MS) * 2 ** (r.info.tries - 1)
  }

  /** Sends the refused message that is due first, once nobody holds the floor (#3775). */
  private checkRefused(): void {
    if (this.refusedTimer) clearTimeout(this.refusedTimer)
    this.refusedTimer = null
    this.refusedQueue = this.refusedQueue.filter((r) => !r.info.task || !this.staleWait(r.info.task, r.info.content))
    if (this.ended || !this.refusedQueue.length) return
    const at = this.now()
    const next = this.refusedQueue.reduce((a, b) => (this.refusedDue(b) < this.refusedDue(a) ? b : a))
    const waitUntil = Math.max(
      this.refusedDue(next),
      this.playsUntil,
      this.lastHeardAt ? this.lastHeardAt + HEARING_MS : 0,
      this.partSentAt ? this.partSentAt + VOICE_START_MS : 0,
      // A `response.done` that never comes must not hold it for good.
      this.qwenReplying ? next.at + VOICE_HOLD_MAX_MS : 0,
    )
    if (waitUntil > at) {
      this.refusedTimer = setTimeout(() => this.checkRefused(), waitUntil - at)
      this.refusedTimer.unref?.()
      return
    }
    this.refusedQueue.splice(this.refusedQueue.indexOf(next), 1)
    this.d.log(`[voice-live] ${this.id} task ${next.info.task ?? "?"} (${next.info.kind}) sent again ${next.info.closed ? "as a message" : "after Qwen finished its reply"}`)
    if (next.info.closed && this.q instanceof QwenLive) this.q.sendText(CLOSED_PREFIX + next.info.content, next.info.task)
    else next.info.resend()
    this.told = true
    this.partSentAt = this.now()
    if (next.info.task && !next.info.content.startsWith(WAITING_PREFIX)) {
      const u = this.unvoiced.findLast((x) => x.task === next.info.task && x.sentAt === undefined)
      if (u) { u.sentAt = this.partSentAt; u.why = undefined }
      if (next.info.kind !== "screen") this.armUnsaid(next.info.task, this.partSentAt)
    }
    this.checkRefused()
  }

  private armUnsaid(task: string, sentAt: number): void {
    if (this.unsaidTimer) clearTimeout(this.unsaidTimer)
    this.unsaidTimer = setTimeout(() => this.unsaid(task, sentAt), this.d.unsaidMs ?? UNSAID_MS)
    this.unsaidTimer.unref?.()
  }

  /** The voice made no sound since the last part went: Qwen took it and
   *  said nothing (#3740). What the task has unsaid goes once more, as a
   *  message, which Qwen answers. Not once the person said something new. */
  private unsaid(task: string, sentAt: number): void {
    this.unsaidTimer = null
    if (this.ended || this.lastAudioAt >= sentAt || this.lastHeardAt >= sentAt) return
    // The person is speaking and their words are not here yet: look again after.
    const quiet = this.micQuiet()
    if (quiet !== null && quiet < HEARING_MS) { this.armUnsaid(task, sentAt); return }
    const left = this.unvoiced.filter((u) => u.task === task && u.sentAt !== undefined)
    if (!left.length) return
    for (const u of left) u.why = "sent twice"
    this.d.log(`[voice-live] ${this.id} task ${task}: the voice said nothing ${this.now() - sentAt}ms after its part was sent: ${left.length} part(s) sent again`)
    this.partSentAt = this.now()
    if (this.q instanceof QwenLive) this.q.sendText(UNSAID_PREFIX + left.map((u) => u.content).join(" "), task)
    else this.q.sendText(UNSAID_PREFIX + left.map((u) => u.content).join(" "))
  }

  /** Checks, once the voice is quiet, that it said the failure (#3740):
   *  Qwen said "I've added a big white dome" for a run that was refused. */
  private armFailure(): void {
    if (this.failureTimer) clearTimeout(this.failureTimer)
    this.failureTimer = setTimeout(() => {
      this.failureTimer = null
      const f = this.failure
      if (!f || this.ended) return
      if (SAYS_FAILED.test(f.said)) { this.failure = null; return }
      if (this.talking()) { this.armFailure(); return }
      this.failure = null
      this.d.log(`[voice-live] ${this.id} task ${f.task} failed and the voice said "${clipLog(f.said)}": the failure is sent again`)
      this.partSentAt = this.now()
      if (this.q instanceof QwenLive) this.q.sendText(FAILED_PREFIX + f.content, f.task)
      else this.q.sendText(FAILED_PREFIX + f.content)
    }, this.d.claimGuardMs ?? CLAIM_GUARD_MS)
    this.failureTimer.unref?.()
  }

  /** Who holds the floor now: the person, the voice, or nobody (""). */
  private talking(): "" | "person" | "voice" {
    const at = this.now()
    if (at - this.lastHeardAt < HEARING_MS) return "person"
    if (at < this.playsUntil) return "voice"
    if (this.partSentAt && at - this.partSentAt < VOICE_START_MS) return "voice"
    return ""
  }

  /** Waits while the person speaks (up to HOLD_MAX_MS) or the voice is
   *  still telling something (up to VOICE_HOLD_MAX_MS). */
  private async floorFree(task: string, personOnly = false): Promise<void> {
    const from = this.now()
    const talking = () => { const w = this.talking(); return personOnly && w === "voice" ? "" : w }
    let who = talking(), last = who
    while (!this.ended && who && (personOnly || !this.parts[0]?.urgent) && this.now() - from < (who === "person" ? HOLD_MAX_MS : VOICE_HOLD_MAX_MS)) {
      last = who
      // Sleeps until the talk can end, not in 50 ms polls (#3590): words or
      // audio that came meanwhile move that end, and it sleeps again.
      const limit = from + (who === "person" ? HOLD_MAX_MS : VOICE_HOLD_MAX_MS)
      const end = personOnly ? this.lastHeardAt + HEARING_MS : Math.max(this.lastHeardAt + HEARING_MS, this.playsUntil, this.partSentAt ? this.partSentAt + VOICE_START_MS : 0)
      await new Promise<void>((r) => {
        const timer = setTimeout(r, Math.max(1, Math.min(end, limit) - this.now()))
        this.wakeFloor = () => { clearTimeout(timer); r() }
      })
      this.wakeFloor = null
      who = talking()
    }
    const held = this.now() - from
    if (held >= HOLD_POLL_MS) {
      this.d.log(`[voice-live] ${this.id} task ${task} held a part ${held}ms while ${last === "person" ? "the person spoke" : "the voice was talking"}`)
    }
  }

  /** The voice starts saying something: log how long the person waited. */
  private voiceStarts(at: number): void {
    const sent = this.unvoiced.find((u) => u.sentAt !== undefined && !u.started)
    // The voice made a sound after a part went: not yet proof it said it (#3620).
    if (sent?.sentAt !== undefined) {
      sent.started = true
      this.d.log(`[voice-live] ${this.id} task ${sent.task}: the voice started ${at - sent.sentAt}ms after its part was sent` +
        (this.lastHeardAt ? `, ${at - this.lastHeardAt}ms after the last words heard` : ""))
    } else if (this.lastHeardAt > this.lastAudioAt) this.d.log(`[voice-live] ${this.id} voice answered ${at - this.lastHeardAt}ms after the last words heard`)
  }

  /** The voice's words carry a sent part's words: that part is voiced. The
   *  last hop of the chain, from the end of the person's speech to the voice
   *  telling the result (#3476); "voiced" only when said, never on a sound (#3620). */
  private voicedCheck(words: string): void {
    const at = this.now()
    for (let i = 0; i < this.unvoiced.length; i++) {
      const u = this.unvoiced[i]!
      // Words said before Gemini had it are filler, never the answer (#3476).
      if (u.sentAt === undefined) continue
      u.said += ` ${words}`
      if (!voices(u.words, withoutClaims(u.said))) continue
      this.unvoiced.splice(i--, 1)
      this.lastVoiced = u
      this.d.log(`[voice-live] ${this.id} task ${u.task} voiced ${at - u.sentAt}ms after its part was sent` +
        (this.lastHeardAt ? `, ${at - this.lastHeardAt}ms after the last words heard` : ""))
    }
  }

  /** The exchange so far, for the phone's Chat to show as text (#3269). The
   *  orb does not show the person's words, so it is not sent them. */
  private showTurn(): void {
    if (this.d.via !== "phone") return
    const hear = this.d.hear ?? ((s: string) => s)
    this.text({ type: "turn", n: this.turnNo + 1, you: hear(this.heard.trim()), agent: hear(this.said.trim()) })
  }

  /** Logs the finished exchange and writes it to the chat, when the person
   *  speaks again or the talk ends. A failure is logged, never said: the
   *  talk goes on without the record. */
  private keepExchange(): void {
    const said = this.heard.trim(), answer = this.said.trim()
    const handed = this.handed
    this.heard = ""
    this.said = ""
    this.handed = 0
    if (answer) this.lastAnswer = answer
    if (!said && !answer) return
    this.talk.add(TALK_OWNER, "You", said, this.heardAt)
    this.talk.add(this.d.agent, this.d.name || this.d.agent, answer, this.saidAt)
    // What was heard and said, so a turn with no hand-over can be read (#2796).
    this.d.log(`[voice-live] ${this.id} turn ${++this.turnNo}: heard "${clipLog(said)}", said "${clipLog(answer)}", ${handed} handed over`)
    // #3524: the voice said it is doing something nobody is doing.
    if (!handed && !this.tasks.size && claimsAction(answer)) {
      this.d.log(`[voice-live] ${this.id} turn ${this.turnNo}: unconfirmed claim: the voice said it is doing something with nothing handed over or running`)
    } else if (!handed && !this.told && answersUnchecked(answer)) {
      // #3533: a result stated with no step behind it ("So no, nothing went through yet").
      this.d.log(`[voice-live] ${this.id} turn ${this.turnNo}: unconfirmed claim: the voice stated a result with nothing handed over or told`)
    }
    if (!this.d.record) return
    try {
      const hear = this.d.hear ?? ((s: string) => s)
      this.d.record(hear(said), hear(answer))
    } catch (e: any) {
      this.d.log(`[voice-live] ${this.id} exchange not kept in the chat: ${e?.message ?? e}`)
    }
  }

  private end(reason: string, fromUpstream: boolean): void {
    if (this.ended) return
    this.ended = true
    this.dropPicking("The talk ended.")
    this.wakeReconnect?.()
    this.opening?.close()
    this.abortFallback()
    // First: nobody is left to say stop (#3718).
    void this.d.held?.release("the talk ended")
    this.d.onEnd?.()
    this.clearGuard()
    this.clearClaim()
    this.clearEarly()
    this.dropQuick()
    this.ear?.stop()
    if (this.unsaidTimer) clearTimeout(this.unsaidTimer)
    if (this.failureTimer) clearTimeout(this.failureTimer)
    if (this.refusedTimer) clearTimeout(this.refusedTimer)
    // Qwen never took these, so the person did not hear them: they reach the
    // owner another way, together, so that is one push (#3775).
    const refused = this.refusedQueue.splice(0).map((r) => r.info).filter((i) => i.kind !== "screen" && !i.content.startsWith(WAITING_PREFIX))
    if (refused.length) {
      const tasks = refused.map((i) => `${i.task ?? "?"} (${i.kind})`).join(", ")
      try {
        if (!this.d.deliver) throw new Error("no way to deliver it")
        this.d.deliver(this.d.agent, refused.map((i) => stripPrefixes(i.content)).join("\n\n"))
        this.d.log(`[voice-live] ${this.id} still refused at the end of the talk, delivered to the owner: ${tasks}`)
      } catch (e: any) {
        this.d.log(`[voice-live] ${this.id} still refused at the end of the talk, not delivered: ${tasks}: ${e?.message ?? e}`)
      }
    }
    if (this.pendingDelegation) { clearTimeout(this.pendingDelegation.timer); this.pendingDelegation = null }
    if (this.idleTimer) clearInterval(this.idleTimer)
    if (this.holdTimer) clearTimeout(this.holdTimer)
    this.taskGone()
    this.unOtherRuns?.()
    this.unOtherRuns = null
    this.feed?.stop()
    this.feed = null
    this.keepExchange()
    // The owner's end, or a lost connection, stops the work; the agent's
    // own end leaves it running (#3076).
    if (!this.detached) for (const ac of this.tasks.values()) ac.abort()
    // Answers waiting for a connection that did not come back, or came back
    // too late to say them, reach the owner another way (#3797).
    if (this.back) this.keepUntold()
    const untold = this.parts.filter((p) => !p.done && !p.taken && p.task !== RESUME_TASK && (p.resumed || this.back) && !p.content.startsWith(WAITING_PREFIX))
    if (untold.length) {
      const tasks = untold.map((p) => p.task).join(", ")
      try {
        if (!this.d.deliver) throw new Error("no way to deliver it")
        this.d.deliver(this.d.agent, untold.map((p) => stripPrefixes(p.content)).join("\n\n"))
        this.d.log(`[voice-live] ${this.id} not told before the connection was lost, delivered to the owner: ${tasks}`)
      } catch (e: any) {
        this.d.log(`[voice-live] ${this.id} not told before the connection was lost, not delivered: ${tasks}: ${e?.message ?? e}`)
      }
    }
    // Parts never sent: a call waiting to be said rings instead (#2854).
    for (const p of this.parts.splice(0)) p.done?.(false)
    for (const done of this.heldDone.splice(0)) done(false)
    // Results held for the person (#3510) never reached the voice: they
    // reach the owner another way, as after the agent ends the talk (#3076).
    if ("takeHeld" in this.q) for (const answer of this.q.takeHeld()) {
      try {
        if (!this.d.deliver) throw new Error("no way to deliver it")
        this.d.deliver?.(this.d.agent, answer)
        this.d.log(`[voice-live] ${this.id} an answer held for the person was delivered after the talk ended`)
      } catch (e: any) {
        this.d.log(`[voice-live] ${this.id} held answer not delivered: ${e?.message ?? e}`)
      }
    }
    const note = fromUpstream ? closedNotes(this.engine)[reason] : undefined
    if (note) this.text({ type: "note", text: note })
    this.text({ type: "end", reason, fallback: fromUpstream && reason !== "close_requested" })
    try { this.orb.close(1000) } catch { /* already gone */ }
    const now = (this.d.now ?? Date.now)()
    try {
      this.d.usage.record({
        id: this.id, startedAt: new Date(this.startedAt).toISOString(), endedAt: new Date(now).toISOString(),
        seconds: this.seconds, model: this.d.gemini?.model ?? this.d.qwen?.model ?? "", agent: this.d.agent, reason,
        via: this.d.via ?? "orb",
      })
    } catch (e: any) {
      this.d.log(`[voice-live] ${this.id} usage not saved: ${e?.message ?? e}`)
    }
    // A result the voice never said is a fault to see in the log (#3620).
    for (const u of this.unvoiced.splice(0)) this.d.log(u.sentAt === undefined
      ? `[voice-live] ${this.id} task ${u.task} never delivered to ${this.d.gemini ? "Gemini" : "Qwen"}: ready ${now - u.readyAt}ms before the end`
      : `[voice-live] ${this.id} task ${u.task} never voiced: sent ${now - u.sentAt}ms before the end (${u.why ?? (this.lastAudioAt >= u.sentAt ? "the voice spoke after it, in other words" : "the voice said nothing after it")})`)
    this.saveTalk(reason)
    this.d.log(`[voice-live] ${this.id} ended: ${reason}, ${this.seconds} s of audio, ${this.mic.peakText}`)
  }

  /** Saves who said what; a failure is logged, the talk has ended anyway. */
  private saveTalk(reason: string): void {
    // A talk that never opened is not a talk nobody was heard in (#3911).
    if (!this.d.records || !this.opened) return
    try {
      if (this.d.records.save(this.talk.record({ id: this.id, agent: this.d.agent, via: this.d.via ?? "orb", reason }))) {
        this.d.log(`[voice-live] ${this.id} talk saved: /hub#page=home&pane=talks&open=${this.id}`)
      }
    } catch (e: any) {
      this.d.log(`[voice-live] ${this.id} talk not saved: ${e?.message ?? e}`)
    }
  }

  private text(ev: Record<string, unknown>): void {
    try { this.orb.send(JSON.stringify(ev)) } catch { /* the orb is gone */ }
  }
}
