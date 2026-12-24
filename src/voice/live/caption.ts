// --- Caption mode: no talking agent, speech goes straight to screen actions (#3668) ---
//
// Anis, voice 2026-12-21: a setting in Orbit that drops the talking model.
// The orb's /voice/live socket is used as by the other engines, but nothing
// is ever spoken back:
//
//   1. The orb streams the microphone; the endpointer finds each turn's end.
//   2. The turn is written down by this computer's own Whisper (no key).
//   3. The words go first to the instant commands ("scroll down"), then,
//      when they are not one, straight to the live-teach act loop: read the
//      screen, plan, act, read again. No chat turn, no front model.
//   4. The big text panel (agentx_computer `show`, #3415) carries what the
//      agent's bubble says in the other engines (`bubbleText`), and the
//      bubble stays empty, so it is on screen once (#3765). The words heard
//      and the full spoken sentences are not shown.
//   5. Send, delete, pay and post still wait for a yes (voice/safety.ts,
//      inside the loop): the question is on the panel, and the next spoken
//      words answer it.
//
// One timing line per turn, from the end of speech (the endpointer's end,
// after its silence wait, as the other engines' lines):
//
//   [voice-caption] live-1a2b act "open the settings": heard 410 ms, first action 2310 ms, done 5120 ms (goal reached)

import { randomUUID } from "crypto"
import { Endpointer, wavOf, type EndpointerOptions } from "./endpointer"
import { isLiveNoise } from "../noise"
import { waitsForFullPause } from "./caption-pause"
import { isStop } from "../talk"
import type { HeldVoice } from "@/daemon/held-input"
import type { Utterance } from "../speaker"
import type { TeachEvent } from "../live-teach"
import { END_HINT } from "../live-teach-plan"
import type { OrbSocket } from "./session"

/** What the act loop is given in place of a voice: nothing is spoken or shown. */
export interface CaptionSpeech {
  say(u: Utterance): Promise<boolean>
  cancel(kind?: string): void
}

/** The part of a LiveTeach the caption talk drives. */
export interface CaptionLesson {
  readonly state: "running" | "held" | "ended"
  on(fn: (e: TeachEvent) => void): void
  door(text: string): void
  stop(reason?: string): void
  run(): Promise<void>
}

export interface CaptionDeps {
  agent: string
  /** Writes a turn's WAV down; "" when nothing was said. */
  transcribe: (wav: Buffer, signal: AbortSignal) => Promise<string>
  /** A short screen command done with no model, or null when it is not one. */
  instant?: (agent: string, words: string[]) => Promise<{ what: string; error: string | null; ask?: string } | null>
  /** A live-teach loop in act mode for `goal`; `bubble` takes its bubble's text. */
  lesson: (agent: string, goal: string, speech: CaptionSpeech, bubble: (text: string) => void) => CaptionLesson
  /** Starts the planner early, while the person still speaks. */
  warm?: (agent: string) => void
  /** Puts text on the big panel, "" takes it off. `stays`: until the next
   *  one, for a line of work under way; else it fades by itself. */
  show: (text: string, stays: boolean) => unknown
  log: (line: string) => void
  endpointer?: EndpointerOptions
  /** The owner set the pause (voice.live.turnPauseMs): act only after it. */
  fullPause?: boolean
  now?: () => number
  /** Keys and mouse held on this screen (#3718): "stop" and the end let go. */
  held?: HeldVoice
  /** Called once when the talk ends (e.g. clear marks drawn during it, #3776). */
  onEnd?: () => void
}

/** The panel's own limit (annotate.ts slices at 200). */
export const CAPTION_MAX = 200

/** `line` within the panel's limit, cut in the middle: a question ends in
 *  "Yes?" and must keep it. */
export function captionText(line: string): string {
  const t = line.trim()
  const half = CAPTION_MAX / 2
  return t.length <= CAPTION_MAX ? t : `${t.slice(0, half - 1)}…${t.slice(-half)}`
}

/** The timing line of one turn. Times run from the last sound of the
 *  speech, so the wait for quiet is in them. */
export function captionTiming(talk: string, route: "instant" | "act" | "answer", words: string, t: { heard: number; first?: number | null; done?: number | null }, how: string): string {
  const ms = (v: number | null | undefined) => (v === null || v === undefined ? "none" : `${Math.round(v)} ms`)
  return `[voice-caption] ${talk} ${route} "${words.slice(0, 60)}": heard ${ms(t.heard)}, first action ${ms(t.first)}, done ${ms(t.done)} (${how})`
}

export class CaptionSession {
  readonly id = `live-${randomUUID().slice(0, 8)}`
  private ep: Endpointer
  private ended = false
  private lesson: CaptionLesson | null = null
  private hearing = new Set<AbortController>()
  /** The words so far, being written down since the pause. */
  private early: { words: Promise<string | null>; ac: AbortController } | null = null
  private now: () => number

  constructor(private orb: OrbSocket, private d: CaptionDeps) {
    this.now = d.now ?? Date.now
    this.ep = new Endpointer(d.endpointer)
    orb.on("message", (data, isBinary) => {
      if (isBinary) { this.audio(data); return }
      try { if (JSON.parse(data.toString("utf8"))?.type === "stop") this.stop("close_requested") } catch { /* not ours */ }
    })
    orb.on("close", () => this.stop("close_requested"))
  }

  get agent(): string { return this.d.agent }
  get open(): boolean { return !this.ended }

  async start(): Promise<boolean> {
    this.text({ type: "ready" })
    this.d.log(`[voice-caption] ${this.id} open (agent ${this.d.agent})`)
    return true
  }

  stop(reason: string): void {
    if (this.ended) return
    this.ended = true
    // First: nobody is left to say stop (#3718).
    void this.d.held?.release("the talk ended")
    this.d.onEnd?.()
    for (const ac of this.hearing) ac.abort()
    this.hearing.clear()
    this.lesson?.stop("talk ended")
    this.ep.reset()
    this.text({ type: "end", reason, fallback: false })
    try { this.orb.close(1000) } catch { /* already gone */ }
    this.d.log(`[voice-caption] ${this.id} closed (${reason})`)
  }

  private audio(pcm: Buffer): void {
    if (this.ended) return
    for (const e of this.ep.push(pcm)) {
      if (e.type === "start") this.d.warm?.(this.d.agent)
      else if (e.type === "pause") {
        this.dropEarly()
        if (!e.quick) this.onPause(e.audio)
      } else {
        // No speech since the pause: its words are the turn's.
        const early = e.early ? this.early : null
        if (!early) this.dropEarly()
        this.early = null
        const again = () => this.write(e.audio, new AbortController())
        // A pause that could not be written down is tried once more here.
        void this.turn(early ? early.words.then((w) => w ?? again()) : again(), this.now() - this.ep.endMs)
      }
    }
  }

  private dropEarly(): void {
    this.early?.ac.abort()
    this.early = null
  }

  private onPause(audio: Buffer): void {
    const ac = new AbortController()
    const early = { words: this.write(audio, ac), ac }
    this.early = early
    void early.words.then((words) => {
      // Speech went on, or the turn ended and has these words.
      if (this.ended || this.early !== early || !this.ep.stillPaused) return
      if (!words || isLiveNoise(words) || (this.d.fullPause && !isStop(words)) || waitsForFullPause(words)) return
      const saidAt = this.now() - this.ep.quietMs
      if (!this.ep.endNow()) return
      this.early = null
      void this.turn(early.words, saidAt)
    })
  }

  /** The words of the audio; null when it failed or was dropped. Never rejects. */
  private async write(audio: Buffer, ac: AbortController): Promise<string | null> {
    this.hearing.add(ac)
    try {
      return (await this.d.transcribe(wavOf(audio), ac.signal)).trim()
    } catch (e: any) {
      if (!ac.signal.aborted) this.d.log(`[voice-caption] ${this.id} not written down: ${e?.message ?? e}`)
      return null
    } finally {
      this.hearing.delete(ac)
    }
  }

  /** `saidAt`: the last sound of the speech. */
  private async turn(said: Promise<string | null>, saidAt: number): Promise<void> {
    const words = await said
    if (this.ended || !words || isLiveNoise(words)) return
    await this.handle(words, saidAt, this.now() - saidAt)
  }

  /** One final transcript: to the running loop, else an instant command, else a new loop. */
  async handle(words: string, saidAt: number, heardMs: number): Promise<void> {
    const holding = !!this.d.held?.active
    if (isStop(words)) void this.d.held?.release("stop said", saidAt)
    else this.d.held?.heard(this.d.agent, saidAt)
    // A loop under way takes the words: a yes to its question, "stop", or more to do.
    if (this.lesson && this.lesson.state !== "ended") {
      this.lesson.door(words)
      this.d.log(captionTiming(this.id, "answer", words, { heard: heardMs }, "to the running loop"))
      return
    }
    // "Stop" with nothing running starts nothing.
    if (isStop(words)) { this.show(holding ? "Stopped." : "Nothing is running."); return }
    const r = await this.d.instant?.(this.d.agent, [words]).catch((e: any) => ({ what: words, error: String(e?.message ?? e), ask: undefined as string | undefined })) ?? null
    if (r) {
      const ms = this.now() - saidAt
      this.show(r.ask ? r.ask : r.error ? `Could not ${r.what}: ${r.error}` : `Done: ${r.what}`)
      this.d.log(captionTiming(this.id, "instant", words, { heard: heardMs, first: ms, done: ms }, r.error ? `failed: ${r.error.slice(0, 80)}` : "done"))
      return
    }
    this.act(words, saidAt, heardMs)
  }

  private act(goal: string, saidAt: number, heardMs: number): void {
    const speech: CaptionSpeech = {
      // Never spoken; "played" at once, so a question is armed for the next words.
      say: async () => !this.ended,
      cancel: () => {},
    }
    let last = ""
    const lesson = this.d.lesson(this.d.agent, goal, speech, (text) => {
      // The loop empties its bubble as it ends; "end" below settles the panel.
      if (this.ended || !text) return
      last = text
      this.show(text, true)
    })
    this.lesson = lesson
    let first: number | null = null
    lesson.on((e) => {
      if (e.type === "acted" && first === null && !e.error) first = this.now() - saidAt
      else if (e.type === "error") last = `Could not finish: ${e.error}`
      else if (e.type === "end") {
        if (this.lesson === lesson) this.lesson = null
        // An instruction goes with the work, as the bubble does; a closing
        // line or an error stays long enough to be read.
        this.show(last.endsWith(END_HINT) ? "" : last)
        this.text({ type: "working", tasks: 0 })
        this.d.log(captionTiming(this.id, "act", goal, { heard: heardMs, first, done: this.now() - saidAt }, e.reason))
      }
    })
    this.text({ type: "working", tasks: 1 })
    void lesson.run()
  }

  private show(line: string, stays = false): void {
    const failed = (e: any) => this.d.log(`[voice-caption] ${this.id} panel not shown: ${e?.message ?? e}`)
    try { Promise.resolve(this.d.show(captionText(line), stays)).catch(failed) } catch (e) { failed(e) }
  }

  private text(m: Record<string, unknown>): void {
    try { this.orb.send(JSON.stringify(m)) } catch { /* the orb is gone */ }
  }
}
