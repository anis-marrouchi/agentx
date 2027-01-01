// The floating orb window (#2265 PR 2): frameless, transparent, above other
// windows and on every workspace (full-screen apps too on macOS), out of the
// taskbar, dragged by the orb itself. Let go, it glides to the nearest side of
// the screen and rests there (#3920); that place is kept in orb-state.json.
// On macOS the window is the whole screen, lets clicks through and never
// changes size: the page moves the one shape in it (#3941). This file says
// where the ball belongs, and the page how it gets there.
// It floats over the Hub too, and never moves or resizes the Hub (#3769).
//
// The page is a local file (resources/orb) and holds no token. It records
// and plays; orb-voice.ts talks to the dashboard (#2265 PR 3).

import { BrowserWindow, ipcMain, screen, systemPreferences, type Display, type IpcMainEvent } from "electron"
import { existsSync, readFileSync, writeFileSync } from "fs"
import { join } from "path"
import { withSpans } from "./orb-md.js"
import { CELL, GLIDE_MS, dockOf, glideAt, orbPlace, parsePlace, parsePull, placeIn, settle, settlePicture, speedOf, windowAt, type Area, type Dock, type Place, type Point, type Pull } from "./orb-place.js"
import type { OrbAnswer, OrbAsk, OrbSpot, OrbView } from "./orb-preload.js"

export type { OrbAnswer, OrbAsk, OrbView }

export interface OrbOptions {
  resources: string
  userData: string
  log: (message: string, err?: unknown) => void
  /** Called when the window is shown or closed, so the tray can follow. */
  onChange: () => void
  /** Called once the window is gone (#2726): a take or a call cut off with it ends. */
  onClosed?: () => void
  /** The pages that may be shown inside the orb's own (#3941); absent: none. */
  mayShow?: (url: string) => boolean
}

let win: BrowserWindow | null = null
let opts: OrbOptions
let cell: Point = { x: 0, y: 0 } // the ball's square on screen; the window follows it
let size = { width: CELL, height: CELL } // what the page shows
// macOS: the window is as large as its screen (`on`), and lets clicks through
// except on what the page draws (#3941). Elsewhere the window takes the size of
// what is shown: Linux does not tell a click-through window where the pointer
// is, and Windows stops doing so while an administrator's window is in front.
let roomy = false
let on: Area = { x: 0, y: 0, width: 0, height: 0 }
let dock: Dock = { side: "right", up: true }
// A press on the orb: where it began, its last moves, whether it caught a glide,
// and the open picture when that is what is pulled.
// `over`: what it followed ended while it was held, so a press that moves nothing sends it home.
let drag: { from: Point; trail: (Point & { t: number })[]; caught: boolean; home: Point; pull: Pull | null; over?: boolean } | null = null
// It is beside the pointer or a thing for now (#3942). That place is never saved.
let following = false
// On its way home from there: a press that catches it must not save where it was caught.
let homing = false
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

/** What says which screen it is on: the ball, or the hand that pulls the picture. */
const spot = (): Point => (drag?.pull ? { x: cell.x + drag.pull.x, y: cell.y + drag.pull.y } : cell)
const displayOf = (at: Point): Display => screen.getDisplayMatching({ ...at, width: CELL, height: CELL })
const areaOf = (at: Point): Area => displayOf(at).workArea

/** Puts the window where the ball's cell is; at rest it stays on the screen.
 *  The macOS window is where its screen is: there the page moves the ball. */
function draw(w: BrowserWindow): void {
  if (!roomy) w.setBounds(windowAt(cell, size, dock, drag || glide ? undefined : areaOf(cell)))
}

/** macOS: the window goes to the screen the ball, or the hand, is on. */
function cover(w: BrowserWindow): void {
  on = displayOf(spot()).bounds
  if (roomy) w.setBounds(on)
}

/** Takes the clicks, or lets them through to the app beneath; the page hears the pointer either way. */
function holdPointer(w: BrowserWindow, on: boolean): void {
  if (on) w.setIgnoreMouseEvents(false)
  else w.setIgnoreMouseEvents(true, { forward: true })
}

/** Tells the page where the ball belongs. `v`: the speed it was thrown with. */
function tell(v?: Point): void {
  const d = displayOf(spot())
  sendToOrb("orb:place", { x: cell.x + CELL / 2, y: cell.y + CELL / 2, ...dock, area: d.workArea, screen: d.bounds, win: on, screens: screen.getAllDisplays().length, held: !!drag, v, ...(following ? { near: true } : {}) } satisfies OrbSpot)
}

/** The corner of the window the ball is in, where the window is as small as what it shows. */
function turn(next: Dock): void {
  if (next.side === dock.side && next.up === dock.up) return
  dock = next
  if (!roomy) tell()
}

function stopGlide(): boolean {
  if (!glide) return false
  clearInterval(glide)
  glide = null
  return true
}

/** To its new place: on macOS the page moves the ball, elsewhere the window moves. */
function glideTo(w: BrowserWindow, to: Point, v?: Point): void {
  stopGlide()
  turn(dockOf(to, areaOf(to)))
  if (roomy || systemPreferences.getAnimationSettings().prefersReducedMotion) {
    cell = to
    draw(w)
    return tell(v)
  }
  const from = cell
  const began = Date.now()
  glide = setInterval(() => {
    if (w.isDestroyed()) return void stopGlide()
    const ms = Date.now() - began
    cell = glideAt(from, to, ms)
    if (ms >= GLIDE_MS) stopGlide()
    draw(w)
    if (!glide) tell()
  }, 16)
}

/** Where the saved place is on the screens there are now. */
function restPlace(): Point {
  return orbPlace(savedPlace(), screen.getAllDisplays().map((d) => d.workArea), screen.getPrimaryDisplay().workArea)
}

/** Its own place: the saved one while it follows something, else where it is. */
const homeCell = (): Point => (following ? restPlace() : cell)

/** Beside a point of the screens for now, or (null) back to its own place (#3942). Never saved. */
function goNear(w: BrowserWindow, p: Point | null): void {
  if (drag) {
    // The hand keeps it; what to do once it lets go is remembered.
    if (following) drag.over = !p
    return
  }
  if (!p) {
    if (!following) return
    following = false
    homing = true
    return glideTo(w, restPlace())
  }
  const { workArea: a } = screen.getDisplayNearestPoint({ x: Math.round(p.x), y: Math.round(p.y) })
  const within = (v: number, from: number, room: number): number => Math.round(Math.max(from, Math.min(from + room - CELL, v - CELL / 2)))
  following = true
  homing = false
  glideTo(w, { x: within(p.x, a.x, a.width), y: within(p.y, a.y, a.height) })
}

/** A screen came, went or changed: back to the saved place, or the default one. */
function replace(): void {
  if (!win || win.isDestroyed() || drag) return
  stopGlide()
  following = homing = false
  cell = restPlace()
  dock = dockOf(cell, areaOf(cell))
  cover(win)
  draw(win)
  tell()
}

/** Messages from any page but the orb's own are ignored, also from a page shown inside it. */
function fromOrb(e: IpcMainEvent): BrowserWindow | null {
  return win && !win.isDestroyed() && isOrbFrame(e) ? win : null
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
  ipcMain.on("orb:hold", (e, take: unknown) => {
    const w = fromOrb(e)
    if (w && roomy) holdPointer(w, take === true)
  })
  // The ball has left this screen for another one: the window follows it there.
  ipcMain.on("orb:hop", (e) => {
    const w = fromOrb(e)
    if (!w || !roomy) return
    cover(w)
    tell()
  })
  // In full screen it covers the menu bar and the Dock too.
  ipcMain.on("orb:full", (e, full: unknown) => fromOrb(e)?.setAlwaysOnTop(true, full === true ? "screen-saver" : "floating"))
  ipcMain.on("orb:go", (e, to: unknown) => {
    const w = fromOrb(e)
    if (!w || !to || typeof to !== "object") return
    if ("near" in to) return to.near === null ? goNear(w, null) : void (parsePlace(to.near) && goNear(w, parsePlace(to.near)))
    if (drag) return goNear(w, null)
    const displays = screen.getAllDisplays()
    const { screen: n, ...rest } = to as Place & { screen?: number }
    // What it leaves out stays as its own place has it, not as where it followed to.
    const from = homeCell()
    const area = areaOf(from)
    const next = placeIn((typeof n === "number" && displays[n] ? displays[n].workArea : null) ?? area, rest, { ...dockOf(from, area), cell: from, area })
    following = homing = false
    savePlace(next)
    glideTo(w, next)
  })
  ipcMain.on("orb:drag", (e, step: unknown, dx: unknown, dy: unknown) => {
    const w = fromOrb(e)
    if (!w) return
    if (step === "start") {
      // macOS: the ball may still be on its way there; it is caught where the page shows it.
      const at = parsePlace(dx) // the ball's centre
      const home = cell
      if (at) cell = { x: Math.round(at.x - CELL / 2), y: Math.round(at.y - CELL / 2) }
      // One that only stepped aside (rule 4) was not on its way: a press leaves its place as it was.
      const aside = !!at && (dx as { aside?: unknown }).aside === true
      const moving = stopGlide() || (!!at && !aside)
      // Caught on its way home: as if it still followed, so a tap lets it go on and only a drag is saved.
      const over = moving && homing
      if (over) following = true
      homing = false
      drag = { from: cell, home, trail: [], caught: moving && !following, pull: roomy ? parsePull(dy) : null, over }
    } else if (step === "move" && drag && typeof dx === "number" && typeof dy === "number") {
      cell = { x: Math.round(drag.from.x + dx), y: Math.round(drag.from.y + dy) }
      drag.trail.push({ ...cell, t: Date.now() })
      if (drag.trail.length > 32) drag.trail.shift()
      // An open picture stays as it is until it is let go.
      if (!drag.pull) turn(dockOf(cell, areaOf(cell)))
      draw(w)
      if (roomy) tell()
    } else if (step === "end" && drag) {
      const { trail, caught, pull, home, over } = drag
      const area = areaOf(spot())
      drag = null
      // A press that moved nothing (a tap, a hold to talk) leaves the orb where it is.
      if (!trail.length && !caught && !pull) {
        cell = home
        return over ? goNear(w, null) : undefined
      }
      following = false
      const v = speedOf(trail, Date.now())
      const to = pull ? settlePicture(cell, v, area, pull) : settle(cell, v, area)
      savePlace(to)
      glideTo(w, to, v)
    }
  })
  screen.on("display-added", replace)
  screen.on("display-removed", replace)
  screen.on("display-metrics-changed", replace)
}

function createOrb(): BrowserWindow {
  following = false
  cell = restPlace()
  size = { width: CELL, height: CELL } // the page sends its real size once loaded
  dock = dockOf(cell, areaOf(cell))
  roomy = process.platform === "darwin"
  on = displayOf(cell).bounds
  const w = new BrowserWindow({
    ...(roomy ? on : windowAt(cell, size, dock)),
    title: "AgentX orb",
    frame: false,
    transparent: true,
    backgroundColor: "#00000000",
    hasShadow: false, // the page draws its own shadow around the orb
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    enableLargerThanScreen: roomy, // macOS would push it under the menu bar
    skipTaskbar: true,
    alwaysOnTop: true,
    show: false,
    webPreferences: {
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      preload: join(__dirname, "orb-preload.js"),
      nodeIntegrationInSubFrames: true, // no Node there either: only the preload, for the picture (orb-picture.ts)
      autoplayPolicy: "no-user-gesture-required", // the picture plays the answers it drew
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
  w.webContents.on("will-frame-navigate", (event) => {
    if (!event.isMainFrame && !opts.mayShow?.(event.url)) event.preventDefault()
  })
  w.webContents.on("did-fail-load", (_e, code, desc) => opts.log(`orb page did not load (${code} ${desc})`))
  w.webContents.on("did-finish-load", () => tell())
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

/** Where the ball rests, as element() names a place, and its screen's work area; null while it is closed or held (#3942). */
export function orbRest(): { side: "left" | "right"; height: number; area: Area } | null {
  if (!orbVisible() || drag) return null
  const at = homeCell()
  const area = areaOf(at)
  const height = (at.y - area.y) / Math.max(1, area.height - CELL)
  return { side: dockOf(at, area).side, height: Math.max(0, Math.min(1, height)), area }
}

/** The ball's centre on the screens now; null while it is closed or held (#3942). */
export function orbBall(): Point | null {
  return orbVisible() && !drag ? { x: cell.x + CELL / 2, y: cell.y + CELL / 2 } : null
}

/** The keyboard goes to the orb's window. */
export function focusOrb(): void {
  if (win && !win.isDestroyed()) win.focus()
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

/** True for a message of the orb page itself, not of a page shown inside it. */
export function isOrbFrame(e: IpcMainEvent | Electron.IpcMainInvokeEvent): boolean {
  return isOrbContents(e.sender) && e.senderFrame === win?.webContents.mainFrame
}

/**
 * Changes the one element from outside its page (#3941): the same control the
 * page itself uses, with the same rules (resources/orb/orb-shape.js). Null when
 * the orb is closed.
 */
export async function orbElement(ask: OrbAsk, by: "agent" | "side" = "agent"): Promise<OrbAnswer | null> {
  if (!win || win.isDestroyed()) return null
  return (await win.webContents.executeJavaScript(`agentxElement(${JSON.stringify(ask)}, ${JSON.stringify(by)})`)) as OrbAnswer
}

/** True for the orb page's own contents (its microphone and its messages). */
export function isOrbContents(wc: Electron.WebContents): boolean {
  return !!win && !win.isDestroyed() && wc === win.webContents
}
