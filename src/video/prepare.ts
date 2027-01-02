import { execFile } from "child_process"
import { createHash } from "crypto"
import { accessSync, constants, cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, statSync } from "fs"
import { tmpdir } from "os"
import { basename, extname, join } from "path"
import { promisify } from "util"
import { findBinary, findFfmpeg } from "@/voice/transcribe"
import { whisperCppFiles } from "@/voice/whisper-cpp-worker"
import { isThere, keepVideo, readVideo, videosDir, type Still, type Video } from "./videos"
import { sentencesOf, wordsOf } from "./words"

// --- Preparing a video, once (#4007) ---
//
// Everything runs on this Mac: ffmpeg takes the sound and a few small
// pictures, whisper.cpp writes down what is said, with times. Nothing is sent
// anywhere.

const run = promisify(execFile)
const OUTPUT_MAX = 32 * 1024 * 1024
/** What the Lumen window can play. */
const PLAYS = ["h264", "hevc", "vp8", "vp9", "av1"]
const ENDINGS = [".mp4", ".m4v", ".mov", ".webm"]
const STILL_WIDTH = 960
const STILLS_MAX = 200

/** What is wrong, in words for the person who asked. */
export class VideoError extends Error {}

export interface Tools { ffmpeg: string; ffprobe: string; whisper: string; model: string }

export function videoTools(): Tools {
  const ffmpeg = findFfmpeg()
  const ffprobe = findBinary("ffprobe")
  const whisper = findBinary("whisper-cli", process.env.AGENTX_WHISPER_CLI)
  if (!ffmpeg || !ffprobe) throw new VideoError("ffmpeg is not installed: brew install ffmpeg")
  if (!whisper) throw new VideoError("whisper.cpp is not installed: brew install whisper-cpp")
  const model = process.env.AGENTX_WHISPER_CPP_MODEL || whisperCppFiles()?.model
  if (!model) throw new VideoError("the speech model is missing: see the guide for the Mac app")
  try { accessSync(model, constants.R_OK) } catch { throw new VideoError(`the speech model is not there: ${model}`) }
  return { ffmpeg, ffprobe, whisper, model }
}

/** The name in the video's address: its file name in plain letters, and a few signs of the full path, so two files with one name stay apart. */
export function idOf(file: string): string {
  const name = basename(file, extname(file)).normalize("NFKD").toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 40).replace(/^-+|-+$/g, "")
  return `${name || "video"}-${createHash("sha256").update(file).digest("hex").slice(0, 6)}`
}

interface Facts { seconds: number; width: number; height: number; sound: boolean }

/** ffprobe's answer about a file, or why Lumen cannot play it. */
export function factsOf(probe: any): Facts {
  const streams: any[] = Array.isArray(probe?.streams) ? probe.streams : []
  const picture = streams.find((s) => s.codec_type === "video")
  const seconds = Number(probe?.format?.duration)
  if (!picture || !(seconds > 0)) throw new VideoError("there is no video in this file")
  if (!PLAYS.includes(picture.codec_name)) throw new VideoError(`Lumen cannot play this kind of video (${picture.codec_name}). Make an mp4 of it first`)
  return { seconds, width: Number(picture.width), height: Number(picture.height), sound: streams.some((s) => s.codec_type === "audio") }
}

/** A picture when the scene changes, at most one in 2 s and at least one in 30 s. Only the video's own full frames are read, so a long one is quick too. */
async function takeStills(file: string, to: string, tools: Tools): Promise<Still[]> {
  mkdirSync(to, { recursive: true })
  const pick = "select='isnan(prev_selected_t)+gt(scene,0.1)*gte(t-prev_selected_t,2)+gte(t-prev_selected_t,30)'"
  const { stderr } = await run(tools.ffmpeg, [
    "-hide_banner", "-nostdin", "-y", "-skip_frame", "nokey", "-i", file,
    "-vf", `${pick},scale='min(${STILL_WIDTH},iw)':-2,showinfo`, "-fps_mode", "vfr", "-frames:v", String(STILLS_MAX), "-q:v", "5", join(to, "%03d.jpg"),
  ], { maxBuffer: OUTPUT_MAX })
  return [...stderr.matchAll(/pts_time:\s*([\d.]+)/g)].slice(0, STILLS_MAX)
    .map((m, i) => ({ at: Math.round(Number(m[1]) * 100) / 100, file: `${String(i + 1).padStart(3, "0")}.jpg` }))
}

async function hear(file: string, work: string, tools: Tools): Promise<Pick<Video, "lang" | "sentences">> {
  const wav = join(work, "sound.wav")
  const out = join(work, "words")
  await run(tools.ffmpeg, ["-hide_banner", "-nostdin", "-loglevel", "error", "-y", "-i", file, "-vn", "-ar", "16000", "-ac", "1", wav], { maxBuffer: OUTPUT_MAX })
  await run(tools.whisper, ["-m", tools.model, "-f", wav, "-l", "auto", "-ml", "1", "-sow", "-oj", "-of", out, "-np"], { maxBuffer: OUTPUT_MAX })
  const json = JSON.parse(readFileSync(`${out}.json`, "utf8"))
  const sentences = sentencesOf(wordsOf(json))
  return { lang: sentences.length ? String(json?.result?.language ?? "") : "", sentences }
}

export interface PrepareOptions { title?: string; again?: boolean; dir?: string; tools?: Tools }

/** Prepares a video, or gives back what is there when this file was prepared before. */
export async function prepareVideo(path: string, o: PrepareOptions = {}): Promise<{ video: Video; made: boolean }> {
  const dir = o.dir ?? videosDir()
  let file: string
  try { file = realpathSync(path) } catch { throw new VideoError(`there is no file ${path}`) }
  if (!ENDINGS.includes(extname(file).toLowerCase())) throw new VideoError(`not a video Lumen can play: ${ENDINGS.join(", ")}`)
  const id = idOf(file)
  const before = readVideo(id, dir)
  if (before && isThere(before) && !o.again) return { video: before, made: false }

  const tools = o.tools ?? videoTools()
  const { stdout } = await run(tools.ffprobe, ["-v", "error", "-show_entries", "stream=codec_type,codec_name,width,height:format=duration", "-of", "json", file])
    .catch(() => { throw new VideoError("this file cannot be read as a video") })
  const { sound, ...facts } = factsOf(JSON.parse(stdout))
  const size = statSync(file).size
  const work = mkdtempSync(join(tmpdir(), "agentx-video-"))
  try {
    const [stills, said] = await Promise.all([
      takeStills(file, join(work, "stills"), tools),
      sound ? hear(file, work, tools) : { lang: "", sentences: [] },
    ])
    const title = o.title?.trim() || before?.title || basename(file, extname(file)).replace(/[-_]+/g, " ")
    const video: Video = { id, title, file, size, ...facts, ...said, stills, made: Date.now() }
    mkdirSync(join(dir, id), { recursive: true })
    rmSync(join(dir, id, "stills"), { recursive: true, force: true })
    cpSync(join(work, "stills"), join(dir, id, "stills"), { recursive: true })
    keepVideo(video, dir)
    return { video, made: true }
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

/** One picture of the video at a time, as the person sees it there. Kept beside the others under its time. */
export async function lookAtVideo(video: Video, at: number, o: { dir?: string; ffmpeg?: string | null } = {}): Promise<string> {
  const ffmpeg = o.ffmpeg ?? findFfmpeg()
  if (!ffmpeg) throw new VideoError("ffmpeg is not installed: brew install ffmpeg")
  if (!isThere(video)) throw new VideoError(`the video is not where it was: ${video.file}`)
  const time = Math.min(Math.max(0, at), Math.max(0, video.seconds - 0.1))
  const folder = join(o.dir ?? videosDir(), video.id, "stills")
  const still = join(folder, `at-${Math.round(time * 10)}.jpg`)
  const making = `${still}.${process.pid}.jpg`
  mkdirSync(folder, { recursive: true })
  await run(ffmpeg, ["-hide_banner", "-nostdin", "-loglevel", "error", "-y", "-ss", String(time), "-i", video.file, "-frames:v", "1", "-vf", `scale='min(${STILL_WIDTH},iw)':-2`, "-q:v", "4", making])
  renameSync(making, still)
  return still
}
