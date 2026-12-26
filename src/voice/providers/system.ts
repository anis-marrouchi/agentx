// This computer: the turn-by-turn talk, Whisper or Parakeet on the Mac,
// and the free Mac voices (#2859). No key. Its voices are the installed
// ones (system-voices.ts).
//
// Inside a live talk (#3396) it hears with a Whisper on this computer
// (mlx-whisper, else the `whisper` CLI; both read audio through ffmpeg),
// so no word leaves the machine, and it speaks with the computer's own
// voices: on a Mac `say` writes the line to a file (through the shared
// script, so a Siri voice works too), on Windows SAPI does. The file is
// then handed on as the talk's 24 kHz mono PCM16.

import { spawn } from "child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { listSystemVoices } from "../system-voices"
import { label } from "../agent-voice"
import { detectSttHost, localWhisper } from "../transcribe"
import { MLX_MODELS, whisperWorker, type WhisperWorker } from "../whisper-worker"
import { whisperCppFiles, whisperCppWorker, type WhisperCppWorker } from "../whisper-cpp-worker"

/** The speech engine id for whisper.cpp (about 660 MB, ends when idle). */
export const WHISPER_CPP = "whisper-cpp"
import { sayRate, siriSayScript } from "../speaker"
import { isSiriVoice } from "../siri"
import { sayToFileCommand } from "../../native/say-to-file"
import { withLimit, type PcmSpeaker, type Transcriber, type VoiceProvider } from "./types"

export const system: VoiceProvider = {
  id: "system",
  label: "This computer",
  jobs: ["live", "stt", "tts"],
  defaultModel: { live: "classic", stt: WHISPER_CPP },
  async listModels(job) {
    if (job === "live") return [{ id: "classic", label: "Turn by turn" }]
    // The talk's ears; Parakeet runs only in the Mac voice app (voice.localStt).
    if (job === "stt") return [{ id: WHISPER_CPP, label: "Whisper (light)", detail: "all languages, about 3 s a turn, 660 MB, ends when idle" }, ...Object.entries(MLX_MODELS).map(([id, m]) => ({ id, label: m.label, detail: m.detail }))]
    return []
  },
  async listVoices(job) {
    if (job !== "tts") return []
    return listSystemVoices().map((v) => ({ id: v.id, label: label(v), detail: v.locale }))
  },
  transcriber: (_ctx, model) => localTranscriber(undefined, model),
  pcmSpeaker: (_ctx, _model, voice) => localSpeaker(voice),
}

/** A talk turn written down by a Whisper on this computer. mlx-whisper
 *  runs in a worker that keeps the model loaded (#3612), started here so it
 *  is warm by the first word; the command is the fallback. */
export function localTranscriber(host = detectSttHost(null), model?: string, worker: (bin: string, ffmpeg: string, model?: string) => WhisperWorker | null = whisperWorker, cpp: (ffmpeg: string) => WhisperCppWorker | null = whisperCppWorker): Transcriber {
  // whisper.cpp unless an MLX model was picked; MLX answers when it is not here.
  const light = host.ffmpeg && (!model || model === WHISPER_CPP) ? cpp(host.ffmpeg) : null
  if (light) light.start().catch(() => {})
  else if (host.mlx && host.ffmpeg) worker(host.mlx, host.ffmpeg, model === WHISPER_CPP ? undefined : model)
  return (wav, signal) => withLimit(signal, 120_000, async (s) => {
    if (!host.ffmpeg) throw new Error("This computer has no ffmpeg for Whisper to read the turn.")
    const engine = host.mlx ? "mlx-whisper" : host.whisper ? "whisper" : null
    if (!engine && !light) throw new Error("This computer has no Whisper: install mlx-whisper.")
    const dir = mkdtempSync(join(tmpdir(), "agentx-talk-stt-"))
    try {
      const file = join(dir, "turn.wav")
      writeFileSync(file, wav)
      if (light && !light.failed) {
        try { return await light.transcribe(file, s) } catch (e) { if (s.aborted) throw e }
      }
      if (!engine) throw new Error("whisper.cpp failed and this computer has no other Whisper.")
      const mlxModel = model === WHISPER_CPP ? undefined : model
      const live = engine === "mlx-whisper" ? worker(host.mlx!, host.ffmpeg, mlxModel) : null
      if (live && !live.failed) {
        try { return await live.transcribe(file, s) } catch (e) { if (s.aborted) throw e }
      }
      return await localWhisper(engine, (engine === "mlx-whisper" ? host.mlx : host.whisper)!, file, host.ffmpeg, dir, s, mlxModel)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
}

/** A talk line in this computer's voice: rendered to a WAV file, then
 *  handed on as PCM. `voice.id` empty is the OS default voice. */
export function localSpeaker(voice: { id: string; rate?: number }, platform: NodeJS.Platform = process.platform): PcmSpeaker {
  return async (text, signal, onPcm) => {
    const dir = mkdtempSync(join(tmpdir(), "agentx-talk-tts-"))
    try {
      const out = join(dir, "line.wav")
      const [cmd, args, env] = renderCommand(voice, out, platform)
      await runWithInput(cmd, args, { ...process.env, ...env }, text, signal)
      const pcm = wavPcm(readFileSync(out))
      // In pieces, as a streamed provider sends them: a long line starts at once.
      for (let i = 0; i < pcm.length && !signal.aborted; i += CHUNK) onPcm(pcm.subarray(i, i + CHUNK))
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  }
}

/** A tenth of a second of 24 kHz PCM16. */
const CHUNK = 4800

/** How this computer writes a line (from stdin) to `out` as 24 kHz mono PCM16 WAV. */
export function renderCommand(voice: { id: string; rate?: number }, out: string, platform: NodeJS.Platform, script: () => string | null = siriSayScript): [string, string[], Record<string, string>] {
  return sayToFileCommand({ voiceId: voice.id, siri: !!voice.id && isSiriVoice(voice.id), rate: voice.rate, wpm: sayRate(voice.rate), out, script: script() }, platform)
}

/** The PCM in a WAV file: its "data" chunk. `say` puts other chunks
 *  (FLLR) before it, so the chunks are walked, not skipped by size. */
export function wavPcm(wav: Buffer): Buffer {
  if (wav.length < 12 || wav.toString("ascii", 0, 4) !== "RIFF" || wav.toString("ascii", 8, 12) !== "WAVE") throw new Error("The computer's voice wrote no WAV audio.")
  for (let at = 12; at + 8 <= wav.length;) {
    const id = wav.toString("ascii", at, at + 4)
    const size = wav.readUInt32LE(at + 4)
    if (id === "data") return wav.subarray(at + 8, Math.min(wav.length, at + 8 + size))
    at += 8 + size + (size % 2)
  }
  throw new Error("The computer's voice wrote no audio.")
}

function runWithInput(cmd: string, args: string[], env: NodeJS.ProcessEnv, input: string, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ["pipe", "ignore", "pipe"], env, signal, killSignal: "SIGTERM" })
    let err = ""
    child.stderr?.on("data", (d) => { if (err.length < 2048) err += d })
    child.stdin?.on("error", () => {})
    child.stdin?.end(input)
    child.on("error", reject)
    child.on("exit", (code) => code === 0 ? resolve() : reject(new Error(`The computer's voice stopped (${code ?? "killed"}): ${err.trim().split("\n").pop()?.slice(0, 160) ?? ""}`)))
  })
}
