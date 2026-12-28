// --- Where a spoken turn starts and ends, from the microphone's level (#2796) ---
//
// The Claude voice engine (claude-voice.ts) has no provider-side voice
// detection, so the daemon finds the turns itself in the orb's 16 kHz
// PCM16 stream. It is a level gate on 20 ms frames:
//   - speech starts after START_MS of frames above the threshold;
//   - it ends after END_MS of frames below it, and the turn's audio (with
//     PREROLL_MS from before the start, so the first syllable is kept) is
//     handed over, unless it had less than MIN_VOICED_MS of speech;
//   - a turn longer than MAX_MS ends there.
// The threshold follows the room: the quiet level is tracked between
// turns and the gate sits above it. While the voice is playing, the gate
// is higher and needs longer speech (`loud`), so the voice's own echo left
// over after the page's echo cancellation does not count as a cut-in. The
// quiet level is not followed while the voice plays: it would learn the
// echo and lift the cut-in gate out of reach (#2839).
// Speech is not one unbroken sound: between syllables, and more between
// words, the level drops under the higher gate. So while the voice plays the
// count is the frames above the gate in the last LOUD_WINDOW_MS, not one
// unbroken run. It used to be a run that a dip over 100 ms restarted: every
// gap between two words did, so the owner over the voice reached 160–220 of the
// 240 ms, one word at a time, and never cut in (12-01 talk live-c2cecaa4).
// The echo stays far under: 0 or 40 ms above the gate in that talk.
// Speech that began before the voice (a line said after the longest hold)
// cuts in the same way once it has been that loud for that long: a second
// "start" for the same turn.
//
// Near voice only (#2848): voices across the room (children talking) are
// above the room gate too. Once the session has learned the owner's own
// speaking level (`learnOwner`, from turns that turned out to be words),
// a new turn or a cut-in must also reach `nearShare` of that level. Speech
// already under way goes on at the room gate, so the owner's quieter
// syllables do not end a turn early.
//
// A thinking pause is not the end (#3312, the owner 12-10: "You cut me off a
// lot"): a turn ends after END_MS of quiet, 2 s by default and set in voice
// settings (voice.live.turnPauseMs). It used to be 800 ms, under a pause
// in natural speech. So the wait costs no speed (#2902), a "pause" event at
// PAUSE_MS of quiet hands over the speech so far: it can be written down
// while the endpointer waits, and the "end" says whether any speech came
// after that pause (`early`).
//
// Short speech, short pause (#3597): a short command ("scroll down",
// "minimize the window") has at most SHORT_SPEECH_MS of voiced speech, and
// its "pause" comes after shortPauseMs (400 ms), not pauseMs (600 ms). Only
// the pause is shorter: the turn still ends after END_MS, unless its words
// were a screen command already done on the pause (`endNow`).
//
// Quick pause (#3615, off by default): with quickPauseMs set, short speech
// gives a first "pause" (`quick`) after that much quiet, before its normal
// one. Its words are written down while the person is still quiet, so a
// simple command is done about quickPauseMs + one transcription after the
// last word. Both pauses of one silence carry the same `at`. Longer speech
// has one only with quickLongMs set (caption mode, #3822).

export const SAMPLE_RATE = 16_000
const FRAME = 320 // 20 ms at 16 kHz
const FRAME_MS = 20

export interface EndpointerOptions {
  /** Lowest gate, as RMS of full scale. */
  threshold?: number
  startMs?: number
  /** Quiet that ends a turn. */
  endMs?: number
  /** Quiet after which the speech so far is handed over early (a "pause"). */
  pauseMs?: number
  /** The pause after short speech (at most shortSpeechMs voiced), #3597. */
  shortPauseMs?: number
  shortSpeechMs?: number
  /** A first, quick "pause" for short speech (#3615); 0 = none. */
  quickPauseMs?: number
  /** The same for longer speech (#3822); 0 = none. */
  quickLongMs?: number
  minVoicedMs?: number
  prerollMs?: number
  maxMs?: number
  /** While the voice plays: the gate is this many times higher, and speech must last this long. */
  loudFactor?: number
  loudStartMs?: number
  /** While the voice plays: loudStartMs of frames above the gate within this long cut in. */
  loudWindowMs?: number
  /** Share of the owner's learned speaking level a new turn must reach (#2848). */
  nearShare?: number
}

/** The quiet that ends a turn by default (#3312). */
export const DEFAULT_END_MS = 2_000
/** The range voice settings allow for it. */
export const TURN_PAUSE_MIN_MS = 800
export const TURN_PAUSE_MAX_MS = 5_000

/** Least speech, and most quiet after it, for it to be heard before it ends. */
const SO_FAR_VOICED_MS = 300
const SO_FAR_QUIET_MS = 200

/** `level`: the mean level of the turn's voiced frames, for `learnOwner`.
 *  `early`: no speech since the last "pause", so its audio has the same words. */
export type EndpointEvent =
  | { type: "start" }
  /** `at`: where the silence began, in frames, the same for both pauses
   *  of one silence; `quick`: the quick pause (#3615). */
  | { type: "pause"; audio: Buffer; at: number; quick?: boolean }
  | { type: "end"; audio: Buffer; voicedMs: number; level: number; early: boolean }

/** The levels behind the gate, for the per-talk log (#2848). */
export interface EndpointerStats { floor: number; owner: number; farStarts: number }

export class Endpointer {
  private carry = Buffer.alloc(0)
  private frames: Buffer[] = []
  private preroll: Buffer[] = []
  private inSpeech = false
  private speeches = 0
  private above = 0
  private below = 0
  private voiced = 0
  private floor = 0
  /** While the voice plays: the last loudWindowMs of frames, above the gate or not. */
  private recent: boolean[] = []
  /** A start was already given for speech over the voice playing now. */
  private cut = false
  /** Loudest frame, the gate it had to pass, and the longest speech counted
   *  toward a cut-in, while the voice played. */
  private playPeak: PlayPeak | null = null
  /** Sum of the voiced frames' levels, in the speech under way. */
  private voicedSum = 0
  /** The owner's speaking level, learned from turns that were words; 0 = not yet. */
  private owner = 0
  /** Starts the room gate would have taken but the near gate refused. */
  private farStarts = 0
  private farRun = 0
  /** A "pause" was given and no speech came after it. */
  private paused = false
  private o: Required<EndpointerOptions>

  constructor(opts: EndpointerOptions = {}) {
    this.o = {
      threshold: 0.012, startMs: 60, endMs: DEFAULT_END_MS, pauseMs: 600, shortPauseMs: 400, shortSpeechMs: 1_200, quickPauseMs: 0, quickLongMs: 0, minVoicedMs: 200, prerollMs: 300, maxMs: 60_000,
      loudFactor: 3, loudStartMs: 240, loudWindowMs: 600, nearShare: 0.5, ...opts,
    }
  }

  get speaking(): boolean {
    return this.inSpeech
  }

  /** Counts the speeches, so what belongs to one is not taken for the next (#3894). */
  get speech(): number {
    return this.speeches
  }

  /** The speech under way so far, to hear it before it ends (#3894). Null
   *  when there is none, or too little, or its quiet is a pause already. */
  soFar(): Buffer | null {
    if (!this.inSpeech || this.voiced * FRAME_MS < SO_FAR_VOICED_MS || this.quietMs > SO_FAR_QUIET_MS) return null
    return Buffer.concat(this.frames)
  }

  /** The silence that ends a turn: a wait before every turn's timings start. */
  get endMs(): number {
    return this.o.endMs
  }

  /** The silence that gives a "pause" event, for the speech under way. */
  get pauseMs(): number {
    return this.voiced * FRAME_MS <= this.o.shortSpeechMs ? Math.min(this.o.shortPauseMs, this.o.pauseMs) : this.o.pauseMs
  }

  /** The quick pause for the speech under way (#3615), in whole frames; 0: none. */
  get quickPauseMs(): number {
    const short = this.voiced * FRAME_MS <= this.o.shortSpeechMs
    const q = Math.ceil((short ? this.o.quickPauseMs : this.o.quickLongMs) / FRAME_MS) * FRAME_MS
    return q > 0 && q < this.pauseMs ? q : 0
  }

  /** The quiet since the last speech in the turn under way. */
  get quietMs(): number {
    return this.below * FRAME_MS
  }

  /** Ends the turn now, when a "pause" was given and no speech came after
   *  it: its words were a screen command already done, so the rest of the
   *  END_MS wait is not needed (#3476). Null otherwise. */
  endNow(): Extract<EndpointEvent, { type: "end" }> | null {
    if (!this.inSpeech || !this.paused) return null
    return this.finish()
  }

  /** A "pause" was given and no speech came since: its words are the turn's so far. */
  get stillPaused(): boolean {
    return this.paused
  }

  /** Feeds PCM16LE; `loud`: the voice is playing now. Returns what happened. */
  push(pcm: Buffer, loud = false): EndpointEvent[] {
    const out: EndpointEvent[] = []
    let buf = this.carry.length ? Buffer.concat([this.carry, pcm]) : pcm
    while (buf.length >= FRAME * 2) {
      const ev = this.frame(buf.subarray(0, FRAME * 2), loud)
      if (ev) out.push(ev)
      buf = buf.subarray(FRAME * 2)
    }
    this.carry = Buffer.from(buf)
    return out
  }

  /** The loudest microphone level heard while the voice played, since the last call. */
  takePlayPeak(): PlayPeak | null {
    const p = this.playPeak
    this.playPeak = null
    return p
  }

  /** A turn of this level was words from the owner: the near gate follows it. */
  learnOwner(level: number): void {
    if (!(level > 0)) return
    this.owner = this.owner === 0 ? level : this.owner * 0.7 + level * 0.3
  }

  get stats(): EndpointerStats {
    return { floor: this.floor, owner: this.owner, farStarts: this.farStarts }
  }

  /** The room is quiet: its level does not raise the gate (#2848). */
  get quiet(): boolean {
    return this.floor * 3 <= this.o.threshold
  }

  /** Drops a turn under way (the talk ended). */
  reset(): void {
    this.carry = Buffer.alloc(0)
    this.frames = []
    this.preroll = []
    this.inSpeech = false
    this.above = this.below = this.voiced = this.voicedSum = this.farRun = 0
    this.recent = []
    this.cut = false
    this.paused = false
  }

  /** Counts a frame toward the speech that starts a turn or cuts in. While
   *  the voice plays: the frames above the gate in the last loudWindowMs. */
  private count(on: boolean, loud: boolean): void {
    if (!loud) {
      this.recent = []
      this.above = on ? this.above + 1 : 0
      return
    }
    this.recent.push(on)
    if (this.recent.length > this.o.loudWindowMs / FRAME_MS) this.recent.shift()
    this.above = this.recent.filter(Boolean).length
  }

  private clear(): void {
    this.above = 0
    this.recent = []
  }

  private peak(level: number, gate: number, on: boolean): void {
    const p = this.playPeak ?? { peak: 0, gate, runMs: 0, needMs: this.o.loudStartMs, allMs: 0 }
    if (level >= p.peak) { p.peak = level; p.gate = gate }
    p.runMs = Math.max(p.runMs, this.above * FRAME_MS)
    if (on) p.allMs += FRAME_MS
    this.playPeak = p
  }

  /** The room gate: speech under way goes on while above it. */
  private gate(loud: boolean): number {
    const g = Math.max(this.o.threshold, this.floor * 3)
    return loud ? g * this.o.loudFactor : g
  }

  /** The gate a new turn or a cut-in must pass: the room gate, and near the owner's level once known. */
  private startGate(loud: boolean): number {
    return Math.max(this.gate(loud), this.owner * this.o.nearShare)
  }

  private frame(f: Buffer, loud: boolean): EndpointEvent | null {
    const level = rms(f)
    const room = this.gate(loud)
    const gate = this.inSpeech ? room : this.startGate(loud)
    const on = level > gate
    const copy = Buffer.from(f)
    if (!loud) this.cut = false
    if (!this.inSpeech) {
      // The quiet level, followed slowly, only outside speech and the voice.
      if (!on && !loud) this.floor = this.floor === 0 ? level : this.floor * 0.95 + level * 0.05
      this.preroll.push(copy)
      // The frames that started the speech are kept too, ahead of the pre-roll.
      if (this.preroll.length > (this.o.prerollMs + Math.max(this.o.startMs, this.o.loudWindowMs)) / FRAME_MS) this.preroll.shift()
      const startMs = loud ? this.o.loudStartMs : this.o.startMs
      // Above the room gate but under the near gate: a voice further away.
      this.farRun = level > room && !on ? this.farRun + 1 : 0
      if (this.farRun * FRAME_MS === startMs) this.farStarts++
      // While the voice plays the count holds across dips, so the sum does too.
      this.voicedSum = on ? this.voicedSum + level : loud ? this.voicedSum : 0
      this.count(on, loud)
      if (loud) this.peak(level, gate, on)
      if (this.above * FRAME_MS < startMs) return null
      this.inSpeech = true
      this.speeches++
      this.cut = loud
      this.frames = this.preroll
      this.preroll = []
      this.voiced = this.above
      this.below = 0
      this.farRun = 0
      this.paused = false
      this.clear()
      return { type: "start" }
    }
    // Speech from before the voice: `above` is free during a turn, so it
    // counts how long the person has been louder than the voice's own echo.
    // A cut-in has to pass the near gate too (#2848).
    let over = false
    if (loud && !this.cut) {
      const near = this.startGate(true)
      this.count(level > near, true)
      this.peak(level, near, level > near)
      over = this.cut = this.above * FRAME_MS >= this.o.loudStartMs
    }
    if (!loud || this.cut) this.clear()
    this.frames.push(copy)
    if (on) { this.voiced++; this.voicedSum += level; this.below = 0; this.paused = false } else this.below++
    const tooLong = this.frames.length * FRAME_MS >= this.o.maxMs
    if (this.below * FRAME_MS < this.o.endMs && !tooLong) {
      if (over) return { type: "start" }
      if (on || this.voiced * FRAME_MS < this.o.minVoicedMs) return null
      const quiet = this.below * FRAME_MS
      const quick = quiet === this.quickPauseMs
      if (!quick && quiet !== this.pauseMs) return null
      this.paused = true
      const at = this.frames.length - this.below
      return quick ? { type: "pause", audio: Buffer.concat(this.frames), at, quick } : { type: "pause", audio: Buffer.concat(this.frames), at }
    }
    return this.finish()
  }

  private finish(): Extract<EndpointEvent, { type: "end" }> | null {
    const early = this.paused
    this.paused = false
    const audio = Buffer.concat(this.frames)
    const voicedMs = this.voiced * FRAME_MS
    const meanLevel = this.voiced ? this.voicedSum / this.voiced : 0
    this.inSpeech = false
    this.frames = []
    this.below = this.voiced = this.voicedSum = 0
    this.clear()
    if (voicedMs < this.o.minVoicedMs) return null
    return { type: "end", audio, voicedMs, level: meanLevel, early }
  }
}

/** `runMs`: the most counted toward a cut-in at once; `allMs`: all frames
 *  above the gate while the voice played. Far more in all than at once means
 *  the speech came in pieces the count did not hold together. */
export interface PlayPeak { peak: number; gate: number; runMs: number; needMs: number; allMs: number }

export function rms(f: Buffer): number {
  let sum = 0
  const n = f.length >> 1
  for (let i = 0; i < n; i++) {
    const s = f.readInt16LE(i * 2) / 32768
    sum += s * s
  }
  return Math.sqrt(sum / n)
}

/** A WAV file around PCM16LE mono, for speech to text. */
export function wavOf(pcm: Buffer, rate = SAMPLE_RATE): Buffer {
  const h = Buffer.alloc(44)
  h.write("RIFF", 0)
  h.writeUInt32LE(36 + pcm.length, 4)
  h.write("WAVE", 8)
  h.write("fmt ", 12)
  h.writeUInt32LE(16, 16)
  h.writeUInt16LE(1, 20)
  h.writeUInt16LE(1, 22)
  h.writeUInt32LE(rate, 24)
  h.writeUInt32LE(rate * 2, 28)
  h.writeUInt16LE(2, 32)
  h.writeUInt16LE(16, 34)
  h.write("data", 36)
  h.writeUInt32LE(pcm.length, 40)
  return Buffer.concat([h, pcm])
}
