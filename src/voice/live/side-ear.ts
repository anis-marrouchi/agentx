// --- The side ear: hears a clear command before the provider's transcript (#3615, #3636) ---
//
// Gemini Live and Qwen Live send the person's words late: on Gemini 600 to
// 1,850 ms after the microphone goes quiet, and never a part of them before
// (live log, 12-21). With voice.live.quickPauseMs on, the session also
// listens itself: after that short quiet, short speech goes to the voice's
// own speech-to-text, and a whole screen command is done at once. The
// provider's words for it come later and are taken as an echo, not a second
// command.

import { Endpointer } from "./endpointer"
import { instantCommand, type InstantCommand } from "../instant"

export interface SideEarOptions {
  transcribe: (wav: Buffer, signal: AbortSignal) => Promise<string>
  /** The quiet after short speech before it is heard. */
  quickPauseMs: number
}

export class SideEar {
  private ep: Endpointer
  private pending: AbortController | null = null
  /** When the speech under way, or the last one, began. */
  startedAt = 0

  /** `onWords` gives back true when it used the words: that speech is over. */
  constructor(
    private readonly o: SideEarOptions,
    private readonly wav: (pcm: Buffer) => Buffer,
    private readonly onWords: (words: string, startedAt: number) => boolean,
    private readonly log: (line: string) => void,
    private readonly now: () => number,
  ) {
    // Only the quick pause is used; 800 ms of quiet starts a new utterance.
    this.ep = new Endpointer({ quickPauseMs: o.quickPauseMs, shortPauseMs: 600, endMs: 800 })
  }

  push(pcm: Buffer, loud: boolean): void {
    for (const ev of this.ep.push(pcm, loud)) {
      if (ev.type === "start") { this.startedAt = this.now(); this.drop() }
      if (ev.type === "pause" && ev.quick) void this.hear(ev.audio)
    }
    // The person goes on: what was heard is only a part.
    if (this.pending && this.ep.speaking && !this.ep.stillPaused) this.drop()
  }

  stop(): void {
    this.drop()
    this.ep.reset()
  }

  private drop(): void {
    this.pending?.abort()
    this.pending = null
  }

  private async hear(audio: Buffer): Promise<void> {
    this.drop()
    const ac = this.pending = new AbortController()
    const startedAt = this.startedAt
    try {
      const words = (await this.o.transcribe(this.wav(audio), ac.signal)).replace(/\s+/g, " ").trim()
      if (ac.signal.aborted) return
      if (words && this.onWords(words, startedAt)) this.ep.endNow()
    } catch (e: any) {
      if (!ac.signal.aborted) this.log(`side ear failed, the provider's words are waited for: ${e?.message ?? e}`)
    } finally {
      if (this.pending === ac) this.pending = null
    }
  }
}

/** How long the provider's own words for a command already done may take.
 *  Qwen can keep a short one back until the person speaks again: 4.3 s in
 *  the bench, and it was done twice (#3597). */
const ECHO_MS = 15_000

const tokens = (s: string): string[] => s.toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? []
export const sameCommand = (a: InstantCommand, b: InstantCommand | null): boolean =>
  !!b && a.kind === b.kind && ("what" in a ? a.what : "") === ("what" in b ? b.what : "")

/** Commands the side ear did, until the provider's words for them came. */
export class Echoes {
  private list: Array<{ cmd: InstantCommand; left: string[]; at: number }> = []
  constructor(private readonly now: () => number) {}

  did(words: string, cmd: InstantCommand): void {
    this.list.push({ cmd, left: tokens(words), at: this.now() })
  }

  /** The provider's words without those of a command already done; "" when
   *  that is all they were. `spokeAt`: when the person last began to speak. */
  rest(words: string, spokeAt: number): string {
    this.list = this.list.filter((e) => this.now() - e.at < ECHO_MS)
    // Words come in the order said: when they are those of a later command,
    // the ones before it never came.
    for (let i = 0; i < this.list.length; i++) {
      const before = this.list.splice(0, i)
      const left = this.restOf(words, spokeAt)
      // What is left can be the next command done, in the same words.
      if (left !== words) return left && this.list.length ? this.rest(left, spokeAt) : left
      this.list.unshift(...before)
    }
    return words
  }

  /** The words without those of the first command in the list. */
  private restOf(words: string, spokeAt: number): string {
    const e = this.list[0]
    const said = tokens(words)
    if (!e || !said.length) return words
    const n = e.left.length
    // A first part of them; the rest is still to come. Before the command
    // check, as a part can be a command of its own ("scroll").
    if (said.length < n && said.every((t, i) => t === e.left[i])) { e.left = e.left.slice(said.length); return "" }
    const cmd = instantCommand(words)
    if (sameCommand(e.cmd, cmd)) { this.list.shift(); return "" }
    const parts = words.trim().split(/\s+/)
    if (said.length === n && said.every((t, i) => t === e.left[i])) { this.list.shift(); return "" }
    if (parts.length > n) {
      const same = (p: string[]) => tokens(p.join(" ")).join(" ") === e.left.join(" ")
      // Words before the command, or a new command after it. Other words
      // after it change its meaning ("scroll down to the prices"): all go on.
      if (same(parts.slice(-n))) { this.list.shift(); return parts.slice(0, -n).join(" ") }
      const after = parts.slice(n).join(" ")
      if (same(parts.slice(0, n)) && instantCommand(after)) { this.list.shift(); return after }
    }
    // The same speech heard differently ("scroll town"): nothing was said since.
    if (!cmd && spokeAt <= e.at && said.length <= n + 1) { this.list.shift(); return "" }
    return words
  }
}
