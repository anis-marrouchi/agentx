// --- The live screen in a Gemini talk (#3624) ---
//
// While a Gemini Live talk is open, the voice sees the front window: about
// once a second, and only when it changed, a whole JPEG of it goes into the
// session as `input.video.append`. So after an action the voice can tell
// what is on the screen now, with no screenshot call on the way.
//
// What it is built on (#3458, PR #3506): an AgentX Helper `stream` of one
// app's windows, kept in memory. A stream only delivers a frame when
// something changed, and a dump writes the oldest frame whole and each
// later one as the area that changed: those areas are pasted back onto the
// whole frame here, because Gemini needs a whole picture each time.
//
// Rules from Google's Live Interactions docs (read 2026-12-21): at most 1
// frame a second (more are dropped without an error), screen share up to
// 1280 px on the longest side, JPEG quality 0.8.
//
// Private apps (Notes, Messages, Mail and voice.excludedApps) are never
// streamed: while one is in front, the stream is stopped and nothing is sent.

import type { RecentFrames, StreamSession } from "@/daemon/screen-buffer"

/** Longest side of a frame sent to Gemini (the docs' screen-share size). */
export const FRAME_MAX_SIDE = 1280
/** JPEG quality, 1–100 (the docs: 0.8). */
export const FRAME_QUALITY = 80
/** Slack on "is this frame newer than the last one sent": the age the helper
 *  reports jitters with each IPC round trip, so the same frame can look a few
 *  ms newer (#3687). Sends are one a second, so no real new frame is lost. */
export const FRAME_SLACK_MS = 50
/** At most one frame a second: Gemini drops faster ones. */
export const FRAME_EVERY_MS = 1_000
/** How often the frames and bytes sent are written to the log. */
export const USAGE_EVERY_MS = 60_000
/** The stream is asked for frames of up to this many pixels, so a frame is
 *  not shrunk below FRAME_MAX_SIDE twice (1280 x 800). */
export const STREAM_MAX_PIXELS = 1_024_000
/** A stream that would not start for an app is tried again after this. */
export const RETRY_MS = 10_000
/** The stream looks twice a second, so the frame sent each second is fresh. */
const STREAM_FPS = 2
/** A stream ends by itself after this many seconds; the feed restarts it. */
const STREAM_SECONDS = 600

/** The one stream the feed reads: a ScreenBuffer of its own. */
export interface FeedStream {
  readonly active: boolean
  readonly stream: StreamSession | null
  startStream(app: string, opts: { fps?: number; limitSeconds?: number; keepSeconds?: number; maxPixels?: number; refuse?: string[] }): Promise<StreamSession>
  recent(seconds: number): Promise<RecentFrames>
  /** Removes a dump once its frames were read (#3687). */
  release?(dump: RecentFrames): void
  stop(): void
}

export interface ScreenFeedDeps {
  /** The app in front now, or null when it cannot be told. */
  frontApp: () => Promise<string | null>
  /** Notes, Messages, Mail and voice.excludedApps. */
  isPrivate: (app: string) => boolean
  /** The apps the helper refuses too, so a private app is never captured. */
  refuse: string[]
  stream: FeedStream
  /** One whole frame from a dump, shrunk and as JPEG; null when it cannot be made. */
  compose?: (frames: RecentFrames["frames"]) => Promise<Buffer | null>
  /** Sends one JPEG frame into the session. */
  send: (jpeg: Buffer) => void
  log: (line: string) => void
  now?: () => number
  everyMs?: number
  usageEveryMs?: number
}

/** The frames and bytes sent in a minute, for the log (#3624). */
export interface FeedUsage { frames: number; bytes: number; skipped: number; apps: string[] }

export class ScreenFeed {
  private timer: ReturnType<typeof setInterval> | null = null
  private usageTimer: ReturnType<typeof setInterval> | null = null
  private busy = false
  private stopped = false
  /** The app the stream shows now. */
  private app: string | null = null
  /** A private app is in front: nothing is streamed. */
  private hidden: string | null = null
  /** An app whose stream would not start, and when to try it again. */
  private failed: { app: string; until: number } | null = null
  /** When the newest frame sent was taken. */
  private lastFrameAt = 0
  private lastSentAt = 0
  private lastTickAt = 0
  private usage: FeedUsage = { frames: 0, bytes: 0, skipped: 0, apps: [] }
  private readonly now: () => number

  constructor(private d: ScreenFeedDeps) {
    this.now = d.now ?? Date.now
  }

  start(): void {
    if (this.timer || this.stopped) return
    this.d.log("screen: the voice sees the front window (#3624)")
    this.timer = setInterval(() => { void this.tick() }, this.d.everyMs ?? FRAME_EVERY_MS)
    this.timer.unref?.()
    this.usageTimer = setInterval(() => this.logUsage(), this.d.usageEveryMs ?? USAGE_EVERY_MS)
    this.usageTimer.unref?.()
    void this.tick()
  }

  stop(): void {
    if (this.stopped) return
    this.stopped = true
    if (this.timer) clearInterval(this.timer)
    if (this.usageTimer) clearInterval(this.usageTimer)
    this.timer = this.usageTimer = null
    this.d.stream.stop()
    this.logUsage(true)
  }

  /** One look at the screen: follow the front app, send a frame when it changed. */
  async tick(): Promise<void> {
    if (this.busy || this.stopped) return
    this.busy = true
    try { await this.step() } catch (e: any) {
      this.d.log(`screen: frame not sent: ${e?.message ?? e}`)
    } finally { this.busy = false }
  }

  private async step(): Promise<void> {
    const front = (await this.d.frontApp())?.trim() || null
    if (this.stopped || !front) return
    if (this.d.isPrivate(front)) {
      if (this.hidden !== front) this.d.log(`screen: ${front} is private: nothing is streamed while it is in front`)
      this.hidden = front
      this.drop()
      return
    }
    this.hidden = null
    // The stream ended (its time limit, the helper stopped): start it again.
    if (this.app && !this.d.stream.active) this.app = null
    if (front !== this.app) {
      if (this.failed?.app === front && this.now() < this.failed.until) return
      this.drop()
      try {
        await this.d.stream.startStream(front, { fps: STREAM_FPS, limitSeconds: STREAM_SECONDS, keepSeconds: 5, maxPixels: STREAM_MAX_PIXELS, refuse: this.d.refuse })
      } catch (e: any) {
        this.failed = { app: front, until: this.now() + RETRY_MS }
        this.d.log(`screen: ${front} not streamed: ${e?.message ?? e}`)
        return
      }
      if (this.stopped) { this.d.stream.stop(); return }
      this.failed = null
      this.app = front
      this.lastFrameAt = 0
      if (!this.usage.apps.includes(front)) this.usage.apps.push(front)
      return
    }
    // At most one frame a second, as Gemini takes them.
    if (this.lastSentAt && this.now() - this.lastSentAt < (this.d.everyMs ?? FRAME_EVERY_MS) - 50) return
    const askedAt = this.now()
    const since = this.lastTickAt ? (askedAt - this.lastTickAt) / 1000 : 2
    this.lastTickAt = askedAt
    const dump = await this.d.stream.recent(Math.min(5, Math.max(1, since + 0.5)))
    // The frames are read by compose only: the dump goes right after (#3687).
    try { await this.sendFrom(dump, askedAt, front) } finally { this.d.stream.release?.(dump) }
  }

  private async sendFrom(dump: RecentFrames, askedAt: number, front: string): Promise<void> {
    if (this.stopped || this.app !== front) return
    const frames = dump.frames
    if (!frames.length) return
    // Only a frame newer than the last one sent: nothing changed otherwise.
    const newest = askedAt - Math.min(...frames.map((f) => f.ageMs))
    if (newest <= this.lastFrameAt + FRAME_SLACK_MS) return
    const jpeg = await (this.d.compose ?? composeFrame)(frames)
    if (this.stopped || this.app !== front) return
    if (!jpeg) { this.usage.skipped++; return }
    this.lastFrameAt = newest
    this.lastSentAt = this.now()
    this.usage.frames++
    this.usage.bytes += jpeg.length
    this.d.send(jpeg)
  }

  /** Stops the stream: a private app is in front, or another app came up. */
  private drop(): void {
    if (this.app || this.d.stream.active) this.d.stream.stop()
    this.app = null
  }

  private logUsage(last = false): void {
    const u = this.usage
    if (u.frames || u.skipped || !last) {
      this.d.log(`screen: ${u.frames} frame(s), ${u.bytes} bytes sent ${last ? "since the last count (talk ended)" : "in the last minute"}${u.skipped ? `, ${u.skipped} not made` : ""}${u.apps.length ? ` (${u.apps.join(", ")})` : ""}`)
    }
    this.usage = { frames: 0, bytes: 0, skipped: 0, apps: this.app ? [this.app] : [] }
  }
}

/** A dump's frame that is the whole picture, not a changed area. */
const isWhole = (f: RecentFrames["frames"][number]): boolean => !f.area || !f.full || (f.area.w >= f.full.w && f.area.h >= f.full.h)

type Sharp = typeof import("sharp")
let sharpLoad: Promise<Sharp | null> | null = null
/** sharp is an optional dependency: without it no frame is made, and the talk goes on. */
function loadSharp(): Promise<Sharp | null> {
  sharpLoad ??= import("sharp").then((m) => ((m as any).default ?? m) as Sharp).catch(() => null)
  return sharpLoad
}

/**
 * One whole frame from a stream dump: the oldest frame is whole, each later
 * one only the area that changed, pasted back in order. Shrunk to
 * FRAME_MAX_SIDE on the longest side and encoded as JPEG.
 */
export async function composeFrame(frames: RecentFrames["frames"], sharpOf: () => Promise<Sharp | null> = loadSharp): Promise<Buffer | null> {
  if (!frames.length) return null
  // The newest whole frame replaces everything before it (the oldest is always whole).
  const from = frames.map(isWhole).lastIndexOf(true)
  if (from < 0) return null
  const whole = frames[from]!.path
  const size = { w: frames[from]!.width, h: frames[from]!.height }
  // A change from a frame of another size (the window was resized) cannot be placed.
  const pasted = frames.slice(from + 1).filter((f) => f.full!.w === size.w && f.full!.h === size.h)
  const sharp = await sharpOf()
  if (!sharp) return null
  if (pasted.length) {
    const { data, info } = await sharp(whole)
      .composite(pasted.map((f) => ({ input: f.path, left: Math.round(f.area!.x), top: Math.round(f.area!.y) })))
      .raw().toBuffer({ resolveWithObject: true })
    return sharp(data, { raw: { width: info.width, height: info.height, channels: info.channels } })
      .resize({ width: FRAME_MAX_SIDE, height: FRAME_MAX_SIDE, fit: "inside", withoutEnlargement: true })
      .jpeg({ quality: FRAME_QUALITY }).toBuffer()
  }
  return sharp(whole)
    .resize({ width: FRAME_MAX_SIDE, height: FRAME_MAX_SIDE, fit: "inside", withoutEnlargement: true })
    .jpeg({ quality: FRAME_QUALITY }).toBuffer()
}
