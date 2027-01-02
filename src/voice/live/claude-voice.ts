// --- One talk with the Claude voice engine (#2796) ---
//
// The orb's "Claude voice": hands-free and quick to answer, as in the
// Claude app's voice mode, with the agent itself as the brain. It uses the
// orb's /voice/live socket and the same events as Qwen Live (session.ts),
// so the app needs nothing new:
//
//   1. The orb streams the microphone (16 kHz PCM16). The endpointer finds
//      where each spoken turn ends (endpointer.ts).
//   2. The turn's audio is written down by ElevenLabs speech to text.
//   3. The words go to the orb's agent as a normal agent run, with its own
//      identity and voice-mode rules, in its voice conversation (`ask`).
//   4. Each sentence of the answer, as the agent writes it, is said by
//      ElevenLabs in the agent's own voice, as 24 kHz PCM16 to the orb.
//
// Cut-in: when the person starts speaking while the voice plays, the orb
// drops what it has queued (flush) and this turn stops: no more sentences,
// and its agent run is cancelled. Words said while the agent is still
// thinking (nothing said yet) go with the next turn, so nothing is lost.
// A turn heard while the voice is quiet (between sentences, during a tool
// call) stops the answer only once it is written down and has words; a
// sound with no words leaves the answer going. While the person speaks,
// or their words are being written down, the next line waits (#2839).
// While the agent runs a tool and the voice is quiet, the voice says a
// short human filler line ("Wait, let me have a look at it") and the orb's
// pill shows the step itself ("Searching the web"). No tool, command, path
// or id is ever spoken (#2838, the owner 12-01). A filler is said only in a
// silence, holds while the person speaks like any line, is never the same
// as the one before, and comes at most once per STEP_GAP_MS.
// Every step's time is logged per turn ([voice-live] … timings), from the
// end of speech (after the endpointer's silence wait): written down, agent
// started (its steps done and its process ready), first words of the agent,
// first audio sent. No audio, words or keys are logged.
//
// Not cutting the owner off (#3312): a turn ends after a 2 s pause (voice
// settings), its speech is written down from the endpointer's first short
// pause on so that wait costs no speed, and words that stop mid-sentence
// ("and", "the", "We have a pr-") wait UNFINISHED_WAIT_MS more for the rest.
//
// A lighter talk model (voice.jobs.live.model, #2902): the spoken turn runs
// on it, so the first words come fast. When the question needs real work,
// it says a short line and ends its answer with a HANDOFF: line, never
// spoken. The brief goes to the agent's own model as a background run; its
// result is said when the voice is free, and the next turn is told it.
//
// Work running (handed over, or the agent's own turn still working) and the
// owner quiet for IDLE_END_MS: the agent ends the talk (reason "agent_ended")
// and the work goes on, never stopped; its answer
// goes to `deliver` (the Hub chat and a push) (#3076, the owner 12-05).

import { randomUUID } from "crypto"
import { AGENT_END_NOTE, IDLE_END_MS, wheelTimings, type OrbSocket } from "./session"
import { careful, correction, instantCommand, type InstantCommand } from "../instant"
import { DROPPED, queueLine, type InstantQueue } from "../instant-queue"
import type { HeldVoice } from "@/daemon/held-input"
import { FalseStart, MicClock, timingLine } from "./command-timing"
import { DrawTap, type TappedDraw } from "../draw-tap"
import { chatAnswer, splitSpokenAnswer } from "@/channels/ui-directive"
import type { Drawing } from "@/agents/visual-answers"
import { onWheelTurned } from "../../computer-use/wheel"
import { Endpointer, wavOf, type EndpointerOptions, type PlayPeak } from "./endpointer"
import type { LiveTurnSpeed, LiveUsageStore } from "./usage-store"
import { TALK_OWNER, TalkLog, type TalkRecordStore } from "./talk-records"
import { SentenceCutter, speakable } from "../sentences"
import { isLiveNoise, NOISE_REPLY } from "../noise"
import { guestCommand, MAX_PASSES, namedIn, OWNER, roomNote, TalkRoom, talkNote, type GuestCommand, type VoiceGuest } from "./guests"
import type { Addressable } from "../address"
import { progressLog, progressNews, progressSaid, type WorkProgress } from "./work-progress"
import { BRIDGE_FALLBACK, bridgeOf, CANCELS, HANDOFF, HandoffTap, LateResults, REPLACES, SAY, TELL, TOLD, urgentOf, WORK_URGENT_RULE, type LateResult } from "./late-results"
import { runMeant, type RunOffer } from "./session"
import { asksWhatRuns } from "./running"
import { screenNote } from "./screen-moment"
import { EarlyAnswer, EarlyCount, passes, type EarlyAnswers } from "./early-answer"
import { AheadListener, type AheadEar } from "./ahead"
import { sameCommand } from "./side-ear"

export const CLAUDE_VOICE_MODEL = "claude-voice"
/** 24 kHz mono PCM16: bytes per ms of the voice the orb plays. */
const OUT_BYTES_PER_MS = 48
/** The orb's own playback lags what was sent by about this much. */
const PLAY_SLACK_MS = 300
/** Longest a line waits for the person to stop speaking (a noisy room). */
const HOLD_MAX_MS = 8_000
/** Once the owner's speaking level is learned, speech under way passed the
 *  near gate: it is the owner, and a line waits as long as one turn may
 *  run (#3312: lines said over the owner after 8 s in the 12-10 talk). */
const OWNER_HOLD_MAX_MS = 60_000
const HOLD_POLL_MS = 50
/** Longest handed-over work runs before it is stopped and said as failed
 *  (#3346). A guess, to tune from the hand-off timings lines. */
export const WORK_CAP_MS = 15 * 60_000
/** Words that end on "and", "the", a cut word…: the agent waits this long
 *  after they are written down for the rest of the sentence (#3312). */
export const UNFINISHED_WAIT_MS = 2_000
/** A call said in the talk waits this long at most for a quiet moment. */
const RELAY_WAIT_MAX_MS = 60_000
/** Least time between two spoken filler lines: quick calls in a row are
 *  shown on the pill but filled once (#2838). */
const STEP_GAP_MS = 1_500
/** What the voice says while the agent works: human words only, never
 *  what the step is (that is on the pill) (#2838, the owner 12-01). */
export const FILLER_LINES: readonly string[] = [
  "Wait, let me have a look at it.",
  "One moment, I'm checking that.",
  "Give me a second.",
  "Let me look into it.",
  "Hold on, I'm on it.",
  "Just a moment.",
]

/** Longest an ended turn waits for its early answer's first words, and for
 *  each next piece, before the agent is asked instead (#3894). Guesses, to
 *  tune from the timings lines. */
const EARLY_FIRST_MS = 800
const EARLY_NEXT_MS = 5_000
/** Turns answered early that the agent is told of at its next turn, and how much of each. */
const EARLY_TOLD_MAX = 10
const EARLY_TOLD_CHARS = 600

/** Most pieces of handed-over work's own text waiting to be said (#3476). */
const PROGRESS_TEXTS_MAX = 3

export { CANCELS, HANDOFF, HandoffTap, REPLACES, TELL, TOLD } from "./late-results"

/** A turn's message passed to running work, not read yet (#3572). */
interface RunTell { n: number; offer: RunOffer; at: number; un?: () => void }

/** A talk open this long with no words heard says so, once (#3911). A guess,
 *  to tune from the "no words heard" log lines. */
export const UNHEARD_MS = 20_000
export const UNHEARD_LINE = "I can't hear you. Check that your microphone is on, or speak a little louder."

/** What a talk model is told (#2902): talk short, hand real work over. */
export const TALK_MODEL_RULE = [
  "You are the quick voice of this agent in a live talk. Answer short questions yourself, at once, in a sentence or two.",
  "When the question needs real work (looking things up, reading files, running commands, writing, sending, anything that takes more than a quick look), do not do it yourself:",
  `start your answer with one line that starts with "${HANDOFF}", then a short name of what it is about in the talk's language, "|", and a clear brief of the work with everything the person said that it needs. Then one line that starts with "${SAY}" and one short line that you are on it, which is the only part spoken. For example: "${HANDOFF} About the deploy | Check whether today's deploy finished and say what failed.\\n${SAY} On it, checking the deploy."`,
  "The lines before the spoken one are never spoken. The agent's own model does the work in the background; its answer is said at the next pause, after that short name (#3346).",
  `A note may say a hand-over finished but is not said yet. Answer the person first. If your answer gives that result, end with one line "${TOLD} <its number>", never spoken, so it is not said twice.`,
  `When new work you hand over makes an earlier hand-over out of date (the person changed what they asked), add one line "${REPLACES} <its number>" after the ${HANDOFF} line: the earlier answer is then not said. When the person no longer wants a hand-over and asks nothing new ("never mind"), end with one line "${CANCELS} <its number>". Its answer stays in the chat.`,
  // #3524 (the owner 12-18: "the agent is saying things not true").
  // #3572 (the owner 12-19: "two-way, like a team").
  `While handed-over work is still running, a question or change for it is not a new hand-over: end your answer with one line "${TELL}" and the message for the work, never spoken. It reads it after its current step; its answer comes with its next steps.`,
  "Say only what the work's own steps and answer have told you: never what it found, did or is about to finish before they say so. With no step yet, say it is still being worked on.",
].join(" ")

/** A step of handed-over work, for its timings line (#3410): the run's first
 *  event, its first tool call, its first `agentx_computer` call, the first
 *  time a scroll's wheel turned. */
export type WorkMark = "ready" | "tool" | "computer" | "wheel"

/** Longest brief of still-running work told to a turn. */
const BRIEF_NOTE_MAX = 300
/** Last steps of running work the next turn is told (#3572). */
const RUN_NEWS_MAX = 4
/** Lines of the owner's other work kept for the next turn (#3572). */
const OTHER_NEWS_MAX = 5

/** Handed-over work still running, as a turn is told it (#2902 step 5),
 *  so the talk answers "still on it" from what it knows of the progress. */
/** Last words that leave a sentence open: the owner is still thinking (#3312). */
const OPEN_ENDS = new Set(["and", "or", "but", "so", "because", "then", "the", "a", "an", "to", "of", "for", "with", "that", "if", "when", "my", "our", "your", "um", "uh", "like"])

/** Words that stop mid-sentence: on a cut word ("pr-"), a comma, "..." or a word such as "and". */
export function unfinished(words: string): boolean {
  const w = words.trim()
  if (!w) return false
  if (/(-|—|…|\.\.\.|,)$/.test(w)) return true
  const last = w.replace(/[.!?]+$/, "").split(/\s+/).pop()?.toLowerCase() ?? ""
  return OPEN_ENDS.has(last)
}

/** `news`: its last steps with what they acted on and found (#3572), so
 *  "what is it doing now" gets the real answer. */
export function runningNote(brief: string, forMs: number, doing?: string, n?: number, news: string[] = []): string {
  const step = news.length ? ` Its last steps: ${news.join(" ")}` : doing ? ` Its last step: ${doing}.` : " No step yet."
  const which = n === undefined ? "" : ` (hand-over ${n})`
  const cancel = n === undefined ? "" : ` If they no longer want it, end with a line "${CANCELS} ${n}".`
  return `[Work you handed over${which} is still running (${Math.round(forMs / 1000)} s so far): ${brief.slice(0, BRIEF_NOTE_MAX)}.${step} If the person asks about it, say where it is; do not hand it over again.${cancel}]`
}

/** The owner's other runs and requests that changed during the talk (#3572). */
export function otherRunsNote(lines: string[]): string {
  return `[News of the owner's other work since the last turn: ${lines.join(" ")} Tell the person if it matters to them.]`
}

/** Work handed over in a talk with guests carries the owner's own words
 *  the turn answered, not only the talk model's brief (#3311). */
export function withOwnerWords(brief: string, owner: string[]): string {
  const said = owner.map((w) => w.trim()).filter(Boolean)
  if (!said.length) return brief
  return `${brief}\n\n[The owner's own words in the live talk, in order: ${said.map((w) => `"${w}"`).join(" ")}]`
}

/** A call's opener the owner spoke over before any of it was said: it goes
 *  ahead of their words, so the answer starts with the call's own item. */
export function openerCarried(opener: string): string {
  return `${opener}\n[The owner spoke before you said any of this. Answer them, starting with the item above. They said:]`
}

/** A filler line, never the same as `last`. */
export function pickFiller(last: string, random: () => number = Math.random): string {
  const pool = FILLER_LINES.filter((l) => l !== last)
  return pool[Math.min(pool.length - 1, Math.floor(random() * pool.length))]
}

/** What the live voice is saying, for a screen that shows the words as they
 *  are heard. `startsAt` (ms since the epoch) is when the line's audio
 *  starts to play; its length comes with "end", which is sent when all of the
 *  audio is out, usually well before it has played. "cut": the voice stopped
 *  and what was queued is dropped. "draw": drawings for the words from `line`
 *  on (#3967), any time after that line's start. Fillers are not reported. */
export type LiveLine =
  | { state: "start"; talk: string; line: number; agentId: string; name: string; text: string; startsAt: number }
  | { state: "draw"; talk: string; line: number; draw: Drawing[] }
  | { state: "end"; talk: string; line: number; ms: number }
  | { state: "cut"; talk: string }

export interface ClaudeVoiceDeps {
  /** Gets each line as the voice says it. */
  onLine?: (l: LiveLine) => void
  agent: string
  /** Where the talk came from, for the usage count (#2823). */
  via?: "orb" | "phone"
  /** Writes a WAV recording down; "" when nothing was said. */
  transcribe: (wav: Buffer, signal: AbortSignal) => Promise<string>
  /** One agent run. `onStart` is called when the run's first event comes
   *  (its steps and its process are ready), `onText` gets the answer's text
   *  as it is written, `onTool` each tool call, with what it is doing in
   *  plain words when known (#2838), `onRead` the tokens the run read
   *  (input and cache, #2902), `onTextEnd` each time a block of the answer
   *  is complete (#3410). `words`: what the owner said in this turn, for
   *  the record (#3727). Resolves with the whole answer. */
  ask: (agent: string, message: string, on: { onText: (delta: string) => void; onTool: (doing?: string) => void; onStart?: () => void; onRead?: (tokens: number) => void; onTextEnd?: () => void; onProgress?: (p: WorkProgress) => void; onChat?: (chatId: string) => void }, signal: AbortSignal, opts?: { model?: string; rule?: string; words?: string; lane?: boolean }) => Promise<string>
  /** Starts the agent's process when the talk opens and keeps it for the
   *  talk, so no turn waits for a start (#3410). Returns the let-go. */
  warm?: (agent: string, opts?: { model?: string }) => () => void
  /** The lighter model the spoken turn runs on (#2902); absent: the agent's own. */
  talkModel?: string
  /** Runs handed-over work on the agent's own model, outside the talk's
   *  chat; resolves with its answer (#2902). `onStep` gets each step it
   *  takes, in plain words, while it runs, `onMark` the steps its timings
   *  line reports (#3410), `onProgress` each step started or finished and
   *  the text it wrote before a step, to say while it works (#3476).
   *  `signal` stops it (a Gemini talk's task limit or end, #3524).
   *  `detail`: its steps say what they acted on and found (Gemini, #3565).
   *  `rule`: added to the run's system prompt (the `URGENT:` rule, #3346).
   *  `onChat`: the chat it runs in, one of its own beside other work (#3767). */
  work?: (agent: string, brief: string, onStep?: (doing: string) => void, onMark?: (mark: WorkMark) => void, onProgress?: (p: WorkProgress) => void, signal?: AbortSignal, detail?: boolean, rule?: string, onChat?: (chatId: string) => void) => Promise<string>
  /** The owner's other runs ending and requests changing state during the
   *  talk, one short line each (#3572, Gemini's feed of #3565); gives
   *  back the unsubscribe. */
  otherRuns?: (on: (line: string) => void) => () => void
  /** Passes a turn's `TELL:` message to the agent's running hand-over
   *  (#3572, Gemini's tell_run of #3565): read after its current step.
   *  Null: it cannot take messages (another runtime, or mid-run messages off). */
  tellRun?: (agent: string, message: string, chatId?: string) => RunOffer | null
  /** What the agents are running now (#3767): a turn that asks gets it. */
  runs?: () => string
  /** Fills in the cards among the drawings (#3982): what stands on them is read by AgentX. */
  fillCards?: (draw: Drawing[]) => Promise<TappedDraw>
  /** What the drawing they play with shows now (#3980); "" when there is none. */
  onScreen?: () => string
  /** Stops the agent's run of this talk (a cut-in). */
  cancel: (agent: string) => void
  /** Called once when the talk ends (e.g. clear marks drawn during it, #3776). */
  onEnd?: () => void
  /** Says one sentence: 24 kHz PCM16 chunks as they come. */
  speak: (text: string, signal: AbortSignal, onPcm: (pcm: Buffer) => void) => Promise<void>
  usage: LiveUsageStore
  /** Where the talk is saved when it ends (#2979); absent: not saved. */
  records?: TalkRecordStore
  log: (line: string) => void
  endpointer?: EndpointerOptions
  now?: () => number
  /** Picks the filler line; tests make it fixed. */
  random?: () => number
  /** An agent's call the owner answered (#2823 call path): the opener the
   *  agent answers first, so it speaks first in this same talk. */
  opener?: string
  /** The host agent's name and mentions, so guests can name it (#3075). */
  name?: string
  mentions?: string[]
  /** The agents the owner may bring in by voice ("invite Maya", #2979),
   *  and one of them as a guest. Absent: no spoken invites. */
  invitable?: () => Addressable[]
  guestOf?: (agent: string) => VoiceGuest | { refuse: string }
  /** Handed-over work's answer to the agent's Hub chat and as a push
   *  (#3076). `only` "chat": written to the chat when it arrives in an open
   *  talk; "push": already in the chat, pushed because the talk ended before
   *  it was heard (#3346). Without it the talk is never ended for idling. */
  deliver?: (agent: string, answer: string, only?: "chat" | "push") => void
  /** Quiet needed before a late result is said; absent: the turn pause (#3346). */
  latePauseMs?: number
  /** Longest handed-over work runs; absent: WORK_CAP_MS (#3346). */
  workCapMs?: number
  /** Owner silence, with work running, after which the agent ends the talk. */
  idleEndMs?: number
  /** A talk with no words heard says so after this long; absent: UNHEARD_MS (#3911). */
  unheardMs?: number
  /** "Scroll down", "next tab" (#3410): pressed on this screen with no
   *  model. Null when this agent may not: the turn goes on as usual. */
  instant?: (words: string[]) => Promise<{ what: string; error: string | null; ask?: string } | null>
  /** The order those run in (#3612): "cancel all" empties it, "what's queued" reads it. */
  instantQueue?: InstantQueue
  /** Prepares an answer at the first pause (#3894, voice.live.earlyAnswer);
   *  absent: off. */
  early?: EarlyAnswers
  /** Hears the speech under way, so a safe screen command is done before it
   *  ends (#3894, voice.live.actWhileSpeaking); absent: off. */
  ahead?: AheadEar
  /** Keys and mouse held on this screen (#3718): "stop" and the talk's end let go. */
  held?: HeldVoice
}

/** Words written down on a pause, before the turn ends (#3590: and a
 *  screen command they hold, done at once). */
interface Early {
  words: Promise<string>
  ac: AbortController
  /** When the last words were heard: the pause's silence before it. */
  wordsAt: number
  /** The endpointer's frame where the pause's silence began. */
  at: number
  /** Written down on the quick pause (#3615): careful commands wait for the normal one. */
  quick?: boolean
  fired?: { words: string; result: Promise<{ what: string; error: string | null } | null>; wheelAt: () => number }
  /** The answer prepared from the words (#3894). */
  answer?: EarlyAnswer
}

/** A command done while the person was still speaking (#3894). */
interface Ahead {
  cmd: InstantCommand
  words: string
  passes: number
  result: Promise<{ what: string; error: string | null; ask?: string } | null>
  /** When its action began, and ended (0: not yet). */
  at: number
  doneAt: number
  wheelAt: number
}

interface Turn {
  n: number
  /** The agent that answers this turn: the host, or a guest (#3075). */
  agent: string
  /** Its words were written down while the endpointer waited out the pause (#3312). */
  fromPause?: boolean
  /** Another agent handed it the word: never carried into the owner's words. */
  pass?: boolean
  /** Its words went into the talk's room (#3311). */
  roomed?: boolean
  /** Length of the carried words already in the room: not put in again. */
  roomSkip?: number
  /** The lines of the answer that were heard, fillers apart. */
  said?: string
  ac: AbortController
  words: string
  /** Audio of this turn reached the orb. */
  spoke: boolean
  asking: boolean
  /** The call's opener (or work told back): not the owner's words. An
   *  opener cut before any of it was said goes ahead of their next words. */
  opener?: boolean
  /** When the owner stopped speaking; absent on turns they did not speak. */
  speechEnd?: number
  /** The silence that ended the turn: shorter when a screen command ended it at the pause (#3476). */
  silenceMs?: number
  /** Its work was handed over: once per turn. */
  handed?: boolean
  /** The answer's first line on the screen: its drawing starts there (#3967). */
  firstLine?: number
  /** Tools cut an answer into parts: the part being written, the one being
   *  said, and the one `firstLine` opened. */
  part?: number
  saying?: number
  firstPart?: number
  /** Drawings waiting for the first line of their part to start. */
  draw?: Drawing[]
  drawPart?: number
}

export class ClaudeVoiceSession {
  readonly id = `live-${randomUUID().slice(0, 8)}`
  private ep: Endpointer
  private turn: Turn | null = null
  /** The latest turn, kept after it ends so its unanswered words can carry. */
  private last: Turn | null = null
  /** Turns whose speech is still being written down. */
  private hearing = new Set<Turn>()
  /** The speech so far, being written down at a pause before its turn ends. */
  private early: Early | null = null
  private earlyCount = new EarlyCount()
  /** Turns answered early: the agent's chat does not hold them, so its next turn is told (#3894). */
  private earlyTold: string[] = []
  /** The command done in the speech under way, until its whole words are known (#3894). */
  private ahead: Ahead | null = null
  private listener: AheadListener | null = null
  /** When the voice last played: speech with its echo in it is not acted on early. */
  private playedAt = -Infinity
  /** The person speaking again right after a command done on a pause (#3597). */
  private mic: MicClock
  private falseStart: FalseStart
  private cancelledAt = 0
  private turns = 0
  /** Each answered turn's first words and tokens read, saved with the talk's usage (#2902). */
  private speed: LiveTurnSpeed[] = []
  /** Turns dropped as not words, by why: for the per-talk log (#2848). */
  private dropped = { empty: 0, noise: 0 }
  /** Dropped turns in a row, since the last words (#2848). */
  private droppedRun = 0
  private ended = false
  private micBytes = 0
  private playUntil = 0
  /** The last filler said in this talk, so the next one differs. */
  private lastFiller = ""
  /** Results of handed-over work: held until a pause, said, told to the next turn (#2902, #3346). */
  private late = new LateResults()
  private lateSaying = false
  /** Handed-over work still running, by the turn that handed it over. */
  private running = new Map<number, { agent: string; brief: string; at: number; doing?: string; chat?: string; news: string[]; ac: AbortController }>()
  /** News of the owner's other work, for the next turn (#3572). */
  private otherNews: string[] = []
  private unOtherRuns?: () => void
  /** Messages passed to running work, not yet read (#3572). */
  private tells: RunTell[] = []
  /** What became of them, for the next turn (#3572). */
  private tellNotes: string[] = []
  /** Steps of handed-over work waiting for the voice to be free (#3476). */
  private progressLines: Array<{ n: number; agent: string; line: string; step: boolean; at: number }> = []
  private progressSaying = false
  /** Agents that joined the talk, by id (#3075). */
  private guests = new Map<string, VoiceGuest>()
  /** What was said, while guests are in, so each agent hears what it missed. */
  private room = new TalkRoom()
  /** When the owner's last words were heard: a handed word waiting since drops. */
  private ownerAt = 0
  /** Agent-to-agent turns since the owner last spoke. */
  private passes = 0
  /** The agent ended the talk: handed-over work delivers its answer (#3076). */
  private detached = false
  /** The agent's own turn still working when it ended the talk: kept
   *  running, its answer delivered (#3076). */
  private kept: Turn | null = null
  private idleTimer: ReturnType<typeof setInterval> | null = null
  /** Lets the agent's warm process go, at the end of the talk (#3410). */
  private letGo: (() => void) | null = null
  /** When the talk was last busy: a turn, speech, or the voice playing. */
  private quietSince = 0
  /** Runs until the first words are heard, or "I can't hear you" is said (#3911). */
  private unheardTimer: ReturnType<typeof setInterval> | null = null
  /** When the talk opened, or the voice last spoke: the wait for words starts here. */
  private unheardFrom = 0
  /** The "I can't hear you" line, while it waits or plays. */
  private unheardTurn: Turn | null = null
  /** Lines said so far, fillers apart: each one's number in `onLine`. */
  private lines = 0
  /** The line started and not yet ended or cut: it is finished exactly once. */
  private openLine = 0
  /** The line being said now: the next waits for it, so two never overlap. */
  private voiceFree: Promise<void> = Promise.resolve()
  /** Action lines said now (#3437): a cut-in stops them too. */
  private nowLines = new Set<Turn>()
  private startedAt: number
  private now: () => number
  /** Who said what, saved when the talk ends (#2979). */
  private talk: TalkLog

  constructor(private orb: OrbSocket, private d: ClaudeVoiceDeps) {
    this.now = d.now ?? Date.now
    this.startedAt = this.now()
    this.talk = new TalkLog({ id: d.agent, name: d.name || d.agent }, this.now)
    this.ep = new Endpointer(d.endpointer)
    this.mic = new MicClock(this.now)
    this.falseStart = new FalseStart(this.now, (l) => this.d.log(l))
    if (d.ahead) this.listener = new AheadListener(d.ahead, (cmd, words, n) => this.actAhead(cmd, words, n), (l) => d.log(`[voice-live] ${this.id} ${l}`))
    orb.on("message", (data, isBinary) => {
      if (isBinary) { this.audio(data); return }
      try { if (JSON.parse(data.toString("utf8"))?.type === "stop") this.stop("close_requested") } catch { /* not ours */ }
    })
    orb.on("close", () => this.stop("close_requested"))
    // The owner's other runs reach the next turn (#3572), as in a Gemini talk (#3565).
    if (d.otherRuns) this.unOtherRuns = d.otherRuns((line) => {
      if (this.ended) return
      this.d.log(`[voice-live] ${this.id} other run news (${line.length} chars)`)
      this.otherNews.push(line)
      if (this.otherNews.length > OTHER_NEWS_MAX) this.otherNews.shift()
    })
  }

  async start(): Promise<boolean> {
    this.text({ type: "ready" })
    this.d.log(`[voice-live] ${this.id} open (agent ${this.d.agent}, Claude voice${this.d.opener ? ", answering a call" : ""})`)
    this.d.ahead?.start()
    if (!this.ended) this.letGo = this.d.warm?.(this.d.agent, this.d.talkModel ? { model: this.d.talkModel } : undefined) ?? null
    this.watchIdle()
    this.watchUnheard()
    if (this.d.opener) void this.speakFirst(this.d.opener)
    return true
  }

  /** The agent's call was answered: its opener is the first turn, said
   *  like any answer, so the owner can cut in on it. */
  private async speakFirst(opener: string): Promise<Turn> {
    const t: Turn = { n: ++this.turns, agent: this.d.agent, ac: new AbortController(), words: opener, spoke: false, asking: false, opener: true }
    this.turn = t
    this.last = t
    const startAt = this.now()
    const times: string[] = []
    await this.reply(t, (what) => { times.push(`${what} ${this.now() - startAt} ms`) }, times)
    return t
  }

  /** Checks now and then whether the owner left the talk open with work running. */
  private watchIdle(): void {
    if (!this.d.deliver) return
    const idleMs = this.d.idleEndMs ?? IDLE_END_MS
    this.quietSince = this.now()
    this.idleTimer = setInterval(() => this.idleCheck(idleMs), Math.min(1_000, Math.max(10, idleMs / 4)))
    this.idleTimer.unref?.()
  }

  /** Work runs (handed over, or the agent's own turn still asking) and the
   *  owner has been quiet for `idleMs`: the agent ends the talk, the work
   *  goes on and delivers (#3076). The answer being said, or the owner
   *  speaking, keeps the talk open; a filler line does not. */
  private idleCheck(idleMs: number): void {
    if (this.ended) return
    const t = this.turn
    const asking = !!t?.asking
    if (this.hearing.size || this.ep.speaking || (t && !asking) || (this.playing && t?.spoke) || (!asking && !this.running.size)) {
      this.quietSince = this.now()
      return
    }
    // A filler line playing: the talk ends after it, not over it.
    if (this.playing) return
    const quietFor = this.now() - this.quietSince
    if (quietFor < idleMs) return
    const what = [asking ? `turn ${t!.n} still working` : "", this.running.size ? `${this.running.size} handed-over work running` : ""].filter(Boolean).join(", ")
    this.d.log(`[voice-live] ${this.id} owner quiet ${quietFor} ms with ${what}: the agent ends the talk, the work goes on`)
    this.detached = true
    if (asking) this.kept = t
    this.text({ type: "note", text: AGENT_END_NOTE })
    this.stop("agent_ended")
  }

  /** Checks now and then whether no words came since the talk opened (#3911). */
  private watchUnheard(): void {
    if (this.ended) return
    const limit = this.d.unheardMs ?? UNHEARD_MS
    this.unheardFrom = this.now()
    this.unheardTimer = setInterval(() => this.unheardCheck(limit), Math.min(1_000, Math.max(10, limit / 4)))
    this.unheardTimer.unref?.()
  }

  /** Nobody was heard for `limit` while the voice was free: says so, once.
   *  Someone speaking now gets longer, but a steady noise does not hold it
   *  for good. */
  private unheardCheck(limit: number): void {
    if (this.turn || this.playing || this.running.size) { this.unheardFrom = this.now(); return }
    const waited = this.now() - this.unheardFrom
    if (this.hearing.size || waited < (this.ep.speaking ? limit * 3 : limit)) return
    this.stopUnheard()
    this.d.log(`[voice-live] ${this.id} no words heard for ${waited} ms: says so (${this.mic.peakText})`)
    this.unheardTurn = this.sayAside(UNHEARD_LINE)
  }

  /** Words came, or the talk ended: the line is not needed, even if it waits. */
  private stopUnheard(): void {
    if (this.unheardTimer) clearInterval(this.unheardTimer)
    this.unheardTimer = null
    this.unheardTurn?.ac.abort()
    this.unheardTurn = null
  }

  /** A turn's `TELL:` message for the agent's running hand-over (#3572).
   *  The next turn hears whether it was passed, read, or never read. */
  private tellRun(agent: string, message: string): void {
    const note = (s: string): void => { this.tellNotes.push(`[${s}]`) }
    // Several can go side by side (#3767): the one the message is about, else the newest.
    const run = runMeant([...this.running].filter(([, w]) => w.agent === agent), ([, w]) => w.brief, message)
    if (!run) {
      this.d.log(`[voice-live] ${this.id} message for the run not passed: no work running`)
      note(`No work was running, so your message did not reach it: "${message.slice(0, BRIEF_NOTE_MAX)}". Hand it over with a ${HANDOFF} line if it still matters.`)
      return
    }
    const offer = this.d.tellRun?.(agent, message, run[1].chat) ?? null
    if (!offer) {
      this.d.log(`[voice-live] ${this.id} message for the run not passed: the run cannot take messages`)
      note(`The running work cannot take messages while it runs. Hand it over again with a ${HANDOFF} line once it is done.`)
      return
    }
    this.d.log(`[voice-live] ${this.id} told the run (${message.length} chars)`)
    const m: RunTell = { n: run[0], offer, at: this.now() }
    this.tells.push(m)
    m.un = offer.onTaken?.(() => this.tellRead(m, "event"))
  }

  private tellRead(m: RunTell, by: string): void {
    if (!this.tells.includes(m)) return
    this.tells = this.tells.filter((x) => x !== m)
    m.un?.()
    this.d.log(`[voice-live] ${this.id} message to the run read ${this.now() - m.at}ms after it was passed (${by})`)
    if (!this.ended) this.tellNotes.push("[The running work read your message; its answer comes with its next steps.]")
  }

  /** Hand-over `n` ended: its messages were read, or never will be. */
  private settleTells(n: number): void {
    for (const m of this.tells.filter((x) => x.n === n)) {
      if (m.offer.taken()) { this.tellRead(m, "run end"); continue }
      this.tells = this.tells.filter((x) => x !== m)
      m.un?.()
      m.offer.withdraw()
      this.d.log(`[voice-live] ${this.id} message to the run never read: the run ended ${this.now() - m.at}ms after it was passed`)
      if (!this.ended) this.tellNotes.push(`[The work ended before it read your message. Hand it over with a ${HANDOFF} line if it still matters.]`)
    }
  }

  stop(reason: string): void {
    if (this.ended) return
    this.ended = true
    // First: nobody is left to say stop (#3718).
    void this.d.held?.release("the talk ended")
    this.d.onEnd?.()
    if (this.idleTimer) clearInterval(this.idleTimer)
    this.stopUnheard()
    this.letGo?.()
    this.unOtherRuns?.()
    for (const m of this.tells) { m.un?.(); if (!m.offer.taken()) m.offer.withdraw() }
    this.tells = []
    if (this.turn && this.turn !== this.kept) this.abort(this.turn)
    for (const h of this.hearing) h.ac.abort()
    this.early?.ac.abort()
    this.early = null
    this.d.early?.close()
    void this.earlyCount.total().then((line) => { if (line) this.d.log(`[voice-live] ${this.id} ${line}`) })
    this.ep.reset()
    this.text({ type: "end", reason, fallback: false })
    this.cutLines()
    try { this.orb.close(1000) } catch { /* already gone */ }
    const seconds = Math.round(this.micBytes / (16_000 * 2))
    try {
      this.d.usage.record({
        id: this.id, startedAt: new Date(this.startedAt).toISOString(), endedAt: new Date(this.now()).toISOString(),
        seconds, model: CLAUDE_VOICE_MODEL, agent: this.d.agent, reason, via: this.d.via ?? "orb",
        ...(this.speed.length ? { turns: this.speed } : {}),
      })
    } catch (e: any) {
      this.d.log(`[voice-live] ${this.id} usage not saved: ${e?.message ?? e}`)
    }
    this.saveTalk(reason)
    this.pushUnheard(this.late.takeUnheard(), "the talk ended")
    this.d.log(`[voice-live] ${this.id} ended: ${reason}, ${seconds} s of audio, ${this.turns} turn(s)`)
    // Levels and counts only, never audio or words: to tune the near gate.
    const st = this.ep.stats
    this.d.log(`[voice-live] ${this.id} room: floor ${st.floor.toFixed(4)}, owner ${st.owner ? st.owner.toFixed(4) : "not learned"}, `
      + `far voices kept out ${st.farStarts}, dropped turns ${this.dropped.empty} empty + ${this.dropped.noise} noise, ${this.mic.peakText}`)
  }

  /** Saves who said what; a failure is logged, the talk has ended anyway. */
  private saveTalk(reason: string): void {
    if (!this.d.records) return
    try {
      if (this.d.records.save(this.talk.record({ id: this.id, agent: this.d.agent, via: this.d.via ?? "orb", reason }))) {
        this.d.log(`[voice-live] ${this.id} talk saved: /hub#page=home&pane=talks&open=${this.id}`)
      }
    } catch (e: any) {
      this.d.log(`[voice-live] ${this.id} talk not saved: ${e?.message ?? e}`)
    }
  }

  get open(): boolean { return !this.ended }

  /** The agent this talk is with. */
  get agent(): string { return this.d.agent }

  /** Another agent joins the talk (#3075): it hears the owner through this
   *  talk and answers when named, in its own voice, never over the host. */
  addGuest(guest: VoiceGuest): boolean {
    if (this.ended || guest.id === this.d.agent) return false
    this.guests.set(guest.id, guest)
    this.talk.join({ id: guest.id, name: guest.name || guest.id })
    this.d.log(`[voice-live] ${this.id} ${guest.id} joined the talk as a guest`)
    this.members()
    return true
  }

  /** A guest leaves; its turn under way, if any, stops. */
  removeGuest(agent: string): boolean {
    if (!this.guests.delete(agent)) return false
    if (this.turn?.agent === agent) this.abort(this.turn)
    // Its held results are never said in the host's voice: they stay in its chat.
    for (const r of this.late.takeUnheard(agent)) this.d.log(`[voice-live] ${this.id} turn ${r.n} late result of ${agent} not said: the guest left (it is in the chat)`)
    this.d.log(`[voice-live] ${this.id} ${agent} left the talk`)
    this.members()
    return true
  }

  /** Tells the orb who is in the talk, host first (#2979). */
  private members(): void {
    const ids = [this.d.agent, ...this.guests.keys()]
    this.text({ type: "members", agents: ids, names: ids.map((a) => this.nameOf(a)) })
  }

  /** "Invite Maya" / "remove Maya" said in the talk (#2979): the change,
   *  then one line about it as this turn. The guest greets or says bye in
   *  its own voice; the host says why when nothing changed. */
  private async guestChange(t: Turn, cmd: GuestCommand): Promise<void> {
    const id = cmd.agent.id
    const name = cmd.agent.name || id
    let line: string
    if (id === this.d.agent) line = "I'm already in this talk."
    else if (cmd.kind === "remove") {
      if (!this.guests.has(id)) line = `${name} is not in the talk.`
      else {
        t.agent = id
        await this.say(t, "Okay, I'm leaving the talk. Bye.")
        if (this.turn === t) this.turn = null
        this.removeGuest(id)
        return
      }
    } else if (this.guests.has(id)) line = `${name} is already in the talk.`
    else {
      const guest = this.d.guestOf?.(id) ?? { refuse: "no guests on this talk" }
      if ("refuse" in guest) {
        this.d.log(`[voice-live] ${this.id} ${id} could not join: ${guest.refuse}`)
        line = `${name} can't join this talk.`
      } else {
        this.addGuest(guest)
        t.agent = id
        line = `Hi, ${name} here. I'm listening.`
      }
    }
    await this.say(t, line)
    if (this.turn === t) this.turn = null
  }

  /** The guests in the talk now. */
  get guestIds(): string[] { return [...this.guests.keys()] }

  /** Everyone who may answer: the host first, then the guests. */
  private get people(): Array<{ id: string; name?: string; mentions?: string[] }> {
    return [{ id: this.d.agent, name: this.d.name, mentions: this.d.mentions }, ...this.guests.values()]
  }

  private nameOf(agent: string): string {
    return this.people.find((p) => p.id === agent)?.name || agent
  }

  private speakerOf(agent: string): ClaudeVoiceDeps["speak"] {
    return this.guests.get(agent)?.speak ?? this.d.speak
  }

  /** Another run of this agent wants the owner (#2854): instead of a
   *  second ring, it becomes a turn of this talk, taken once the answer
   *  under way is said and the person is quiet, so it never cuts in on
   *  either. `done` says whether any of it was said: false when the talk
   *  ended first, so the call can ring instead. */
  relay(prompt: string, done?: (said: boolean) => void): boolean {
    if (this.ended) return false
    this.d.log(`[voice-live] ${this.id} a call of ${this.d.agent} is said in this talk`)
    void this.relayWhenFree(prompt).then((said) => done?.(said), () => done?.(false))
    return true
  }

  /** An action's line (the pointer's words) said now (#3437): no model
   *  turn, and no wait for the turn under way to end, so it is heard while
   *  the action happens. It goes after a line already playing, never over
   *  it, nor over the person. False when the talk is over. */
  sayNow(line: string): boolean {
    const words = speakable(line)
    if (this.ended || !words) return false
    const at = this.now()
    const t = this.sayAside(words, () => {
      if (!t.spoke) this.d.log(`[voice-live] ${this.id} action line said ${this.now() - at} ms after the action: ${words.slice(0, 120)}`)
    })
    return true
  }

  /** Says a line outside the turns; a cut-in stops it. */
  private sayAside(words: string, first?: () => void): Turn {
    const t: Turn = { n: this.turns, agent: this.d.agent, ac: new AbortController(), words: "", spoke: false, asking: false, opener: true }
    this.nowLines.add(t)
    void this.say(t, words, first).finally(() => this.nowLines.delete(t))
    return t
  }

  /** A turn under way is waited out however long it runs: two turns never
   *  talk at once. Room noise (the person, or the voice still playing)
   *  holds it RELAY_WAIT_MAX_MS at most after the last turn ended. */
  private async relayWhenFree(prompt: string): Promise<boolean> {
    let from = this.now()
    while (!this.ended && (this.turn || ((this.hearing.size || this.ep.speaking || this.playing) && this.now() - from < RELAY_WAIT_MAX_MS))) {
      if (this.turn) from = this.now()
      await new Promise((r) => setTimeout(r, HOLD_POLL_MS))
    }
    if (this.ended) return false
    return (await this.speakFirst(prompt)).spoke
  }

  /** True while the orb is still playing the voice. */
  private get playing(): boolean {
    return this.now() < this.playUntil + PLAY_SLACK_MS
  }

  private audio(pcm: Buffer): void {
    if (this.ended) return
    this.micBytes += pcm.length
    if (this.mic.push(pcm, this.playing)) this.falseStart.heard()
    for (const ev of this.ep.push(pcm, this.playing)) {
      if (ev.type === "start") {
        // The voice may still play after its turn has sent all its audio
        // (speech is made faster than it plays), so cut in on playing alone.
        if (this.playing) this.cutIn()
        else {
          // Speech after the voice ended, with no cut-in while it played:
          // how loud the microphone got against the gate, so a missed
          // cut-in can be told from a quiet one (#2839).
          const p = this.ep.takePlayPeak()
          if (p) this.d.log(`[voice-live] ${this.id} voice played, no cut-in: ${peakText(p)}`)
        }
      } else if (ev.type === "pause") {
        const prev = this.early
        if (prev?.quick && !ev.quick && prev.at === ev.at && !prev.ac.signal.aborted) {
          // The normal pause of the same silence (#3615): the quick pause's
          // words stand, and a careful command may be done now.
          prev.quick = false
          if (!prev.fired) prev.words.then((w) => this.onPauseWords(prev, w), () => { /* the turn writes it down again */ })
          continue
        }
        // Written down now, used if the turn ends with no more speech.
        prev?.ac.abort()
        const ac = new AbortController()
        const words = this.d.transcribe(wavOf(ev.audio), ac.signal)
        const early: Early = { words, ac, wordsAt: this.now() - this.ep.quietMs, at: ev.at, quick: ev.quick }
        this.early = early
        // Words first (#3590): a screen command is done on the pause, not
        // after the turn's end silence (endMs, 2 s by default).
        words.then((w) => this.onPauseWords(early, w), () => { /* the turn writes it down again */ })
      } else {
        this.mic.turnEnded()
        const early = ev.early ? this.early : null
        if (!early) this.early?.ac.abort()
        this.early = null
        void this.run(ev.audio, ev.level, early, this.ep.endMs, this.takeAhead()).finally(() => { if (early?.answer) this.endEarly(early.answer, "the turn did not need it") })
      }
    }
    // The person goes on: the answer to half their words stops now (#3894).
    if (this.early?.answer && !this.ep.stillPaused) this.endEarly(this.early.answer, "the person went on")
    this.listenAhead()
  }

  /** Hears the speech under way (#3894). Not while guests are in, over the
   *  voice, or when earlier words still wait: those go to the turn. */
  private listenAhead(): void {
    if (this.playing) this.playedAt = this.now()
    if (!this.listener || !this.d.instant || this.ended || this.guests.size || this.hearing.size || this.waiting) return
    const audio = this.ep.soFar()
    if (!audio || this.now() - this.playedAt <= audio.length / 32) return
    this.listener.push(this.ep.speech, audio, () => !this.ended && this.ep.speaking && !this.early?.fired ? this.ep.speech : null)
  }

  /** Earlier words not answered yet: the next ones go with them. */
  private get waiting(): boolean {
    return !!this.last && !this.last.spoke && !!this.last.words && !this.last.pass
  }

  /** Two passes agreed on a safe command (#3894): done now, once. */
  private actAhead(cmd: InstantCommand, words: string, passes: number): void {
    const a: Ahead = { cmd, words, passes, at: this.now(), doneAt: 0, wheelAt: 0, result: Promise.resolve(null) }
    const unwheel = onWheelTurned(() => { a.wheelAt ||= this.now() })
    a.result = this.d.instant!([words]).catch((e: any) => {
      this.d.log(`[voice-live] ${this.id} ${"what" in cmd ? cmd.what : cmd.kind} while speaking failed: ${String(e?.message ?? e).slice(0, 160)}`)
      return null
    }).finally(() => { a.doneAt = this.now(); unwheel() })
    this.ahead = a
  }

  private takeAhead(): Ahead | null {
    const a = this.ahead
    this.ahead = null
    return a
  }

  /** The whole words of a speech whose command was done before it ended
   *  (#3894). Gives the result the turn takes over, so it is not done a second
   *  time; nothing when the words are another command, or none. */
  private settleAhead(a: Ahead, said: string, speechEnd: number): Early["fired"] {
    void a.result.then((r) => {
      if (!r || r.error) return
      this.d.log(timingLine("claude", this.id, a.cmd, a.doneAt - speechEnd, `while speaking: done ${Math.round(a.doneAt - speechEnd)} ms from the last word's end, action ${a.doneAt - a.at} ms, ${a.passes} passes`))
    })
    const cmd = instantCommand(said)
    if (cmd?.kind === "scroll" && a.cmd.kind === "scroll") {
      const lines = (text: string): number => { const [dir, n] = text.split(" "); return dir === "up" ? -Number(n) : Number(n) }
      const want = lines(cmd.text)
      const did = lines(a.cmd.text)
      const turned = Math.sign(want) !== Math.sign(did)
      if (turned) this.falseStart.wrong("claude", this.id, a.cmd)
      const more = want - did
      // "Scroll down" went 8 lines; "scroll down a page" is 17 more, and
      // "no, scroll up" takes them back. Already further than asked: nothing.
      const rest = turned || Math.abs(want) > Math.abs(did) ? `scroll ${more < 0 ? "up" : "down"} ${Math.abs(more)} lines` : null
      const result = a.result.then(async (r) => {
        if (!r) return null
        const all = r.error ? await this.d.instant!([said]) : rest ? await this.d.instant!([rest]) : r
        return all && { ...all, what: cmd.what }
      })
      result.catch(() => { /* the turn logs it */ })
      return { words: said, result, wheelAt: () => a.wheelAt }
    }
    if (sameCommand(a.cmd, cmd)) return { words: said, result: a.result, wheelAt: () => a.wheelAt }
    // "Open Calendar and add a meeting" goes on from it; "open Calendar is
    // what they said" was never a command.
    const rest = said.toLowerCase().startsWith(a.words.toLowerCase().replace(/[\s.!?,]+$/u, "")) ? said.slice(a.words.replace(/[\s.!?,]+$/u, "").length) : null
    if (cmd || rest === null || !/^[\s.,;]*(?:and|then|et|puis)\s/iu.test(rest)) this.falseStart.wrong("claude", this.id, a.cmd)
    return undefined
  }

  /** The agent takes words whose first part was done already: it is told. */
  private async tellAhead(a: Ahead): Promise<void> {
    const r = await a.result
    if (r && !r.error) this.earlyTold.push(`[Done on the screen already, while the person was still speaking: ${r.what}. Do not do it again; if their words below did not ask for it, undo it only if they want that.]`)
  }

  private onPauseWords(early: Early, words: string): void {
    this.instantOnPause(early, words)
    this.prepareEarly(early, words.trim())
  }

  /** Starts an answer to a pause's words while the turn waits for its end
   *  (#3894). It cannot act: no tools, no hand-over, not the agent's chat. */
  private prepareEarly(early: Early, words: string): void {
    if (!this.d.early || early.answer || early.quick || early.fired || this.ahead || this.ended) return
    if (early.ac.signal.aborted || this.early !== early || !this.ep.stillPaused) return
    // An answer under way, or earlier words this turn answers too.
    if (this.turn || (this.last && !this.last.spoke && this.last.words)) return
    if (!this.earlyFits(words)) return
    // "Yes" to the agent's own question is the agent's to act on.
    const last = this.talk.said.at(-1)
    if (last && last.name !== "You" && /[?؟]\s*$/.test(last.text)) return
    const answer = new EarlyAnswer(this.d.early, this.talk.said, words)
    early.answer = answer
    early.ac.signal.addEventListener("abort", () => this.endEarly(answer, "the turn stopped"), { once: true })
  }

  /** Words the agent itself must take: commands, and what only it knows. */
  private earlyFits(words: string): boolean {
    return !!words && !isLiveNoise(words) && !unfinished(words) && !this.guests.size
      && !this.running.size && !this.late.waiting && !this.tellNotes.length
      && !instantCommand(words) && !asksWhatRuns(words)
      && !(this.d.invitable && guestCommand(words, this.d.invitable()))
  }

  /** An early answer is over, used when any of it was heard; stops its model. */
  private endEarly(a: EarlyAnswer, why = ""): void {
    if (a.over) return
    a.over = true
    a.ac.abort()
    this.earlyCount.add(a.heard, why, a.run.usage, (line) => this.d.log(`[voice-live] ${this.id} ${line}`))
  }

  /** Says the answer prepared at the pause (#3894). False when the agent has
   *  to answer: none was prepared, it passed, failed or came too late. */
  private async earlyReply(t: Turn, a: EarlyAnswer | undefined, mark: (what: string) => number, times: string[]): Promise<boolean> {
    if (!a || a.over) return false
    if (a.words !== t.words || !this.earlyFits(t.words)) { this.endEarly(a, "the turn changed"); return false }
    const live = (): boolean => this.turn === t && !t.ac.signal.aborted && !this.ended
    const cutter = new SentenceCutter()
    const lines: string[] = []
    let chain: Promise<unknown> = Promise.resolve()
    let firstWordsMs: number | undefined
    let why = ""
    // Queues sentences up to one that passes the turn to the agent.
    const queue = (sentences: string[]): void => {
      for (const s of sentences) {
        if (passes(s)) why = "it needs the agent"
        if (why) return
        const line = speakable(s)
        if (!line) continue
        lines.push(line)
        chain = chain.then(() => live() ? this.say(t, line, () => { if (!t.spoke) mark("first audio"); a.heard = true }) : undefined)
      }
    }
    try {
      while (!why && live()) {
        const next = await a.next(firstWordsMs === undefined ? EARLY_FIRST_MS : EARLY_NEXT_MS)
        if (!live()) break
        if (next === "late") why = "it came too late"
        else if (next.done) { queue(cutter.flush()); break }
        else {
          firstWordsMs ??= mark("first words")
          queue(cutter.push(next.value))
        }
      }
    } catch (e: any) { why = `it failed: ${String(e?.message ?? e).slice(0, 160)}` }
    if (!why && !lines.length) why = "it was empty"
    await chain
    const done = live()
    if (!done) why = "cut in"
    this.endEarly(a, why)
    // The whole answer when it was said in full, else the part that was heard.
    const heard = done && !why ? lines.join(" ") : t.said
    if (heard) {
      const you = heard.slice(0, EARLY_TOLD_CHARS)
      this.earlyTold.push(done && why ? `[You began to answer the words below and said: "${you}". Go on from there, without saying it again.]`
        : `[Earlier in this talk, not in this chat, the person said: "${t.words.slice(0, EARLY_TOLD_CHARS)}" and you answered: "${you}"]`)
      if (this.earlyTold.length > EARLY_TOLD_MAX) this.earlyTold.shift()
    }
    if (!done) return true
    if (why) return false
    this.d.log(`[voice-live] ${this.id} turn ${t.n} timings after ${this.ep.endMs} ms of silence: ${times.join(", ")} (answered early)`)
    if (firstWordsMs !== undefined) this.speed.push({ firstWordsMs })
    t.words = ""
    this.turn = null
    void this.sayLate()
    return true
  }

  /** The words of a pause are one whole screen command and no speech came
   *  since (#3590): it is done now, ~600 ms after the last words, not after
   *  the 2 s end silence. The turn that ends on this pause takes its result
   *  (instantTurn); words carried from an earlier turn or a guest in the
   *  talk leave it to the turn, as before. */
  private instantOnPause(early: Early, words: string): void {
    const said = words.trim()
    this.letGoOn(said, early.wordsAt)
    if (!this.d.instant || this.ended || early.ac.signal.aborted || this.early !== early || !this.ep.stillPaused) return
    const cmd = instantCommand(said)
    // "Stop" (#3597): the work stops on the pause; the turn says so.
    if (cmd?.kind === "stop") {
      this.stopWork(said, "the pause")
      early.fired = { words: said, result: Promise.resolve({ what: "stop", error: null }), wheelAt: () => 0 }
      return
    }
    if (!cmd || cmd.kind === "queue" || this.guests.size || unfinished(said)) return
    // The quick pause (#3615): the next word could still change these.
    if (early.quick && careful(cmd)) return
    if (this.waiting) return
    this.newestWins(said, "the pause")
    const ahead = this.takeAhead()
    early.fired = ahead ? this.settleAhead(ahead, said, early.wordsAt) : undefined
    if (!early.fired) this.fireOnPause(early, said, cmd)
    // Its line is said as soon as it is done, not after the rest of the
    // end silence (#3476, #3588): the turn ends here. Speech after this
    // pause makes a new turn.
    const quiet = this.ep.quietMs
    const end = this.ep.endNow()
    if (!end) return
    this.early = null
    this.d.log(`[voice-live] ${this.id} screen command at the pause: turn ended after ${quiet} ms of silence, not ${this.ep.endMs}`)
    void this.run(end.audio, end.level, early, quiet)
  }

  private fireOnPause(early: Early, said: string, cmd: InstantCommand): void {
    const t0 = this.now()
    // Speech right after this says the pause came mid-command (quickPauseMs, #3615).
    this.falseStart.acted("claude", this.id, cmd, t0 - early.wordsAt, early.quick ? "quick pause" : "pause")
    let wheelAt = 0
    const unwheel = onWheelTurned(() => { wheelAt ||= this.now() })
    const result = this.d.instant!([said]).then((r) => {
      if (r) {
        this.d.log(`[voice-live] ${this.id} instant ${r.what}${r.error ? ` failed: ${r.error}` : ""} done at once on the pause in ${this.now() - t0} ms, ` +
          `${this.now() - early.wordsAt}ms after the last words`)
        this.d.log(timingLine("claude", this.id, cmd, this.now() - early.wordsAt, `pause and writing down ${t0 - early.wordsAt} ms, action ${this.now() - t0} ms`))
      }
      return r
    }).finally(unwheel)
    result.catch(() => { /* the turn logs it */ })
    early.fired = { words: said, result, wheelAt: () => wheelAt }
  }

  /** "Stop" with keys or the mouse held (#3718): all of it up, whatever else
   *  the turn does. Any other words: held commands are timed from their end. */
  private letGoOn(words: string, speechEnd: number): void {
    if (instantCommand(words)?.kind === "stop") void this.d.held?.release("stop said", speechEnd)
    else this.d.held?.heard(this.d.agent, speechEnd)
  }

  /** "Stop" (#3597): every handed-over job of this talk is cancelled at
   *  once and its steps not said yet are dropped. */
  private stopWork(words: string, by: string): void {
    const jobs = [...this.running.values()]
    for (const job of jobs) job.ac.abort()
    const steps = this.progressLines.length
    this.progressLines = []
    const presses = this.d.instantQueue?.cancel() ?? []
    this.d.log(`[voice-live] ${this.id} stop on ${by}: ${jobs.length} handed-over job(s) cancelled, ${steps} step(s) and ${presses.length} waiting screen command(s) dropped: ${words.slice(0, 80)}`)
  }

  /** "No, scroll up" (#3612): the newest words win. Screen commands and
   *  spoken steps still waiting from earlier words are dropped; work
   *  already running goes on (only "stop" or "cancel all" ends it). */
  private newestWins(words: string, by: string): void {
    if (!correction(words)) return
    const presses = this.d.instantQueue?.cancel() ?? []
    const steps = this.progressLines.filter((l) => l.step).length
    this.progressLines = this.progressLines.filter((l) => !l.step)
    if (presses.length || steps) this.d.log(`[voice-live] ${this.id} newest words win on ${by}: ${presses.length} waiting screen command(s) (${presses.join(", ")}) and ${steps} step line(s) dropped`)
  }

  /** "What's queued" (#3612): the screen commands, then the handed-over work. */
  private queueSaid(): string {
    const q = this.d.instantQueue?.list() ?? { doing: null, waiting: [] }
    return queueLine(q, [...this.running.values()].map((w) => w.doing || w.brief))
  }

  /** The person spoke over the voice: the orb drops its queue, the turn stops. */
  private cutIn(): void {
    const p = this.ep.takePlayPeak()
    this.d.log(`[voice-live] ${this.id} turn ${this.turn?.n ?? this.turns} cut in${p ? ` (${peakText(p)})` : ""}`)
    this.text({ type: "flush" })
    this.cutLines()
    this.playUntil = 0
    // The owner has the floor: a word one agent handed another drops.
    this.ownerAt = this.now()
    if (this.turn) this.abort(this.turn)
    for (const t of this.nowLines) t.ac.abort()
  }

  private abort(t: Turn): void {
    if (t.ac.signal.aborted) return
    t.ac.abort()
    if (t.asking) {
      this.cancelledAt = this.now()
      this.d.cancel(t.agent)
    }
    if (this.turn === t) this.turn = null
  }

  private async run(audio: Buffer, level = 0, early: Early | null = null, silenceMs = this.ep.endMs, ahead: Ahead | null = null): Promise<void> {
    const endAt = this.now()
    const t: Turn = { n: ++this.turns, agent: this.d.agent, ac: new AbortController(), words: "", spoke: false, asking: false, speechEnd: endAt - silenceMs, silenceMs, ...(early ? { fromPause: true } : {}) }
    const live = (): boolean => this.turn === t && !t.ac.signal.aborted && !this.ended
    const times: string[] = []
    const mark = (what: string): number => { const ms = this.now() - endAt; times.push(`${what} ${ms} ms`); return ms }

    // Written down first: the answer under way goes on until these are
    // known to be words. A cough, a door or the voice's own echo tail used
    // to stop the agent mid-answer here (#2839, the owner 12-01: "he cuts
    // himself off").
    let heard = ""
    let failed: unknown = null
    this.hearing.add(t)
    try {
      if (early) {
        t.ac.signal.addEventListener("abort", () => early.ac.abort(), { once: true })
        heard = await early.words
      } else heard = await this.d.transcribe(wavOf(audio), t.ac.signal)
    } catch (e) {
      failed = e
    } finally {
      this.hearing.delete(t)
    }
    if (this.ended || t.ac.signal.aborted) return
    if (!failed && (!heard.trim() || isLiveNoise(heard))) {
      // Nothing said, or only room noise: dropped with no spoken line. The
      // answer under way, if any, carries on, and the last turn's unanswered
      // words still wait for more (#2848).
      const why = heard.trim() ? "noise" : "empty"
      this.dropped[why]++
      if (ahead) this.falseStart.wrong("claude", this.id, ahead.cmd)
      this.d.log(`[voice-live] ${this.id} turn ${t.n} dropped: ${why}${this.turn ? `, turn ${this.turn.n} goes on` : ""}`)
      // Two in a row in a quiet room: more likely the person, not heard,
      // than the room. Asked once, and only with no answer under way.
      if (++this.droppedRun >= 2 && this.ep.quiet && !this.turn) {
        this.droppedRun = 0
        this.d.log(`[voice-live] ${this.id} turn ${t.n}: two dropped turns in a quiet room, asks again`)
        await this.say(t, NOISE_REPLY)
      }
      return
    }
    this.droppedRun = 0
    // Its command was done while they spoke (#3894): this turn takes it over.
    const settled = ahead && !failed ? this.settleAhead(ahead, heard.trim(), t.speechEnd ?? endAt) : undefined
    const fired = early?.fired ?? settled
    const told = ahead && (failed || !instantCommand(heard)) ? this.tellAhead(ahead) : null
    // Words from the owner: the near gate learns how loud they speak.
    if (!failed) {
      this.stopUnheard()
      if (early?.fired?.words !== heard.trim()) this.letGoOn(heard, t.speechEnd ?? endAt)
      this.ep.learnOwner(level)
      this.talk.add(TALK_OWNER, "You", heard, endAt)
      // The phone's Chat shows both sides as text (#3269).
      if (this.d.via === "phone") this.text({ type: "turn", n: t.n, you: heard.trim() })
    }
    // The owner spoke: a word one agent handed another drops, and the
    // agents may hand it on again (#3075).
    this.ownerAt = this.now()
    this.passes = 0
    // An answer already being said goes on to its end: these words are
    // answered right after it, never dropped (#2902: turns 16 and 17 of a
    // 12-02 talk lost their answers to "stopped: new words"). A cut-in over
    // the voice still stops it.
    // A screen command said over an answer (#3612, the owner 12-20: act while
    // speaking): done now, not after the answer. "Stop" ends the answer too.
    if (!failed && this.turn?.spoke && this.d.instant && !this.guests.size && !unfinished(heard)) {
      const cmd = instantCommand(heard)
      if (cmd?.kind === "stop") {
        this.d.log(`[voice-live] ${this.id} stop said over turn ${this.turn.n}'s answer: it stops now`)
        this.text({ type: "flush" })
        this.cutLines()
        this.playUntil = 0
        this.abort(this.turn)
      } else if (cmd && cmd.kind !== "queue" && await this.actOverAnswer(t, heard.trim(), cmd, fired)) return
    }
    if (this.turn?.spoke) {
      const going = this.turn
      this.d.log(`[voice-live] ${this.id} turn ${going.n} goes on, turn ${t.n} is answered after it`)
      while (this.turn?.spoke && !this.ended && !t.ac.signal.aborted) await new Promise((r) => setTimeout(r, HOLD_POLL_MS))
      if (this.ended || t.ac.signal.aborted) return
      mark("waited for the answer before")
    }
    // Words (or speech we could not write down) while nothing was said yet:
    // the answer under way is replaced by one to the whole question.
    const prev = this.turn
    // Said but not answered yet (the agent was still thinking, or speech to
    // text failed): those words go with these. Read from the last turn even
    // when a cut-in already stopped it. A call's opener the owner spoke over
    // before a word of it was said goes too, marked as the agent's own, so
    // the answer is about the item the ring named, not the chat's last talk.
    const carried = !this.last || this.last.spoke || !this.last.words || this.last.pass ? ""
      : this.last.opener ? openerCarried(this.last.words) : this.last.words
    // Carried words the room already has are not put in again (#3311).
    const carriedRoomed = !!carried && !!this.last?.roomed
    if (prev) {
      this.d.log(`[voice-live] ${this.id} turn ${prev.n} stopped: new words in turn ${t.n}, answered together`)
      this.abort(prev)
    }
    this.turn = t
    this.last = t

    if (failed) {
      const e: any = failed
      this.d.log(`[voice-live] ${this.id} turn ${t.n} speech to text failed: ${String(e?.message ?? e).slice(0, 160)}`)
      await this.say(t, "Sorry, I didn't catch that. Say it again?")
      // The apology is not an answer: earlier words wait for the next turn.
      t.words = carried
      t.roomed = carriedRoomed
      t.spoke = false
      if (this.turn === t) this.turn = null
      return
    }
    if (!live()) return
    mark("written down")
    // "Invite Maya" / "remove Maya" (#2979): this turn is the change;
    // words said before it and not answered yet wait for the next turn.
    const cmd = this.d.invitable ? guestCommand(heard, this.d.invitable()) : null
    if (cmd) {
      this.d.log(`[voice-live] ${this.id} turn ${t.n}: ${cmd.kind} ${cmd.agent.id}`)
      await this.guestChange(t, cmd)
      t.words = carried
      t.roomed = carriedRoomed
      t.spoke = false
      return
    }
    t.words = [carried, heard.trim()].filter(Boolean).join(" ")
    // A sentence cut mid-way ("We have a pr-", "…and"): the owner is still
    // thinking. Wait for the rest; words said meanwhile make a new turn
    // that stops this one and carries these words (#3312).
    if (unfinished(t.words)) {
      const from = this.now()
      while (live() && (this.ep.speaking || this.hearing.size || this.now() - from < UNFINISHED_WAIT_MS) && this.now() - from < this.holdMaxMs) {
        await new Promise((r) => setTimeout(r, HOLD_POLL_MS))
      }
      if (!live()) return
      mark("waited for the rest of the sentence")
    }
    if (carriedRoomed) t.roomSkip = carried.length
    // With guests in, the words go to the one they name; else the host (#3075).
    if (this.guests.size) {
      t.agent = (namedIn(t.words, this.people) ?? namedIn(heard, this.people))?.id ?? this.d.agent
      if (t.agent !== this.d.agent) this.d.log(`[voice-live] ${this.id} turn ${t.n} goes to ${t.agent}`)
    }
    // Only the owner's own short command, with no earlier words waiting.
    if (t.agent === this.d.agent && t.words === heard.trim() && await this.instantTurn(t, t.words, mark, times, fired)) return
    await told
    if (await this.earlyReply(t, early?.answer, mark, times)) return
    await this.reply(t, mark, times)
  }

  /** "Scroll down", "next tab" (#3410): the words already say what to
   *  press, so it is pressed now, before any talk model or hand-over. A
   *  scroll or a web address is any agent's to do, so its line is said
   *  while it happens (#3437); a key or an app may be refused, so its line
   *  waits for the result. False when this is no such command, or the
   *  agent may not: the turn goes on as usual. */
  private async instantTurn(t: Turn, words: string, mark: (what: string) => void, times: string[], fired?: Early["fired"]): Promise<boolean> {
    if (!this.d.instant) return false
    const cmd = instantCommand(words)
    if (!cmd) return false
    const line = (what: string): string => `${what[0].toUpperCase()}${what.slice(1)}.`
    const first = (): void => { if (!t.spoke) mark("first audio") }
    // "Stop" (#3597): handed-over work is cancelled and its steps dropped,
    // with no agent turn; a stop already done on the pause is not redone.
    if (cmd.kind === "stop") {
      if (fired?.words !== words) this.stopWork(words, "the turn")
      mark("stopped")
      await this.say(t, "Stopped.", first)
      this.d.log(`[voice-live] ${this.id} turn ${t.n} stop, timings after ${this.ep.endMs} ms of silence: ${times.join(", ")}`)
      t.words = ""
      if (this.turn === t) this.turn = null
      return true
    }
    // "What's queued" (#3612): read from the talk, no screen, no model.
    if (cmd.kind === "queue") {
      const said = this.queueSaid()
      mark("read the queue")
      await this.say(t, said, first)
      this.d.log(`[voice-live] ${this.id} turn ${t.n} what's queued: ${said.slice(0, 160)}`)
      this.d.log(timingLine("claude", this.id, cmd, this.now() - (t.speechEnd ?? this.now())))
      t.words = ""
      if (this.turn === t) this.turn = null
      return true
    }
    if (!fired) this.newestWins(words, "the turn")
    // Done on the pause already (#3590): its result is this turn's, never a second press.
    const onPause = fired?.words === words ? fired : undefined
    let wheelAt = onPause?.wheelAt() ?? 0
    const unwheel = onWheelTurned(() => { wheelAt ||= this.now() })
    const early = !onPause && (cmd.kind === "scroll" || cmd.kind === "open") ? this.say(t, line(cmd.what), first) : null
    let r: { what: string; error: string | null; ask?: string } | null = null
    const t0 = this.now()
    try { r = await (onPause ? onPause.result : this.d.instant([words])) } catch (e: any) {
      this.d.log(`[voice-live] ${this.id} turn ${t.n} instant ${cmd.what} failed: ${String(e?.message ?? e).slice(0, 160)}`)
    } finally { unwheel() }
    if (r && !onPause) this.d.log(timingLine("claude", this.id, cmd, this.now() - (t.speechEnd ?? t0), `${times.join(", ")}, action ${this.now() - t0} ms`))
    await early
    if (!r) return false
    mark(r.error ? "refused" : "pressed")
    // A command the person cancelled was not done, and that is no failure (#3613 review).
    if (r.error) { if (r.error !== DROPPED) await this.say(t, r.ask ?? `I couldn't ${r.what}.`, first) }
    else if (!early) await this.say(t, line(r.what), first)
    this.d.log(`[voice-live] ${this.id} turn ${t.n} instant ${r.what}${r.error ? ` failed: ${r.error}` : ""}, timings after ${t.silenceMs ?? this.ep.endMs} ms of silence: ${times.join(", ")}${wheelTimings(t.speechEnd ?? 0, wheelAt)}`)
    t.words = ""
    if (this.turn === t) this.turn = null
    return true
  }

  /** A screen command said while an answer is being spoken (#3612): it is
   *  done at once and the answer goes on; only a failure is said, after the
   *  sentence under way. False when the agent may not: the turn then waits
   *  for the answer, as before. */
  private async actOverAnswer(t: Turn, words: string, cmd: InstantCommand, fired?: Early["fired"]): Promise<boolean> {
    const onPause = fired?.words === words ? fired : undefined
    if (!onPause) this.newestWins(words, "words over an answer")
    const t0 = this.now()
    let r: { what: string; error: string | null; ask?: string } | null = null
    try { r = await (onPause ? onPause.result : this.d.instant!([words])) } catch (e: any) {
      this.d.log(`[voice-live] ${this.id} turn ${t.n} instant ${cmd.kind} failed: ${String(e?.message ?? e).slice(0, 160)}`)
    }
    if (!r || this.ended || t.ac.signal.aborted) return !!r
    if (!onPause) this.d.log(timingLine("claude", this.id, cmd, this.now() - (t.speechEnd ?? t0), `over an answer, action ${this.now() - t0} ms`))
    this.d.log(`[voice-live] ${this.id} turn ${t.n} instant ${r.what}${r.error ? ` failed: ${r.error}` : ""} done over turn ${this.turn?.n ?? "?"}'s answer, which goes on`)
    if (r.error && r.error !== DROPPED) await this.say(t, r.ask ?? `I couldn't ${r.what}.`)
    return true
  }

  /** The agent's answer to `t.words`, said sentence by sentence as it is written. */
  /** `mark` gives the ms since the end of speech on a turn the owner spoke
   *  (counted for the talk's speed, #2902); an opener's gives nothing. */
  private async reply(t: Turn, mark: (what: string) => number | void, times: string[]): Promise<void> {
    const live = (): boolean => this.turn === t && !t.ac.signal.aborted && !this.ended
    const cutter = new SentenceCutter()
    let chain = Promise.resolve()
    let streamed = false
    // For the talk's speed count (#2902): first words, and tokens read.
    let firstWordsMs: number | undefined
    let readTokens: number | undefined
    let working = false
    let doingSent = ""
    /** Lines queued or being said: 0 means the voice is quiet. */
    let busy = 0
    let stepSeen = ""
    let stepAt = -Infinity
    // Only a talk model hands work over: the agent's own model does it itself.
    const tap = this.d.talkModel && this.d.work ? new HandoffTap() : null
    const draws = new DrawTap()
    const enqueue = (say: () => Promise<void>): void => {
      busy++
      chain = chain.then(() => (live() ? say() : undefined)).finally(() => { busy-- })
    }
    const queue = (sentence: string): void => {
      const line = speakable(sentence)
      if (!line) return
      const part = t.part ?? 0
      enqueue(() => { t.saying = part; return this.say(t, line, () => { if (!t.spoke) mark("first audio") }) })
    }
    // A new step while the voice is quiet: a human filler line is said,
    // the step itself stays on the pill (#2838, the owner 12-01).
    const sayFiller = (doing: string): void => {
      const at = this.now()
      if (busy || doing === stepSeen || at - stepAt < STEP_GAP_MS) return
      stepSeen = doing
      stepAt = at
      const line = pickFiller(this.lastFiller, this.d.random)
      this.lastFiller = line
      let heard = false
      enqueue(() => this.say(t, line, () => {
        if (heard) return
        heard = true
        this.d.log(`[voice-live] ${this.id} turn ${t.n} said a filler line ${this.now() - at} ms after the call`)
      }, true))
    }
    t.asking = true
    const room = this.roomNotes(t)
    const notes = [
      ...this.late.notes(t.agent),
      ...[...this.running].filter(([, w]) => w.agent === t.agent).map(([n, w]) => runningNote(w.brief, this.now() - w.at, w.doing, n, w.news)),
      ...(this.d.runs && asksWhatRuns(t.words) ? [`[The computer's own run list now, the only true answer to what is running: ${this.d.runs()}]`] : []),
      ...(this.otherNews.length ? [otherRunsNote(this.otherNews)] : []),
      ...this.tellNotes,
      ...room.notes,
      ...(t.agent === this.d.agent ? this.earlyTold.splice(0) : []),
    ]
    const seen = this.d.onScreen?.()
    if (seen) notes.push(screenNote(seen))
    this.otherNews = []
    this.tellNotes = []
    const said = t.words
    const message = notes.length ? `${notes.join("\n")}\n${said}` : said
    const handWork = (): void => {
      if (!tap?.work || t.handed) return
      t.handed = true
      t.words = "" // handed over: a cut-in's next turn does not carry it again
      mark("handed work over")
      for (const old of tap.replaces) this.replaceLate(t, old)
      void this.handOver(t, withOwnerWords(tap.work, room.owner), bridgeOf(tap.work))
    }
    try {
      const answer = await this.d.ask(t.agent, message, {
        onStart: () => { if (live()) mark("agent started") },
        onRead: (tokens) => { readTokens = tokens; times.push(`read ${tokens} tokens`) },
        onText: (delta) => {
          if (!live() || !delta) return
          if (!streamed) { streamed = true; firstWordsMs = mark("first words") ?? undefined }
          const words = draws.push(delta)
          const say = tap ? tap.push(words) : words
          // Hand-over written first: the work starts before the lead-in is said (#3623).
          if (tap?.briefDone) handWork()
          if (say) for (const s of cutter.push(say)) queue(s)
          this.show(t, draws.take())
        },
        // The brief is whole once its text block ends: the work starts then,
        // not when the talk run is over (#3410).
        onTextEnd: () => { if (live()) handWork() },
        onTool: (doing) => {
          if (!live()) return
          // The words before the tool are complete: they are heard now, and
          // stay out of the part that comes after it (#3967).
          for (const s of cutter.flush()) queue(s)
          t.part = (t.part ?? 0) + 1
          // A frame only when something changed: the first tool call, or a
          // new step line for the orb's pill (#2838).
          if (working && (!doing || doing === doingSent)) return
          // End of speech to the first action, on the timings line (#3410).
          if (!working) mark("first tool call")
          working = true
          if (doing) doingSent = doing
          this.text(doing ? { type: "working", tasks: 1, doing } : { type: "working", tasks: 1 })
          if (doing) sayFiller(doing)
        },
      }, t.ac.signal, { ...(this.d.talkModel ? { model: this.d.talkModel } : {}), words: t.opener ? "" : said })
      t.asking = false
      // The person's "never mind" stands even when the answer was cut.
      for (const c of tap?.cancels ?? []) this.cancelLate(t, c)
      if (this.kept === t) { this.deliverKept(t, answer, !!tap); return }
      if (!live()) return
      // No text came as it was written (a tier without a stream): the whole answer.
      if (streamed) {
        const words = draws.flush()
        const rest = tap ? tap.push(words) + tap.flush() : words
        if (rest) for (const s of cutter.push(rest)) queue(s)
        for (const s of cutter.flush()) queue(s)
      } else {
        const words = draws.push(answer) + draws.flush()
        const said = tap ? tap.push(words) + tap.flush() : words
        for (const s of new SentenceCutter().push(said + "\n")) queue(s)
      }
      this.show(t, draws.take(true))
      handWork()
      if (tap?.tell) this.tellRun(t.agent, tap.tell)
      if (!streamed && !answer.trim()) queue("The agent finished but gave no answer.")
    } catch (e: any) {
      t.asking = false
      if (this.kept === t) {
        this.d.log(`[voice-live] ${this.id} turn ${t.n} agent run failed after the talk ended: ${String(e?.message ?? e).slice(0, 160)}`)
        this.deliverKept(t, "Sorry, the agent's run from your voice talk failed, so there is no answer. Ask again.", false)
        // (Handed-over work delivers its own answer: deliverKept says nothing.)
        return
      }
      if (!live()) return
      // A run started right after a cancel may find the old one still in the chat.
      const after = this.cancelledAt ? `, ${this.now() - this.cancelledAt} ms after the last cancel` : ""
      this.d.log(`[voice-live] ${this.id} turn ${t.n} agent run failed${after}: ${String(e?.message ?? e).slice(0, 160)}`)
      // Work already handed over goes on and says its own answer.
      if (!t.handed) queue("Sorry, the agent's run failed, so I have no answer. Ask me again.")
    } finally {
      if (working && !this.ended) this.text({ type: "working", tasks: 0 })
    }
    await chain
    if (live()) {
      // No line came after the tool: the drawing is for the words before it.
      if (t.draw && t.firstLine) this.sendDraw(t, t.firstLine, t.draw)
      this.d.log(`[voice-live] ${this.id} turn ${t.n} timings after ${this.ep.endMs} ms of silence: ${times.join(", ")}${t.fromPause ? " (written down during the pause)" : ""}`)
      if (firstWordsMs !== undefined) this.speed.push({ firstWordsMs, ...(readTokens ? { tokens: readTokens } : {}) })
      t.words = "" // answered, even if its speech failed
      this.turn = null
      // Said in full: the held results it gave are not said again (#3346).
      for (const n of tap?.told ?? []) {
        const r = this.late.told(n, t.agent)
        this.d.log(`[voice-live] ${this.id} turn ${t.n} told hand-over ${n}${r ? `: its late result held ${this.now() - r.at} ms is not said again` : ", which is not held (ignored)"}`)
      }
      this.handTheWord(t)
      void this.sayLate()
    } else if (tap?.told.length) {
      this.d.log(`[voice-live] ${this.id} turn ${t.n} said it told hand-over ${tap.told.join(", ")} but was not said in full: still held`)
    }
  }

  /** With guests in (#3075): who else is in the talk, and what the others
   *  said since this agent's last turn. The owner's words of this turn go
   *  in the room after, so the others hear them. `owner`: the owner's own
   *  words this turn answers, in order, for work it hands over (#3311). */
  private roomNotes(t: Turn): { notes: string[]; owner: string[] } {
    if (!this.guests.size) return { notes: [], owner: [] }
    const others = this.people.filter((p) => p.id !== t.agent).map((p) => p.name || p.id)
    const missed = this.room.catchUp(t.agent)
    const owner = missed.filter((l) => l.who === OWNER).map((l) => l.text)
    // What the note held, counted, never its text (#3311).
    this.d.log(`[voice-live] ${this.id} turn ${t.n} ${t.agent} room note: owner ${owner.length}, others ${missed.length - owner.length}`)
    const notes = [talkNote(this.nameOf(t.agent), others), roomNote(missed, (a) => this.nameOf(a))].filter(Boolean)
    if (!t.opener && !t.pass) {
      this.room.add(OWNER, t.words.slice(t.roomSkip ?? 0), t.agent)
      t.roomed = true
      owner.push(t.words)
    }
    return { notes, owner }
  }

  /** An answer that names another agent of the talk hands it the word: it
   *  speaks once the voice is free, unless the owner spoke in between, and
   *  at most MAX_PASSES times in a row with no word from the owner. */
  private handTheWord(t: Turn): void {
    if (!this.guests.size || !t.said) return
    const to = namedIn(t.said, this.people.filter((p) => p.id !== t.agent), true)
    if (!to) return
    if (this.passes >= MAX_PASSES) {
      this.d.log(`[voice-live] ${this.id} turn ${t.n}: ${t.agent} named ${to.id}, not handed on (${MAX_PASSES} in a row, waiting for the owner)`)
      return
    }
    this.passes++
    const at = this.now()
    void (async () => {
      while (!this.ended && (this.turn || this.hearing.size || this.ep.speaking || this.playing) && this.ownerAt <= at) {
        await new Promise((r) => setTimeout(r, HOLD_POLL_MS))
      }
      if (this.ended) {
        this.d.log(`[voice-live] ${this.id} ${t.agent} handed the word to ${to.id}: dropped, the talk ended`)
        return
      }
      if (this.ownerAt > at) {
        this.d.log(`[voice-live] ${this.id} ${t.agent} handed the word to ${to.id}: dropped, the owner spoke`)
        return
      }
      this.d.log(`[voice-live] ${this.id} ${t.agent} handed the word to ${to.id}`)
      // The owner's words in the room note come first: the guest answers
      // them, not only the agent that handed it the word (#3311).
      const p: Turn = { n: ++this.turns, agent: to.id, ac: new AbortController(), words: `[${this.nameOf(t.agent)} handed you the word. Answer in the talk; the owner's own words come first.]`, spoke: false, asking: false, pass: true }
      this.turn = p
      this.last = p
      const startAt = this.now()
      const times: string[] = []
      await this.reply(p, (what) => { times.push(`${what} ${this.now() - startAt} ms`) }, times)
    })()
  }

  /** The turn kept running when the agent ended the talk finished: its
   *  answer goes to `deliver`; work it hands over goes on and delivers
   *  its own answer (#3076). */
  private deliverKept(t: Turn, answer: string, tapped: boolean): void {
    this.kept = null
    const tap = tapped ? new HandoffTap() : null
    const words = chatAnswer(answer)
    const text = (tap ? tap.push(words) + tap.flush() : words).trim()
    this.d.log(`[voice-live] ${this.id} turn ${t.n} finished after the talk ended`)
    if (t.handed) return
    if (tap?.work) { void this.handOver(t, tap.work); return }
    try { this.d.deliver?.(t.agent, text || "The agent finished the work from your voice talk but gave no answer.") } catch (e: any) {
      this.d.log(`[voice-live] ${this.id} turn ${t.n} answer not delivered: ${e?.message ?? e}`)
    }
  }

  /** Hand-over `old` is out of date (`REPLACES: old` in turn `t`): not
   *  said while `t`'s work runs, dropped once it answers (#3346). */
  private replaceLate(t: Turn, old: number): void {
    const known = old !== t.n && (this.running.get(old)?.agent === t.agent || this.late.waitingFor(old, t.agent))
    if (known) this.late.replace(old, t.n, t.agent)
    this.d.log(`[voice-live] ${this.id} turn ${t.n} replaces hand-over ${old}${known ? ": not said unless this one fails" : ", which is not held or running (ignored)"}`)
  }

  /** The person no longer wants hand-over `n` (`CANCELS: n`): its answer
   *  is not said, now or when it lands; it stays in the chat (#3346). */
  private cancelLate(t: Turn, n: number): void {
    const running = this.running.get(n)?.agent === t.agent
    const r = running || this.late.waitingFor(n, t.agent) ? this.late.drop(n, t.agent) : null
    this.d.log(`[voice-live] ${this.id} turn ${t.n} cancels hand-over ${n}${r === "held" ? ": its held result is not said (it is in the chat)" : r === "running" ? ": its result will not be said when it lands (it goes to the chat)" : ", which is not held or running (ignored)"}`)
  }

  /** Handed-over work (#2902): the agent's own model does it in the
   *  background. Its answer goes to the agent's chat when it arrives and
   *  is held until a pause, then said after its bridge (#3346). A cut-in
   *  stops the saying, not the work. Work running past the cap is stopped
   *  and said as failed; an `URGENT:` answer is said at once. */
  private async handOver({ agent, n, speechEnd }: Turn, brief: string, bridge = bridgeOf(brief)): Promise<void> {
    const at = this.now()
    const from = speechEnd ?? at
    const marks: Partial<Record<WorkMark, number>> = {}
    const ms = (v?: number): string => (v === undefined ? "none" : `${v} ms`)
    this.d.log(`[voice-live] ${this.id} turn ${n} handed work to the agent's model`)
    let answer: string
    const job = { agent, brief, at, doing: undefined as string | undefined, chat: undefined as string | undefined, news: [] as string[], ac: new AbortController() }
    this.running.set(n, job)
    const progress = (p: WorkProgress): void => {
      // What each step acted on and found, for the next turn (#3572).
      if (p.kind === "step" || p.kind === "done") {
        job.news.push(`(${Math.round((this.now() - at) / 1000)} s) ${progressNews(p)}`)
        if (job.news.length > RUN_NEWS_MAX) job.news.shift()
      }
      this.workProgress(n, agent, at, p)
    }
    const capMs = this.d.workCapMs ?? WORK_CAP_MS
    let capped = false
    let cap: ReturnType<typeof setTimeout> | undefined
    let ok = false
    try {
      // A run that never ends is stopped at the cap, even when it ignores the signal.
      const over = new Promise<never>((_, no) => { cap = setTimeout(() => { capped = true; job.ac.abort(); no(new Error(`still running after ${capMs} ms`)) }, capMs) })
      answer = (await Promise.race([this.d.work!(agent, brief, (doing) => { job.doing = doing }, (mark) => { marks[mark] ??= this.now() - from }, progress, job.ac.signal, true, WORK_URGENT_RULE, (chatId) => { job.chat = chatId }), over])).trim()
      ok = true
    } catch (e: any) {
      // Stopped by the person (#3597): "Stopped." was said already.
      const stopped = job.ac.signal.aborted && !capped
      answer = stopped ? "" : capped ? `Sorry, the work I started ran over ${capMs >= 60_000 ? `${Math.round(capMs / 60_000)} minutes` : `${Math.round(capMs / 1000)} seconds`}, so I stopped it. Ask me again.` : "Sorry, the work I started failed. Ask me again."
      this.d.log(`[voice-live] ${this.id} turn ${n} handed-over work ${stopped ? "stopped by the person" : capped ? "stopped at the cap" : "failed"} after ${this.now() - at} ms: ${String(e?.message ?? e).slice(0, 160)}`)
    } finally {
      clearTimeout(cap)
      this.running.delete(n)
      this.settleTells(n)
      // Steps not said yet are stale: the answer comes next.
      this.progressLines = this.progressLines.filter((l) => l.n !== n)
      this.d.log(`[voice-live] ${this.id} turn ${n} hand-off timings from ${speechEnd === undefined ? "the hand-off" : "end of speech"}: handed off ${ms(at - from)}, agent process ready ${ms(marks.ready)}, first tool call ${ms(marks.tool)}, first computer action ${ms(marks.computer)}, wheel turned ${ms(marks.wheel)}`)
    }
    this.d.log(`[voice-live] ${this.id} turn ${n} handed-over work done after ${this.now() - at} ms`)
    // What it replaces: dropped when it answered, said after all when not.
    const dropped = this.late.replaced(n, agent, ok && !!answer)
    if (dropped.length) this.d.log(`[voice-live] ${this.id} turn ${n} answered: hand-over ${dropped.join(", ")} it replaces is not said (it is in the chat)`)
    if (job.ac.signal.aborted && !capped) return
    const { why, text: full } = urgentOf(answer)
    const { text, draw, refused } = splitSpokenAnswer(full)
    const chat = chatAnswer(full)
    this.leftOut(n, agent, refused)
    // Any end of the talk, the owner's too: to the chat and as a push (#3346).
    if (this.ended) { this.deliverSafe(n, agent, chat || "The agent finished the work from your voice talk but gave no answer."); return }
    if (!chat) return
    this.deliverSafe(n, agent, chat, "chat")
    if (!text) return
    // A guest that left: its answer is never said in the host's voice.
    if (agent !== this.d.agent && !this.guests.has(agent)) { this.d.log(`[voice-live] ${this.id} turn ${n} late result of ${agent} not said: the guest left (it is in the chat)`); return }
    const r = this.late.add({ n, agent, bridge: bridge ?? BRIDGE_FALLBACK, text, ...(draw ? { draw } : {}), at: this.now(), ...(why ? { urgent: why } : {}) })
    if (!r) { this.d.log(`[voice-live] ${this.id} turn ${n} late result not said: it was cancelled or replaced (it is in the chat)`); return }
    if (why) {
      this.d.log(`[voice-live] ${this.id} turn ${n} late result is urgent (${why.slice(0, 120)}): said now, after the line being said`)
      void this.sayResult(r, true).then(() => this.sayLate())
      return
    }
    this.d.log(`[voice-live] ${this.id} turn ${n} late result held for a pause${bridge ? "" : " (no bridge from the talk model: the fallback is said)"}`)
    void this.sayLate()
  }

  private deliverSafe(n: number, agent: string, answer: string, only?: "chat" | "push"): void {
    try { this.d.deliver?.(agent, answer, only) } catch (e: any) {
      this.d.log(`[voice-live] ${this.id} turn ${n} answer not delivered: ${e?.message ?? e}`)
    }
  }

  /** Late results not heard in full when the talk ended: pushed (they are in the chat already). */
  private pushUnheard(rs: LateResult[], why: string): void {
    for (const r of rs) {
      this.d.log(`[voice-live] ${this.id} turn ${r.n} late result ${r.state === "held" ? "held" : r.state === "cut" ? "partly said" : "being said"} when ${why}: pushed`)
      this.deliverSafe(r.n, r.agent, r.text, "push")
    }
  }

  /** The talk is at a pause: no turn, no one speaking or being written
   *  down, the voice quiet, no work step being said (#3346). */
  private get atPause(): boolean {
    return !this.turn && !this.ep.speaking && !this.hearing.size && !this.early && !this.playing && !this.progressSaying
  }

  /** Says held late results after a pause as long as the turn pause, all
   *  of them back to back, oldest first, each after its own bridge (#3346).
   *  A cut-in, or the person starting to speak between two, ends the batch:
   *  the rest stay held for the next pause. No pause, no saying: they
   *  wait, and go out as a push if the talk ends first. */
  private async sayLate(): Promise<void> {
    if (this.lateSaying) return
    this.lateSaying = true
    const pauseMs = this.d.latePauseMs ?? this.ep.endMs
    try {
      let quietFrom = this.now()
      let batch = false
      while (!this.ended && this.late.waiting) {
        if (batch && (this.turn || this.ep.speaking || this.hearing.size || this.early)) {
          batch = false
          this.d.log(`[voice-live] ${this.id} late results: the talk went on, the rest wait for the next pause`)
        }
        if (!batch) {
          const pause = this.atPause
          if (!pause) quietFrom = this.now()
          if (!pause || this.now() - quietFrom < pauseMs) { await new Promise((r) => setTimeout(r, HOLD_POLL_MS)); continue }
        }
        const r = this.late.next((a) => a === this.d.agent || this.guests.has(a))
        if (!r) break
        batch = await this.sayResult(r)
        quietFrom = this.now()
      }
    } finally {
      this.lateSaying = false
    }
  }

  /** One late result, its bridge first; true when said in full. Cut before
   *  any of it was heard: held again at the front. Cut later: not said
   *  again, the next turn is told. `now` (urgent): said without waiting for
   *  the turn under way, after its line being said, the bridge and answer
   *  together; the turn then carries on. */
  private async sayResult(r: LateResult, now = false): Promise<boolean> {
    r.state = "saying"
    const t: Turn = { n: r.n, agent: r.agent, ac: new AbortController(), words: "", spoke: false, asking: false, opener: true }
    this.show(t, r.draw ? { draw: r.draw, refused: [] } : null)
    if (now) this.nowLines.add(t)
    else this.turn = t
    // Settled the moment it is cut, so the turn that cut it already reads
    // its note. An ended talk pushes it as it is.
    t.ac.signal.addEventListener("abort", () => {
      if (this.ended || r.state !== "saying") return
      // Only its bridge heard: nothing of the answer yet.
      if (!t.spoke || t.said === r.bridge) {
        this.late.putBack(r)
        this.d.log(`[voice-live] ${this.id} turn ${r.n} late result cut before it was heard: held again`)
        return
      }
      r.state = "cut"
      r.heard = t.said
      this.d.log(`[voice-live] ${this.id} turn ${r.n} late result cut after part of it was heard: not said again`)
    }, { once: true })
    this.d.log(`[voice-live] ${this.id} turn ${r.n} late result said after ${this.now() - r.at} ms held`)
    const lines = [r.bridge, ...new SentenceCutter().push(r.text + "\n").map(speakable).filter(Boolean)]
    if (now) {
      // The voice is held for all its lines: the turn's next sentence waits.
      await this.floorFree(t)
      const before = this.voiceFree
      let free!: () => void
      this.voiceFree = new Promise((res) => { free = res })
      try {
        await before
        for (const line of lines) {
          await this.floorFree(t)
          await this.sayAlone(t, line, undefined, false)
        }
      } finally { free(); this.nowLines.delete(t) }
    } else {
      for (const line of lines) await this.say(t, line)
    }
    if (this.turn === t) this.turn = null
    const said = !this.ended && !t.ac.signal.aborted
    if (said) r.state = "said"
    return said
  }

  /** A step of handed-over work landed (#3476, the owner 12-17: "the stream of
   *  the agent response while it's acting"): logged, shown on the pill, and
   *  said once the voice is free. A newer step replaces one not said yet,
   *  so the voice never falls behind the work; a finished step is said
   *  only when it failed or has a result safe to say ("Clicked New game"). */
  private workProgress(n: number, agent: string, at: number, p: WorkProgress): void {
    if (this.ended || this.detached || !this.running.has(n)) return
    this.d.log(`[voice-live] ${this.id} turn ${n} work step +${this.now() - at} ms: ${progressLog(p)}`)
    if (p.kind === "step") this.text({ type: "working", tasks: this.running.size, doing: p.doing })
    if (p.kind === "done" && !p.failed && !p.said) return
    const line = speakable(progressSaid(p))
    if (!line) return
    const step = p.kind !== "text"
    if (step) this.progressLines = this.progressLines.filter((l) => !(l.n === n && l.step))
    this.progressLines.push({ n, agent, line, step, at: this.now() })
    // Text piles up only while the voice is busy: the newest few are kept.
    const texts = this.progressLines.filter((l) => !l.step)
    if (texts.length > PROGRESS_TEXTS_MAX) this.progressLines = this.progressLines.filter((l) => l.step || texts.indexOf(l) >= texts.length - PROGRESS_TEXTS_MAX)
    void this.sayProgress()
  }

  /** Says waiting steps one by one, each when no turn runs and the voice is quiet. */
  private async sayProgress(): Promise<void> {
    if (this.progressSaying) return
    this.progressSaying = true
    try {
      while (this.progressLines.length && !this.ended && !this.detached) {
        if (this.turn || this.playing) { await new Promise((r) => setTimeout(r, HOLD_POLL_MS)); continue }
        const l = this.progressLines.shift()!
        if (!this.running.has(l.n)) continue
        const t: Turn = { n: l.n, agent: l.agent, ac: new AbortController(), words: "", spoke: false, asking: false, opener: true }
        this.turn = t
        this.d.log(`[voice-live] ${this.id} turn ${l.n} work step said ${this.now() - l.at} ms after it landed`)
        // A step line is like a filler: the pill shows the step, not the words.
        await this.say(t, l.line, undefined, l.step)
        if (this.turn === t) this.turn = null
      }
    } finally {
      this.progressSaying = false
    }
  }

  /** Waits while the person speaks, or what they just said is still being
   *  written down: the voice never starts a line over them (#2839). Capped,
   *  so a noisy room cannot hold the answer for good. */
  private async floorFree(t: Turn): Promise<void> {
    const from = this.now()
    while (!t.ac.signal.aborted && !this.ended && (this.ep.speaking || this.hearing.size) && this.now() - from < this.holdMaxMs) {
      await new Promise((r) => setTimeout(r, HOLD_POLL_MS))
    }
    const held = this.now() - from
    if (held >= HOLD_POLL_MS && !t.ac.signal.aborted) this.d.log(`[voice-live] ${this.id} turn ${t.n} held a line ${held} ms while the person spoke`)
  }

  /** How long a line waits while someone speaks: longer once that is the owner. */
  private get holdMaxMs(): number {
    return this.ep.stats.owner > 0 ? OWNER_HOLD_MAX_MS : HOLD_MAX_MS
  }

  /** Says one line in this turn, unless the turn was stopped. A filler
   *  line is not an answer: it leaves `spoke` alone, so words cut in over it
   *  still go with the next turn. */
  private async say(t: Turn, line: string, first?: () => void, filler = false): Promise<void> {
    await this.floorFree(t)
    if (t.ac.signal.aborted || this.ended) return
    // One line at a time: an action line said now (#3437) and a turn's
    // line take turns, sentence by sentence.
    const before = this.voiceFree
    let free!: () => void
    this.voiceFree = new Promise((r) => { free = r })
    try {
      await before
      await this.sayAlone(t, line, first, filler)
    } finally { free() }
  }

  private async sayAlone(t: Turn, line: string, first: (() => void) | undefined, filler: boolean): Promise<void> {
    if (t.ac.signal.aborted || this.ended) return
    let odd: Buffer | null = null
    // The line's words go to the orb just before its first audio, so the
    // pill shows them as they are said (#2950). Filler lines are not shown:
    // the pill keeps the step (#2838).
    let shown = filler
    let lineNo = 0
    let bytes = 0
    try {
      await this.speakerOf(t.agent)(line, t.ac.signal, (pcm) => {
        if (t.ac.signal.aborted || this.ended) return
        // Whole samples only: a chunk may end mid-sample.
        let b = odd ? Buffer.concat([odd, pcm]) : pcm
        odd = b.length % 2 ? b.subarray(b.length - 1) : null
        if (odd) b = b.subarray(0, b.length - 1)
        if (!b.length) return
        first?.()
        if (!filler) t.spoke = true
        const startsAt = Math.max(this.playUntil, this.now())
        this.playUntil = startsAt + b.length / OUT_BYTES_PER_MS
        bytes += b.length
        if (!shown) {
          shown = true
          lineNo = ++this.lines
          this.openLine = lineNo
          this.line({ state: "start", talk: this.id, line: lineNo, agentId: t.agent, name: this.nameOf(t.agent), text: line, startsAt })
          this.opensWith(t, lineNo)
          // Who says it, when it is a guest (#3075), so the orb can show them.
          this.text(t.agent === this.d.agent ? { type: "said", text: line } : { type: "said", text: line, agent: t.agent, name: this.nameOf(t.agent) })
          t.said = t.said ? `${t.said} ${line}` : line
          if (this.d.via === "phone") this.text({ type: "turn", n: t.n, agent: t.said })
          this.talk.add(t.agent, this.nameOf(t.agent), line)
          if (this.guests.size) this.room.add(t.agent, line)
        }
        try { this.orb.send(b) } catch { /* the orb is gone */ }
      })
    } catch (e: any) {
      if (!t.ac.signal.aborted) this.d.log(`[voice-live] ${this.id} turn ${t.n} text to speech failed: ${String(e?.message ?? e).slice(0, 160)}`)
    } finally {
      // A started line always ends, once: after an abort or a speech failure
      // it ends with the audio sent so far. A "cut" has closed it already.
      if (lineNo && this.openLine === lineNo) {
        this.openLine = 0
        this.line({ state: "end", talk: this.id, line: lineNo, ms: Math.round(bytes / OUT_BYTES_PER_MS) })
      }
    }
  }

  /** Drawings of this turn's answer (#3967): sent at once when its first line
   *  is on the screen, else with that line. The voice never waits for them. */
  private show(t: Turn, r: TappedDraw | null): void {
    if (!r) return
    this.leftOut(t.n, t.agent, r.refused)
    if (!r.draw.length || !this.d.onLine) return
    const part = t.part ?? 0
    if (t.firstLine && t.firstPart === part) { this.sendDraw(t, t.firstLine, r.draw); return }
    t.draw = [...(t.draw ?? []), ...r.draw]
    t.drawPart = part
  }

  /** Line `n` of this turn is on the screen: the first one of its part takes the waiting drawings. */
  private opensWith(t: Turn, n: number): void {
    const saying = t.saying ?? 0
    if (!t.firstLine || t.firstPart !== saying) { t.firstLine = n; t.firstPart = saying }
    if (!t.draw || t.drawPart !== saying) return
    this.sendDraw(t, t.firstLine, t.draw)
    t.draw = undefined
  }

  private sendDraw(t: Turn, line: number, draw: Drawing[]): void {
    const fill = this.d.fillCards
    if (!fill || !draw.some((d) => d.kind === "card")) { this.passDraw(t, line, draw); return }
    fill(draw).then((r) => {
      this.leftOut(t.n, t.agent, r.refused)
      // Reading took a moment: an answer cut meanwhile shows nothing any more.
      if (r.draw.length && !t.ac.signal.aborted) this.passDraw(t, line, r.draw)
    }).catch((e: any) => this.leftOut(t.n, t.agent, [String(e?.message ?? e)]))
  }

  private passDraw(t: Turn, line: number, draw: Drawing[]): void {
    this.d.log(`[voice-live] ${this.id} turn ${t.n} drawing sent for line ${line}: ${draw.map((d) => d.kind).join(", ")}`)
    this.line({ state: "draw", talk: this.id, line, draw })
  }

  private leftOut(n: number, agent: string, refused: string[]): void {
    for (const why of refused) this.d.log(`[voice-live] ${this.id} turn ${n} drawing of ${agent} left out: ${why}`)
  }

  /** The voice stopped: what was queued is dropped, an open line is closed. */
  private cutLines(): void {
    this.openLine = 0
    this.line({ state: "cut", talk: this.id })
  }

  /** A listener's failure never stops the voice. */
  private line(l: LiveLine): void {
    try { this.d.onLine?.(l) } catch (e: any) { this.d.log(`[voice-live] ${this.id} line not reported: ${e?.message ?? e}`) }
  }

  private text(ev: Record<string, unknown>): void {
    try { this.orb.send(JSON.stringify(ev)) } catch { /* the orb is gone */ }
  }
}

const peakText = (p: PlayPeak): string => `mic peak ${p.peak.toFixed(3)}, gate ${p.gate.toFixed(3)}, loud for ${p.runMs} of ${p.needMs} ms (${p.allMs} ms in all)`
