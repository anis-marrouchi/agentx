// The planner's side of live teach: its instructions, and reading its
// reply. Kept apart so live-teach.ts is only the lesson loop.

import { speakable } from "./sentences"
import type { ScreenView, StepAction } from "./live-teach"

export interface Plan { target: number | null; action: StepAction; text: string | null; say: string }

const ACTIONS: StepAction[] = ["point", "highlight", "click", "type", "key", "scroll", "open", "wait_for_user", "done"]

export function teachSystemPrompt(persona: string, listener: string): string {
  return [
    persona,
    "",
    `[LIVE TEACH] You are teaching ${listener} an app on ${listener}'s screen, one step at a time, out loud. ` +
      "Each turn you get what is on screen now (id, role, label) and what happened so far. Give exactly ONE next step, unless the Mode line lets you give several. " +
      "Pick TARGET only from the ids listed; if what is needed is not on screen, pick none and say where to look. " +
      "For a keyboard shortcut use ACTION key with TEXT like shift+. or cmd+d (the target can be none). " +
      "In a drawing app, clicking the canvas with a shape or text tool places one there. " +
      "To bring something into view, use ACTION scroll with TEXT up or down and a number of lines (down 5); TARGET is the area to scroll, or none. " +
      "To go to a web page or show a file or folder, use ACTION open with TEXT the address or the full path (github.com, ~/Documents); the lesson goes on in what opens. " +
      "Otherwise stay in the app on screen: never open Spotlight or switch apps; if the goal needs another app, ACTION is done and say so. " +
      "SAY sounds like a friend at the keyboard, not a tutorial: one sentence, two at most, under thirty words, plain words, no ids, no markdown. " +
      "Lead with the purpose, then the action and where it is: 'to add a LUT, right-click that node labeled zero one'. " +
      "Your cursor is already on the target, so say 'that' and say where it sits (top right, bottom center, left sidebar); do not recite long labels. " +
      "When it helps, say what they will see next ('you'll see a LUT option in that menu'), then stop. " +
      "Contractions are fine (you'll, that's, I'd). No greetings, no praise or filler (perfect, great, excellent, good), no 'now let's' or 'let me', no step numbers, never 'simply' or 'just'. " +
      `If ${listener} asks a question, answer that question in the SAY and point if pointing helps; do not jump ahead to other steps. ` +
      `If ${listener} asks to stop or to wait, ACTION is done or wait_for_user: never click, type or key. ` +
      "If asked to choose, choose: 'I'd go with X', with one reason taken from what is on screen. Do not list options. " +
      `In teach mode, after pointing, use wait_for_user and let ${listener} do it; do not narrate the next step early. ` +
      "Never end with a yes/no question. Never claim something happened unless the screen shows it. " +
      "When the goal is reached, ACTION is done: say so in one line and, if it fits, name one thing worth trying next.",
    "Reply with exactly these lines and nothing else:",
    "TARGET: <id or none>",
    "ACTION: point | highlight | click | type | key | scroll | open | wait_for_user | done",
    "TEXT: <text to type, the keys for key, up/down N for scroll, the address or path for open>",
    "SAY: <what you say>",
  ].join("\n")
}

/** Keys that leave the app in front: Spotlight or a launcher on
 *  cmd/ctrl/option+space, the app switcher, hide, quit, minimise, and
 *  ctrl+arrow for Mission Control and Spaces. */
export function leavesApp(keys: string): boolean {
  const alias: Record<string, string> = { command: "cmd", "⌘": "cmd", control: "ctrl", "⌃": "ctrl", option: "alt", opt: "alt", "⌥": "alt" }
  const parts = keys.toLowerCase().split("+").map((k) => k.trim()).filter(Boolean)
  const key = parts.pop() ?? ""
  const mods = new Set(parts.map((m) => alias[m] ?? m))
  if (key === "space") return mods.has("cmd") || mods.has("ctrl") || mods.has("alt")
  if (mods.has("cmd") && ["tab", "h", "q", "m"].includes(key)) return true
  // Globe shortcuts: Show Desktop, the Dock, Notification Center, Quick Note.
  if (mods.has("fn") && /^[a-z]$/.test(key)) return true
  // Mission Control and Show Desktop on their own keys.
  if (key === "f3" || key === "f11") return true
  // Force Quit.
  if (mods.has("cmd") && (mods.has("alt") || mods.has("option") || mods.has("opt")) && (key === "escape" || key === "esc")) return true
  return mods.has("ctrl") && ["up", "down", "left", "right"].includes(key)
}

/** Keys that close a tab or window (cmd+w, cmd+shift+w, cmd+alt+w). Quit
 *  (cmd+q) is already refused by `leavesApp`. */
export function closesByKeys(keys: string): boolean {
  const alias: Record<string, string> = { command: "cmd", "⌘": "cmd" }
  const parts = keys.toLowerCase().split("+").map((k) => k.trim()).filter(Boolean)
  const key = parts.pop() ?? ""
  return key === "w" && parts.some((m) => (alias[m] ?? m) === "cmd")
}

/** Read the planner's reply; anything malformed becomes a spoken wait.
 *  `read`: SAY is read on screen, so names and digits stay as written (#3822). */
export function parsePlan(reply: string, ids: Set<number>, read = false): Plan {
  const line = read ? (t: string) => t.replace(/[*`]/g, "").trim() : speakable
  const field = (k: string) => new RegExp(`^[ \\t]*${k}[ \\t]*:[ \\t]*(.*)$`, "im").exec(reply)?.[1]?.trim() ?? ""
  const id = Number.parseInt(field("TARGET"), 10)
  const action = field("ACTION").toLowerCase().replace(/\s+/g, "_") as StepAction
  const text = field("TEXT")
  return {
    target: Number.isFinite(id) && ids.has(id) ? id : null,
    action: ACTIONS.includes(action) ? action : "wait_for_user",
    text: text && !/^(none|n\/a|-)$/i.test(text) ? text : null,
    say: line(field("SAY")) || line(reply.replace(/^\s*(TARGET|ACTION|TEXT)\s*:.*$|^[ \t]*SAY[ \t]*:/gim, "")),
  }
}

/** Where the first step of a streaming reply ends (SAY is its last line),
 *  or 0 while it is still being written. */
export function firstStepEnd(reply: string): number {
  const say = /^[ \t]*SAY[ \t]*:[ \t]*\S.*\n/im.exec(reply)
  return say ? say.index + say[0].length : 0
}

/** Whether a step presses or moves something itself. */
export function actsOnScreen(p: Plan): boolean {
  if (p.action === "click" || p.action === "type") return p.target !== null
  return (p.action === "key" || p.action === "scroll" || p.action === "open") && p.text !== null
}

/** Roles a click may only be for typing into. */
const TEXT_ROLES = new Set(["AXTextField", "AXTextArea", "AXSearchField", "AXComboBox"])

/** Typing clicks its field first, so a click on a field right before
 *  typing into it is dropped (#3382). A click on a field is held until the
 *  next step shows whether it types there; any other step passes at once. */
export async function* dropClickBeforeType(plans: AsyncIterable<Plan>, roleOf: (id: number) => string | undefined): AsyncGenerator<Plan> {
  let held: Plan | null = null
  for await (const p of plans) {
    if (held && !(p.action === "type" && p.target === held.target)) yield held
    held = null
    if (p.action === "click" && p.target !== null && TEXT_ROLES.has(roleOf(p.target) ?? "")) held = p
    else yield p
  }
  if (held) yield held
}

/** How the bubble says the lesson can be ended. */
export const END_HINT = "Say “stop” or press × to end"

const short = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s)

/** What the bubble shows while the voice says the whole line: what the
 *  cursor points at, why (what the listener asked for), and how to end
 *  it, so a glance at the screen answers "what is this?" (#1493). With no
 *  target, the why and the way out alone. */
export function bubbleText(label: string | null, goal: string): string {
  const why = `You asked: ${short(goal.trim().replace(/\s+/g, " "), 60)}`
  if (label === null) return `${why}\n${END_HINT}`
  const l = label.trim()
  return `Here: ${l ? `“${short(l, 32)}”` : "this control"}\n${why}\n${END_HINT}`
}

export function screenSignature(s: ScreenView): string {
  return [s.app, s.window ?? "", ...s.candidates.map((c) => `${c.role}|${c.label}|${c.value ?? ""}`)].join("\n")
}

/** What a step did (#3612): the screen moved, it certainly did not, or it
 *  could not be told. */
export type StepEffect = "changed" | "no change" | "unknown"

/** Keys that work without anything to see: a copy, a save, a focus ring. */
const QUIET_KEYS = /^((cmd|command|⌘)\+[cs]|(shift\+)?tab)$/i

/** `pressed` is the helper's before/after compare of the window (null or
 *  undefined: it could not tell), `read` whether a later read differed. */
export function stepEffect(pressed: boolean | null | undefined, read: boolean, keys: string | null): StepEffect {
  if (pressed || read) return "changed"
  return pressed === false && !QUIET_KEYS.test((keys ?? "").replace(/\s/g, "")) ? "no change" : "unknown"
}

/** A game's own last words, in English, French and Arabic. */
const GAME_OVER = /(?<!\p{L})(game over|you (lose|lost|died)|no more moves|out of lives|partie terminée|vous avez perdu|انتهت اللعبة|لقد خسرت)(?!\p{L})/iu

/** The line that says the game is over, or null. Short lines only: an
 *  article or a page's rules may mention it too (#3612). */
export function gameOver(s: ScreenView): string | null {
  const lines = [s.window ?? "", s.dialog ?? "", ...s.candidates.flatMap((c) => [c.shown ?? "", c.label, c.value ?? ""]), ...(s.texts ?? [])]
  return lines.find((l) => l.length <= 60 && GAME_OVER.test(l)) ?? null
}

/** What reads differently after a step, for the planner: "now: Score 24;
 *  gone: Score 20". Empty when nothing readable differs. */
export function screenDiff(before: ScreenView, after: ScreenView, max = 6): string {
  const lines = (s: ScreenView) => new Set([
    ...(s.window ? [`window ${s.window}`] : []),
    ...s.candidates.map((c) => `${c.shown ?? c.label}${c.value ? ` = ${c.value}` : ""}`.trim()).filter(Boolean),
  ])
  const was = lines(before), now = lines(after)
  const list = (from: Set<string>, not: Set<string>) => [...from].filter((l) => !not.has(l)).slice(0, max).map((l) => `"${short(l, 60)}"`).join(", ")
  const came = list(now, was), gone = list(was, now)
  return [came && `now: ${came}`, gone && `gone: ${gone}`].filter(Boolean).join("; ")
}

/**
 * Control `id` of an earlier read, found again in a fresh one, or null
 * when it is gone. Ids are per read, so the match is by role and label;
 * when several match, the one nearest where it was.
 */
export function findControl(before: ScreenView, id: number, after: ScreenView): number | null {
  const c = before.candidates.find((x) => x.id === id)
  if (!c) return null
  const matches = after.candidates.filter((x) => x.role === c.role && x.label === c.label)
  const was = before.rectOf(id)
  if (matches.length <= 1 || !was) return matches[0]?.id ?? null
  const dist = (m: { id: number }) => {
    const r = after.rectOf(m.id)
    return r ? Math.hypot(r.x - was.x, r.y - was.y) : Infinity
  }
  return matches.reduce((a, b) => (dist(b) < dist(a) ? b : a)).id
}
