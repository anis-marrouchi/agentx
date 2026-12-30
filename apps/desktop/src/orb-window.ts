// The floating orb window (#2265 PR 2): frameless, transparent, above other
// windows and on every workspace (full-screen apps too on macOS), out of the
// taskbar, dragged by the orb itself. Let go, it glides to the nearest side of
// the screen and rests there (#3920); that place is kept in orb-state.json.
// It floats over the Hub too, and never moves or resizes the Hub (#3769).
//
// The page is a local file (resources/orb) and holds no token. It records
// and plays; orb-voice.ts talks to the dashboard (#2265 PR 3).

import { BrowserWindow, ipcMain, screen, systemPreferences, type IpcMainEvent } from "electron"
import { existsSync, readFileSync, writeFileSync } from "fs"
import { join } from "path"
import { withSpans } from "./orb-md.js"
import { CELL, GLIDE_MS, dockOf, glideAt, orbPlace, parsePlace, roomyAt, settle, speedOf, windowAt, type Area, type Dock, type Point } from "./orb-place.js"
import type { OrbView } from "./orb-preload.js"

export type { OrbView }

export interface OrbOptions {
  resources: string
  userData: string
  log: (message: string, err?: unknown) => void
  /** Called when the window is shown or closed, so the tray can follow. */
  onChange: () => void
  /** Called once the window is gone (#2726): a take or a call cut off with it ends. */
  onClosed?: () => void
}

let win: BrowserWindow | null = null
let opts: OrbOptions
let cell: Point = { x: 0, y: 0 } // the ball's square on screen; the window follows it
let size = { width: CELL, height: CELL } // what the page shows
// macOS: the window keeps the room for the marks and the pill, and lets clicks
// through except on what the page draws (#3920). Elsewhere the window takes the
// size of what is shown: Linux does not tell a click-through window where the
// pointer is, and Windows stops doing so while an administrator's window is in front.
let roomy = false
let dock: Dock = { side: "right", up: true }
// A press on the orb: where it began, its last moves, and whether it caught a glide.
let drag: { from: Point; trail: (Point & { t: number })[]; caught: boolean } | null = null
let glide: ReturnType<typeof setInterval> | null = null

const placeFile = (): string => join(opts.userData, "orb-state.json")

function savedPlace(): Point | null {
  try {
    return existsSync(placeFile()) ? parsePlace(JSON.parse(readFileSync(placeFile(), "utf8"))) : null
  } catch (err) {
    opts.log("orb place unreadable, using the default place", err)
    return null
  }
}

function savePlace(at: Point): void {
  try {
    writeFileSync(placeFile(), JSON.stringify(at))
  } catch (err) {
    opts.log("could not save the orb place", err)
  }
}

const areaOf = (at: Point): Area => screen.getDisplayMatching({ ...at, width: CELL, height: CELL }).workArea

/** Puts the window where the ball's cell is; at rest it stays on the screen. */
function draw(w: BrowserWindow): void {
  w.setBounds(roomy ? roomyAt(cell) : windowAt(cell, size, dock, drag || glide ? undefined : areaOf(cell)))
}

/** Takes the clicks, or lets them through to the app beneath; the page hears the pointer either way. */
function holdPointer(w: BrowserWindow, on: boolean): void {
  if (on) w.setIgnoreMouseEvents(false)
  else w.setIgnoreMouseEvents(true, { forward: true })
}

/** The page keeps the ball in the corner of the window nearest the screen edge. */
function turn(next: Dock): void {
  if (next.side === dock.side && next.up === dock.up) return
  dock = next
  sendToOrb("orb:dock", dock)
}

function stopGlide(): boolean {
  if (!glide) return false
  clearInterval(glide)
  glide = null
  return true
}

function glideTo(w: BrowserWindow, to: Point): void {
  stopGlide()
  turn(dockOf(to, areaOf(to)))
  if (systemPreferences.getAnimationSettings().prefersReducedMotion) {
    cell = to
    draw(w)
    return
  }
  const from = cell
  const began = Date.now()
  glide = setInterval(() => {
    if (w.isDestroyed()) return void stopGlide()
    const ms = Date.now() - began
    cell = glideAt(from, to, ms)
    if (ms >= GLIDE_MS) stopGlide()
    draw(w)
  }, 16)
}

/** Where the saved place is on the screens there are now. */
function restPlace(): Point {
  return orbPlace(savedPlace(), screen.getAllDisplays().map((d) => d.workArea), screen.getPrimaryDisplay().workArea)
}

/** A screen came, went or changed: back to the saved place, or the default one. */
function replace(): void {
  if (!win || win.isDestroyed() || drag) return
  stopGlide()
  cell = restPlace()
  turn(dockOf(cell, areaOf(cell)))
  draw(win)
}

/** Messages from any page but the orb's are ignored. */
function fromOrb(e: IpcMainEvent): BrowserWindow | null {
  return win && !win.isDestroyed() && e.sender === win.webContents ? win : null
}

export function setupOrb(o: OrbOptions): void {
  opts = o
  ipcMain.on("orb:resize", (e, width: unknown, height: unknown) => {
    const w = fromOrb(e)
    // C4: NaN and Infinity are numbers too.
    if (!w || roomy || typeof width !== "number" || typeof height !== "number" || !Number.isFinite(width) || !Number.isFinite(height)) return
    size = { width: Math.min(width, 480), height: Math.min(height, 480) }
    draw(w)
  })
  ipcMain.on("orb:hold", (e, on: unknown) => {
    const w = fromOrb(e)
    if (w && roomy) holdPointer(w, on === true)
  })
  ipcMain.on("orb:drag", (e, step: unknown, dx: unknown, dy: unknown) => {
    const w = fromOrb(e)
    if (!w) return
    if (step === "start") {
      drag = { from: cell, trail: [], caught: stopGlide() }
    } else if (step === "move" && drag && typeof dx === "number" && typeof dy === "number") {
      cell = { x: Math.round(drag.from.x + dx), y: Math.round(drag.from.y + dy) }
      drag.trail.push({ ...cell, t: Date.now() })
      if (drag.trail.length > 32) drag.trail.shift()
      turn(dockOf(cell, areaOf(cell)))
      draw(w)
    } else if (step === "end" && drag) {
      const { trail, caught } = drag
      drag = null
      // A press that moved nothing (a tap, a hold to talk) leaves the orb where it is.
      if (!trail.length && !caught) return
      const to = settle(cell, speedOf(trail, Date.now()), areaOf(cell))
      savePlace(to)
      glideTo(w, to)
    }
  })
  screen.on("display-added", replace)
  screen.on("display-removed", replace)
  screen.on("display-metrics-changed", replace)
}

function createOrb(): BrowserWindow {
  cell = restPlace()
  size = { width: CELL, height: CELL } // the page sends its real size once loaded
  dock = dockOf(cell, areaOf(cell))
  roomy = process.platform === "darwin"
  const w = new BrowserWindow({
    ...(roomy ? roomyAt(cell) : windowAt(cell, size, dock)),
    title: "AgentX orb",
    frame: false,
    transparent: true,
    backgroundColor: "#00000000",
    hasShadow: false, // the page draws its own shadow around the orb
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    enableLargerThanScreen: roomy, // macOS would push the empty room back inside the screen, and the ball with it
    skipTaskbar: true,
    alwaysOnTop: true,
    show: false,
    webPreferences: {
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      preload: join(__dirname, "orb-preload.js"),
    },
  })
  // 'floating' keeps it above normal windows without covering menus and the Dock.
  w.setAlwaysOnTop(true, "floating")
  // skipTransformProcessType: without it, Electron turns the whole app into a
  // macOS UIElement here, so AgentX drops out of the Dock and Cmd-Tab.
  w.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true })
  if (roomy) holdPointer(w, false)
  // The orb page never opens other pages.
  w.webContents.setWindowOpenHandler(() => ({ action: "deny" }))
  w.webContents.on("will-navigate", (event) => event.preventDefault())
  w.webContents.on("did-fail-load", (_e, code, desc) => opts.log(`orb page did not load (${code} ${desc})`))
  w.webContents.on("did-finish-load", () => sendToOrb("orb:dock", dock))
  w.once("ready-to-show", () => w.showInactive())
  w.on("show", opts.onChange)
  w.on("closed", () => {
    win = null
    stopGlide()
    drag = null
    opts.onClosed?.()
    opts.onChange()
  })
  void w.loadFile(join(opts.resources, "orb", "orb.html"), { query: roomy ? { room: "1" } : {} })
  return w
}

export function orbVisible(): boolean {
  return !!win && !win.isDestroyed() && win.isVisible()
}

export function showOrb(): void {
  if (!win || win.isDestroyed()) win = createOrb()
  else win.showInactive()
}

export function hideOrb(): void {
  if (!win || win.isDestroyed()) return
  win.close()
}

/** Runs `then` once the orb page has loaded: at once when it has, never when the orb is closed. */
export function whenOrbLoaded(then: () => void): void {
  if (!win || win.isDestroyed()) return
  if (win.webContents.isLoading()) win.webContents.once("did-finish-load", then)
  else then()
}

/** What the orb shows; its text and phrases go as rich-text spans (#2722). */
export function showOrbState(view: OrbView): void {
  sendToOrb("orb:state", withSpans(view))
}

/** A message to the orb page; dropped when the orb is closed. */
export function sendToOrb(channel: string, ...args: unknown[]): void {
  if (win && !win.isDestroyed()) win.webContents.send(channel, ...args)
}

/** True for the orb page's own contents (its microphone and its messages). */
export function isOrbContents(wc: Electron.WebContents): boolean {
  return !!win && !win.isDestroyed() && wc === win.webContents
}
