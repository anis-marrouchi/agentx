// --- A screen command done while it is still being said (#3894) ---
//
// While the person speaks, the speech so far is written down again and again
// by a fast ear on this computer (Parakeet). When two passes in a row read
// the same words and those words are one safe command, it is done at once,
// before the person has stopped. Only what is easy to undo: a scroll with its
// direction, or a named app opened or brought forward. Everything else, and
// anything unclear, waits for the pause as before.
//
// The words can still change after that ("scroll down, no, scroll up"), so
// at most one action is done per speech, and the talk settles it against the
// whole words when they come (claude-voice.ts, settleAhead).

import { macInstalledApps } from "@/computer-use/apps"
import { correction, instantCommand, type InstantCommand } from "../instant"
import { wavOf } from "./endpointer"

/** What hears: `ready` once its model is loaded, `start` when it is not. */
export interface AheadEar {
  readonly ready: boolean
  start(): void
  hear(wav: Buffer): Promise<string>
}

/** New speech needed before the next pass: two passes must hear different audio. */
const STEP_BYTES = 100 * 32
/** A command is short: longer speech is not listened to any more. */
const MAX_BYTES = 6_000 * 32

/** Bare "scroll" means down, but may be the start of "scroll to the top". */
const DIRECTION = /(?<=^|[\s,.])(?:down|up|bas|haut|descends|monte|remonte)(?=$|[\s,.!])/iu
/** The clear verbs: "go to" and "start" begin many other requests. */
const OPEN_APP = /(?<=^|[\s,.])(?:open|launch|switch to|bring up|ouvre|ouvrir|lance|passe à)\s/iu

/** The command these words are, when it may be done before the person has
 *  finished; null when it must wait. `installed`: this computer's apps. */
export function aheadCommand(words: string, installed: () => readonly string[] = macInstalledApps): InstantCommand | null {
  // "No, …" also drops the commands still waiting: left to the pause.
  if (correction(words)) return null
  let apps: readonly string[] | undefined
  const list = (): readonly string[] => (apps ??= installed())
  const cmd = instantCommand(words, (name) => list().find((a) => a.toLowerCase() === name.trim().toLowerCase()) ?? null)
  if (cmd?.kind === "scroll") return DIRECTION.test(words) ? cmd : null
  if (cmd?.kind !== "app" || !OPEN_APP.test(words)) return null
  // "Google Chrome" may go on to "Canary" when both are installed.
  const start = `${cmd.name.toLowerCase()} `
  return list().some((a) => a.toLowerCase().startsWith(start)) ? null : cmd
}

const plain = (s: string): string => s.toLowerCase().replace(/[^\p{L}\p{N}']+/gu, " ").trim()

/** The passes over one speech after another, and the two-in-a-row rule. */
export class AheadListener {
  private speech = 0
  private heard = ""
  private bytes = 0
  private passes = 0
  private busy = false
  private done = false

  constructor(
    private readonly ear: AheadEar,
    /** Does the command; `passes`: how many it took. */
    private readonly act: (cmd: InstantCommand, words: string, passes: number) => void,
    private readonly log: (line: string) => void,
    private readonly command: (words: string) => InstantCommand | null = aheadCommand,
  ) {}

  /** The speech under way, by its number; `now` gives the number while it is
   *  still going, so a pass that comes back late does nothing. */
  push(speech: number, audio: Buffer, now: () => number | null): void {
    if (speech !== this.speech) { this.speech = speech; this.heard = ""; this.bytes = 0; this.passes = 0; this.done = false }
    if (this.done || this.busy || audio.length > MAX_BYTES || audio.length - this.bytes < STEP_BYTES) return
    if (!this.ear.ready) { this.ear.start(); return }
    this.bytes = audio.length
    this.busy = true
    this.ear.hear(wavOf(audio)).then((words) => {
      if (this.speech !== speech || now() !== speech) return
      this.passes++
      const same = plain(words) === this.heard
      this.heard = plain(words)
      if (!same || !this.heard) return
      const cmd = this.command(words)
      if (!cmd) return
      this.done = true
      this.act(cmd, words.trim(), this.passes)
    }).catch((e) => this.log(`hearing while speaking failed: ${String(e?.message ?? e).slice(0, 160)}`))
      .finally(() => { this.busy = false })
  }
}
