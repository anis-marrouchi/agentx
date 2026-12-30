// TinyASR: speech to text on this computer, one small model per language
// (#3908). Code and models: github.com/dkaraush/tinyasr, Apache-2.0; its
// speech filter is Silero's, MIT. The files are pinned to one commit and
// checked by size and hash. They are downloaded only when a person picks an
// engine for a language in Settings > Voice, never by an update or by a
// recording. The work runs in a process of its own (tinyasr-child.mjs) that
// ends after a few idle minutes.

import { spawn, type ChildProcess } from "child_process"
import { createHash } from "crypto"
import { createWriteStream, mkdtempSync, rmSync, statSync } from "fs"
import { mkdir, rename, rm } from "fs/promises"
import { homedir, tmpdir } from "os"
import { join } from "path"
import { createInterface } from "readline"
import { once } from "events"

export const STT_LANGUAGES = ["ar", "fr", "en"] as const
export type SttLanguage = (typeof STT_LANGUAGES)[number]

interface PinnedFile { name: string; path: string; bytes: number; sha256: string }

const COMMIT = "c2e03f26442ab2e4b9e14c3919a85eede2f86d84"
const SOURCE = `https://raw.githubusercontent.com/dkaraush/tinyasr/${COMMIT}/`
const pin = (path: string, bytes: number, sha256: string): PinnedFile => ({ name: path.split("/").pop()!, path, bytes, sha256 })

/** What telling the language needs: the program, the speech filter, the detector. */
const DETECTOR: readonly PinnedFile[] = [
  pin("web/tinyasr-relaxed.wasm", 881201, "02f5b68c069a71596817992adfdfeb1657e979b39fdb9463c48ecbef7acf1e1d"),
  pin("models/silero_vad.onnx.gz", 1936861, "4f4fd094f7d05a852d037c5c190c91fd2c0b87047f4f788da63ad7322e7fbc13"),
  pin("models/tinylid.bin.gz", 3878012, "3c5a84e8ef21c8245f07a9fe1f3ea2c0bf1366b2a2db7ecc26668d491ecf8e79"),
]
const MODELS: Record<SttLanguage, PinnedFile> = {
  ar: pin("models/ar.tzf.gz", 31288207, "5fe1ead077de58c3ad899b9ca8f25bf64797872ca8f8a380d41a8ed927e8cbb4"),
  fr: pin("models/fr-de.tzf.gz", 32274593, "bad824503ae2250abab9004e36e863746e540209e01200a2294314e185a6b226"),
  en: pin("models/en-ru-uk.tzf.gz", 33400935, "5215d4e6c90b9c119f1267862d83833ba5b6ea9c28c5df4ebefe4265e26f2f53"),
}

/** Below this the detector is not sure enough to leave the main setting.
 *  Clear one-language clips scored 0.90 to 0.96 (#3908); 0.7 itself is a
 *  careful guess, not a measured limit. */
export const SURE = 0.7

export const tinyasrDir = (env: NodeJS.ProcessEnv = process.env): string =>
  env.AGENTX_TINYASR_DIR || join(homedir(), ".cache", "tinyasr", COMMIT.slice(0, 12))

const present = (f: PinnedFile, dir: string): boolean => {
  try { return statSync(join(dir, f.name)).size === f.bytes } catch { return false }
}

/** The files still to download: the detector's, and one language's model. */
const missing = (dir: string, language?: SttLanguage): PinnedFile[] =>
  [...DETECTOR, ...(language ? [MODELS[language]] : [])].filter((f) => !present(f, dir))

const bytesOf = (files: PinnedFile[]) => files.reduce((n, f) => n + f.bytes, 0)

export interface TinyasrHost {
  /** The language detector's files are here. */
  detector: boolean
  /** The languages whose model is here too. */
  languages: SttLanguage[]
}

export function tinyasrHost(dir = tinyasrDir()): TinyasrHost {
  const detector = !missing(dir).length
  return { detector, languages: detector ? STT_LANGUAGES.filter((l) => present(MODELS[l], dir)) : [] }
}

// --- Download ---

export interface TinyasrDownload { done: number; total: number; running: boolean; error?: string }
let download: TinyasrDownload | null = null
let queue: Promise<void> = Promise.resolve()

export interface TinyasrFiles {
  /** Bytes still to download for any language choice other than the main setting. */
  detector: number
  /** Bytes still to download for TinyASR in each language, the detector's included. */
  languages: Record<SttLanguage, number>
  download: TinyasrDownload | null
}

/** What Settings shows: sizes before a download, and how one is going. */
export function tinyasrFiles(dir = tinyasrDir()): TinyasrFiles {
  return {
    detector: bytesOf(missing(dir)),
    languages: Object.fromEntries(STT_LANGUAGES.map((l) => [l, bytesOf(missing(dir, l))])) as Record<SttLanguage, number>,
    download: download && { ...download },
  }
}

/** Downloads what is missing, in the background; tinyasrFiles() follows it.
 *  A second call while one runs waits its turn. */
export function downloadTinyasr(language?: SttLanguage, dir = tinyasrDir(), get: typeof fetch = fetch): Promise<void> {
  const total = bytesOf(missing(dir, language))
  if (!total) return queue
  if (download?.running) download.total += total
  else download = { done: 0, total, running: true }
  const mine = download
  queue = queue.then(async () => {
    try {
      await mkdir(dir, { recursive: true })
      // Asked again: the download before this one may have brought some.
      const files = missing(dir, language)
      mine.total -= total - bytesOf(files)
      for (const f of files) await fetchFile(f, dir, get, (n) => { mine.done += n })
    } catch (e: any) {
      mine.error = String(e?.message ?? e).slice(0, 200)
    }
  })
  const last = queue
  void last.then(() => { if (queue === last) mine.running = false })
  return last
}

const STALL_MS = 60_000

/** One file, to `.part` first: only a complete and correct one gets its name. */
async function fetchFile(f: PinnedFile, dir: string, get: typeof fetch, got: (bytes: number) => void): Promise<void> {
  const part = join(dir, `${f.name}.part`)
  const stop = new AbortController()
  let stall = setTimeout(() => stop.abort(), STALL_MS)
  let out: ReturnType<typeof createWriteStream> | undefined
  try {
    const r = await get(SOURCE + f.path, { signal: stop.signal })
    if (!r.ok || !r.body) throw new Error(`the download answered ${r.status}`)
    out = createWriteStream(part)
    const file = out
    const failed = once(file, "error").then(([e]) => { throw e })
    failed.catch(() => {})
    const hash = createHash("sha256")
    let size = 0
    for await (const chunk of r.body as unknown as AsyncIterable<Uint8Array>) {
      clearTimeout(stall)
      stall = setTimeout(() => stop.abort(), STALL_MS)
      size += chunk.length
      if (size > f.bytes) { out.destroy(); throw new Error(`${f.name} is larger than expected`) }
      hash.update(chunk)
      if (!out.write(chunk)) await Promise.race([once(out, "drain"), failed])
      got(chunk.length)
    }
    out.end()
    await Promise.race([once(out, "finish"), failed])
    if (size !== f.bytes || hash.digest("hex") !== f.sha256) throw new Error(`${f.name} did not arrive correctly`)
    await rename(part, join(dir, f.name))
  } catch (e) {
    // A stream still opening creates the file after destroy(); wait until it is closed, then remove it.
    if (out && !out.closed) {
      const closed = once(out, "close").catch(() => {})
      out.destroy()
      await closed
    }
    await rm(part, { force: true }).catch(() => {})
    throw stop.signal.aborted ? new Error("the download stopped answering") : e
  } finally {
    clearTimeout(stall)
  }
}

// --- The worker ---

/** The longest recording it takes; a longer one is left to the main setting. */
const MAX_SECONDS = 30 * 60
const RATE = 16_000

/** A recording as the samples TinyASR reads, in `out`. */
async function decode(file: string, ffmpeg: string, out: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const child = spawn(ffmpeg, ["-nostdin", "-loglevel", "error", "-y", "-i", file, "-t", String(MAX_SECONDS + 1), "-ar", String(RATE), "-ac", "1", "-f", "f32le", out], { stdio: "ignore" })
    const timer = setTimeout(() => { child.kill("SIGKILL"); reject(new Error("ffmpeg took too long")) }, 60_000)
    child.on("error", (e) => { clearTimeout(timer); reject(e) })
    child.on("exit", (code) => { clearTimeout(timer); code === 0 ? resolve() : reject(new Error(`ffmpeg exited ${code}`)) })
  })
  if (statSync(out).size > MAX_SECONDS * RATE * 4) throw new Error("the recording is too long for TinyASR")
}

export class TinyasrWorker {
  private child: ChildProcess | null = null
  private idle: NodeJS.Timeout | undefined
  private next = 1
  private readonly waiting = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void }>()

  constructor(private readonly dir: string, private readonly idleMs = 2 * 60_000) {}

  get running(): boolean { return this.child !== null }

  /** The language spoken, or null when the detector is not sure. */
  async detect(file: string, ffmpeg: string): Promise<SttLanguage | null> {
    const r = await this.withSamples(file, ffmpeg, (pcm) => this.ask({ op: "detect", pcm, candidates: STT_LANGUAGES }, 30_000))
    return STT_LANGUAGES.includes(r.language) && r.p >= SURE ? r.language : null
  }

  async transcribe(file: string, ffmpeg: string, language: SttLanguage): Promise<string> {
    const r = await this.withSamples(file, ffmpeg, (pcm) => this.ask({ op: "transcribe", pcm, model: MODELS[language].name, code: language }, 120_000))
    return r.text
  }

  private async withSamples<T>(file: string, ffmpeg: string, run: (pcm: string) => Promise<T>): Promise<T> {
    const tmp = mkdtempSync(join(tmpdir(), "agentx-tinyasr-"))
    try {
      const pcm = join(tmp, "speech.f32")
      await decode(file, ffmpeg, pcm)
      return await run(pcm)
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }
  }

  private start(): ChildProcess {
    if (this.child) return this.child
    // It needs nothing from the daemon's environment, which holds keys.
    const child = spawn(process.execPath, [join(import.meta.dirname, "tinyasr-child.mjs"), this.dir], { env: {}, stdio: ["pipe", "pipe", "ignore"] })
    this.child = child
    const gone = (why: string) => {
      if (this.child !== child) return
      this.child = null
      this.drop(new Error(why))
    }
    child.on("error", (e) => gone(`TinyASR did not start (${e.message})`))
    child.on("exit", (code) => gone(`TinyASR stopped (exit ${code})`))
    child.stdin!.on("error", () => {}) // "exit" says it
    createInterface({ input: child.stdout! }).on("line", (line) => {
      let r: any
      try { r = JSON.parse(line) } catch { return }
      const w = this.waiting.get(r.id)
      if (!w) return
      if (r.error) w.reject(new Error(r.error))
      else w.resolve(r)
    })
    return child
  }

  private ask(q: Record<string, unknown>, timeoutMs: number): Promise<any> {
    clearTimeout(this.idle)
    const child = this.start()
    const id = this.next++
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        // It works on one recording at a time and cannot be interrupted.
        this.end()
        reject(new Error("TinyASR took too long"))
      }, timeoutMs)
      const settle = <A>(f: (a: A) => void) => (a: A) => { clearTimeout(timer); this.waiting.delete(id); this.rest(); f(a) }
      this.waiting.set(id, { resolve: settle(resolve), reject: settle(reject) })
      child.stdin!.write(JSON.stringify({ id, ...q }) + "\n")
    })
  }

  private rest(): void {
    clearTimeout(this.idle)
    if (this.waiting.size || !this.child) return
    this.idle = setTimeout(() => this.end(), this.idleMs)
    this.idle.unref?.()
  }

  private drop(e: Error): void {
    for (const w of [...this.waiting.values()]) w.reject(e)
  }

  /** Ends the process; the next recording starts a new one. */
  end(): void {
    clearTimeout(this.idle)
    const child = this.child
    this.child = null
    child?.kill("SIGKILL")
    this.drop(new Error("TinyASR was stopped"))
  }
}

let shared: TinyasrWorker | null = null

/** The one worker on this daemon. */
export const tinyasrWorker = (): TinyasrWorker => (shared ??= new TinyasrWorker(tinyasrDir()))
