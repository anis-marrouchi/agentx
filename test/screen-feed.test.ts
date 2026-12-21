import { describe, expect, it } from "vitest"
import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { createRequire } from "node:module"
import { composeFrame, FRAME_MAX_SIDE, RETRY_MS, ScreenFeed, STREAM_MAX_PIXELS, type FeedStream } from "../src/voice/live/screen-feed"
import type { RecentFrames } from "../src/daemon/screen-buffer"

// #3624: the voice sees the front window, one whole frame a second at most, only when it changed.

type Frame = RecentFrames["frames"][number]
const frame = (ageMs: number, extra: Partial<Frame> = {}): Frame => ({ path: `/tmp/f-${ageMs}.png`, width: 1600, height: 1000, ageMs, ...extra } as Frame)

class FakeStream implements FeedStream {
  active = false
  stream = null
  started: Array<{ app: string; opts: any }> = []
  stops = 0
  frames: Frame[] = []
  failFor: string | null = null
  async startStream(app: string, opts: any) {
    this.started.push({ app, opts })
    if (app === this.failFor) throw new Error("no window")
    this.active = true
    return {} as any
  }
  dumps = 0
  released: string[] = []
  async recent(_s: number) { return { frames: this.frames, region: { x: 0, y: 0, width: 1600, height: 1000 }, dir: `/tmp/dump-${++this.dumps}` } }
  release(d: RecentFrames) { this.released.push(d.dir!) }
  stop() { this.stops++; this.active = false }
}

function rig(front: { app: string | null }, opts: { private?: string[] } = {}) {
  let t = 1_000_000
  const stream = new FakeStream()
  const sent: Buffer[] = []
  const logs: string[] = []
  const feed = new ScreenFeed({
    frontApp: async () => front.app,
    isPrivate: (a) => (opts.private ?? ["Notes", "Messages", "Mail", "1Password"]).includes(a),
    refuse: ["Notes", "Messages", "Mail", "1Password"],
    stream,
    compose: async (frames) => Buffer.alloc(100 + frames.length),
    send: (j) => sent.push(j),
    log: (l) => logs.push(l),
    now: () => t,
    everyMs: 1000,
    usageEveryMs: 60_000,
  })
  return { feed, stream, sent, logs, advance: (ms: number) => { t += ms } }
}

describe("ScreenFeed (#3624)", () => {
  it("starts a stream of the front app capped for Gemini, then sends a frame once it has one", async () => {
    const front = { app: "Safari" }
    const r = rig(front)
    await r.feed.tick()
    expect(r.stream.started).toHaveLength(1)
    expect(r.stream.started[0]).toMatchObject({ app: "Safari", opts: { maxPixels: STREAM_MAX_PIXELS, refuse: expect.arrayContaining(["Notes", "Messages", "Mail"]) } })
    expect(r.sent).toHaveLength(0)
    r.stream.frames = [frame(200)]
    r.advance(1000)
    await r.feed.tick()
    expect(r.sent).toHaveLength(1)
  })

  it("sends nothing when the screen did not change", async () => {
    const r = rig({ app: "Safari" })
    await r.feed.tick()
    r.stream.frames = [frame(200)]
    r.advance(1000); await r.feed.tick()
    expect(r.sent).toHaveLength(1)
    // The same frame, one second older: nothing new.
    r.stream.frames = [frame(1200)]
    r.advance(1000); await r.feed.tick()
    // An empty dump: nothing changed either.
    r.stream.frames = []
    r.advance(1000); await r.feed.tick()
    expect(r.sent).toHaveLength(1)
    r.stream.frames = [frame(1800), frame(100, { area: { x: 0, y: 0, w: 10, h: 10 }, full: { w: 1600, h: 1000 } } as any)]
    r.advance(1000); await r.feed.tick()
    expect(r.sent).toHaveLength(2)
  })

  it("does not send the same frame again when its age jitters a few ms (#3687)", async () => {
    const r = rig({ app: "Safari" })
    await r.feed.tick()
    r.stream.frames = [frame(200)]
    r.advance(1000); await r.feed.tick()
    expect(r.sent).toHaveLength(1)
    // The same frame, but this round trip was faster: it looks 10 ms newer.
    r.stream.frames = [frame(1190)]
    r.advance(1000); await r.feed.tick()
    expect(r.sent).toHaveLength(1)
    // A frame taken well after the last one sent still goes.
    r.stream.frames = [frame(100)]
    r.advance(1000); await r.feed.tick()
    expect(r.sent).toHaveLength(2)
  })

  it("releases each dump right after reading it, sent or not (#3687)", async () => {
    const r = rig({ app: "Safari" })
    await r.feed.tick()
    r.stream.frames = [frame(200)]
    r.advance(1000); await r.feed.tick()
    // The same frame again: not sent, but its dump goes too.
    r.stream.frames = [frame(1200)]
    r.advance(1000); await r.feed.tick()
    expect(r.sent).toHaveLength(1)
    expect(r.stream.released).toEqual(["/tmp/dump-1", "/tmp/dump-2"])
  })

  it("sends at most one frame a second", async () => {
    const r = rig({ app: "Safari" })
    await r.feed.tick()
    r.stream.frames = [frame(10)]
    r.advance(1000); await r.feed.tick()
    r.stream.frames = [frame(5)]
    r.advance(400); await r.feed.tick()
    expect(r.sent).toHaveLength(1)
    r.advance(600); await r.feed.tick()
    expect(r.sent).toHaveLength(2)
  })

  it("follows the front window to another app", async () => {
    const front = { app: "Safari" as string | null }
    const r = rig(front)
    await r.feed.tick()
    front.app = "Finder"
    r.advance(1000); await r.feed.tick()
    expect(r.stream.started.map((s) => s.app)).toEqual(["Safari", "Finder"])
    expect(r.stream.stops).toBe(1)
    r.stream.frames = [frame(100)]
    r.advance(1000); await r.feed.tick()
    expect(r.sent).toHaveLength(1)
  })

  it("never streams a private app: the stream stops and nothing is sent while it is in front", async () => {
    const front = { app: "Safari" as string | null }
    const r = rig(front)
    await r.feed.tick()
    front.app = "Messages"
    r.stream.frames = [frame(10)]
    for (let i = 0; i < 3; i++) { r.advance(1000); await r.feed.tick() }
    expect(r.sent).toHaveLength(0)
    expect(r.stream.active).toBe(false)
    expect(r.stream.started.map((s) => s.app)).toEqual(["Safari"])
    expect(r.logs.filter((l) => l.includes("Messages is private"))).toHaveLength(1)
    // Back to a normal app: streamed again.
    front.app = "Safari"
    r.advance(1000); await r.feed.tick()
    expect(r.stream.started.map((s) => s.app)).toEqual(["Safari", "Safari"])
  })

  it("an app that cannot be streamed is tried again only after a pause", async () => {
    const r = rig({ app: "Safari" })
    r.stream.failFor = "Safari"
    await r.feed.tick()
    r.advance(1000); await r.feed.tick()
    expect(r.stream.started).toHaveLength(1)
    expect(r.logs.some((l) => l.includes("Safari not streamed: no window"))).toBe(true)
    r.stream.failFor = null
    r.advance(RETRY_MS); await r.feed.tick()
    expect(r.stream.started).toHaveLength(2)
  })

  it("restarts a stream that ended by itself", async () => {
    const r = rig({ app: "Safari" })
    await r.feed.tick()
    r.stream.active = false
    r.advance(1000); await r.feed.tick()
    expect(r.stream.started).toHaveLength(2)
  })

  it("logs the frames and bytes sent, and stops the stream when the talk ends", async () => {
    const r = rig({ app: "Safari" })
    await r.feed.tick()
    r.stream.frames = [frame(10)]
    r.advance(1000); await r.feed.tick()
    r.feed.stop()
    expect(r.stream.active).toBe(false)
    expect(r.logs.at(-1)).toBe("screen: 1 frame(s), 101 bytes sent since the last count (talk ended) (Safari)")
    // Stopped: no more looks.
    r.advance(1000); await r.feed.tick()
    expect(r.sent).toHaveLength(1)
  })

  it("logs a minute's count on its timer", async () => {
    const logs: string[] = []
    const stream = new FakeStream()
    const feed = new ScreenFeed({ frontApp: async () => null, isPrivate: () => false, refuse: [], stream, send: () => {}, log: (l) => logs.push(l), everyMs: 10_000, usageEveryMs: 20 })
    feed.start()
    await new Promise((r) => setTimeout(r, 60))
    feed.stop()
    expect(logs[0]).toBe("screen: the voice sees the front window (#3624)")
    expect(logs).toContain("screen: 0 frame(s), 0 bytes sent in the last minute")
  })
})

describe("composeFrame (#3624)", () => {
  it("makes nothing without sharp, or without a whole frame", async () => {
    expect(await composeFrame([frame(10)], async () => null)).toBeNull()
    expect(await composeFrame([])).toBeNull()
    const partOnly = frame(10, { area: { x: 0, y: 0, w: 10, h: 10 }, full: { w: 1600, h: 1000 } } as any)
    expect(await composeFrame([partOnly], async () => { throw new Error("not reached") })).toBeNull()
  })

  let sharp: any = null
  try { sharp = createRequire(import.meta.url)("sharp") } catch { /* optional dependency */ }

  it.skipIf(!sharp)("pastes the changed areas on the whole frame and shrinks it to 1280 px", async () => {
    const dir = mkdtempSync(join(tmpdir(), "feed-"))
    try {
      const whole = join(dir, "0.png"), part = join(dir, "1.png")
      writeFileSync(whole, await sharp({ create: { width: 2560, height: 1600, channels: 3, background: { r: 0, g: 0, b: 0 } } }).png().toBuffer())
      writeFileSync(part, await sharp({ create: { width: 200, height: 200, channels: 3, background: { r: 255, g: 255, b: 255 } } }).png().toBuffer())
      const jpeg = await composeFrame([
        { path: whole, width: 2560, height: 1600, ageMs: 900 } as Frame,
        { path: part, width: 200, height: 200, ageMs: 100, area: { x: 0, y: 0, w: 200, h: 200 }, full: { w: 2560, h: 1600 } } as any,
      ])
      const meta = await sharp(jpeg).metadata()
      expect(meta.format).toBe("jpeg")
      expect(Math.max(meta.width, meta.height)).toBe(FRAME_MAX_SIDE)
      // The pasted white area is at the top left, shrunk by half.
      const { data } = await sharp(jpeg).extract({ left: 10, top: 10, width: 1, height: 1 }).raw().toBuffer({ resolveWithObject: true })
      expect(data[0]).toBeGreaterThan(200)
    } finally { rmSync(dir, { recursive: true, force: true }) }
  })
})
