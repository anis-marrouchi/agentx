// A silence filter in front of every speech-to-text engine (#3855, the owner
// 2026-12-27: "that silent filter on all ... the whisper or subscription").
// Given silence or room noise, every engine makes up words ("you", subtitle
// credits), and a cloud one also bills for it. whisper.cpp runs the Silero
// speech detector inside its own server; this gate runs the same detector
// (same margins, 400 ms and 0.35) in front of the engines that have none, so
// a recording with no speech is never sent anywhere and answers with nothing.
//
// It fails open: with no ffmpeg, no detector program or model, or any error,
// the audio goes on to the engine as before.

import { spawn } from "child_process"
import { mkdtempSync, rmSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { findBinary, findFfmpeg } from "./transcribe"
import { whisperCppVad } from "./whisper-cpp-worker"
import type { Transcriber } from "./providers/types"

/** Margins as in whisper-cpp-worker's serverArgs. */
export const VAD_ARGS = ["-vt", "0.35", "-vp", "400"] as const

/** How many speech segments the detector's text output names, or null when it names none. */
export function speechSegments(output: string): number | null {
  const m = /Detected\s+(\d+)\s+speech segments?/i.exec(output)
  return m ? Number(m[1]) : null
}

function run(cmd: string, args: string[], timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ["ignore", "pipe", "ignore"] })
    let out = ""
    const timer = setTimeout(() => { child.kill("SIGKILL"); reject(new Error("speech detector took too long")) }, timeoutMs)
    child.stdout.on("data", (d) => { if (out.length < 65_536) out += d })
    child.on("error", (e) => { clearTimeout(timer); reject(e) })
    child.on("exit", (code) => { clearTimeout(timer); code === 0 ? resolve(out) : reject(new Error(`speech detector exited ${code}`)) })
  })
}

/** Whether a recording holds speech. True when it cannot be told. */
export async function holdsSpeech(file: string, env: NodeJS.ProcessEnv = process.env): Promise<boolean> {
  const model = whisperCppVad(env)
  const detector = findBinary("whisper-vad-speech-segments", env.AGENTX_WHISPER_VAD_CLI)
  const ffmpeg = findFfmpeg()
  if (!model || !detector || !ffmpeg) return true
  const dir = mkdtempSync(join(tmpdir(), "agentx-vad-"))
  try {
    const wav = join(dir, "in.wav")
    await run(ffmpeg, ["-nostdin", "-loglevel", "error", "-y", "-i", file, "-ar", "16000", "-ac", "1", wav], 20_000)
    const n = speechSegments(await run(detector, ["-f", wav, "-vm", model, ...VAD_ARGS, "-np"], 20_000))
    return n === null ? true : n > 0
  } catch {
    return true
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/** A Transcriber that answers "" for a turn with no speech, else asks `inner`. */
export function gateTranscriber(inner: Transcriber, check: (file: string) => Promise<boolean> = holdsSpeech): Transcriber {
  return async (wav, signal) => {
    const dir = mkdtempSync(join(tmpdir(), "agentx-gate-"))
    try {
      const file = join(dir, "turn.wav")
      writeFileSync(file, wav)
      if (!(await check(file))) return ""
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
    return inner(wav, signal)
  }
}
