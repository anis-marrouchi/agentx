// Parakeet kept loaded, to hear a command while it is still being said (#3894).
//
// The Mac app's own tool (apps/mac-voice/Tools/LocalSTT) writes about a
// second of speech down in some 50 ms once its model is loaded. The first
// load after a restart can take most of a minute, a later one under a second
// (measured on an M2, 2026-12-28, #3894), so it starts when a talk opens,
// is never waited for, and ends after a few idle minutes. An older tool has
// no `serve`: it exits, one line says so, and commands wait for the pause.

import { spawn, type ChildProcess } from "child_process"
import { accessSync, constants, mkdtempSync, rmSync, writeFileSync } from "fs"
import { homedir, tmpdir } from "os"
import { join } from "path"
import { createInterface } from "readline"

/** The tool: AGENTX_VOICE_LOCAL, else the one in the installed app; null when neither is there. */
export function parakeetTool(env: NodeJS.ProcessEnv = process.env): string | null {
  const paths = env.AGENTX_VOICE_LOCAL ? [env.AGENTX_VOICE_LOCAL]
    : [homedir(), ""].map((d) => join(d || "/", "Applications/AgentX Voice.app/Contents/MacOS/agentx-voice-local"))
  for (const p of paths) try { accessSync(p, constants.X_OK); return p } catch { /* the next one */ }
  return null
}

const IDLE_MS = 10 * 60_000
/** A pass takes tens of ms: one this late is a stuck process. */
const PASS_MS = 5_000
const RETRY_MS = 5 * 60_000

interface Pass { file: string; done: (text: string) => void; fail: (e: Error) => void; timer: NodeJS.Timeout }

export class ParakeetWorker {
  private child: ChildProcess | null = null
  private dir = ""
  private loaded = false
  private count = 0
  private passes = new Map<string, Pass>()
  private idle: NodeJS.Timeout | undefined
  private failedAt = 0

  constructor(private readonly tool: string, private readonly log: (line: string) => void = () => {}, private readonly idleMs = IDLE_MS) {}

  /** The model is loaded: a pass answers at once. */
  get ready(): boolean { return this.loaded }

  /** Starts it unless it runs or failed a short while ago; never waits. */
  start(): void {
    this.rest()
    if (this.child || (this.failedAt && Date.now() - this.failedAt < RETRY_MS)) return
    const child = spawn(this.tool, ["serve"], { stdio: ["pipe", "pipe", "pipe"] })
    this.child = child
    this.dir = mkdtempSync(join(tmpdir(), "agentx-ahead-"))
    let err = ""
    child.stderr!.on("data", (d) => { err = (err + d).slice(-1024) })
    child.stdin!.on("error", () => { /* its exit says why */ })
    createInterface({ input: child.stdout! }).on("line", (l) => { if (this.child === child) this.line(l) })
    const gone = (why: string): void => {
      if (this.child !== child) return
      this.failedAt = Date.now()
      this.log(`[voice-ahead] Parakeet is not available, commands wait for the pause: ${why}`)
      this.end()
    }
    child.on("error", (e) => gone(e.message))
    // "close", not "exit": its last error line is in by then.
    child.on("close", (code) => gone(err.trim().split("\n").pop()?.slice(0, 200) || `it stopped (exit ${code}); an older AgentX Voice app has no "serve"`))
  }

  private line(l: string): void {
    let o: { event?: string; ms?: number; file?: string; text?: string; error?: string }
    try { o = JSON.parse(l) } catch { return }
    if (o.event === "loaded") {
      this.loaded = true
      this.failedAt = 0
      this.log(`[voice-ahead] Parakeet loaded in ${o.ms} ms`)
      return
    }
    const p = this.passes.get(o.file ?? "")
    if (!p) return
    this.settle(p)
    if (typeof o.text === "string") p.done(o.text)
    else p.fail(new Error(o.error ?? "no words"))
  }

  /** Writes a WAV down; it is on disk only for the pass. */
  hear(wav: Buffer): Promise<string> {
    this.rest()
    const child = this.child
    if (!child || !this.loaded) return Promise.reject(new Error("Parakeet is not loaded"))
    const file = join(this.dir, `${++this.count}.wav`)
    return new Promise((done, fail) => {
      const timer = setTimeout(() => child.kill("SIGKILL"), PASS_MS)
      const p: Pass = { file, done, fail, timer }
      this.passes.set(file, p)
      try {
        writeFileSync(file, wav, { mode: 0o600 })
        child.stdin!.write(`${file}\n`)
      } catch (e: any) { this.settle(p); fail(e) }
    })
  }

  private settle(p: Pass): void {
    clearTimeout(p.timer)
    this.passes.delete(p.file)
    rmSync(p.file, { force: true })
  }

  private rest(): void {
    clearTimeout(this.idle)
    this.idle = setTimeout(() => this.end(), this.idleMs)
    this.idle.unref?.()
  }

  /** Ends the process; start() runs a new one. */
  end(): void {
    clearTimeout(this.idle)
    const child = this.child
    this.child = null
    this.loaded = false
    for (const p of [...this.passes.values()]) { this.settle(p); p.fail(new Error("Parakeet stopped")) }
    if (this.dir) rmSync(this.dir, { recursive: true, force: true })
    this.dir = ""
    child?.kill()
  }
}

let shared: ParakeetWorker | null = null

/** The one worker on this daemon; null when the tool is not here. */
export function parakeetWorker(log: (line: string) => void): ParakeetWorker | null {
  if (shared) return shared
  const tool = parakeetTool()
  return tool ? (shared = new ParakeetWorker(tool, log)) : null
}
