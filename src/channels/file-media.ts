// An agent's file send (#3209): `agentx_send` and `POST /send` take a
// file, a local path or a web address, and send it as a picture or a
// document through router.sendOutbound, so the told-the-owner gate and the
// same-file check (#3188) see it. Agents never call a channel's bot API
// directly.

import { existsSync, statSync } from "fs"
import { homedir } from "os"
import path from "path"
import type { OutgoingMessage } from "./types"

type Media = NonNullable<OutgoingMessage["media"]>

const KINDS: Record<string, { type: Media["type"]; mimetype: string }> = {
  ".jpg": { type: "image", mimetype: "image/jpeg" },
  ".jpeg": { type: "image", mimetype: "image/jpeg" },
  ".png": { type: "image", mimetype: "image/png" },
  ".webp": { type: "image", mimetype: "image/webp" },
  ".mp4": { type: "video", mimetype: "video/mp4" },
  ".mov": { type: "video", mimetype: "video/quicktime" },
  ".mp3": { type: "audio", mimetype: "audio/mpeg" },
  ".m4a": { type: "audio", mimetype: "audio/mp4" },
  ".ogg": { type: "audio", mimetype: "audio/ogg" },
  ".wav": { type: "audio", mimetype: "audio/wav" },
  ".pdf": { type: "document", mimetype: "application/pdf" },
}

export const isWebAddress = (s: string) => /^https?:\/\//i.test(s)

/** An absolute path to a file on this computer (not a web address or a
 *  channel's own file id). */
export const isLocalFile = (s: string) => path.isAbsolute(s) && existsSync(s) && statSync(s).isFile()

/** A web address as it is; a local path absolute, `~/` expanded. The MCP
 *  tool calls it in the agent's folder, so a relative path means the
 *  agent's file, not the daemon's. */
export function fileAddress(file: string): string {
  const f = file.trim()
  return isWebAddress(f) ? f : path.resolve(f.replace(/^~(?=\/)/, homedir()))
}

/** The media part of a message for a file: its kind from the name, the
 *  caption, and a local path made absolute so one file always has one
 *  key. Throws when a local file is missing. */
export function fileMedia(file: string, caption?: string): Media {
  const f = file.trim()
  const web = isWebAddress(f)
  const url = fileAddress(f)
  if (!web && !isLocalFile(url)) throw new Error(`File not found: ${url}`)
  const name = path.basename(web ? new URL(f).pathname : url)
  const kind = KINDS[path.extname(name).toLowerCase()] ?? { type: "document" as const, mimetype: "application/octet-stream" }
  return { ...kind, url, fileName: name, ...(caption?.trim() ? { caption } : {}) }
}
