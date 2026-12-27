// whisper.cpp as the talk's ears (#3855). The Python MLX worker holds
// about 1.7 GB (peak 2.4 GB) while loaded; whisper-server with the q5_0
// large-v3-turbo model holds about 660 MB, and answers a short turn in
// about 2.7 s warm (measured on the Mac, 2026-12-26, #3855). It starts on
// the first turn, ends after a few idle minutes (the model is freed with
// the process), and starts again on the next turn. MLX stays a setting.

import { spawn, type ChildProcess } from "child_process"
import { accessSync, constants, readFileSync } from "fs"
import { createServer } from "net"
import { delimiter, dirname, join } from "path"
import { homedir } from "os"
import { findBinary } from "./transcribe"

/** The whisper-server program and the model file, or null when either is
 *  missing or AGENTX_WHISPER_CPP=0. */
export function whisperCppFiles(env: NodeJS.ProcessEnv = process.env): { server: string; model: string } | null {
  if (env.AGENTX_WHISPER_CPP === "0") return null
  const server = findBinary("whisper-server", env.AGENTX_WHISPER_SERVER)
  const model = env.AGENTX_WHISPER_CPP_MODEL || join(homedir(), ".cache", "whisper.cpp", "ggml-large-v3-turbo-q5_0.bin")
  try { accessSync(model, constants.R_OK) } catch { return null }
  return server ? { server, model } : null
}

/** The speech detector's model file (Silero, 0.9 MB), or null when it is
 *  missing or AGENTX_WHISPER_CPP_VAD=0. */
export function whisperCppVad(env: NodeJS.ProcessEnv = process.env): string | null {
  if (env.AGENTX_WHISPER_CPP_VAD === "0") return null
  const file = env.AGENTX_WHISPER_CPP_VAD || join(homedir(), ".cache", "whisper.cpp", "ggml-silero-v5.1.2.bin")
  try { accessSync(file, constants.R_OK); return file } catch { return null }
}

/** What whisper-server is started with. Given silence or room noise, Whisper
 *  makes up words ("you", subtitle credits); with the speech detector it
 *  writes only the parts with speech, and nothing for the rest (#3855). With
 *  its own margins (30 ms, 0.5) it cut the first word off a French sentence;
 *  400 ms and 0.35 kept it, and silence and noise still came back empty. */
export const serverArgs = (model: string, port: number, vad: string | null): string[] => [
  "-m", model, "--host", "127.0.0.1", "--port", String(port), "-l", "auto", "-t", "4", "--convert", "-nt",
  ...(vad ? ["--vad", "-vm", vad, "-vp", "400", "-vt", "0.35", "-sns"] : []),
]

/** Minutes of quiet after which it ends (AGENTX_WHISPER_CPP_IDLE_MIN); 0 keeps it. */
export function cppIdleMs(env: NodeJS.ProcessEnv = process.env): number {
  const v = env.AGENTX_WHISPER_CPP_IDLE_MIN
  return (v?.trim() && Number(v) >= 0 ? Number(v) : 2) * 60_000
}

/** The words of a whisper.cpp answer on one line: it breaks lines between segments. */
export const oneLine = (text: string): string => text.replace(/\s*[\r\n]+\s*/g, " ").trim()

const freePort = (): Promise<number> => new Promise((resolve, reject) => {
  const s = createServer()
  s.on("error", reject)
  s.listen(0, "127.0.0.1", () => { const p = (s.address() as { port: number }).port; s.close(() => resolve(p)) })
})

export class WhisperCppWorker {
  private child: ChildProcess | null = null
  private ready: Promise<number> | null = null
  private busy = 0
  private idle: NodeJS.Timeout | undefined
  /** When it failed (Date.now()), 0 while it works. */
  failedAt = 0
  private dead: Error | null = null

  constructor(
    private readonly files: { server: string; model: string },
    private readonly ffmpeg: string,
    private readonly idleMs = cppIdleMs(),
    private readonly loadMs = 60_000,
  ) {}

  get failed(): boolean { return this.dead !== null }
  /** Whether the server process is running. */
  get running(): boolean { return this.child !== null }

  /** Starts the server unless it runs; resolves with its port. */
  start(): Promise<number> {
    if (this.dead) return Promise.reject(this.dead)
    clearTimeout(this.idle)
    if (this.ready) { this.rest(); return this.ready }
    this.ready = this.launch()
    this.ready.catch(() => {})
    return this.ready
  }

  private async launch(): Promise<number> {
    const port = await freePort()
    const env = { ...process.env, PATH: `${dirname(this.ffmpeg)}${delimiter}${process.env.PATH ?? ""}` }
    const child = spawn(this.files.server, serverArgs(this.files.model, port, whisperCppVad()), { env, stdio: ["ignore", "ignore", "pipe"] })
    this.child = child
    let err = ""
    child.stderr!.on("data", (d) => { err = (err + d).slice(-2048) })
    let exited = false
    child.on("exit", (code) => {
      exited = true
      if (this.child !== child) return // ended by end()
      this.child = null; this.ready = null
      this.fail(new Error(`whisper-server stopped (exit ${code}): ${err.trim().split("\n").pop()?.slice(0, 160) ?? ""}`))
    })
    child.on("error", (e) => { exited = true; if (this.child === child) { this.child = null; this.ready = null; this.fail(new Error(`whisper-server did not start (${e.message})`)) } })
    const until = Date.now() + this.loadMs
    while (!exited) {
      try {
        const r = await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(2000) })
        await r.arrayBuffer()
        this.rest()
        return port
      } catch { await new Promise((r) => setTimeout(r, 150)) }
      if (Date.now() > until) { child.kill("SIGKILL"); throw this.fail(new Error(`whisper-server took over ${this.loadMs / 1000} s to load`)) }
    }
    throw this.dead ?? new Error("whisper-server stopped")
  }

  /** Writes one audio file down. */
  async transcribe(path: string, signal?: AbortSignal, language?: string): Promise<string> {
    this.busy++
    try {
      const port = await this.start()
      if (signal?.aborted) throw new Error("stopped")
      const fd = new FormData()
      fd.set("file", new Blob([readFileSync(path)], { type: "audio/wav" }), "turn.wav")
      fd.set("response_format", "json")
      fd.set("temperature", "0.0")
      if (language && language !== "auto") fd.set("language", language)
      const r = await fetch(`http://127.0.0.1:${port}/inference`, { method: "POST", body: fd, signal: signal ?? AbortSignal.timeout(120_000) })
      if (!r.ok) throw new Error(`whisper.cpp ${r.status}: ${(await r.text().catch(() => "")).slice(0, 160)}`)
      const j = await r.json() as { text?: unknown; error?: unknown }
      if (typeof j.text !== "string") throw new Error(`whisper.cpp: ${String(j.error ?? "no words")}`)
      return oneLine(j.text)
    } finally { this.busy--; this.rest() }
  }

  private rest(): void {
    clearTimeout(this.idle)
    if (this.busy || !this.child || !this.idleMs) return
    this.idle = setTimeout(() => this.end(), this.idleMs)
    this.idle.unref?.()
  }

  /** Ends the process, not a failure: start() runs a new one. */
  end(): void {
    clearTimeout(this.idle)
    const child = this.child
    this.child = null; this.ready = null
    child?.kill()
  }

  stop(): void { this.end(); this.fail(new Error("whisper.cpp was stopped")) }

  private fail(e: Error): Error {
    if (!this.dead) { this.dead = e; this.failedAt = Date.now() }
    return this.dead
  }
}

const RETRY_MS = 5 * 60_000
let shared: WhisperCppWorker | null = null

/** The one worker on this daemon; null when whisper.cpp is not here, or
 *  under the test runner unless AGENTX_WHISPER_CPP=1. A failed one is tried
 *  again after a while. Unlike the MLX worker it is not started ahead of the
 *  first word: it costs nothing until a turn needs it. */
export function whisperCppWorker(ffmpeg: string, env: NodeJS.ProcessEnv = process.env): WhisperCppWorker | null {
  if (env.VITEST && env.AGENTX_WHISPER_CPP !== "1") return null
  if (shared?.failed) {
    if (Date.now() - shared.failedAt < RETRY_MS) return null
    shared = null
  }
  if (!shared) {
    const files = whisperCppFiles(env)
    if (!files) return null
    shared = new WhisperCppWorker(files, ffmpeg)
  }
  return shared
}
