// One timing line per spoken screen command, the same on every voice
// engine (#3612). The speed bars, from the owner via lead-agent (2026-12-20,
// #3612 comment 7885109330): under 300 ms from the last spoken word to
// the action for a simple command, under 1 s for a step that looks at the
// screen first. A click finds its target on the screen; every other
// instant command presses, scrolls or opens with no look.
//
//   [voice-timing] qwen live-1a2b key "next tab": 412 ms word to action, 1080 ms mic to action (bar 300 ms: over); heard to start 20 ms, action 392 ms
//
// "Word to action" starts when the words were known: on Claude the end of
// speech its own endpointer heard, on Gemini and Qwen when their
// transcript came. "Mic to action" starts at the last loud microphone
// audio the daemon got (#3615), the same on every engine, so it holds the
// engine's own wait for silence too. The bar is judged on it. The orb
// sends 64 ms of microphone per message, so the real last word can be up
// to that much earlier still. The action ends when the Mac helper answers.
//
// The line holds no typed text: a "type" command is named by its kind.

import type { InstantCommand } from "../instant"
import { rms } from "./endpointer"

export const SIMPLE_BAR_MS = 300
export const LOOK_BAR_MS = 1_000

export type Engine = "claude" | "gemini" | "qwen"

/** The bar a command is held to. */
export function barOf(kind: InstantCommand["kind"]): number {
  return kind === "click" ? LOOK_BAR_MS : SIMPLE_BAR_MS
}

/** The timing line. `ms` runs from the words known to the action done,
 *  `micMs` from the last loud microphone audio (the same as `ms` when the
 *  words' time is the microphone's, as on Claude); `parts` says where the
 *  time went (optional). */
export function timingLine(engine: Engine, talk: string, cmd: InstantCommand, ms: number, parts = "", micMs = ms): string {
  const bar = barOf(cmd.kind)
  const what = cmd.kind === "type" ? "type" : cmd.kind === "stop" ? "stop" : cmd.what
  const mic = Math.max(0, Math.round(micMs))
  return `[voice-timing] ${engine} ${talk} ${cmd.kind} "${what}": ${Math.max(0, Math.round(ms))} ms word to action, ${mic} ms mic to action (bar ${bar} ms: ${mic <= bar ? "within" : "over"})${parts ? `; ${parts}` : ""}`
}

/** 20 ms of 16 kHz PCM16. */
const FRAME_BYTES = 640
/** How far back a command's last word is looked for. */
const KEEP_MS = 5_000
/** The endpointer's gate (endpointer.ts), and its rise while the voice plays. */
const GATE = 0.012
const PLAYING_FACTOR = 3

/** When the microphone last heard speech, on the daemon's clock (#3615):
 *  the arrival times of microphone messages with a 20 ms frame above the
 *  gate, for the last few seconds. For engines that hear for themselves
 *  (Gemini, Qwen), so their timing starts at the person, not at the
 *  transcript. */
export class MicClock {
  private voiced: number[] = []
  /** Loudest 20 ms frame of the talk, and since the last `turnEnded()`, while
   *  the voice did not play: tells silence from quiet speech (#3911). */
  private peak = 0
  private peakAfter: number | null = null
  constructor(private readonly now: () => number = Date.now) {}

  /** A turn's speech ended: what comes after it is measured on its own. */
  turnEnded(): void { this.peakAfter = 0 }

  /** The levels for the talk's log line. */
  get peakText(): string {
    const after = this.peakAfter === null ? "" : `, ${this.peakAfter.toFixed(4)} after the last turn`
    return `mic peak ${this.peak.toFixed(4)}${after}`
  }

  /** A microphone message (16 kHz PCM16LE); `playing`: the voice plays, so
   *  its echo must not count as the person. True when it held speech. */
  push(pcm: Buffer, playing = false): boolean {
    const gate = playing ? GATE * PLAYING_FACTOR : GATE
    let loud = false
    for (let i = 0; i + FRAME_BYTES <= pcm.length; i += FRAME_BYTES) {
      const level = rms(pcm.subarray(i, i + FRAME_BYTES))
      if (level >= gate) loud = true
      if (playing) continue
      this.peak = Math.max(this.peak, level)
      if (this.peakAfter !== null) this.peakAfter = Math.max(this.peakAfter, level)
    }
    if (!loud) return false
    const t = this.now()
    this.voiced.push(t)
    while (this.voiced[0] < t - KEEP_MS) this.voiced.shift()
    return true
  }

  /** The last loud microphone audio at or before `at`; null when none in the KEEP_MS before it. */
  lastBefore(at: number): number | null {
    for (let i = this.voiced.length - 1; i >= 0; i--) {
      if (this.voiced[i] <= at) return at - this.voiced[i] <= KEEP_MS ? this.voiced[i] : null
    }
    return null
  }
}

/** Speech this soon after a command done early counts as a false start. */
export const FALSE_START_MS = 1_500

/** A command done before the person was surely finished (#3597): the quick
 *  pause on Claude (quickPauseMs), the short quiet on Gemini and Qwen. When
 *  the microphone hears them again within FALSE_START_MS, one line says so,
 *  so the early start can be judged from live talks:
 *
 *    [voice-false-start] gemini live-1a2b scroll "scroll down": done 310 ms after the last loud mic audio (short quiet); speech again 420 ms after the action
 *
 *  Speech that comes later is a new command, and nothing is logged. */
export class FalseStart {
  private armed: { at: number; line: string } | null = null
  constructor(private readonly now: () => number, private readonly log: (line: string) => void) {}

  /** A command is done early: `quietMs` of quiet microphone before it, `how` the early path. */
  acted(engine: Engine, talk: string, cmd: InstantCommand, quietMs: number, how: string): void {
    const what = cmd.kind === "type" ? "type" : cmd.kind === "stop" ? "stop" : cmd.what
    this.armed = { at: this.now(), line: `[voice-false-start] ${engine} ${talk} ${cmd.kind} "${what}": done ${Math.max(0, Math.round(quietMs))} ms after the last loud mic audio (${how})` }
  }

  /** A command was done while the person was still speaking (#3894), and
   *  their whole words were not it. */
  wrong(engine: Engine, talk: string, cmd: InstantCommand): void {
    this.log(`[voice-false-start] ${engine} ${talk} ${cmd.kind} "${"what" in cmd ? cmd.what : cmd.kind}": done while the person was speaking; the whole words were another request`)
  }

  /** The microphone heard the person. */
  heard(): void {
    const a = this.armed
    if (!a) return
    this.armed = null
    const ms = this.now() - a.at
    if (ms <= FALSE_START_MS) this.log(`${a.line}; speech again ${ms} ms after the action`)
  }
}
