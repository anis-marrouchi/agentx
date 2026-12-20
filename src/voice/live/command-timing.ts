// One timing line per spoken screen command, the same on every voice
// engine (#3612). The speed bars, from Anis via pm-agent (2026-12-20,
// #3612 comment 7885109330): under 300 ms from the last spoken word to
// the action for a simple command, under 1 s for a step that looks at the
// screen first. A click finds its target on the screen; every other
// instant command presses, scrolls or opens with no look.
//
//   [voice-timing] claude live-1a2b key "next tab": 412 ms word to action (bar 300 ms: over); written down 140 ms
//
// The line holds no typed text: a "type" command is named by its kind.

import type { InstantCommand } from "../instant"

export const SIMPLE_BAR_MS = 300
export const LOOK_BAR_MS = 1_000

export type Engine = "claude" | "gemini" | "qwen"

/** The bar a command is held to. */
export function barOf(kind: InstantCommand["kind"]): number {
  return kind === "click" ? LOOK_BAR_MS : SIMPLE_BAR_MS
}

/** The timing line. `ms` runs from the last spoken word to the action
 *  done; `parts` says where the time went (optional). */
export function timingLine(engine: Engine, talk: string, cmd: InstantCommand, ms: number, parts = ""): string {
  const bar = barOf(cmd.kind)
  const what = cmd.kind === "type" ? "type" : cmd.kind === "stop" ? "stop" : cmd.what
  return `[voice-timing] ${engine} ${talk} ${cmd.kind} "${what}": ${Math.max(0, Math.round(ms))} ms word to action (bar ${bar} ms: ${ms <= bar ? "within" : "over"})${parts ? `; ${parts}` : ""}`
}
