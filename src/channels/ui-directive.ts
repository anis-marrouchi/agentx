// --- In-band rich-message directive (`agentx:ui`) ---
//
// Agents emit rich messages (buttons, polls, media) by appending a fenced
// block to their reply:
//
//   ```agentx:ui
//   { "buttons": [{ "label": "Docs", "url": "https://…" }],
//     "poll": { "question": "Deploy now?", "options": ["Yes", "No"] } }
//   ```
//
// A render layer lifts the JSON into an OutgoingMessage's buttons/poll/media
// and strips the block from the visible text. Fail-safe by design: a missing
// or malformed block leaves the text untouched and yields no directive, so a
// half-written or invalid fence just renders as ordinary text.
//
// Chat channels render URL buttons. The phone app also renders quick-reply
// chips (`"quickReplies": ["Yes", "No"]`) and reply buttons
// (`{ "label": …, "reply": … }`): a tap sends that text as the user's next
// message, exactly as if it had been typed. Other channels ignore them. A
// `{ "action": … }` button (a callback that runs without a user message) is
// parsed but skipped until the inbound callback_query plumbing lands (Phase 2).

import { readDraw, type Drawing } from "@/agents/visual-answers"

export interface UiButton {
  label: string
  url: string
}

/** A button whose tap sends `reply` as the user's next message (phone app). */
export interface UiReply {
  label: string
  reply: string
}

export interface UiPoll {
  question: string
  options: string[]
  multiple?: boolean
}

export interface UiMedia {
  type: "image" | "document" | "audio" | "video"
  url: string
  caption?: string
}

export interface UiDirective {
  buttons?: UiButton[]
  poll?: UiPoll
  media?: UiMedia
  /** Chips whose text is sent as the user's next message when tapped. */
  quickReplies?: string[]
  replies?: UiReply[]
  /** Labels of `action` (callback) buttons dropped because Phase 2 isn't wired
   *  yet — surfaced so the caller can log them. */
  skippedActions?: string[]
  /** Drawings shown while the answer is heard (#3967), checked. */
  draw?: Drawing[]
  /** Why drawings were left out, so the caller can log it. */
  refusedDraw?: string[]
}

/** The opening fence, matched case-insensitively at a line start. */
const FENCE_OPEN = /(^|\n)[ \t]*```[ \t]*agentx:ui[ \t]*\r?\n/i

/** A complete fenced block: ```agentx:ui\n<json>\n``` (capturing the JSON). */
const FENCE_FULL = /(^|\n)[ \t]*```[ \t]*agentx:ui[ \t]*\r?\n([\s\S]*?)\r?\n[ \t]*```[ \t]*(?=\n|$)/gi

export interface ExtractResult {
  cleanText: string
  ui?: UiDirective
}

/**
 * Extract the LAST complete `agentx:ui` block from `text`, returning the text
 * with that block removed plus the parsed directive. Never throws: on no
 * block, invalid JSON, or an empty directive, returns the original text and no
 * `ui`.
 */
export function extractUiDirective(text: string): ExtractResult {
  if (!text || !text.includes("agentx:ui")) return { cleanText: text }

  // Find all complete blocks; the last one wins (agents sometimes narrate an
  // example fence earlier in the reply).
  const matches = [...text.matchAll(FENCE_FULL)]
  if (matches.length === 0) return { cleanText: text }
  const match = matches[matches.length - 1]
  const json = match[2]

  const ui = parseDirective(json)
  if (!ui) return { cleanText: text } // malformed → leave text intact

  // Remove exactly the matched block, preserving the leading newline group.
  const start = match.index ?? 0
  const leading = match[1] ?? ""
  const cleanText = (text.slice(0, start) + leading + text.slice(start + match[0].length)).trim()
  return { cleanText, ui }
}

/**
 * During streaming, hide a partial or complete directive so a half-written
 * fence never flashes as raw text. Cuts from the first `agentx:ui` opening
 * fence to the end of the string. Cheap and lossy-forward-only — the final
 * `extractUiDirective` does the authoritative parse.
 */
export function stripUiDirectiveForPreview(text: string): string {
  if (!text || !text.includes("agentx:ui")) return text
  const m = FENCE_OPEN.exec(text)
  if (!m) return text
  return text.slice(0, m.index).trimEnd()
}

// --- An answer for the ear (#3967) ---
//
// Spoken words must never hold a piece of a block, so here a fence counts
// wherever it stands, also on a line with words or with its JSON beside it.

const TAG = "agentx:ui"
const SPOKEN_OPEN = /```[ \t]*agentx:ui/i
/** A last fence that stopped inside its own name. */
const CUT_FENCE = /```[ \t]*([a-z:]*)$/i

export interface SpokenParts {
  /** The words, without any block. */
  words: string
  /** What each complete block holds. */
  blocks: string[]
  /** The last block never ended. */
  open: boolean
}

/** Takes a spoken answer, whole or still being written, apart. */
export function spokenParts(text: string): SpokenParts {
  const blocks: string[] = []
  let words = ""
  let rest = text
  for (;;) {
    const m = SPOKEN_OPEN.exec(rest)
    if (!m) break
    words += rest.slice(0, m.index)
    const body = rest.slice(m.index + m[0].length)
    const end = body.indexOf("```")
    if (end < 0) return { words, blocks, open: true }
    blocks.push(body.slice(0, end))
    rest = body.slice(end + 3)
  }
  words += rest
  const cut = CUT_FENCE.exec(words)
  // A bare fence at the end closes ordinary code when it is the second of a pair.
  const unfinished = cut && TAG.startsWith(cut[1].toLowerCase()) && (words.split("```").length - 1) % 2 === 1
  return unfinished ? { words: words.slice(0, cut.index), blocks, open: true } : { words, blocks, open: false }
}

/**
 * An answer for the ear: its words without the block, even when the block is
 * broken or cut short, and the drawings that came with it. `refused` says why
 * a drawing was left out.
 */
export function splitSpokenAnswer(text: string): { text: string; draw?: Drawing[]; refused: string[] } {
  const { words, blocks, open } = spokenParts(text)
  if (!blocks.length && !open) return { text, refused: [] }
  const read = blocks.map((b) => parseDirective(b.trim()))
  const ui = read.findLast((u) => u !== null)
  const refused = [...(ui?.refusedDraw ?? []), ...(open || read.includes(null) ? ["the block could not be read"] : [])]
  return { text: words.replace(/\n{3,}/g, "\n\n").trim(), ...(ui?.draw ? { draw: ui.draw } : {}), refused }
}

/** An answer for the ear as the chat keeps it: only its words when the block
 *  was a drawing, as written when the block holds something for the chat. */
export function chatAnswer(text: string): string {
  const { text: words, draw, refused } = splitSpokenAnswer(text)
  return draw || refused.length ? words : text
}

/** The last characters of a text that may be the start of a fence. */
const MAYBE_FENCE = /(?:`{1,2}|```[ \t]*([a-z:]*))$/i

/**
 * The words of an answer still being written that can be said already: without
 * its blocks, and without a last piece that may be the start of one. Each call
 * with more text gives the same words and more, never fewer. `end`: nothing
 * follows, so only an unfinished block is held back.
 */
export function spokenWordsSoFar(text: string, end = false): string {
  const { words, open } = spokenParts(text)
  if (end || open) return words
  const last = MAYBE_FENCE.exec(words)
  return last && TAG.startsWith((last[1] ?? "").toLowerCase()) ? words.slice(0, last.index) : words
}

/** JSON, also with TeX in it whose backslashes were written once: "\sqrt" is no JSON, "\\sqrt" is. */
function parseLoose(json: string): unknown {
  try {
    return JSON.parse(json)
  } catch (e) {
    const doubled = json.replace(/\\(?:u[0-9a-fA-F]{4}|["\\/bfnrt]|)/g, (m) => (m === "\\" ? "\\\\" : m))
    if (doubled === json) throw e
    return JSON.parse(doubled)
  }
}

/** Parse + validate the directive JSON. Returns null on any problem or when
 *  nothing renderable survives. */
function parseDirective(json: string): UiDirective | null {
  let raw: any
  try {
    raw = parseLoose(json)
  } catch {
    return null
  }
  if (!raw || typeof raw !== "object") return null

  const ui: UiDirective = {}

  if (Array.isArray(raw.buttons)) {
    const buttons: UiButton[] = []
    const replies: UiReply[] = []
    const skippedActions: string[] = []
    for (const b of raw.buttons) {
      if (!b || typeof b.label !== "string") continue
      if (typeof b.url === "string" && /^https?:\/\//i.test(b.url)) {
        buttons.push({ label: b.label, url: b.url })
      } else if (typeof b.reply === "string" && b.reply.trim()) {
        replies.push({ label: b.label, reply: b.reply.trim() })
      } else if (b.action != null) {
        skippedActions.push(b.label) // Phase 2
      }
    }
    if (buttons.length) ui.buttons = buttons
    if (replies.length) ui.replies = replies
    if (skippedActions.length) ui.skippedActions = skippedActions
  }

  if (raw.poll && typeof raw.poll === "object") {
    const q = raw.poll.question
    const opts = raw.poll.options
    if (typeof q === "string" && q.trim() && Array.isArray(opts) && opts.filter((o: unknown) => typeof o === "string").length >= 2) {
      ui.poll = {
        question: q,
        options: opts.filter((o: unknown) => typeof o === "string"),
        multiple: raw.poll.multiple === true,
      }
    }
  }

  if (raw.media && typeof raw.media === "object") {
    const { type, url, caption } = raw.media
    if (["image", "document", "audio", "video"].includes(type) && typeof url === "string" && url) {
      ui.media = { type, url, ...(typeof caption === "string" ? { caption } : {}) }
    }
  }

  if (Array.isArray(raw.quickReplies)) {
    const chips = raw.quickReplies.filter((q: unknown) => typeof q === "string" && q.trim()).map((q: string) => q.trim())
    if (chips.length) ui.quickReplies = chips
  }

  if (raw.draw != null) {
    const { draw, refused } = readDraw(raw.draw)
    if (draw.length) ui.draw = draw
    if (refused.length) ui.refusedDraw = refused
  }

  // Nothing renderable (and no skipped actions worth reporting) → treat as
  // "no directive" so the block is left in the text rather than silently
  // vanishing.
  if (!ui.buttons && !ui.poll && !ui.media && !ui.quickReplies && !ui.replies && !ui.skippedActions && !ui.draw && !ui.refusedDraw) return null
  return ui
}
