// The orb's talk loop as plain rules (no Electron, no network), so they can
// be tested with plain Node (test/orb-flow.test.mjs). orb-voice.ts runs them.
//
// The loop (#2265 PR 3): hold the orb or the talk key → the orb records and
// shows the words as they come (rolling passes of the node's own speech to
// text) → release → the words go to the agent as a Hub chat message → the
// orb shows the agent working and its words as they arrive → the answer is
// said in the agent's voice, its words on the pill.

import { balance, ITEM_GAP, mdBlocks, mdPlain, shield, unshield } from "./orb-md.js"

export { mdPlain, mdSpans, withSpans, type MdSpan } from "./orb-md.js"

/** Hakim C11: live words only on the first 30 s; past it the orb shows the level meter. */
export const LIVE_WORDS_CAP_MS = 30_000
/** A rolling pass at most this often. */
export const LIVE_WORDS_EVERY_MS = 2_500
/** Shorter than this is a tap, not a recording. */
export const MIN_TALK_MS = 350
/** A recording stops by itself after two minutes, as on the phone. */
export const MAX_TALK_MS = 120_000
/** One phrase on the pill is at most about this many characters (three short lines). */
export const PHRASE_MAX = 100
/** A phrase shorter than this joins the next one, so the pill never flashes one word. */
export const PHRASE_MIN = 24
/** Reading speed for the pill (#2597): an average reader, 200–240 words a minute. */
export const READ_WPM = 220
/** A phrase stays at least this long, however short it is. */
export const PHRASE_FLOOR_MS = 1_800
/** The fade between two phrases; orb.js and orb.css use the same number. */
export const PHRASE_FADE_MS = 220

export type PassDecision = "pass" | "skip" | "meter"

/**
 * Whether to run a rolling pass now (C11): never two at a time (skip while
 * the last one runs), never too often, and none past the cap (meter only).
 */
export function livePass(i: { busy: boolean; recordedMs: number; sinceLastMs: number }): PassDecision {
  if (i.recordedMs > LIVE_WORDS_CAP_MS) return "meter"
  if (i.busy || i.sinceLastMs < LIVE_WORDS_EVERY_MS) return "skip"
  return "pass"
}

/**
 * One speech-to-text pass at a time (C11), rolling or final. A rolling pass
 * asks with `tryRun` and is dropped (undefined) while another runs; the final
 * pass waits its turn with `run`, so it never runs beside a rolling one.
 */
export function oneAtATime(): {
  busy: () => boolean
  tryRun: <T>(fn: () => Promise<T>) => Promise<T> | undefined
  run: <T>(fn: () => Promise<T>) => Promise<T>
} {
  let running = 0
  let tail: Promise<unknown> = Promise.resolve()
  const run = <T>(fn: () => Promise<T>): Promise<T> => {
    running++
    const p = tail.then(fn)
    tail = p.then(
      () => void running--,
      () => void running--,
    )
    return p
  }
  return { busy: () => running > 0, tryRun: (fn) => (running > 0 ? undefined : run(fn)), run }
}

/** Whitespace folded to single spaces. */
function plain(text: string): string {
  return String(text || "").replace(/\s+/g, " ").trim()
}

/** Pieces of `text` cut after each mark that `at` finds, marks kept. */
function cutAfter(text: string, at: RegExp): string[] {
  return text
    .split(at)
    .map((p) => p.trim())
    .filter(Boolean)
}

/** Whole words in runs of at most `max` characters, the runs about the same length. */
function wordRuns(text: string, max: number): string[] {
  const words = text.split(" ")
  const runs = Math.ceil(text.length / max)
  const target = Math.ceil(text.length / runs)
  const out: string[] = []
  let cur = ""
  for (const w of words) {
    const next = cur ? `${cur} ${w}` : w
    if (cur && (next.length > max || cur.length >= target)) {
      out.push(cur)
      cur = w
    } else cur = next
  }
  if (cur) out.push(cur)
  return out
}

/**
 * The whole text as phrases for the pill (#2597), in order, nothing left
 * out and nothing cut with "…": sentences first, a long sentence at its
 * commas, semicolons and dashes (clauses packed together while they fit),
 * a still-long clause at whole words. A very
 * short piece joins the next one while both fit. A single word longer than
 * `max` (a link) stays whole; the pill wraps it.
 */
export function phrasesOf(text: string, max = PHRASE_MAX): string[] {
  // Markdown (#2722): one block per paragraph or list item; code spans and
  // links held whole; runs of bold or italics balanced per phrase.
  const { s, parts } = shield(mdBlocks(text).join("\n"))
  const pieces: string[] = []
  for (const block of s.split("\n")) piecesOf(plain(block), max, pieces)
  const out: string[] = []
  for (const p of pieces) {
    const last = out[out.length - 1]
    if (last !== undefined && (last.length < PHRASE_MIN || p.length < PHRASE_MIN) && last.length + 1 + p.length <= max) {
      out[out.length - 1] = `${last} ${p}`
    } else out.push(p)
  }
  return balance(out).map((p) => unshield(p, parts).split(ITEM_GAP).join(" "))
}

/** One block's sentences, clauses and word runs, added to `pieces`. */
function piecesOf(t: string, max: number, pieces: string[]): void {
  if (!t) return
  for (const sentence of cutAfter(t, /(?<=[.!?…])\s+(?=\S)/)) {
    if (sentence.length <= max) {
      pieces.push(sentence)
      continue
    }
    // Clauses packed together while they fit, so a phrase reads as a thought.
    let cur = ""
    for (const clause of cutAfter(sentence, /(?<=[,;:])\s+|\s+(?=[—–] )/)) {
      if (cur && cur.length + 1 + clause.length <= max) {
        cur = `${cur} ${clause}`
        continue
      }
      if (cur) pieces.push(cur)
      cur = ""
      if (clause.length <= max) cur = clause
      else pieces.push(...wordRuns(clause, max))
    }
    if (cur) pieces.push(cur)
  }
}

/** How long a phrase stays on the pill: its words at reading speed, never under the floor. */
export function readMs(phrase: string): number {
  const words = plain(mdPlain(phrase)).split(" ").filter(Boolean).length
  return Math.max(PHRASE_FLOOR_MS, Math.round((words * 60_000) / READ_WPM))
}

/** One phrase on the pill and how long it stays there. */
export interface PillPhrase {
  text: string
  ms: number
}

/** The whole text as timed phrases: what the orb page reads out on the pill. */
export function readingOf(text: string): PillPhrase[] {
  return phrasesOf(text).map((p) => ({ text: p, ms: readMs(p) }))
}

/** How long the pill needs for all of it, fades included. */
export function readingMs(phrases: readonly PillPhrase[]): number {
  return phrases.reduce((sum, p) => sum + p.ms, 0) + Math.max(0, phrases.length - 1) * PHRASE_FADE_MS
}

/**
 * Live words (what you say, what the agent writes while it works): the
 * newest phrase, whole, with no "…" in front. The rest is read in full
 * when the turn ends.
 */
export function newestPhrase(text: string): string {
  const all = phrasesOf(text)
  return all[all.length - 1] || ""
}

/** The token a dashboard page on this machine carries (window.AX_LOCAL_TOKEN), or "" when it has none. */
export function pageTokenOf(html: string): string {
  const m = /window\.AX_LOCAL_TOKEN\s*=\s*("(?:[^"\\]|\\.)*")/.exec(html)
  if (!m) return ""
  try {
    const v = JSON.parse(m[1]) as unknown
    return typeof v === "string" ? v : ""
  } catch {
    return ""
  }
}

export interface AgentLike {
  id?: string
  name?: string
}

/**
 * The agent the orb talks to, as the Swift widget picks it: the chosen one
 * while it exists, else the daemon's node.defaultAgent, else the node's first.
 */
export function pickAgent(list: readonly AgentLike[], chosen: string, nodeDefault = ""): { id: string; name: string } | null {
  const agents = list.map((a) => ({ id: a.id || a.name || "", name: a.name || a.id || "" })).filter((a) => a.id)
  return agents.find((a) => a.id === chosen) || agents.find((a) => a.id === nodeDefault) || agents[0] || null
}

export interface ThreadMessage {
  role?: string
  status?: string
  content?: string
  /** A calm line from the server, not an error (#2598): why a pending turn
   *  waits, or, on a finished one, that the answer is such a line. */
  notice?: string | null
  /** A pending turn only: what the agent is doing now, in plain words (#2838). */
  doing?: string
  /** A question's one-line recap, made once by the daemon (#2724). */
  recap?: string
  /** A pending spoken answer whose words are whole: only its drawing is still
   *  being written (#3967). */
  whole?: boolean
  /** The drawings of a finished spoken answer, checked by the daemon (#3967). */
  draw?: unknown
}

// --- "What I asked" (#2724 PR 2) ---

/** Longest request that is its own recap. Same rule as the daemon's
 *  src/daemon/assistant-recap.ts (RECAP_MAX, quickRecap, recapFallback):
 *  keep both in step. */
export const RECAP_MAX = 80

/** What the orb's "What I asked" shows: the recap on top, the full words below. */
export interface OrbAsked {
  recap: string
  /** The full words, or "" when the request is its own recap. */
  words: string
}

const flatLine = (s: string): string => s.replace(/\s+/g, " ").trim()

/**
 * The orb's own question in a thread read, as "What I asked": its kept recap
 * (made once by the daemon), or, before that is made, the request itself
 * when it is one short line, else its first line, clipped. `after` is how
 * many messages the thread had before the orb sent it (answerOf); `words`
 * stand in when the read does not hold the question.
 */
export function askedOf(messages: readonly ThreadMessage[], after: number, words: string): OrbAsked | null {
  const mine = messages.slice(Math.max(0, after)).find((m) => m.role === "user")
  const full = String(mine?.content || words || "").trim()
  if (!full) return null
  let recap = typeof mine?.recap === "string" ? flatLine(mine.recap) : ""
  if (!recap) {
    const first = full.split("\n").map(flatLine).find(Boolean) ?? ""
    recap = first.length > RECAP_MAX ? first.slice(0, RECAP_MAX - 1).trimEnd() + "…" : first
  }
  return { recap, words: full === recap ? "" : full }
}

export type AnswerState =
  | { kind: "working"; partial: string; notice?: string; doing?: string }
  /** `more`: its drawing is still being written (#3967). */
  | { kind: "done"; text: string; draw?: unknown; more?: boolean }
  /** A calm answer that is not the agent's words: still on the last request (#2598). */
  | { kind: "notice"; text: string }
  | { kind: "failed"; why: string }

/**
 * Where the answer to the last message stands, from a Hub thread read
 * (GET /api/assistant/thread). `after` is how many messages the thread had
 * before the orb sent its own, so an older answer is never read as new.
 */
export function answerOf(messages: readonly ThreadMessage[], after: number): AnswerState {
  const mine = messages.slice(Math.max(0, after))
  const last = [...mine].reverse().find((m) => m.role === "assistant")
  if (!last) return { kind: "working", partial: "" }
  const s = last.status || "done"
  if (s === "done") {
    if (last.notice) return { kind: "notice", text: last.notice }
    return last.content ? { kind: "done", text: last.content, ...(last.draw ? { draw: last.draw } : {}) } : { kind: "failed", why: "The agent gave no answer." }
  }
  if (s === "failed" || s === "error" || s === "cancelled" || s === "stopped") return { kind: "failed", why: last.content || `The run ${s}.` }
  if (last.whole && last.content) return { kind: "done", text: last.content, more: true }
  const working: AnswerState = { kind: "working", partial: last.content || "" }
  if (last.notice) working.notice = last.notice
  if (last.doing) working.doing = last.doing
  return working
}

/** A line for the pill that is not the agent's answer: a calm notice, or an error. */
export interface OrbNote {
  title: string
  /** The whole message, never cut: the pill reads it phrase by phrase (#2597). */
  text: string
  tone: "notice" | "error"
}

/**
 * What the orb says when the dashboard did not take a request (#2598):
 * plain words for each way it can fail, never a bare "HTTP 502". `status`
 * 0 means the dashboard did not answer at all.
 */
export function failureNote(status: number, body: { error?: unknown; hint?: unknown; notice?: unknown; restarting?: unknown; message?: unknown } = {}): OrbNote {
  // The dashboard's own fallback when a body is not JSON is a bare
  // "HTTP 502" (board-dashboard.ts): it says nothing, so it is no text.
  const rawError = typeof body.error === "string" ? body.error.trim() : ""
  const error = /^HTTP \d{3}$/i.test(rawError) ? "" : rawError
  const hint = typeof body.hint === "string" ? body.hint.trim() : ""
  if (status === 0) {
    return { title: "AgentX is not answering", text: "Its background service may be stopped or restarting. Try again in a minute.", tone: "error" }
  }
  if (status === 401) {
    return { title: "This app is not signed in", text: "The dashboard did not accept this app. Open the Hub once, then try again.", tone: "error" }
  }
  // The daemon drains for an upgrade: a calm line with its time (server, #2598).
  if (status === 503 && body.notice === true && error) return { title: "AgentX is upgrading", text: error, tone: "notice" }
  // Only a real drain or restart is calm; any other 503 (no SQLite, a
  // missing service) stays an error with its own words.
  const restarting = body.restarting === true || /retry shortly|restarting/i.test(error) || (status === 503 && !error)
  if (status === 503 && restarting) {
    return { title: "AgentX is restarting", text: error && !/retry shortly/i.test(error) ? error : "It is back in a minute. Send your message again then.", tone: "notice" }
  }
  if (status === 502) {
    // The dashboard answered but the node it asked did not.
    if (!error || /could not reach the node/i.test(error)) {
      return { title: "The machine did not answer", text: "AgentX on that machine is not answering. It may be restarting; try again in a minute.", tone: "error" }
    }
    return { title: "The machine did not answer", text: error, tone: "error" }
  }
  const text = [error, hint].filter(Boolean).join(" ")
  return { title: "Not sent", text: text || `The dashboard could not take it (error ${status}). Try again.`, tone: "error" }
}

/** Engines that write the recording down on this computer, not in the cloud. */
const LOCAL_STT = new Set(["whisper-cpp", "mlx-whisper", "whisper"])
/** With no engine known yet, the pill says it may be the slower local one after this long. */
export const SLOW_STT_MS = 8_000
/** A final pass may take this long. The local Whisper took about 56 s on a
 *  loaded Mac (2026-11-28), past the old 60 s limit for a long recording; the
 *  dashboard waits 180 s for the daemon, so the app gives up a little before. */
export const FINAL_STT_LIMIT_MS = 170_000
/** A rolling pass gives up sooner: it only shows live words. */
export const ROLLING_STT_LIMIT_MS = 60_000

/** What the pill says while the recording is written down. `engine` is the
 *  one the daemon used last (its reply names it): when that was this
 *  computer's Whisper, the cloud was down or not set up, so say it will be
 *  slower at once; when not known, say so once the wait is long. */
export function writingNote(engine: string | null, waitedMs: number): { title?: string; text: string } {
  if (engine && LOCAL_STT.has(engine)) return { title: "Transcribing on this Mac, slower", text: "Writing it down…" }
  if (waitedMs >= SLOW_STT_MS) return { title: "Still writing it down…", text: "If the cloud is down, this Mac does it, slower." }
  return { text: "Writing it down…" }
}

/**
 * "Always show the orb's text" (#3576) from the daemon's voice settings
 * (GET /voice/settings): true pins the orb's words open, false shows them
 * only while the pointer is on the orb. Null when the daemon does not know
 * the setting (older than #3573): the app keeps what it had.
 */
export function orbTextAlwaysOf(settings: unknown): boolean | null {
  const v = (settings as { general?: { orbTextAlways?: unknown } } | null)?.general?.orbTextAlways
  return typeof v === "boolean" ? v : null
}
