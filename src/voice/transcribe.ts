import { spawn } from "child_process"
import { accessSync, constants, readFileSync } from "fs"
import { homedir } from "os"
import { basename, delimiter, join } from "path"
import { whisperCppFiles, whisperCppWorker } from "./whisper-cpp-worker"
import { holdsSpeech } from "./silence"
import { tinyasrHost, tinyasrWorker, type SttLanguage, type TinyasrHost } from "./tinyasr"

// --- Speech to text for the phone app (and anything else holding a file) ---
//
// The same engine order as AgentX Voice on the Mac (Speech.swift): ElevenLabs
// Scribe when a key is set, then a Whisper that runs on this computer. The
// phone records whatever its browser can (webm/opus on Android and desktop,
// mp4/aac on iPhone), so the local engines need ffmpeg to read it: without
// ffmpeg they are not offered at all.
//
// Nothing here logs audio, a transcript or a file path; only which engine ran
// and why one failed.

export type CloudStt = "openai" | "gemini" | "google"
export type SttSetting = "auto" | "elevenlabs" | "local" | CloudStt
/** TinyASR writes one language at a time, so it is never the main setting,
 *  only a language's own engine (stt-by-language.ts). */
export type SttEngine = "elevenlabs" | CloudStt | "whisper-cpp" | "tinyasr"

/** The settings a person can pick, in the order the Mac app lists them. */
export const STT_SETTINGS: readonly SttSetting[] = ["auto", "elevenlabs", "openai", "gemini", "google", "local"]
const CLOUD_STT: readonly CloudStt[] = ["openai", "gemini", "google"]
const isCloud = (s: string): s is CloudStt => (CLOUD_STT as readonly string[]).includes(s)

/** Bounds on one recording, checked by the dashboard and by the daemon.
 *  The phone records at `bitsPerSecond`, so 2 minutes is under 1 MB; the
 *  byte cap is 2 minutes at about twice that, room for a browser that
 *  ignores the requested rate and for the container. The cap bounds bytes,
 *  not minutes: a low-bitrate file holds far more than 2 minutes in 2 MB,
 *  so only measuring it (with ffmpeg) bounds the length. */
export const AUDIO_LIMITS = {
  ms: 2 * 60 * 1000,
  bitsPerSecond: 64_000,
  bytes: 2 * 1024 * 1024,
} as const

/** The recording's length as the phone states it (X-Audio-Duration-Ms).
 *  Required: a missing or malformed value is refused, as is one over the
 *  cap (with 2 s of slack for the recorder's own rounding). */
export function checkDurationHeader(header: string | string[] | undefined): { status: 400 | 413; error: string } | null {
  const raw = Array.isArray(header) ? header[0] : header
  if (!raw || !/^\d{1,9}$/.test(raw.trim())) return { status: 400, error: "Say how long the recording is (X-Audio-Duration-Ms)." }
  return Number(raw) > AUDIO_LIMITS.ms + 2000 ? { status: 413, error: tooLongMessage() } : null
}

export const tooLongMessage = (): string => `The recording is longer than ${AUDIO_LIMITS.ms / 60000} minutes.`

const AUDIO_TYPES: Record<string, string> = {
  "audio/webm": "webm", "video/webm": "webm", "audio/ogg": "ogg",
  "audio/mp4": "m4a", "video/mp4": "m4a", "audio/x-m4a": "m4a", "audio/aac": "aac",
  "audio/mpeg": "mp3", "audio/wav": "wav", "audio/x-wav": "wav", "audio/wave": "wav",
}

/** The file extension for a recording's Content-Type, or null when it is
 *  not audio this route takes. Codec parameters are ignored. */
export function audioExt(contentType: string | undefined): string | null {
  const base = String(contentType || "").split(";")[0].trim().toLowerCase()
  return AUDIO_TYPES[base] ?? null
}

/** What this computer has for speech to text. */
export interface SttHost {
  key: string | null
  /** whisper.cpp and its model are here. */
  cpp?: boolean
  ffmpeg: string | null
  /** Keys for the cloud engines a person can pick (OPENAI_API_KEY,
   *  GEMINI_API_KEY, GOOGLE_CLOUD_API_KEY). */
  cloud?: Partial<Record<CloudStt, string>>
  /** The TinyASR files downloaded here. */
  tinyasr?: TinyasrHost
}

/** The engines to try, in order. Empty: voice input is not set up here.
 *  A cloud engine runs only when picked by name (auto never sends audio to
 *  OpenAI or Google); with its key missing it is skipped, and the rest of
 *  the order answers. */
export function sttEngines(setting: SttSetting, host: SttHost): SttEngine[] {
  const out: SttEngine[] = []
  if (isCloud(setting) && host.cloud?.[setting]) out.push(setting)
  if ((setting === "auto" || setting === "elevenlabs" || isCloud(setting)) && host.key) out.push("elevenlabs")
  if (host.ffmpeg && host.cpp) out.push("whisper-cpp")
  return out
}

/** Why voice input can't work on this computer, in words for the phone. */
export function sttSetupHint(setting: SttSetting, host: SttHost): string {
  if (isCloud(setting) && !host.cloud?.[setting]) {
    const env = { openai: "OPENAI_API_KEY", gemini: "GEMINI_API_KEY", google: "GOOGLE_CLOUD_API_KEY" }[setting]
    return `Speech to text is set to ${setting}, and this computer has no ${env}. Add it, or pick another engine.`
  }
  if (setting === "local" && host.key && !host.ffmpeg) return "Speech to text is set to local, and this computer has no ffmpeg."
  if (host.cpp && !host.ffmpeg) return "This computer has Whisper but no ffmpeg to read the recording."
  return "Add an ElevenLabs key on this computer, or install whisper.cpp and ffmpeg."
}

/** Looks for an executable: an explicit path, then the usual install
 *  places, then PATH. A launchd daemon's PATH is short, hence the list. */
export function findBinary(name: string, explicit?: string | null, pathEnv = process.env.PATH ?? ""): string | null {
  const home = homedir()
  const dirs = [join(home, ".local", "bin"), "/opt/homebrew/bin", "/usr/local/bin", ...pathEnv.split(delimiter).filter(Boolean)]
  for (const p of [explicit, ...dirs.map((d) => join(d, name))]) {
    if (!p) continue
    try { accessSync(p, constants.X_OK); return p } catch { /* next */ }
  }
  return null
}

export function detectSttHost(key: string | null, cloud: SttHost["cloud"] = {}): SttHost {
  return {
    key,
    cloud,
    cpp: whisperCppFiles() !== null,
    ffmpeg: findFfmpeg(),
    tinyasr: tinyasrHost(),
  }
}

/** The ffmpeg this process would use, from its own PATH (a launchd or
 *  systemd service's PATH is not the shell's). */
export const findFfmpeg = (): string | null => findBinary("ffmpeg", process.env.AGENTX_FFMPEG)

/** Seconds of audio in a file, measured, not taken from the phone or from
 *  the container's stated duration (which the sender writes): ffmpeg
 *  decodes it. Decoding stops a little past the cap, so a long file costs
 *  no more than a legal one. Null when ffmpeg is not here or can't read it. */
export async function measureSeconds(file: string, ffmpeg: string | null): Promise<number | null> {
  return ffmpeg ? decodeSeconds(file, ffmpeg) : null
}

/** Decodes up to the cap plus 5 s and reads ffmpeg's last "time=". */
export async function decodeSeconds(file: string, ffmpeg: string): Promise<number | null> {
  const limit = String(AUDIO_LIMITS.ms / 1000 + 5)
  try {
    const err = await runStderr(ffmpeg, ["-nostdin", "-hide_banner", "-t", limit, "-i", file, "-f", "null", "-"], 30_000)
    const times = [...err.matchAll(/time=(\d+):(\d+):(\d+(?:\.\d+)?)/g)]
    const m = times[times.length - 1]
    return m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : null
  } catch { return null }
}

/** ElevenLabs Scribe. The recording goes as it is: Scribe reads webm and mp4. */
export async function elevenLabsScribe(file: string, mime: string, key: string, signal?: AbortSignal): Promise<string> {
  const fd = new FormData()
  fd.set("model_id", process.env.AGENTX_STT_MODEL || "scribe_v1")
  fd.set("file", new Blob([readFileSync(file)], { type: mime }), basename(file))
  const r = await fetch("https://api.elevenlabs.io/v1/speech-to-text", {
    method: "POST", headers: { "xi-api-key": key }, body: fd, signal: signal ?? AbortSignal.timeout(60_000),
  })
  if (!r.ok) throw new Error(`ElevenLabs ${r.status}: ${(await r.text().catch(() => "")).slice(0, 160)}`)
  const j = await r.json() as { text?: unknown }
  if (typeof j.text !== "string") throw new Error("ElevenLabs returned no text")
  return j.text.trim()
}

/** The cloud keys this computer has: the key agentx.json holds (when it is
 *  the key itself, not a "${NAME}" reference), else the usual .env name. */
export function cloudSttKeys(voice?: { providers?: Record<string, { apiKey?: string } | undefined> }, env: NodeJS.ProcessEnv = process.env): NonNullable<SttHost["cloud"]> {
  const pick = (id: "openai" | "gemini", name: string) => {
    const v = voice?.providers?.[id]?.apiKey
    return (v && !/^\$\{.*\}$/.test(v) ? v : env[name]) || undefined
  }
  const out: NonNullable<SttHost["cloud"]> = {}
  const openai = pick("openai", "OPENAI_API_KEY"), gemini = pick("gemini", "GEMINI_API_KEY"), google = env.GOOGLE_CLOUD_API_KEY || undefined
  if (openai) out.openai = openai
  if (gemini) out.gemini = gemini
  if (google) out.google = google
  return out
}

const b64 = (file: string) => readFileSync(file).toString("base64")

/** OpenAI: gpt-4o-transcribe by default, whisper-1 with AGENTX_OPENAI_STT_MODEL.
 *  It detects the language itself (Arabic, French and English included). */
export async function openaiTranscribe(file: string, mime: string, key: string, signal?: AbortSignal): Promise<string> {
  const fd = new FormData()
  fd.set("model", process.env.AGENTX_OPENAI_STT_MODEL || "gpt-4o-transcribe")
  fd.set("file", new Blob([readFileSync(file)], { type: mime }), basename(file))
  const r = await fetch("https://api.openai.com/v1/audio/transcriptions", {
    method: "POST", headers: { Authorization: `Bearer ${key}` }, body: fd, signal: signal ?? AbortSignal.timeout(60_000),
  })
  if (!r.ok) throw new Error(`OpenAI ${r.status}: ${(await r.text().catch(() => "")).slice(0, 160)}`)
  const j = await r.json() as { text?: unknown }
  if (typeof j.text !== "string") throw new Error("OpenAI returned no text")
  return j.text.trim()
}

/** Gemini hears the recording as it is and is asked for the words only. */
export async function geminiTranscribe(file: string, mime: string, key: string, signal?: AbortSignal): Promise<string> {
  const model = process.env.AGENTX_GEMINI_STT_MODEL || "gemini-3.5-flash-lite"
  const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
    method: "POST",
    headers: { "x-goog-api-key": key, "Content-Type": "application/json" },
    body: JSON.stringify({ contents: [{ parts: [
      { text: "Transcribe this recording word for word, in the language spoken (Arabic, French or English). Reply with the transcript only. If there is no speech, reply with nothing." },
      { inlineData: { mimeType: mime.split(";")[0].trim(), data: b64(file) } },
    ] }] }),
    signal: signal ?? AbortSignal.timeout(60_000),
  })
  if (!r.ok) throw new Error(`Gemini ${r.status}: ${(await r.text().catch(() => "")).slice(0, 160)}`)
  const j = await r.json() as { candidates?: Array<{ content?: { parts?: Array<{ text?: unknown }> } }> }
  const parts = j.candidates?.[0]?.content?.parts ?? []
  return parts.map((p) => (typeof p.text === "string" ? p.text : "")).join("").trim()
}

const GOOGLE_ENCODING: Record<string, string> = { webm: "WEBM_OPUS", ogg: "OGG_OPUS", mp3: "MP3" }

/** Google Cloud Speech-to-Text, one synchronous call (about a minute of
 *  audio at most). English is tried with French and Arabic as alternates.
 *  It reads webm, ogg, mp3 and wav; an iPhone's m4a is refused here and the
 *  next engine answers. */
export async function googleTranscribe(file: string, mime: string, key: string, signal?: AbortSignal): Promise<string> {
  const ext = AUDIO_TYPES[mime.split(";")[0].trim().toLowerCase()]
  if (ext !== "wav" && !GOOGLE_ENCODING[ext ?? ""]) throw new Error(`Google Speech-to-Text does not read ${ext ?? "this"} recordings`)
  const config: Record<string, unknown> = {
    languageCode: "en-US", alternativeLanguageCodes: ["fr-FR", "ar-SA"], enableAutomaticPunctuation: true,
    ...(ext !== "wav" ? { encoding: GOOGLE_ENCODING[ext!], ...(ext === "mp3" ? { sampleRateHertz: 44100 } : {}) } : {}),
  }
  const r = await fetch("https://speech.googleapis.com/v1/speech:recognize", {
    method: "POST",
    headers: { "x-goog-api-key": key, "Content-Type": "application/json" },
    body: JSON.stringify({ config, audio: { content: b64(file) } }),
    signal: signal ?? AbortSignal.timeout(60_000),
  })
  if (!r.ok) throw new Error(`Google ${r.status}: ${(await r.text().catch(() => "")).slice(0, 160)}`)
  const j = await r.json() as { results?: Array<{ alternatives?: Array<{ transcript?: unknown }> }> }
  return (j.results ?? []).map((x) => (typeof x.alternatives?.[0]?.transcript === "string" ? x.alternatives[0].transcript : "")).join(" ").trim()
}

/** Runs one engine on a recording. The one place that knows how. A recording
 *  with no speech is answered with nothing before any engine hears it (#3855).
 *  `language` is what TinyASR writes; the others find it themselves. */
export async function runStt(engine: SttEngine, file: string, mime: string, host: SttHost, dir: string, language?: SttLanguage): Promise<string> {
  if (!(await holdsSpeech(file))) return ""
  if (engine === "tinyasr") {
    if (!language) throw new Error("TinyASR needs to know the language")
    // Nothing heard is a failure here: the main setting gets to try.
    const text = await tinyasrWorker().transcribe(file, host.ffmpeg!, language)
    if (!text) throw new Error("TinyASR heard no words")
    return text
  }
  if (engine === "elevenlabs") return elevenLabsScribe(file, mime, host.key!)
  if (engine === "openai") return openaiTranscribe(file, mime, host.cloud!.openai!)
  if (engine === "gemini") return geminiTranscribe(file, mime, host.cloud!.gemini!)
  if (engine === "google") return googleTranscribe(file, mime, host.cloud!.google!)
  const w = whisperCppWorker(host.ffmpeg!)
  if (!w) throw new Error("whisper.cpp is not available now")
  return w.transcribe(file)
}

/** Runs to the end and resolves with the tail of stderr (ffmpeg's progress). */
function runStderr(cmd: string, args: string[], timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ["ignore", "ignore", "pipe"] })
    let err = ""
    const timer = setTimeout(() => { child.kill("SIGKILL"); reject(new Error(`${basename(cmd)} took too long`)) }, timeoutMs)
    child.stderr.on("data", (d) => { err = (err + d).slice(-8192) })
    child.on("error", (e) => { clearTimeout(timer); reject(e) })
    child.on("exit", (code) => { clearTimeout(timer); code === 0 ? resolve(err) : reject(new Error(`${basename(cmd)} exited ${code}`)) })
  })
}
