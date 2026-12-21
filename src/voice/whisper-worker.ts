// A Whisper that stays loaded (#3612). The mlx_whisper command loads its
// model on every call: 5 to 8 s per talk turn on an M2 for "scroll down",
// most of it the model load. This keeps one Python process per model, with
// the model loaded once, and hands it one file at a time over stdin/stdout
// (one JSON line each way). Warm, the same turn takes about 0.2 s (base)
// to 1.9 s (large-v3-turbo) (measured 2026-12-20, #3612).
//
// It starts with the talk, so the model is ready by the first word. A
// worker that fails to start or dies is not retried for this talk; the
// caller falls back to the command, which still works.
//
// It ends after a few idle minutes, and starts afresh when it grows past a
// size limit (#3694); never while a turn waits. The next turn starts it
// again. Its size is the macOS memory footprint: idle, its RSS reads 5 MB
// while it still holds 1.8 GB, most of it in swap.

import { spawn, type ChildProcessWithoutNullStreams } from "child_process"
import { readFileSync } from "fs"
import { delimiter, dirname } from "path"

/** The Whisper models the talk can pick (Settings › Voice › speech to
 *  text › This computer). Smaller is faster and less exact. */
export const MLX_MODELS: Record<string, { repo: string; label: string; detail: string }> = {
  "mlx-whisper": { repo: "mlx-community/whisper-large-v3-turbo", label: "Whisper", detail: "all languages, about 2 s a turn" },
  "mlx-whisper-small": { repo: "mlx-community/whisper-small-mlx", label: "Whisper small", detail: "faster, about 0.5 s a turn" },
  "mlx-whisper-base": { repo: "mlx-community/whisper-base-mlx", label: "Whisper base", detail: "fastest, about 0.2 s a turn; less exact" },
}

/** The Hugging Face repo for a picked model; AGENTX_MLX_MODEL still wins. */
export function mlxRepo(model?: string, env: NodeJS.ProcessEnv = process.env): string {
  return env.AGENTX_MLX_MODEL || MLX_MODELS[model ?? ""]?.repo || MLX_MODELS["mlx-whisper"].repo
}

/** The Python behind an mlx_whisper script (its #! line), or null when the
 *  script is not a Python one (a wrapper): then only the command is used. */
export function scriptPython(bin: string, read: (p: string) => string = (p) => readFileSync(p, "utf8").slice(0, 512)): string | null {
  try {
    const first = read(bin).split("\n")[0]
    const m = /^#!\s*(\S*python[0-9.]*)\s*$/.exec(first)
    return m ? m[1] : null
  } catch { return null }
}

/** When the loaded Whisper ends (#3694). 0 turns a limit off. */
export interface WorkerLimits { idleMs: number; maxMb: number }

/** AGENTX_MLX_WORKER_IDLE_MIN (minutes) and AGENTX_MLX_WORKER_MAX_MB. */
export function workerLimits(env: NodeJS.ProcessEnv = process.env): WorkerLimits {
  const num = (v: string | undefined, or: number): number => (v?.trim() && Number(v) >= 0 ? Number(v) : or)
  return { idleMs: num(env.AGENTX_MLX_WORKER_IDLE_MIN, 5) * 60_000, maxMb: num(env.AGENTX_MLX_WORKER_MAX_MB, 4096) }
}

// Any print from the library goes to stderr; stdout carries only answers.
// MLX keeps freed buffers for reuse, more with each new clip length, so the
// cache is cleared after each answer.
const WORKER_PY = `
import sys, os, json, ctypes
def footprint_mb():
    try:
        info = (ctypes.c_uint64 * 32)()
        if ctypes.CDLL("/usr/lib/libproc.dylib").proc_pid_rusage(os.getpid(), 0, ctypes.byref(info)) == 0:
            return info[9] >> 20  # rusage_info_v0.ri_phys_footprint
    except Exception:
        pass  # not macOS: no size, so no size limit
    return 0
out = os.fdopen(os.dup(1), "w")
os.dup2(2, 1)
import mlx.core as mx
import mlx_whisper
from mlx_whisper.transcribe import ModelHolder
repo = sys.argv[1]
ModelHolder.get_model(repo, mx.float16)
out.write(json.dumps({"ready": True}) + "\\n"); out.flush()
for line in sys.stdin:
    req = {}
    try:
        req = json.loads(line)
        r = mlx_whisper.transcribe(req["path"], path_or_hf_repo=repo)
        res = {"id": req["id"], "text": str(r.get("text", "")).strip()}
    except Exception as e:
        res = {"id": req.get("id"), "error": str(e)[:160]}
    mx.clear_cache()
    res["mb"] = footprint_mb()
    out.write(json.dumps(res) + "\\n"); out.flush()
`

type Pending = { resolve: (t: string) => void; reject: (e: Error) => void }
export type Spawner = (cmd: string, args: string[], env: NodeJS.ProcessEnv) => ChildProcessWithoutNullStreams

export class WhisperWorker {
  private child: ChildProcessWithoutNullStreams | null = null
  private ready: Promise<void> | null = null
  private dead: Error | null = null
  /** When it failed (Date.now()), 0 while it works. */
  failedAt = 0
  private pending = new Map<number, Pending>()
  private nextId = 1
  /** Turns being written down, those waiting for the model included. */
  private busy = 0
  private loaded = false
  /** Its size at the last answer, in MB. */
  private mb = 0
  private idle: NodeJS.Timeout | undefined

  constructor(
    readonly python: string,
    readonly repo: string,
    private readonly ffmpeg: string,
    private readonly spawner: Spawner = (cmd, args, env) => spawn(cmd, args, { env, stdio: ["pipe", "pipe", "pipe"] }),
    private readonly loadMs = 120_000,
    private readonly limits: WorkerLimits = workerLimits(),
  ) {}

  /** Starts the process and loads the model, unless it is running. */
  start(): Promise<void> {
    if (this.dead) return Promise.reject(this.dead)
    if (this.ready) { this.rest(); return this.ready }
    this.ready = new Promise<void>((resolve, reject) => {
      const env = { ...process.env, PATH: `${dirname(this.ffmpeg)}${delimiter}${process.env.PATH ?? ""}` }
      let child: ChildProcessWithoutNullStreams
      try { child = this.spawner(this.python, ["-c", WORKER_PY, this.repo], env) } catch (e: any) { return reject(this.fail(e)) }
      this.child = child
      const limit = setTimeout(() => { reject(this.fail(new Error(`Whisper took over ${this.loadMs / 1000} s to load`))); child.kill("SIGKILL") }, this.loadMs)
      limit.unref?.()
      let err = ""
      let buf = ""
      child.stderr.on("data", (d) => { err = (err + d).slice(-2048) })
      child.stdout.on("data", (d) => {
        if (this.child !== child) return // ended by rest()
        buf += d
        for (let i = buf.indexOf("\n"); i >= 0; i = buf.indexOf("\n")) {
          const line = buf.slice(0, i)
          buf = buf.slice(i + 1)
          let msg: any
          try { msg = JSON.parse(line) } catch { continue }
          if (msg.ready) { clearTimeout(limit); this.loaded = true; resolve(); this.rest(); continue }
          if (typeof msg.mb === "number") this.mb = msg.mb
          const p = this.pending.get(msg.id)
          // A stopped turn's late answer still tells the size.
          if (!p) { this.rest(); if (this.child !== child) return; continue }
          this.pending.delete(msg.id)
          if (typeof msg.text === "string") p.resolve(msg.text)
          else p.reject(new Error(`Whisper: ${String(msg.error ?? "no words")}`))
        }
      })
      const gone = (why: string): void => {
        clearTimeout(limit)
        if (this.child !== child) return // ended by rest()
        const e = this.fail(new Error(`${why}: ${err.trim().split("\n").pop()?.slice(0, 160) ?? ""}`))
        reject(e)
      }
      child.on("error", (e) => gone(`Whisper did not start (${e.message})`))
      child.on("exit", (code) => gone(`Whisper stopped (exit ${code})`))
      // The daemon may exit without waiting for it.
      ;(child as any).unref?.()
      ;(child.stdin as any).unref?.(); (child.stdout as any).unref?.(); (child.stderr as any).unref?.()
    })
    this.ready.catch(() => {})
    return this.ready
  }

  /** Whether it failed; a failed worker is not used again. */
  get failed(): boolean { return this.dead !== null }

  /** Requests waiting for an answer (the soak checks this stays flat). */
  get waiting(): number { return this.pending.size }

  /** Writes one file down. A stopped turn drops its answer; the worker
   *  carries on with the next. */
  async transcribe(path: string, signal?: AbortSignal): Promise<string> {
    this.busy++
    try { return await this.ask(path, signal) } finally { this.busy--; this.rest() }
  }

  private async ask(path: string, signal?: AbortSignal): Promise<string> {
    await this.start()
    if (this.dead) throw this.dead
    if (signal?.aborted) throw new Error("stopped")
    const id = this.nextId++
    return new Promise<string>((resolve, reject) => {
      const stop = (): void => { this.pending.delete(id); reject(new Error("stopped")) }
      signal?.addEventListener("abort", stop, { once: true })
      const done = (): void => signal?.removeEventListener("abort", stop)
      this.pending.set(id, { resolve: (t) => { done(); resolve(t) }, reject: (e) => { done(); reject(e) } })
      this.child!.stdin.write(JSON.stringify({ id, path }) + "\n")
    })
  }

  /** With no turn waiting: too big, it starts afresh now, so the next turn
   *  finds the model loaded; else it ends after the idle time. */
  private rest(): void {
    clearTimeout(this.idle)
    if (this.busy || !this.loaded || this.dead) return
    const { idleMs, maxMb } = this.limits
    if (maxMb && this.mb > maxMb) {
      this.end()
      this.start().catch(() => {}) // the next turn sees the failure
    } else if (idleMs) {
      this.idle = setTimeout(() => this.end(), idleMs)
      this.idle.unref?.()
    }
  }

  /** Ends the process; not a failure, start() runs a new one. */
  private end(): void {
    const child = this.child
    this.child = null; this.ready = null; this.loaded = false; this.mb = 0
    child?.kill()
  }

  stop(): void {
    clearTimeout(this.idle)
    this.child?.kill()
    this.fail(new Error("Whisper was stopped"))
  }

  private fail(e: Error): Error {
    if (!this.dead) { this.dead = e; this.failedAt = Date.now() }
    for (const p of this.pending.values()) p.reject(e)
    this.pending.clear()
    return this.dead
  }
}

const RETRY_MS = 5 * 60_000

// One worker per Python and model, shared by every talk on this daemon.
const workers = new Map<string, WhisperWorker>()

/** The running worker for this model, started when missing; null when
 *  the mlx_whisper here is not a Python script or AGENTX_MLX_WORKER=0
 *  (and under the test runner, unless AGENTX_MLX_WORKER=1). */
export function whisperWorker(bin: string, ffmpeg: string, model?: string, env: NodeJS.ProcessEnv = process.env): WhisperWorker | null {
  if (env.AGENTX_MLX_WORKER === "0" || (env.VITEST && env.AGENTX_MLX_WORKER !== "1")) return null
  const python = scriptPython(bin)
  if (!python) return null
  const repo = mlxRepo(model, env)
  const key = `${python}\0${repo}`
  let w = workers.get(key)
  // A failed worker is tried again after a while, not on every turn.
  if (w?.failed) {
    if (Date.now() - w.failedAt < RETRY_MS) return null
    workers.delete(key); w = undefined
  }
  if (!w) {
    // One model loaded at a time: a model switch frees the old one.
    for (const [k, old] of workers) { old.stop(); workers.delete(k) }
    w = new WhisperWorker(python, repo, ffmpeg, undefined, undefined, workerLimits(env))
    workers.set(key, w)
  }
  // Also after an idle end: a new talk finds the model loading.
  w.start().catch(() => {})
  return w
}
