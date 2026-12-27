// Window placement and screenshots for the agentx_computer tool (#3412).
//
// Placing goes through System Events (AppleScript for JavaScript): it sets
// a window's position and size, the way the 2026-12-16 run on the owner's
// Mac did by hand. Displays come from NSScreen through the same bridge, so
// tiles use the visible frame (no menu bar, no Dock). Every rect here is
// in screen points with a top-left origin, as the helper's.
//
// Screenshots go through the helper's `capture` verb, then the windows of
// private apps and every notification banner are painted over before the
// path is handed back. A shot whose private windows or banners cannot be
// listed is never taken; shots older than an hour are swept.

import { execFile } from "child_process"
import { readdirSync, unlinkSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import type { Rect } from "@/voice/presence"
import { parseModifiers } from "./keys"
import { NO_SERVE_VERB, residentCall } from "./resident"

export const TILES = ["left", "right", "top", "bottom", "top-left", "top-right", "bottom-left", "bottom-right", "full", "center"] as const
export type Tile = (typeof TILES)[number]

/** Apps whose windows a screenshot always masks, on top of
 *  voice.excludedApps (the owner, #3412: Notes, Messages, Mail). */
export const PRIVATE_SHOT_APPS = ["Notes", "Messages", "Mail"]

export interface Display { index: number; name: string; primary: boolean; frame: Rect; visible: Rect }
export interface WindowInfo { app: string; index: number; title: string; rect: Rect; minimized: boolean }

export function isTile(v: unknown): v is Tile {
  return typeof v === "string" && (TILES as readonly string[]).includes(v)
}

/** A tile of a display's visible frame, in whole points. */
export function tileRect(tile: Tile, v: Rect): Rect {
  const hw = Math.floor(v.width / 2), hh = Math.floor(v.height / 2)
  const right = v.x + hw, low = v.y + hh
  const r = (x: number, y: number, width: number, height: number): Rect => ({ x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) })
  switch (tile) {
    case "left": return r(v.x, v.y, hw, v.height)
    case "right": return r(right, v.y, v.width - hw, v.height)
    case "top": return r(v.x, v.y, v.width, hh)
    case "bottom": return r(v.x, low, v.width, v.height - hh)
    case "top-left": return r(v.x, v.y, hw, hh)
    case "top-right": return r(right, v.y, v.width - hw, hh)
    case "bottom-left": return r(v.x, low, hw, v.height - hh)
    case "bottom-right": return r(right, low, v.width - hw, v.height - hh)
    case "full": return r(v.x, v.y, v.width, v.height)
    case "center": return r(v.x + v.width / 6, v.y + v.height / 6, (v.width * 2) / 3, (v.height * 2) / 3)
  }
}

/** The display a `display` argument names: an index, "main" (the one with
 *  the menu bar) or words in its name. Unset: the one holding `near`'s
 *  center, else the main one. */
export function pickDisplay(displays: Display[], want: unknown, near?: Rect | null): Display | null {
  if (!displays.length) return null
  const main = displays.find((d) => d.primary) ?? displays[0]
  if (want === undefined || want === null || want === "") {
    if (!near) return main
    const cx = near.x + near.width / 2, cy = near.y + near.height / 2
    return displays.find((d) => cx >= d.frame.x && cx < d.frame.x + d.frame.width && cy >= d.frame.y && cy < d.frame.y + d.frame.height) ?? main
  }
  const s = String(want).trim().toLowerCase()
  if (/^\d+$/.test(s)) return displays.find((d) => d.index === Number(s)) ?? null
  if (s === "main" || s === "primary") return main
  return displays.find((d) => d.name.toLowerCase().includes(s)) ?? null
}

/** The part of `a` inside `b`, or null when they do not meet. */
export function intersect(a: Rect, b: Rect): Rect | null {
  const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y)
  const x2 = Math.min(a.x + a.width, b.x + b.width), y2 = Math.min(a.y + a.height, b.y + b.height)
  return x2 > x && y2 > y ? { x, y, width: x2 - x, height: y2 - y } : null
}

/** Window rects (points) to cover in a shot of `region`, in the image's
 *  own pixels. Minimized windows are not on screen. */
export function maskBoxes(windows: WindowInfo[], region: Rect, image: { width: number; height: number }): Rect[] {
  const sx = image.width / region.width, sy = image.height / region.height
  const out: Rect[] = []
  for (const w of windows) {
    if (w.minimized) continue
    const hit = intersect(w.rect, region)
    if (!hit) continue
    const x = Math.max(0, Math.floor((hit.x - region.x) * sx)), y = Math.max(0, Math.floor((hit.y - region.y) * sy))
    const width = Math.min(image.width - x, Math.ceil(hit.width * sx)), height = Math.min(image.height - y, Math.ceil(hit.height * sy))
    if (width > 0 && height > 0) out.push({ x, y, width, height })
  }
  return out
}

// --- macOS: System Events and NSScreen through osascript ---

function jxa(script: string, args: string[], timeout = 8_000): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile("osascript", ["-l", "JavaScript", "-e", script, ...args], { timeout, maxBuffer: 4 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) reject(new Error(String(stderr || err.message).trim().replace(/^.*execution error: /, "")))
      else resolve(String(stdout).trim())
    })
  })
}

const SCREENS_JS = `
ObjC.import('AppKit')
function run() {
  const all = $.NSScreen.screens, n = all.count
  const f0 = all.objectAtIndex(0).frame, top = f0.origin.y + f0.size.height
  const flip = (r) => ({ x: r.origin.x, y: top - (r.origin.y + r.size.height), width: r.size.width, height: r.size.height })
  const out = []
  for (let i = 0; i < n; i++) {
    const s = all.objectAtIndex(i)
    out.push({ index: i, name: ObjC.unwrap(s.localizedName) || ('Display ' + i), primary: i === 0, frame: flip(s.frame), visible: flip(s.visibleFrame) })
  }
  return JSON.stringify(out)
}`

const WINDOWS_JS = `
function run(argv) {
  const se = Application('System Events'), out = []
  for (const name of JSON.parse(argv[0])) {
    // The exact process name first, else one holding it ("Chrome").
    let ps = se.processes.whose({ name: name })
    if (!ps.length) ps = se.processes.whose({ name: { _contains: name } })
    // Every matching process: a second one may be private too.
    for (let j = 0; j < ps.length; j++) {
      const real = ps[j].name()
      const ws = ps[j].windows
      for (let i = 0; i < ws.length; i++) {
        const w = ws[i]
        let min = false
        try { min = w.attributes.byName('AXMinimized').value() === true } catch (e) {}
        const p = w.position(), s = w.size()
        out.push({ app: real, index: i + 1, title: String(w.name() || ''), rect: { x: p[0], y: p[1], width: s[0], height: s[1] }, minimized: min })
      }
    }
  }
  return JSON.stringify(out)
}`

// Notification banners and alerts. Notification Center's own window spans
// the whole display on macOS 15 (1440x900 on the owner's Mac, 2026-12-16),
// so covering it would blank the shot; each banner inside it is an element
// whose subrole starts with AXNotificationCenter (Alert, Banner, ...).
// Desktop widgets are Notification Center windows too, and walking five of
// them took 8 s (#3817). They sit on the desktop, under layer 0; banners
// are above it. Only a window known to be down there is skipped.
export const BANNERS_JS = `
ObjC.import('CoreGraphics')
function run() {
  const se = Application('System Events'), out = []
  const ps = se.processes.whose({ name: 'NotificationCenter' })
  if (!ps.length) return '[]'
  function walk(el, d) {
    if (d > 7) return
    const kids = el.uiElements
    for (let i = 0; i < kids.length; i++) {
      const k = kids[i]
      let sr = ''
      try { sr = String(k.subrole() || '') } catch (e) {}
      if (sr.indexOf('AXNotificationCenter') === 0) {
        const p = k.position(), s = k.size()
        if (s[0] > 0 && s[1] > 0) { out.push({ x: p[0], y: p[1], width: s[0], height: s[1] }); continue }
      }
      walk(k, d + 1)
    }
  }
  const at = (x, y, w, h) => [x, y, w, h].map(Math.round).join()
  let desktop = new Set()
  const above = new Set()
  try {
    const pid = ps[0].unixId()
    // 0: every window, also a widget another window covers.
    for (const w of ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo(0, 0)))) {
      if (w.kCGWindowOwnerPID !== pid) continue
      const b = w.kCGWindowBounds
      ;(w.kCGWindowLayer < 0 ? desktop : above).add(at(b.X, b.Y, b.Width, b.Height))
    }
  } catch (e) { desktop = new Set() } // layers unknown: walk every window
  const ws = ps[0].windows, pos = ws.position(), size = ws.size()
  for (let i = 0; i < pos.length; i++) {
    const k = at(pos[i][0], pos[i][1], size[i][0], size[i][1])
    if (!desktop.has(k) || above.has(k)) walk(ws[i], 1)
  }
  return JSON.stringify(out)
}`

const FRONT_WINDOW_JS = `
function run() {
  const p = Application('System Events').processes.whose({ frontmost: true })[0]
  let title = null
  try { title = p.attributes.byName('AXFocusedWindow').value().name() } catch (e) {
    try { title = p.windows[0].name() } catch (e2) { title = null }
  }
  return JSON.stringify({ app: p.name(), title: title })
}`

const PLACE_JS = `
function run(argv) {
  const se = Application('System Events'), name = argv[0], index = Number(argv[1]), r = JSON.parse(argv[2])
  const ps = se.processes.whose({ name: name })
  if (!ps.length) throw new Error(name + ' is not running')
  const w = ps[0].windows[index - 1]
  try { if (w.attributes.byName('AXMinimized').value() === true) w.attributes.byName('AXMinimized').value = false } catch (e) {}
  w.position = [r.x, r.y]
  w.size = [r.width, r.height]
  // Some apps clamp the first move to the old display: set it again.
  w.position = [r.x, r.y]
  try { w.actions.byName('AXRaise').perform() } catch (e) {}
  const p = w.position(), s = w.size()
  return JSON.stringify({ x: p[0], y: p[1], width: s[0], height: s[1] })
}`

export async function macDisplays(): Promise<Display[]> {
  return JSON.parse(await jxa(SCREENS_JS, []))
}

/** The windows of running apps on the list, front to back per app. */
export async function macWindows(apps: string[]): Promise<WindowInfo[]> {
  if (!apps.length) return []
  return JSON.parse(await jxa(WINDOWS_JS, [JSON.stringify(apps)]))
}

/** The app in front and its focused window's title, read now; null when
 *  they cannot be told. */
export async function macFrontWindow(): Promise<{ app: string; title: string | null } | null> {
  try { return JSON.parse(await jxa(FRONT_WINDOW_JS, [])) } catch { return null }
}

/** Notification banners and alerts on screen, as windows to cover. */
export async function macBanners(): Promise<WindowInfo[]> {
  const rects: Rect[] = JSON.parse(await jxa(BANNERS_JS, []))
  return rects.map((rect, i) => ({ app: "Notification Center", index: i + 1, title: "banner", rect, minimized: false }))
}

/** Move and size one window; the rect it ended at (apps may clamp). */
export async function macPlaceWindow(app: string, index: number, rect: Rect): Promise<{ rect: Rect | null; error: string | null }> {
  try {
    return { rect: JSON.parse(await jxa(PLACE_JS, [app, String(index), JSON.stringify(rect)])), error: null }
  } catch (e: any) {
    return { rect: null, error: e?.message ?? "could not move the window" }
  }
}

/** Start an installed app by name (an Applications folder name from
 *  findApp, never a path), or bring it to the front. */
export async function macLaunch(name: string): Promise<{ app: string | null; error: string | null }> {
  const { findApp } = await import("@/voice/instant")
  const app = findApp(name)
  if (!app) return { app: null, error: `No app named "${name}" in the Applications folders.` }
  return new Promise((resolve) => {
    execFile("open", ["-a", app], { timeout: 8_000 }, (err, _out, stderr) =>
      resolve(err ? { app: null, error: String(stderr || err.message).trim() } : { app, error: null }))
  })
}

/** Press at `from`'s center and drag to `to`'s, with the real mouse,
 *  holding `modifiers` (option to copy, shift to constrain) the whole way. */
export async function macDrag(from: Rect, to: Rect, modifiers: string[] = [], button = "left"): Promise<{ error: string | null }> {
  const { helperVerb } = await import("./act")
  const pointed = await helperVerb(["point", "--x", String(from.x), "--y", String(from.y), "--w", String(from.width), "--h", String(from.height), "--hold", "0.1"])
  if (pointed) return { error: pointed }
  const cx = Math.round(to.x + to.width / 2), cy = Math.round(to.y + to.height / 2)
  return { error: await helperVerb(["drag", "--to-x", String(cx), "--to-y", String(cy), "--duration", "0.6",
    ...(button !== "left" ? ["--button", button] : []), ...(modifiers.length ? ["--mod", modifiers.join("+")] : [])]) }
}

/** Mouse down at the first point, moved through each, up at the last, in
 *  one helper call (#3603): a canvas tool that draws while the button is
 *  down. The button is never left down between calls. */
export async function macPath(points: Array<{ x: number; y: number }>, modifiers: string[] = [], button = "left"): Promise<{ error: string | null }> {
  const { helperVerb } = await import("./act")
  const [first] = points
  const pointed = await helperVerb(["point", "--x", String(first.x - 1), "--y", String(first.y - 1), "--w", "2", "--h", "2", "--instant", "--hold", "0"])
  if (pointed) return { error: pointed }
  return { error: await helperVerb(["drag", "--path", points.map((p) => `${Math.round(p.x)},${Math.round(p.y)}`).join(";"),
    ...(button !== "left" ? ["--button", button] : []), ...(modifiers.length ? ["--mod", modifiers.join("+")] : [])]) }
}

/** A key (with modifiers) down and left there, or up (#3457): held across
 *  other actions, like space held while the mouse drags. */
export async function macKeyStep(step: "down" | "up", keys: string): Promise<{ error: string | null }> {
  const r = await held(["--do", step, "--keys", keys])
  if (r !== NO_SERVE_VERB) return { error: r }
  // A helper from before #3718 takes one key, with modifiers, at a time.
  const { helperVerb } = await import("./act")
  const all = keys.split("+")
  const mods = all.filter((k) => parseModifiers(k)?.length), plain = all.filter((k) => !mods.includes(k))
  if (!plain.length) plain.push(mods.pop()!)
  const errors: string[] = []
  for (const name of plain) {
    const e = await helperVerb(["key", "--name", name, ...(mods.length ? ["--mod", mods.join("+")] : []), "--step", step, "--quiet"])
    if (e) errors.push(e)
  }
  return { error: errors.length ? errors.join("; ") : null }
}

/** One `held` verb of the warm helper (#3718); its error, else null. */
async function held(argv: string[]): Promise<string | null> {
  return (await residentCall(["held", ...argv])).error
}

/** Keep the pointer moving at dx, dy points a second until the next one;
 *  0, 0 stops it (#3718). */
export async function macSteer(dx: number, dy: number): Promise<{ error: string | null }> {
  const error = await held(["--do", "steer", "--dx", String(dx), "--dy", String(dy)])
  return { error: error === NO_SERVE_VERB ? "The Mac helper is too old to steer the pointer. Update AgentX's helper and try again." : error }
}

/** Let go of everything held, ahead of whatever the helper is doing. The
 *  names are what the daemon believes is down (#3718). */
export async function macReleaseHeld(keys: string[], button: string | null): Promise<{ error: string | null }> {
  return { error: await held(["--do", "stop", ...(keys.length ? ["--keys", keys.join("+")] : []), ...(button ? ["--button", button] : [])]) }
}

/** One step of a press in parts (#3457): down, move or up at a point,
 *  the cursor taken there with a move event the app sees. */
export async function macMouse(step: "down" | "move" | "up", at: { x: number; y: number }, button: string, modifiers: string[] = []): Promise<{ error: string | null }> {
  const where = ["--x", String(at.x), "--y", String(at.y)], mods = modifiers.length ? ["--mod", modifiers.join("+")] : []
  const r = await held(["--do", step, ...where, ...(step === "move" ? [] : ["--button", button]), ...mods])
  if (r !== NO_SERVE_VERB) return { error: r }
  const { helperVerb } = await import("./act")
  return { error: await helperVerb(["mouse", "--do", step, ...where, "--button", button, ...mods]) }
}

/** A PNG of `region` (screen points), or of the focused window when null,
 *  through the helper's capture verb. */
export async function macCapture(region: Rect | null): Promise<{ path: string; region: Rect }> {
  const { captureShot } = await import("./capture")
  const shot = await captureShot(region ? { kind: "rect", ...region } : { kind: "window" }, { out: shotPath() })
  return { path: shot.path, region: shot.region }
}

/** `region` (screen points) as cols x rows hex colours, one average colour
 *  per cell, through the helper's grid verb: one capture, no text reading. */
export async function macGrid(region: Rect | null, cols: number, rows: number): Promise<{ cells: string[][]; region: Rect }> {
  const { HELPER, HELPER_MISSING } = await import("./screen")
  const { existsSync } = await import("fs")
  if (!existsSync(HELPER)) throw new Error(HELPER_MISSING)
  const args = ["grid", "--cols", String(cols), "--rows", String(rows),
    ...(region ? ["--x", String(region.x), "--y", String(region.y), "--w", String(region.width), "--h", String(region.height)] : [])]
  const out = await new Promise<string>((resolve, reject) => {
    execFile(HELPER, args, { timeout: 5_000, maxBuffer: 1024 * 1024 }, (err, stdout) => {
      if (err && !stdout) reject(new Error(err.message)); else resolve(String(stdout))
    })
  })
  let res: any
  try { res = JSON.parse(out) } catch { throw new Error(`grid failed: ${out.slice(0, 200) || "no output"}`) }
  if (!res.ok) throw new Error(res.error ?? "grid failed")
  const r = res.region
  return { cells: res.cells, region: { x: r.x, y: r.y, width: r.w, height: r.h } }
}

/** Cover the given windows in a shot of `region`; how many were covered. */
export async function maskShot(path: string, region: Rect, windows: WindowInfo[]): Promise<number> {
  const boxes = maskBoxes(windows, region, await pngSize(path))
  await maskPng(path, boxes)
  return boxes.length
}

/** Paint the boxes (image pixels) over a PNG, in place. */
export async function maskPng(path: string, boxes: Rect[]): Promise<{ width: number; height: number }> {
  const sharp = (await import("sharp")).default
  const meta = await sharp(path).metadata()
  const size = { width: meta.width ?? 0, height: meta.height ?? 0 }
  if (!boxes.length) return size
  const over = boxes.map((b) => ({
    input: { create: { width: b.width, height: b.height, channels: 3 as const, background: { r: 40, g: 40, b: 46 } } },
    left: b.x, top: b.y,
  }))
  const out = await sharp(path).composite(over).png().toBuffer()
  const { writeFileSync } = await import("fs")
  writeFileSync(path, out)
  return size
}

/** Size of a PNG in pixels. */
export async function pngSize(path: string): Promise<{ width: number; height: number }> {
  const sharp = (await import("sharp")).default
  const meta = await sharp(path).metadata()
  return { width: meta.width ?? 0, height: meta.height ?? 0 }
}

/** Screenshots older than this are removed when the next one is taken. */
const SHOT_KEEP_MS = 60 * 60_000

export function shotPath(now = Date.now()): string {
  sweepShots(tmpdir(), now)
  return join(tmpdir(), `agentx-screenshot-${now}-${process.pid}.png`)
}

/** Remove agentx screenshots in `dir` older than SHOT_KEEP_MS. */
export function sweepShots(dir: string, now = Date.now()): number {
  let removed = 0
  let names: string[] = []
  try { names = readdirSync(dir) } catch { return 0 }
  for (const name of names) {
    const m = /^agentx-screenshot-(\d+)-\d+\.png$/.exec(name)
    if (!m || now - Number(m[1]) < SHOT_KEEP_MS) continue
    try { unlinkSync(join(dir, name)); removed++ } catch { /* gone or not ours */ }
  }
  return removed
}

export function removeQuietly(path: string): void {
  try { unlinkSync(path) } catch { /* already gone */ }
}
