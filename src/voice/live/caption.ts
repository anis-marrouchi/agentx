// --- Caption mode: no talking agent, speech goes straight to screen actions (#3668) ---
//
// The owner, voice 2026-12-21: a setting in Orbit that drops the talking model.
// The orb's /voice/live socket is used as by the other engines, but nothing
// is ever spoken back:
//
//   1. The orb streams the microphone; the endpointer finds each turn's end.
//   2. The turn is written down by this computer's own Whisper (no key).
//   3. The words go first to the instant commands ("scroll down"), then,
//      when they are not one, straight to the live-teach act loop: read the
//      screen, plan, act, read again. No chat turn, no front model.
//   4. What the other engines would say aloud is shown on the text panel
//      (#3415) as short lines, one after the other (caption-lines.ts,
//      #3822). The bubble stays empty, so it is on screen once (#3765).
//      The person's own words are never shown.
//   5. Send, delete, pay and post still wait for a yes (voice/safety.ts,
//      inside the loop): the question is on the panel, whole, and the next
//      spoken words answer it.
//
// One timing line per turn, from the end of speech (the endpointer's end,
// after its silence wait, as the other engines' lines):
//
//   [voice-caption] live-1a2b act "open the settings": heard 410 ms, first caption 2050 ms, first action 2310 ms, done 5120 ms (goal reached)

import { randomUUID } from "crypto"
import { Endpointer, wavOf, type EndpointerOptions } from "./endpointer"
import { isLiveNoise } from "../noise"
import { waitsForFullPause } from "./caption-pause"
import { isStop } from "../talk"
import type { HeldVoice } from "@/daemon/held-input"
import type { Utterance } from "../speaker"
import type { TeachEvent } from "../live-teach"
import { instantCommand } from "../instant"
import { captionLines, readingMs } from "./caption-lines"
import type { OrbSocket } from "./session"

/** What the act loop is given in place of a voice: its lines are shown, not spoken. */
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
  /** A live-teach loop in act mode for `goal`, its bubble left empty. */
  lesson: (agent: string, goal: string, speech: CaptionSpeech) => CaptionLesson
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

/** Shown while the first plan is made, which takes a second or more. */
export const LOOKING = "Looking at the screen…"

/** Ends that are the person taking over: the caption goes with the work. */
const TAKEN_OVER = new Set(["stopped by the listener", "the listener took the mouse", "Esc pressed twice", "dismissed on screen", "talk ended"])

/** The timing line of one turn. Times run from the last sound of the
 *  speech, so the wait for quiet is in them. */
export function captionTiming(talk: string, route: "instant" | "act" | "answer", words: string, t: { heard: number; caption?: number | null; first?: number | null; done?: number | null }, how: string): string {
  const ms = (v: number | null | undefined) => (v === null || v === undefined ? "none" : `${Math.round(v)} ms`)
  return `[voice-caption] ${talk} ${route} "${words.slice(0, 60)}": heard ${ms(t.heard)}, first caption ${ms(t.caption)}, first action ${ms(t.first)}, done ${ms(t.done)} (${how})`
}

export class CaptionSession {
  readonly id = `live-${randomUUID().slice(0, 8)}`
  private ep: Endpointer
  private ended = false
  private lesson: CaptionLesson | null = null
  private hearing = new Set<AbortController>()
  /** The words so far, being written down since the pause. */
  private early: { words: Promise<string | null>; ac: AbortController; at: number } | null = null
  /** Lines of the reply still to show, and when the one up has been read. */
  private lines: string[] = []
  private next: ReturnType<typeof setTimeout> | null = null
  private readAt = 0
  private up = ""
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
    this.dropLines()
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
        this.hearEarly(e.audio, e.at)
        // The quick pause only starts the writing sooner (#3822).
        if (!e.quick) this.onPause()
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

  /** Writes the words so far down, once for both pauses of one silence. */
  private hearEarly(audio: Buffer, at: number): void {
    if (this.early?.at === at) return
    this.dropEarly()
    const ac = new AbortController()
    this.early = { words: this.write(audio, ac), ac, at }
  }

  private onPause(): void {
    const early = this.early
    if (!early) return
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
    // The caption itself, bigger or smaller: also while a loop runs, whose question it does not answer.
    const cmd = instantCommand(words, () => null)
    const resizes = cmd?.kind === "panel" && cmd.step !== "close"
    if (resizes && this.lesson) {
      const r = await this.instant(words)
      if (r) this.d.log(captionTiming(this.id, "instant", words, { heard: heardMs, done: this.now() - saidAt }, r.error ? `failed: ${r.error.slice(0, 80)}` : "done"))
      if (r) return
    }
    // A loop under way takes the words: a yes to its question, "stop", or more to do.
    if (this.lesson && this.lesson.state !== "ended") {
      this.lesson.door(words)
      this.d.log(captionTiming(this.id, "answer", words, { heard: heardMs }, "to the running loop"))
      return
    }
    // "Stop" with nothing running starts nothing.
    if (isStop(words)) { this.show(holding ? "Stopped." : "Nothing is running."); return }
    const r = await this.instant(words)
    if (r) {
      const ms = this.now() - saidAt
      // A caption made bigger is its own answer: "Done" would replace it.
      const quiet = resizes && !r.error && !r.ask
      if (!quiet) this.show(r.ask ? r.ask : r.error ? `Could not ${r.what}: ${r.error}` : `Done: ${r.what}`)
      this.d.log(captionTiming(this.id, "instant", words, { heard: heardMs, caption: quiet ? null : ms, first: ms, done: ms }, r.error ? `failed: ${r.error.slice(0, 80)}` : "done"))
      return
    }
    this.act(words, saidAt, heardMs)
  }

  private async instant(words: string): Promise<{ what: string; error: string | null; ask?: string } | null> {
    return await this.d.instant?.(this.d.agent, [words]).catch((e: any) => ({ what: "do that", error: String(e?.message ?? e) })) ?? null
  }

  private act(goal: string, saidAt: number, heardMs: number): void {
    let caption: number | null = null
    let first: number | null = null
    let question = ""
    let error = ""
    let over = false
    const speech: CaptionSpeech = {
      // Never spoken; "played" at once, so a question is armed for the next words.
      say: async (u) => {
        // A newer turn has the panel now: a late closing line stays off it.
        if (this.ended || (over && this.lesson)) return false
        caption ??= this.now() - saidAt
        if (u.text === question) this.show(u.text, true)
        else this.reply(u.text)
        return true
      },
      cancel: () => {},
    }
    const lesson = this.d.lesson(this.d.agent, goal, speech)
    this.lesson = lesson
    lesson.on((e) => {
      if (e.type === "acted" && first === null && !e.error) first = this.now() - saidAt
      else if (e.type === "step") question = e.action === "wait_for_user" && /[?؟]$/.test(e.say.trim()) ? e.say : ""
      else if (e.type === "error") error = `Could not finish: ${e.error}`
      else if (e.type === "end") {
        over = true
        if (this.lesson === lesson) this.lesson = null
        // A question nobody can answer any more goes too. A closing line
        // comes just after this, and takes the panel.
        if (error) this.show(error)
        else if (TAKEN_OVER.has(e.reason) || this.up === LOOKING || this.up === question) this.show("")
        else this.draw(this.up, false)
        this.text({ type: "working", tasks: 0 })
        this.d.log(captionTiming(this.id, "act", goal, { heard: heardMs, caption, first, done: this.now() - saidAt }, e.reason))
      }
    })
    this.text({ type: "working", tasks: 1 })
    this.show(LOOKING, true)
    void lesson.run()
  }

  /** The agent's reply, line by line. It takes the place of an older
   *  reply's lines, once the one that is up has been read. */
  private reply(text: string): void {
    const lines = captionLines(text)
    if (!lines.length) return
    this.dropLines()
    this.lines = lines
    this.nextLine()
  }

  private nextLine(): void {
    this.next = null
    const wait = this.readAt - performance.now()
    if (wait > 0) { this.next = setTimeout(() => this.nextLine(), wait); return }
    const line = this.lines.shift()
    if (line === undefined) return
    this.readAt = performance.now() + readingMs(line)
    // Work under way keeps its line up; the last one fades by itself.
    this.draw(line, !!this.lesson)
    if (this.lines.length) this.nextLine()
  }

  private dropLines(): void {
    if (this.next) clearTimeout(this.next)
    this.next = null
    this.lines = []
  }

  /** One line now, whole, in place of whatever is up or still to come. */
  private show(line: string, stays = false): void {
    this.dropLines()
    this.readAt = 0
    this.draw(line, stays)
  }

  private draw(line: string, stays: boolean): void {
    this.up = line
    const failed = (e: any) => this.d.log(`[voice-caption] ${this.id} panel not shown: ${e?.message ?? e}`)
    try { Promise.resolve(this.d.show(captionText(line), stays)).catch(failed) } catch (e) { failed(e) }
  }

  private text(m: Record<string, unknown>): void {
    try { this.orb.send(JSON.stringify(m)) } catch { /* the orb is gone */ }
  }
}
