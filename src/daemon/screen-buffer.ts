import { spawn, type ChildProcess } from "child_process"
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { createInterface } from "readline"
import { regionArgs, resolveRegion } from "@/computer-use/capture"
import type { ScreenSettings } from "@/computer-use/capture-settings"
import { isExcludedApp } from "@/voice/safety"

// The daemon's short memory of the screen (agentx.json `screen.buffer`).
//
// When enabled, one AgentX Helper `buffer` process samples a region into
// an in-memory ring. An agent that arrives after the moment — the banner
// has already gone — asks for the recent frames, and only then are they
// written out, to a fresh private temp directory. Off by default, and
// nothing is kept on disk while it runs: a dump is removed once it is
// older than DUMP_TTL_MS, and all of them when the buffer stops.
//
// The helper ends when its stdin closes, so it never outlives the daemon.

export interface RecentFrames {
  /** A stream's frames (#3458) are JPEGs: the first whole, each later one
   *  only the `area` that changed, in pixels of the `full` frame. */
  frames: Array<{
    path: string; ageMs: number; width: number; height: number
    area?: { x: number; y: number; w: number; h: number }
    full?: { w: number; h: number }
  }>
  region: { x: number; y: number; width: number; height: number }
  /** The private temp directory the frames were written to. */
  dir?: string
}

export interface StreamOptions {
  fps?: number
  /** The session ends by itself after this many seconds. */
  limitSeconds?: number
  /** How many seconds of changed frames stay in memory. */
  keepSeconds?: number
  maxPixels?: number
  threshold?: number
  /** Apps never streamed (Notes, Messages, Mail and `voice.excludedApps`):
   *  the asked name is refused here, the app it resolves to by the helper,
   *  both before any frame is captured. */
  refuse?: string[]
}

/** A stream refused because the app is private: the API answers 403. */
export class PrivateAppError extends Error {}

export interface StreamSession {
  app: string
  fps: number
  startedAt: number
  endsAt: number
  region: { x: number; y: number; width: number; height: number }
}

export const STREAM_DEFAULTS = { fps: 4, limitSeconds: 120, keepSeconds: 10, maxPixels: 300_000, threshold: 0.015 }
export const STREAM_MAX_LIMIT_SECONDS = 600

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Number.isFinite(n) ? n : lo))

/** Long enough for an agent to open the frames it asked for. */
export const DUMP_TTL_MS = 10 * 60_000
const DUMP_PREFIX = "agentx-screen-"

export class ScreenBuffer {
  private child: ChildProcess | null = null
  private running: string | null = null
  private waiting: Array<(line: string) => void> = []
  private dumps: string[] = []
  private session: StreamSession | null = null
  private limit: NodeJS.Timeout | null = null

  constructor(
    /** Resolved when the buffer starts, so installing the helper later works. */
    private readonly helper: () => string | null,
    private readonly log: (m: string) => void,
    private readonly deps: { spawn?: typeof spawn; platform?: NodeJS.Platform; now?: () => number; tmp?: string } = {},
  ) {}

  get active(): boolean { return this.child !== null }

  /** Start, restart or stop the helper so it matches the settings. */
  configure(settings: ScreenSettings): void {
    const b = settings.buffer
    const want = b.enabled && (this.deps.platform ?? process.platform) === "darwin"
    const key = want ? JSON.stringify([b, settings.regions[b.region] ?? null, settings.changeThreshold]) : null
    if (key === this.running) return
    this.stop()
    if (!key) return
    const helper = this.helper()
    if (!helper || !existsSync(helper)) {
      this.log("[screen] buffer enabled but AgentX Helper is not installed — run agentx desktop install")
      return
    }
    let region
    try { region = resolveRegion(b.region, settings) } catch (e: any) {
      this.log(`[screen] buffer not started: ${e.message}`)
      return
    }
    this.launch(helper, [
      "buffer", ...regionArgs(region),
      "--fps", String(b.fps), "--seconds", String(b.seconds),
      "--max-pixels", String(b.maxPixels), "--threshold", String(settings.changeThreshold),
    ], key, "buffer")
    this.log(`[screen] buffer on: ${b.region}, ${b.seconds}s at ${b.fps} fps`)
  }

  /** Spawn the helper and wire its line protocol. */
  private launch(helper: string, args: string[], key: string, label: string): ChildProcess {
    const child = (this.deps.spawn ?? spawn)(helper, args, { stdio: ["pipe", "pipe", "ignore"] })
    this.child = child
    this.running = key
    createInterface({ input: child.stdout! }).on("line", (line) => this.waiting.shift()?.(line))
    // A helper that dies leaves a broken pipe; neither may take the
    // daemon down with it.
    child.stdin?.on("error", () => { /* reported by exit */ })
    const ended = (why: string) => {
      if (this.child !== child) return
      this.log(`[screen] ${label} helper stopped (${why})`)
      this.clearSession()
      this.child = null
      this.running = null
      for (const w of this.waiting.splice(0)) w(JSON.stringify({ ok: false, error: `${label} stopped` }))
    }
    child.on("error", (e) => ended(e.message))
    child.on("exit", (code) => ended(code === null ? "signal" : `exit ${code}`))
    return child
  }

  /** The live stream session, if one is open (#3458). */
  get stream(): StreamSession | null { return this.session }

  /**
   * Watch one app live (#3458): one ScreenCaptureKit stream of its windows
   * only, cropped to them, kept in memory like the buffer and read with
   * recent(). It ends by itself after `limitSeconds`, so nothing is
   * captured once the talk that asked for it has moved on.
   */
  startStream(app: string, opts: StreamOptions = {}, timeoutMs = 10_000): Promise<StreamSession> {
    if ((this.deps.platform ?? process.platform) !== "darwin") return Promise.reject(new Error("live screen streaming needs macOS"))
    const helper = this.helper()
    if (!helper || !existsSync(helper)) return Promise.reject(new Error("AgentX Helper is not installed — run agentx desktop install"))
    const refuse = (opts.refuse ?? []).map((x) => x.replace(/,/g, " ").trim()).filter(Boolean)
    if (isExcludedApp(app, refuse)) return Promise.reject(new PrivateAppError(`${app} is private: it is never watched.`))
    const fps = clamp(opts.fps ?? STREAM_DEFAULTS.fps, 0.5, 10)
    const limitSeconds = clamp(opts.limitSeconds ?? STREAM_DEFAULTS.limitSeconds, 5, STREAM_MAX_LIMIT_SECONDS)
    this.stop()
    const child = this.launch(helper, [
      "stream", "--app", app, "--fps", String(fps), "--seconds", String(opts.keepSeconds ?? STREAM_DEFAULTS.keepSeconds),
      "--max-pixels", String(opts.maxPixels ?? STREAM_DEFAULTS.maxPixels), "--threshold", String(opts.threshold ?? STREAM_DEFAULTS.threshold),
      ...(refuse.length ? ["--refuse", refuse.join(",")] : []),
    ], `stream:${app}`, "stream")
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting = this.waiting.filter((w) => w !== answer)
        if (this.child === child) this.stop()
        reject(new Error("the stream did not start"))
      }, timeoutMs)
      const answer = (line: string) => {
        clearTimeout(timer)
        let res: any
        try { res = JSON.parse(line) } catch { res = { ok: false, error: "unreadable reply" } }
        if (!res.ok || !res.started) {
          if (this.child === child) this.stop()
          const why = res.error ?? "the stream did not start"
          return reject(/ is private:/.test(why) ? new PrivateAppError(why) : new Error(why))
        }
        const now = (this.deps.now ?? Date.now)()
        this.session = {
          app, fps, startedAt: now, endsAt: now + limitSeconds * 1000,
          region: { x: res.region.x, y: res.region.y, width: res.region.w, height: res.region.h },
        }
        this.limit = setTimeout(() => {
          if (this.child !== child) return
          this.log(`[screen] stream of ${app} ended: time limit (${limitSeconds}s)`)
          this.stop()
        }, limitSeconds * 1000)
        this.limit.unref?.()
        this.log(`[screen] stream on: ${app} at ${fps} fps for up to ${limitSeconds}s`)
        resolve(this.session)
      }
      this.waiting.push(answer)
    })
  }

  private clearSession(): void {
    if (this.limit) clearTimeout(this.limit)
    this.limit = null
    this.session = null
  }

  stop(): void {
    this.clearSession()
    const child = this.child
    this.child = null
    this.running = null
    if (child) child.stdin?.end()
    for (const w of this.waiting.splice(0)) w(JSON.stringify({ ok: false, error: "buffer stopped" }))
    for (const dir of this.dumps.splice(0)) rmSync(dir, { recursive: true, force: true })
  }

  /** Write the frames from the last `seconds` to a new private directory. */
  recent(seconds: number, timeoutMs = 10_000): Promise<RecentFrames> {
    const child = this.child
    if (!child?.stdin) return Promise.reject(new Error("screen buffer is off — enable screen.buffer in agentx.json"))
    this.prune()
    const dir = mkdtempSync(join(this.deps.tmp ?? tmpdir(), DUMP_PREFIX))
    this.dumps.push(dir)
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting = this.waiting.filter((w) => w !== answer)
        reject(new Error("screen buffer did not answer"))
      }, timeoutMs)
      const answer = (line: string) => {
        clearTimeout(timer)
        let res: any
        try { res = JSON.parse(line) } catch { return reject(new Error("screen buffer sent an unreadable reply")) }
        if (!res.ok) return reject(new Error(res.error ?? "screen buffer failed"))
        resolve({ frames: res.frames, region: { x: res.region.x, y: res.region.y, width: res.region.w, height: res.region.h }, dir })
      }
      this.waiting.push(answer)
      child.stdin!.write(`dump ${seconds} ${dir}\n`)
    })
  }

  /** Remove a dump once its frames were read (#3687): a reader that is done
   *  with it does not leave it to the TTL sweep. */
  release(dump: Pick<RecentFrames, "dir">): void {
    const dir = dump.dir
    if (!dir || !this.dumps.includes(dir)) return
    this.dumps = this.dumps.filter((d) => d !== dir)
    rmSync(dir, { recursive: true, force: true })
  }

  /** Remove dumps older than DUMP_TTL_MS: frames leave memory only for as
   *  long as an agent needs to read them. */
  private prune(): void {
    const now = (this.deps.now ?? Date.now)()
    this.dumps = this.dumps.filter((dir) => {
      let age = Infinity
      try { age = now - statSync(dir).mtimeMs } catch { return false }
      if (age <= DUMP_TTL_MS) return true
      rmSync(dir, { recursive: true, force: true })
      return false
    })
  }
}

/** Dumps a previous daemon left behind (it crashed before stop()). */
export function sweepStaleDumps(tmp = tmpdir(), now = Date.now()): number {
  let removed = 0
  let names: string[] = []
  try { names = readdirSync(tmp) } catch { return 0 }
  for (const name of names) {
    if (!name.startsWith(DUMP_PREFIX)) continue
    const dir = join(tmp, name)
    try {
      if (now - statSync(dir).mtimeMs <= DUMP_TTL_MS) continue
      rmSync(dir, { recursive: true, force: true })
      removed++
    } catch { /* gone already */ }
  }
  return removed
}
