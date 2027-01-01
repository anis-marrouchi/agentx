// What is open on the screen, for the orb's side model (#3942): each window's
// box, and which one is in front. No screenshot, no app name, no window title,
// no permission: macOS gives this list to every app. macOS only.

import { execFile } from "child_process"
import type { Area } from "./orb-place.js"

export interface OpenWindow {
  rect: Area
  /** The window the person works in. */
  front: boolean
}

const READ_MS = 1_500
/** Smaller than this is a status item or a tooltip, not a place of work. */
const LEAST = { width: 120, height: 80 }

// 1 | 16: on the screen now, without the desktop. Front to back, in points from
// the top left of the main screen, which is how Electron counts too.
const SCRIPT = `
ObjC.import("CoreGraphics"); ObjC.import("AppKit")
const list = ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo(1 | 16, 0))) || []
JSON.stringify({
  front: Number($.NSWorkspace.sharedWorkspace.frontmostApplication.processIdentifier),
  windows: list.filter((w) => w.kCGWindowLayer === 0 && w.kCGWindowAlpha > 0).map((w) => ({ pid: w.kCGWindowOwnerPID, at: w.kCGWindowBounds })),
})`

/** The list as windows; null when it is not one. Only the top window of the app in front counts as in front. */
export function parseWindows(raw: string): OpenWindow[] | null {
  let o: { front?: unknown; windows?: unknown }
  try {
    o = JSON.parse(raw) as typeof o
  } catch {
    return null // not a list: the caller logs it
  }
  if (!o || !Array.isArray(o.windows)) return null
  const out: OpenWindow[] = []
  let found = false
  for (const w of o.windows as { pid?: unknown; at?: { X?: unknown; Y?: unknown; Width?: unknown; Height?: unknown } }[]) {
    const [x, y, width, height] = [w?.at?.X, w?.at?.Y, w?.at?.Width, w?.at?.Height].map(Number)
    if (![x, y, width, height].every(Number.isFinite) || width < LEAST.width || height < LEAST.height) continue
    const front: boolean = !found && w.pid === o.front
    found ||= front
    out.push({ rect: { x, y, width, height }, front })
  }
  return out
}

/** The windows on one screen; the others cannot be under the orb. */
export function onArea(windows: OpenWindow[], a: Area): OpenWindow[] {
  return windows.filter(({ rect: r }) => r.x < a.x + a.width && r.x + r.width > a.x && r.y < a.y + a.height && r.y + r.height > a.y)
}

export function readWindows(): Promise<OpenWindow[]> {
  return new Promise((resolve, reject) => {
    execFile("/usr/bin/osascript", ["-l", "JavaScript", "-e", SCRIPT], { timeout: READ_MS }, (err, stdout) => {
      const windows = err ? null : parseWindows(stdout)
      if (windows) resolve(windows)
      else reject(err ?? new Error("the window list was not readable"))
    })
  })
}
