import { mkdirSync, readFileSync, readdirSync, statSync } from "fs"
import { homedir } from "os"
import { join } from "path"
import { atomicWrite } from "@/agents/memory-versions"
import type { Sentence } from "./words"

// --- The prepared videos on this Mac (#4007) ---
//
// Each has its own folder, ~/.agentx/videos/<id>/, with video.json (its title,
// its length, where the file is, what is said and when) and stills/. The video
// itself is not copied and not changed. Lumen's server
// (apps/desktop/resources/lumen/live.mjs) reads the same folder and plays only
// what is in it.

export interface Still { at: number; file: string }
export interface Video {
  id: string
  title: string
  /** Where the video is. It stays there. */
  file: string
  /** Its size when it was prepared: another file in its place is not this video. */
  size: number
  seconds: number
  width: number
  height: number
  /** The language that is spoken: "en", "ar". Empty when nothing is said. */
  lang: string
  sentences: Sentence[]
  stills: Still[]
  /** When it was prepared, in ms. */
  made: number
}

export const VIDEO_ID = /^[a-z0-9][a-z0-9-]{0,59}$/

export const videosDir = (env: NodeJS.ProcessEnv = process.env): string => env.AGENTX_VIDEOS || join(homedir(), ".agentx", "videos")

export function readVideo(id: string, dir = videosDir()): Video | null {
  if (!VIDEO_ID.test(id)) return null
  let text: string
  try { text = readFileSync(join(dir, id, "video.json"), "utf8") } catch (e: any) {
    if (e.code === "ENOENT") return null
    throw e
  }
  return JSON.parse(text) as Video
}

export function keepVideo(video: Video, dir = videosDir()): void {
  mkdirSync(join(dir, video.id), { recursive: true })
  atomicWrite(join(dir, video.id, "video.json"), JSON.stringify(video))
}

/** All prepared videos, the newest first. */
export function listVideos(dir = videosDir()): Video[] {
  let ids: string[]
  try { ids = readdirSync(dir) } catch (e: any) {
    if (e.code === "ENOENT") return []
    throw e
  }
  return ids.flatMap((id) => readVideo(id, dir) ?? []).sort((a, b) => b.made - a.made)
}

/** Whether the file is still where it was, and still the same one. */
export function isThere(video: Pick<Video, "file" | "size">): boolean {
  try { return statSync(video.file).size === video.size } catch { return false }
}
