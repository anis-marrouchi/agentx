import { writeFile, mkdtemp, rm } from "fs/promises"
import { tmpdir } from "os"
import { join } from "path"
import { findFfmpeg } from "@/voice/transcribe"
import { holdsSpeech } from "@/voice/silence"
import { whisperCppFiles, whisperCppWorker } from "@/voice/whisper-cpp-worker"

// --- Whisper transcription drivers ---
//
// Two backends share one tiny interface so the call-side code doesn't care:
//   - "cpp"     → the daemon's one whisper.cpp server, shared with the talk (#3855)
//   - "openai"  → POSTs WAV to /v1/audio/transcriptions (works anywhere, paid)
//   - "auto"    → tries cpp, then openai
// A saved "mlx" (the Python Whisper, removed) is read as "cpp". A chunk with
// no speech is answered with nothing before either hears it.
//
// Each backend takes a 16kHz mono WAV buffer and returns transcript text.
// Errors return null instead of throwing so a single bad chunk doesn't take
// down a long call.

type Backend = "cpp" | "openai"
export type WhisperBackend = "auto" | Backend | "mlx"

export interface WhisperOptions {
  backend: WhisperBackend
  /** Model id for openai. Default "whisper-1". */
  model?: string
  /** Language hint (BCP-47). "auto" lets the model detect. */
  language?: string
  log: (...args: unknown[]) => void
}

export class Whisper {
  private opts: WhisperOptions
  /** Cached probe of which backend actually works. Set on first use. */
  private resolvedBackend: Backend | null = null

  constructor(opts: WhisperOptions) {
    this.opts = opts
  }

  /** Transcribe a 16kHz mono WAV buffer. Returns trimmed text or null on
   *  failure. Errors are logged once at the call site — never thrown. */
  async transcribe(wav: Buffer): Promise<string | null> {
    const backend = await this.resolveBackend()
    if (!backend) {
      this.opts.log("[whisper] no backend available — chunk dropped")
      return null
    }
    try {
      const text = backend === "cpp" ? await this.transcribeCpp(wav)
        : await this.transcribeOpenAI(wav)
      const trimmed = text?.trim() ?? ""
      return trimmed || null
    } catch (e: any) {
      this.opts.log(`[whisper:${backend}] transcription failed: ${e.message}`)
      return null
    }
  }

  /** Decide once which backend to use and cache the answer. */
  private async resolveBackend(): Promise<Backend | null> {
    if (this.resolvedBackend) return this.resolvedBackend
    const target = this.opts.backend === "mlx" ? "cpp" : this.opts.backend
    const cpp = () => whisperCppFiles() !== null && findFfmpeg() !== null
    if (target === "cpp") {
      this.resolvedBackend = cpp() ? "cpp" : null
    } else if (target === "openai") {
      this.resolvedBackend = process.env.OPENAI_API_KEY ? "openai" : null
    } else {
      // auto: prefer this computer (no network, no spend)
      if (cpp()) this.resolvedBackend = "cpp"
      else if (process.env.OPENAI_API_KEY) this.resolvedBackend = "openai"
    }
    if (!this.resolvedBackend) {
      this.opts.log(`[whisper] backend resolution failed (target=${target}, OPENAI_API_KEY=${process.env.OPENAI_API_KEY ? "set" : "unset"})`)
    } else {
      this.opts.log(`[whisper] using backend: ${this.resolvedBackend}`)
    }
    return this.resolvedBackend
  }

  private async transcribeCpp(wav: Buffer): Promise<string> {
    const ffmpeg = findFfmpeg()
    const worker = ffmpeg ? whisperCppWorker(ffmpeg) : null
    if (!worker) throw new Error("whisper.cpp is not available now")
    const dir = await mkdtemp(join(tmpdir(), "agentx-whisper-"))
    try {
      const wavPath = join(dir, "chunk.wav")
      await writeFile(wavPath, wav)
      return await worker.transcribe(wavPath, undefined, this.opts.language)
    } finally {
      await rm(dir, { recursive: true, force: true }).catch(() => {})
    }
  }

  private async transcribeOpenAI(wav: Buffer): Promise<string> {
    const key = process.env.OPENAI_API_KEY
    if (!key) throw new Error("OPENAI_API_KEY not set")
    const dir = await mkdtemp(join(tmpdir(), "agentx-whisper-"))
    try {
      const probe = join(dir, "chunk.wav")
      await writeFile(probe, wav)
      if (!(await holdsSpeech(probe))) return ""
    } finally {
      await rm(dir, { recursive: true, force: true }).catch(() => {})
    }
    // multipart/form-data without a third-party lib — Node 18+ has FormData/Blob globally.
    const fd = new FormData()
    fd.set("file", new Blob([wav as Uint8Array<ArrayBuffer>],{ type: "audio/wav" }), "chunk.wav")
    fd.set("model", this.opts.model || "whisper-1")
    if (this.opts.language && this.opts.language !== "auto") {
      fd.set("language", this.opts.language)
    }
    fd.set("response_format", "text")
    const res = await fetch("https://api.openai.com/v1/audio/transcriptions", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}` },
      body: fd,
    })
    if (!res.ok) {
      const errText = await res.text().catch(() => "")
      throw new Error(`OpenAI ${res.status}: ${errText.slice(0, 200)}`)
    }
    return await res.text()
  }
}
