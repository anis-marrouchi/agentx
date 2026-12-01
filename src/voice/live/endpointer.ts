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
// Speech is not one unbroken sound: between syllables the level drops under
// the higher gate for a frame or two. So while the voice plays, a dip of up
// to LOUD_GAP_MS does not restart the count (it used to: a person speaking
// over the voice was heard, peak well above the gate, and never cut in).
// Speech that began before the voice (a line said after the longest hold)
// cuts in the same way once it has been that loud for that long: a second
// "start" for the same turn.

export const SAMPLE_RATE = 16_000
const FRAME = 320 // 20 ms at 16 kHz
const FRAME_MS = 20

export interface EndpointerOptions {
  /** Lowest gate, as RMS of full scale. */
  threshold?: number
  startMs?: number
  endMs?: number
  minVoicedMs?: number
  prerollMs?: number
  maxMs?: number
  /** While the voice plays: the gate is this many times higher, and speech must last this long. */
  loudFactor?: number
  loudStartMs?: number
  /** While the voice plays: a dip under the gate this short does not restart the count. */
  loudGapMs?: number
}

export type EndpointEvent = { type: "start" } | { type: "end"; audio: Buffer; voicedMs: number }

export class Endpointer {
  private carry = Buffer.alloc(0)
  private frames: Buffer[] = []
  private preroll: Buffer[] = []
  private inSpeech = false
  private above = 0
  private below = 0
  private voiced = 0
  private floor = 0
  /** Frames under the gate since the last one above it, while counting. */
  private dip = 0
  /** A start was already given for speech over the voice playing now. */
  private cut = false
  /** Loudest frame, the gate it had to pass, and the longest speech counted
   *  toward a cut-in, while the voice played. */
  private playPeak: PlayPeak | null = null
  private o: Required<EndpointerOptions>

  constructor(opts: EndpointerOptions = {}) {
    this.o = {
      threshold: 0.012, startMs: 60, endMs: 800, minVoicedMs: 200, prerollMs: 300, maxMs: 60_000,
      loudFactor: 3, loudStartMs: 240, loudGapMs: 100, ...opts,
    }
  }

  get speaking(): boolean {
    return this.inSpeech
  }

  /** The silence that ends a turn: a wait before every turn's timings start. */
  get endMs(): number {
    return this.o.endMs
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

  /** Drops a turn under way (the talk ended). */
  reset(): void {
    this.carry = Buffer.alloc(0)
    this.frames = []
    this.preroll = []
    this.inSpeech = false
    this.above = this.below = this.voiced = this.dip = 0
    this.cut = false
  }

  /** Counts a frame toward the speech that starts a turn or cuts in. While
   *  the voice plays, a short dip leaves the count standing. */
  private count(on: boolean, loud: boolean): void {
    if (on) { this.above++; this.dip = 0 }
    else if (loud && this.above && ++this.dip * FRAME_MS <= this.o.loudGapMs) return
    else { this.above = 0; this.dip = 0 }
  }

  private peak(level: number, gate: number): void {
    const p = this.playPeak ?? { peak: 0, gate, runMs: 0, needMs: this.o.loudStartMs }
    if (level >= p.peak) { p.peak = level; p.gate = gate }
    p.runMs = Math.max(p.runMs, this.above * FRAME_MS)
    this.playPeak = p
  }

  private gate(loud: boolean): number {
    const g = Math.max(this.o.threshold, this.floor * 3)
    return loud ? g * this.o.loudFactor : g
  }

  private frame(f: Buffer, loud: boolean): EndpointEvent | null {
    const level = rms(f)
    const gate = this.gate(loud)
    const on = level > gate
    const copy = Buffer.from(f)
    if (!loud) this.cut = false
    if (!this.inSpeech) {
      // The quiet level, followed slowly, only outside speech and the voice.
      if (!on && !loud) this.floor = this.floor === 0 ? level : this.floor * 0.95 + level * 0.05
      this.preroll.push(copy)
      // The frames that started the speech are kept too, ahead of the pre-roll.
      if (this.preroll.length > (this.o.prerollMs + Math.max(this.o.startMs, this.o.loudStartMs)) / FRAME_MS) this.preroll.shift()
      this.count(on, loud)
      if (loud) this.peak(level, gate)
      if (this.above * FRAME_MS < (loud ? this.o.loudStartMs : this.o.startMs)) return null
      this.inSpeech = true
      this.cut = loud
      this.frames = this.preroll
      this.preroll = []
      this.voiced = this.above
      this.above = this.below = this.dip = 0
      return { type: "start" }
    }
    // Speech from before the voice: `above` is free during a turn, so it
    // counts how long the person has been louder than the voice's own echo.
    let over = false
    if (loud && !this.cut) {
      this.count(on, true)
      this.peak(level, gate)
      over = this.cut = this.above * FRAME_MS >= this.o.loudStartMs
    }
    if (!loud || this.cut) this.above = this.dip = 0
    this.frames.push(copy)
    if (on) { this.voiced++; this.below = 0 } else this.below++
    const tooLong = this.frames.length * FRAME_MS >= this.o.maxMs
    if (this.below * FRAME_MS < this.o.endMs && !tooLong) return over ? { type: "start" } : null
    const audio = Buffer.concat(this.frames)
    const voicedMs = this.voiced * FRAME_MS
    this.inSpeech = false
    this.frames = []
    this.above = this.below = this.voiced = this.dip = 0
    if (voicedMs < this.o.minVoicedMs) return null
    return { type: "end", audio, voicedMs }
  }
}

export interface PlayPeak { peak: number; gate: number; runMs: number; needMs: number }

function rms(f: Buffer): number {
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
