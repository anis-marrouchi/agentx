// Computer use for agent sessions (#2955): the agentx_computer tool.
//
//   POST /computer   {agentId, action, target?, text?, keys?, rect?, confirmed?}
//                    with X-AgentX-Task, or X-AgentX-Channel + X-AgentX-Chat:
//                    a running turn of agentId (as POST /calls).
//
//   look    what is in the front window: controls and text, with rects
//   point   the agent's drawn cursor glides to `target` (words) or `rect`
//           and highlights it, `text` in its bubble. Never the real mouse.
//           `style` {shape, colors, animate, width, seconds} (#3446)
//   scroll  `text` "down 5" / "up" / "page down" / "a little down" / "to
//           the top" / "bottom", over `target` when given; `until` words:
//           a step at a time until they show (#3457)
//   open    `target` a web address or a file or folder path
//   click   `target`; type: `target` (the field) and `text`, or no target:
//           where the cursor is (dictation, #3457); key: `keys`
//   hold    `keys` one key, or the mouse (`button`, `modifiers`) on
//           `target`, held for `seconds` (#3457)
//   down    `keys` (several, "w+d") or a mouse `button` at a point, left
//           down until up or stop (#3718); up: those `keys`, the button, or
//           with nothing named, all of it
//   steer   the mouse keeps moving: `text` "left", "up and right 300",
//           "faster", "straight", or `dx`, `dy` points a second (#3718)
//   stop    every key and button up and all movement over, at once
//   window  `app` (and `title`) to a `tile`, a `rect` or a `display` (#3412)
//   layout  `items` [{app or url, tile, display?}]: several windows at once
//           click with no target: at a bare `rect` or `x`, `y` (a canvas
//           has no words, #3603), what is there hit-tested for risk first
//   drag    from `target` or `rect` to `to` or `toRect`, the real mouse,
//           `modifiers` held the whole way; or `points`: down at the
//           first, through each, up at the last (#3603). Click, hover,
//           point, scroll and drag take a bare point {x, y} as their rect
//   screenshot  all displays, a `display`, an `app`'s window or a framed
//           `rect`; Notes, Messages, Mail and excluded apps painted over;
//           `marks: true` keeps the drawn marks in it
//   draw    `shapes` [{kind, points or rect, color, width, text, id,
//           label, style}] over the live screen, around `target` when
//           given; `fade` seconds; `group` and `style` for all of them
//   clear   the drawn marks, the one `id`, or one `group`
//   app     `app` by name, `do` open (default), focus, minimize, restore,
//           fullscreen, hide or quit (#3413); open takes a `target` file or
//           address to open in it and, for Chrome, a `profile`; minimize
//           and fullscreen take a `title`, and a minimize is read
//           back by the app verb itself (#3476). Needs
//           allowActions; quit needs `confirmed`. A name that is not one
//           installed app for sure is refused with its close matches.
//   zoom   `text` in, out or reset on the front app, `steps` times (#3416)
//   menu   `target` a path like "Image > Adjustments > Gradient Map" in
//           the front app (`app` names the one you mean); an unknown path
//           lists what that menu holds (#3418)
//   undo   cmd+z in the app the agent last acted in, and says what it
//           undid; refuses in another app (#3418)
//   select  `target` words: select them and read them back; `edit`
//           replace (with `text`) or delete them once read back
//
// After type and select's edit the field is read back (#3612): text that is
// not there is not done. A press that did nothing names the dialog open in
// the window. A click the helper refuses is tried once more on the words
// read off the window, and the answer says which way worked.
//
//   show    `text` words or emoji in very large type on a dark card
//           (#3415): `size` XXS, XS, S, M, L (default), XL, XXL, or bigger / smaller
//           of what is up (no text needed); `at` center (default), top,
//           bottom, a corner or pointer; `seconds` (default 30, 0: until
//           closed); `close: true` takes it off. Hidden from screenshots
//           unless marks: true
//
// window, layout, drag and an open with `display` or `tile` move things on
// the owner's screen: they need allowActions and `confirmed` (the owner
// said yes in this turn), and say what moves in the agent's bubble first.
//
// look, point, scroll and open change nothing, so any agent may. click,
// type and key need agents.<id>.presence.allowActions, the switch the old
// orb's act mode had (the owner turns it on per agent). Kept from lessons:
// close controls and cmd+w only when the words ask to close (closeBlocked,
// closesByKeys), a key that leaves the app only after a yes (leavesApp), the helper's
// --expect hit check and its send-field guard, and nothing while another
// holds the floor. Send, submit, pay, delete, Enter and a new line in
// typed text, and any text into a compose field, need `confirmed`:
// the person said yes in this turn.
//
// The screen moves on after a step (#3407): a page loads after open, a
// scroll coasts, a click navigates, the person switches windows. So open,
// scroll, click, type and key drop the drawn highlight and the line said
// with it (they mark where things were), and the next read waits for the
// screen to stop changing first: a point lands where things are, not where
// they were. A page still loading can look still, so words not found soon
// after an open are read again until they show (OPEN_LOAD_MS).
//
// Mesh-gated (isMeshGatedPath): it acts on this host's screen.

import { asksToClose, closeBlocked, guessedCandidate } from "@/computer-use/candidates"
import { chooseIcon, iconsFor, iconsMeant, ICON_WORDS, type IconGuess, type IconLook } from "@/computer-use/icons"
import { diffBoard, parseBoard } from "@/computer-use/board"
import { coversMost, coversRequest, matchByLabel, narrowToWords, openTarget, pickTarget, STOPPED, wordPlaces, wordsOf, type WordBox } from "@/computer-use/act"
import { APP_VERBS, isAppVerb, PROFILE_APPS, resolveApp, resolveProfile, type AppVerb } from "@/computer-use/apps"
import { closesByKeys, leavesApp } from "@/voice/live-teach-plan"
import { heldKeys, normalizeKeys, nudge, parseModifiers, steering } from "@/computer-use/keys"
import { heldInput, MAX_DOWN_MS } from "@/daemon/held-input"
import type { ActResult, KeysTo, TeachDeps } from "@/voice/live-teach"
import type { Presence, Rect } from "@/voice/presence"
import type { Reply } from "@/daemon/voice-talk-api"
import type { CallerProof } from "@/calls/service"
import { DEFAULT_EXCLUDED_APPS, isExcludedApp, riskyClick, riskyKey } from "@/voice/safety"
import { MAX_SHAPES, parseShape, parseStyle, type Annotator, type FocusStyle, type Shape } from "@/computer-use/annotate"
import { isPanelSize, PANEL_ID, PANEL_SECONDS, stepSize, PANEL_SIZES, type PanelHost, type PanelSize } from "@/computer-use/panel"
import { PANEL_PLACES, type PanelPlace } from "@/computer-use/annotate"
import { menuRisk, parseMenuPath, type MenuResult } from "@/computer-use/menu"
import { pageArgs, type PageDeps } from "@/computer-use/page-dom"
import { MAX_ZOOM_STEPS, ZOOM_KEYS, editLanded, firstWordAim, notText, parseZoom, sameWords, type Hit, type Zoom } from "@/computer-use/text"
import { PRIVATE_SHOT_APPS, intersect, isTile, pickDisplay, tileRect, TILES, type Display, type WindowInfo } from "@/computer-use/windows"

export const COMPUTER_ACTIONS = ["look", "point", "scroll", "open", "click", "type", "key", "hover", "window", "layout", "drag", "screenshot", "draw", "clear", "app", "zoom", "select", "menu", "undo", "hold", "show", "down", "move", "steer", "up", "stop", "page", "wait"] as const
export type ComputerAction = (typeof COMPUTER_ACTIONS)[number]

export interface ComputerItem {
  id: number; role: string; label: string; shown?: string; rect: Rect | null; closes?: boolean
  /** OCR: each word's own box (#3475). Kept off the look's items. */
  words?: WordBox[]
  /** Accessibility: where the read's request words sit inside the text. */
  found?: Rect[]
  /** Accessibility: what the control holds, to check typing into it
   *  landed (#3612). Kept off the look's items: it can be long or private. */
  value?: string
  /** Named by the icon model, not by the app (#3806): how sure, 0 to 1. */
  guessed?: number
}
export interface ComputerScreen {
  app: string; window: string | null; items: ComputerItem[]; ocr: boolean
  /** The words on the window were wanted but not read in time (#3880). */
  ocrLate?: boolean
  /** The dialog or sheet open in it, by its title or first words (#3612). */
  dialog?: string | null
}

export interface ComputerDeps {
  isRunningTurn(agentId: string, proof: CallerProof): boolean
  allowActions(agentId: string): boolean
  /** Who holds the floor when it is not this agent, else null. */
  floorHeldByOther(agentId: string): string | null
  /** The agent's warm drawn cursor (one per agent, kept between calls). */
  pointer(agentId: string): Presence
  /** Told what `point` marks: the orb goes beside it during a talk (#3942). */
  pointed?(rect: Rect): void
  /** The front window; with `ocr`, text read off it is added even when
   *  the accessibility tree is rich. */
  read(opts: { ocr: boolean; request?: string }): Promise<ComputerScreen>
  /** The front window's icons, named by a small model on this computer
   *  (#3806), never of an app in `refuse`. Unset: not here. */
  icons?(refuse: string[]): Promise<IconLook>
  scroll(text: string, rect: Rect | null): Promise<string | null>
  open(target: string): Promise<{ opened: string | null; error: string | null }>
  press(step: Extract<Parameters<TeachDeps["act"]>[0], { action: "click" | "type" | "key" | "keys" | "hover" | "hold" }>): Promise<ActResult>
  log(msg: string): void
  /** The pointer's line, to be said aloud if a voice talk is live (#3397).
   *  True when it is being said now, word for word (#3437). */
  speak?(agentId: string, line: string): boolean | void
  now?(): number
  /** The app in front, when it can be told. */
  frontApp?(): Promise<string | null>
  /** The app in front and its window's title, read now and never from a
   *  cache (#3817): for a key meant for one app or window. */
  frontWindow?(): Promise<{ app: string; title: string | null } | null>
  /** `voice.excludedApps`; unset: the default list. */
  excludedApps?(): string[] | undefined
  /** Wait, bounded, until the screen stops changing; `sinceMs` since the
   *  step that changed it; `moved`: that change was seen on screen. Null
   *  when it could not be watched. */
  settle?(sinceMs: number, moved?: boolean): Promise<{ stable: boolean } | null>
  /** Kept between calls: see ComputerState. */
  state?: ComputerState
  /** Waits between reads of a page that is still loading; unset: a timer. */
  sleep?(ms: number): Promise<void>
  /** Windows, displays and screenshots (#3412); unset: not on this computer. */
  desk?: DeskDeps
  /** The warm marks overlay (#3414); unset: no drawing on this computer. */
  annotate?(): Annotator
  /** The big text panel (#3415), over the same overlay. */
  panel?: PanelHost
  /** Apps by name (#3413); unset: not on this computer. */
  apps?: AppDeps
  /** Zoom menus and the selection read-back (#3416); unset: not here. */
  text?: TextDeps
  /** Click a menu item by its path in the front app (#3418); unset: not here. */
  menu?(path: string[]): Promise<MenuResult>
  /** One step of a press in parts (#3457): down, move or up at a point. */
  mouse?(step: MouseStep, at: { x: number; y: number }, button: MouseButton, modifiers: string[]): Promise<{ error: string | null }>
  /** Keys down together and left there, or up (#3457, #3718). */
  keyStep?(step: "down" | "up", keys: string): Promise<{ error: string | null }>
  /** Keep the pointer moving, in points a second; 0, 0 stops it (#3718). */
  steer?(dx: number, dy: number): Promise<{ error: string | null }>
  /** Let go of everything held in one go; unset: key by key (#3718). */
  releaseHeld?(keys: string[], button: string | null): Promise<{ error: string | null }>
  /** End the timed holds, bursts and drags under way (#3718). */
  stopRuns?(): Promise<void>
  /** Something is held, or nothing any more: watch for Esc twice (#3718). */
  holding?(agentId: string, on: boolean): void
  /** Page changes in the agent Chrome over CDP (#3027); unset: not here. */
  page?: PageDeps
}

export type MouseStep = "down" | "move" | "up"
export const MOUSE_BUTTONS = ["left", "right", "middle", "back", "forward"] as const
export type MouseButton = typeof MOUSE_BUTTONS[number]
const isButton = (b: string): b is MouseButton => (MOUSE_BUTTONS as readonly string[]).includes(b)
const BUTTON_HINT = `button: ${MOUSE_BUTTONS.join(", ")}`
export { MAX_DOWN_MS }
/** Modifiers left down, joined into every mouse action, so "hold shift,
 *  click, click, let go" selects the way a hand does. */
const withHeld = (mods: string[]): string[] => [...new Set([...mods, ...heldInput.modifiers])]
const middleOf = (r: Rect) => ({ x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) })

export interface AppDeps {
  /** Installed app names. */
  installed(): string[]
  /** The app's profiles (Chrome), by folder and shown name. */
  profiles(app: string): { dir: string; name: string }[]
  /** Do the verb; null when it worked, else why not. */
  run(app: string, verb: AppVerb, opts: { target?: string; profile?: string; title?: string }): Promise<string | null>
}

export interface TextDeps {
  /** Click the front app's zoom menu item; via null when it has none. */
  zoom(zoom: Zoom): Promise<{ via: string | null; error?: string }>
  /** The focused element's selected text; null when it cannot be read. */
  selected(): Promise<{ text: string | null; role: string }>
  /** All the text of the focused field, to check an edit landed (#3612);
   *  null when it cannot be read or is a password. */
  field?(): Promise<string | null>
  /** Type into whatever has focus, the selection replaced. `draft`: the
   *  person said yes, so a compose field takes it too (#3819). `at`: the
   *  field clicked for it; with the cursor elsewhere nothing is typed
   *  (#3880). `field`: what it went into; `unchecked`: an older helper. */
  typeHere(text: string, draft: boolean, at?: { x: number; y: number }): Promise<{ error: string | null; field?: string; unchecked?: true }>
  /** What is under a point, by accessibility; null when it cannot be told. */
  under(point: { x: number; y: number }): Promise<Hit | null>
}

/** What the last call left behind, so the next one knows to wait. */
export interface ComputerState {
  /** When open, scroll, click, type, key, window, layout or drag last changed
   *  the screen; null once a read has waited for it. */
  changedAt?: number | null
  /** When open last opened a page or file; null once anything else changed
   *  the screen. A point soon after waits for the page to load. */
  openedAt?: number | null
  /** The app in front at the last call. */
  front?: string | null
  /** The last thing the agent did to an app, for undo (#3418). */
  last?: { app: string; what: string } | null
  /** Where an agent last clicked, while the cursor should still be there:
   *  typing with no target checks it (#3880). */
  clicked?: { agentId: string; at: { x: number; y: number }; when: number } | null
  /** The wait for the screen to settle, started as soon as a step changed
   *  it (#3410): it runs while the model thinks, so the next call seldom
   *  waits at all. Null once a call has taken it. */
  settling?: Promise<unknown> | null
}

/** How long after `open` a point waits for the page to show its words. */
export const OPEN_LOAD_MS = 10_000
/** How long the marks overlay takes to show itself to capture. */
export const SHARE_MS = 60
/** `wait`: how long it waits unless told, and the most it may (#3612). */
export const WAIT_SECONDS = 10
export const MAX_WAIT_SECONDS = 30
/** Longest target (not a link or path) and text in one call. Longer is
 *  refused, never cut: a cut link opened a broken draft (#3880). */
export const MAX_TARGET = 300
export const MAX_TEXT = 2000
/** How long a click says where the next typing should go. */
const CLICKED_MS = 60_000
/** Actions that leave the typing cursor where the last click put it. */
const KEEPS_CURSOR = new Set<ComputerAction>(["look", "point", "wait", "screenshot", "draw", "show", "clear", "hover"])
const OCR_LATE = "The words on the window could not be read in time (the text reader is slow just now), so only the controls the app declares were checked."
const OLD_HELPER = "The desktop helper on this computer is older and did not check which field took the text: look, and tell the owner to run agentx desktop install."
/** Between reads of a page that is still loading. */
export const LOAD_POLL_MS = 750

/** The control the request names, only when it carries most of the
 *  request's words: a single shared word is a different control. */
function pick<C extends { id: number; label: string; shown?: string; rect: Rect | null }>(request: string, items: C[]): C | null {
  const c = matchByLabel(request, items.filter((i) => i.rect))
  return c && coversMost(request, c) ? c : null
}

/** The rect of the words asked for, not of the whole line or text they
 *  sit in (#3475): the app's own box for them, else OCR's word boxes,
 *  else a share of the line by characters. */
function tight(target: string, c: ComputerItem & { rect: Rect }): Rect {
  if (c.found?.length && !coversRequest(c.label, { label: target })) return c.found[0]
  return c.role === "OCRText" ? narrowToWords(c.label, c.rect, target, c.words) : c.rect
}

/** Every place on screen the target's words are written, one tight rect
 *  each (#3475), for a look with target: marks drawn on these sit on the
 *  words. A place read twice (tree and OCR) is listed once. */
export function matchesOf(target: string, items: ComputerItem[]): Array<{ id: number; label: string; rect: Rect }> {
  const want = target.trim()
  if (!want) return []
  const out: Array<{ id: number; label: string; rect: Rect }> = []
  const inside = (r: Rect, p: { x: number; y: number }) => p.x >= r.x && p.x <= r.x + r.width && p.y >= r.y && p.y <= r.y + r.height
  const add = (id: number, label: string, rect: Rect) => {
    const mid = { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }
    if (out.some((o) => inside(o.rect, mid))) return
    out.push({ id, label, rect })
  }
  for (const c of items) {
    if (!c.rect) continue
    const name = nameOf(c)
    if (c.found?.length) { for (const r of c.found) add(c.id, name, r); continue }
    if (c.words?.length) { for (const r of wordPlaces(want, c.words)) add(c.id, name, r) }
    if (coversRequest(want, c) && coversMost(name, { label: want })) add(c.id, name, c.rect)
  }
  return out.slice(0, MAX_ITEMS)
}

/** The name to say: a label with no letters ("0", a value) says little,
 *  the text shown on the control says what it is. */
const nameOf = (c: { label: string; shown?: string }) => (/\p{L}/u.test(c.label) ? c.label : c.shown ?? c.label)

/** Says the pointer's line only inside a live voice talk, and never over
 *  speech (#3397). A Claude voice talk says it now, word for word, while
 *  the pointer moves (#3437): true, so the result can tell the agent it
 *  was said. Another live talk says it at its next pause, else talk mode
 *  says it when nothing else is being said. */
export function speakPointed(agentId: string, line: string, voice: {
  talks(): { agentId: string; relay: (message: string, done: (said: boolean) => void) => boolean; sayNow?: (line: string) => boolean }[]
  talkMode(agentId: string, line: string): boolean
}): boolean {
  const live = voice.talks().find((t) => t.agentId === agentId)
  if (!live) { voice.talkMode(agentId, line); return false }
  if (live.sayNow?.(line)) return true
  live.relay("[Pointer] You are pointing at something on their screen, with this line beside the pointer:\n" + line +
    "\nWhen there is room, say that line in its own language. Skip it if you already said it.", () => {})
  return false
}

/** On a point result whose line the live talk is saying now (#3437). */
const SPOKEN_NOTE = "This line is being said aloud now: do not say it again."

export interface DeskDeps {
  displays(): Promise<Display[]>
  /** Windows of the running apps named (exact, else a name holding it). */
  windows(apps: string[]): Promise<WindowInfo[]>
  /** Notification banners on screen: any app's preview may be private. */
  banners(): Promise<WindowInfo[]>
  place(app: string, index: number, rect: Rect): Promise<{ rect: Rect | null; error: string | null }>
  /** Start an installed app by name, or bring it forward. */
  launch(app: string): Promise<{ app: string | null; error: string | null }>
  /** `modifiers` are held from press to release. */
  drag(from: Rect, to: Rect, modifiers?: string[], button?: MouseButton): Promise<{ error: string | null }>
  /** Mouse down at the first point, moved through each, up at the last (#3603). */
  path?(points: Array<{ x: number; y: number }>, modifiers?: string[], button?: MouseButton): Promise<{ error: string | null }>
  /** A PNG of the region (points), or of the focused window when null. */
  capture(region: Rect | null): Promise<{ path: string; region: Rect }>
  /** The region (or the focused window when null) as cols x rows hex colours. */
  grid?(region: Rect | null, cols: number, rows: number): Promise<{ cells: string[][]; region: Rect }>
  /** Cover these windows in the shot; how many were covered. */
  mask(path: string, region: Rect, windows: WindowInfo[]): Promise<number>
  remove(path: string): void
  sleep?(ms: number): Promise<void>
}

/** At most this many windows in one layout. */
const MAX_LAYOUT = 6
/** How long a started app has to show a window. */
const LAUNCH_WAIT_MS = 6_000

const ENTER = /^(enter|return)$/i

const MAX_ITEMS = 120

export function isComputerPath(path: string): boolean {
  return path === "/computer"
}

function asRect(v: unknown): Rect | null {
  const r = v as Record<string, unknown> | null
  if (!r || typeof r !== "object") return null
  const [x, y, width, height] = [r.x, r.y, r.width ?? r.w, r.height ?? r.h].map(Number)
  return [x, y, width, height].every(Number.isFinite) && width > 0 && height > 0 ? { x, y, width, height } : null
}

/** A rect, or a bare point {x, y} as a small rect centred on it: a canvas
 *  (CAD, games, maps) has no words and no size to aim at (#3603). */
function asSpot(v: unknown): Rect | null {
  const r = asRect(v)
  if (r) return r
  const p = v as Record<string, unknown> | null
  if (!p || typeof p !== "object" || typeof p.x !== "number" || typeof p.y !== "number") return null
  return Number.isFinite(p.x) && Number.isFinite(p.y) ? { x: p.x - 1, y: p.y - 1, width: 2, height: 2 } : null
}

/** Actions that take a bare point for their rect (#3603). */
const SPOT_ACTIONS = new Set<ComputerAction>(["click", "hover", "point", "scroll", "drag", "down", "move", "up"])

/** At most this many points in one mouse path. */
export const MAX_PATH_POINTS = 200

/** A mouse path: 2 to MAX_PATH_POINTS of {x, y} or [x, y]; null otherwise. */
function asPoints(v: unknown): Array<{ x: number; y: number }> | null {
  if (!Array.isArray(v) || v.length < 2 || v.length > MAX_PATH_POINTS) return null
  const out = v.map((p) => Array.isArray(p) ? { x: p[0], y: p[1] } : (p ?? {}) as { x: unknown; y: unknown })
  return out.every((p) => typeof p.x === "number" && typeof p.y === "number" && Number.isFinite(p.x) && Number.isFinite(p.y))
    ? out as Array<{ x: number; y: number }> : null
}

const center = (r: Rect) => `${Math.round(r.x + r.width / 2)},${Math.round(r.y + r.height / 2)}`

/** Every call goes through here, so an agent whose step fails has nothing
 *  left down (#3718): a refusal or an error lets go of all it held. A press
 *  that was made and changed nothing is not one. */
export async function handleComputer(
  deps: ComputerDeps,
  method: string,
  body: Record<string, unknown>,
  proof: CallerProof = {},
): Promise<Reply> {
  const letGo = async (why: string) =>
    heldInput.active && heldInput.agent === String(body.agentId ?? "") ? (await heldInput.release(why)).released : []
  try {
    const r = await withBoard(deps, method, body, proof)
    const out = r.body as { error?: string; effect?: string }
    if (r.status < 400 || out.effect === "no change") return r
    const released = await letGo(`${String(body.action)} failed`)
    return released.length ? { ...r, body: { ...out, released, error: `${out.error} Let go of ${released.join(", ")}.` } } : r
  } catch (e) {
    await letGo(`${String(body.action)} failed`)
    throw e
  }
}

/** Acts that can carry a `board` (#3612 cases 3 and 4). */
const BOARD_ACTIONS = new Set<ComputerAction>(["click", "key", "drag", "hold"])

/** An act on a board with no words: read the colours before and after, and
 *  say which cells changed and where. The grid goes through the screenshot
 *  action, so a private window in the area refuses it as it does there. A
 *  refused act is answered as it is; the second grid is the newest frame, and
 *  `frameAgeMs` says how old it is when the answer leaves. */
async function withBoard(deps: ComputerDeps, method: string, body: Record<string, unknown>, proof: CallerProof): Promise<Reply> {
  const action = String(body.action ?? "") as ComputerAction
  const spec = BOARD_ACTIONS.has(action) ? parseBoard(body.board, asRect) : null
  if (!spec) return computer(deps, method, body, proof)
  const bad = (error: string): Reply => ({ status: 400, body: { ok: false, action, error } })
  if ("error" in spec) return bad(spec.error)
  const now = deps.now ?? Date.now
  const grid = async (): Promise<{ cells: string[][]; region: Rect | null; at: number } | string> => {
    const g = await computer(deps, method, {
      agentId: body.agentId, action: "screenshot", grid: { cols: spec.cols, rows: spec.rows },
      ...(spec.rect ? { rect: spec.rect } : {}),
    }, proof)
    const out = g.body as { ok?: boolean; error?: string; cells?: string[][]; region?: Rect }
    return out.ok === true && out.cells ? { cells: out.cells, region: out.region ?? spec.rect, at: now() } : (out.error ?? "no colours read")
  }
  const before = await grid()
  if (typeof before === "string") return bad(`board: ${before} Nothing was pressed.`)
  const { board: _drop, ...rest } = body
  const r = await computer(deps, method, rest, proof)
  if (r.status >= 400) return r
  const after = await grid()
  const out = r.body as Record<string, unknown>
  if (typeof after === "string") {
    return { ...r, body: { ...out, board: { error: after }, note: `The press was made, but the board could not be read after it: look before saying it is done.` } }
  }
  const diff = diffBoard(before.cells, after.cells, after.region)
  if (!diff) return { ...r, body: { ...out, board: { error: "the grid changed shape between the reads" } } }
  const board = { ...diff, cols: spec.cols, rows: spec.rows, after: after.cells, frameAgeMs: Math.max(0, now() - after.at) }
  // The board is the effect on a canvas: a press that moved no cell is no change there.
  return { ...r, body: { ...out, board, ...(diff.changed === 0 ? { note: "No cell of the board changed. If it should have, look before going on." } : {}) } }
}

async function computer(
  deps: ComputerDeps,
  method: string,
  body: Record<string, unknown>,
  proof: CallerProof,
): Promise<Reply> {
  if (method !== "POST") return { status: 405, body: { error: "POST" } }
  const now = deps.now ?? Date.now
  const t0 = now()
  const agentId = String(body.agentId ?? "")
  const action = String(body.action ?? "") as ComputerAction
  if (!COMPUTER_ACTIONS.includes(action)) return { status: 400, body: { error: `action is one of ${COMPUTER_ACTIONS.join(", ")}` } }
  if (!agentId || !deps.isRunningTurn(agentId, proof)) return { status: 403, body: { error: "Only an agent's own running turn can use the computer." } }
  const target = typeof body.target === "string" ? body.target.trim() : ""
  const wholeText = typeof body.text === "string" ? body.text : ""
  const text = wholeText.slice(0, MAX_TEXT)
  const confirmed = body.confirmed === true
  const state = deps.state
  const refuse = (error: string, status = 409): Reply => {
    deps.log(`[computer] ${agentId} ${action} refused: ${error}`)
    return { status, body: { ok: false, action, error } }
  }
  // Links and paths have their own limit (openTarget).
  if (target.length > MAX_TARGET && action !== "open" && action !== "app") {
    return refuse(`target is ${target.length} characters long and at most ${MAX_TARGET} fit, so nothing was done: name it in fewer words.`, 400)
  }
  if (wholeText.length > MAX_TEXT && (action === "type" || action === "select")) {
    return refuse(`text is ${wholeText.length} characters long and at most ${MAX_TEXT} fit in one call, so nothing was typed: type it in parts.`, 400)
  }
  // The real pointer, when asked for (#3504).
  const drive = body.drive === true ? { drive: true } : {}
  // A press that changed nothing is not done (#3612 AC3), unless the
  // caller said nothing should change (expectNoChange). Null: it changed,
  // or it could not be watched, which `effect` says.
  // `effect` marks that the press happened, so no caller presses again.
  const noEffect = async (changedFlag: boolean | null | undefined, what: string, via?: ActResult["via"]): Promise<Reply | null> => {
    if (changedFlag !== false || body.expectNoChange === true) return null
    const dialog = await openDialog(deps, excluded)
    const r = refuse(`${what}, but nothing in the window changed, so it is not done. ${dialog ? inTheWay(dialog)
      : "Something may be in the way, like a dialog, or it missed: look before going on."}${via === "background" ? " It was sent in the background, which some apps ignore: if nothing is in the way, call again with drive: true for the real pointer." : ""} When nothing is meant to change, pass expectNoChange: true.`)
    return { ...r, body: { ...(r.body as Record<string, unknown>), effect: "no change", ...(source ? { source } : {}) } }
  }
  // An edit the field does not show is not done (#3612 case 5). What the
  // field reads goes to the agent only, never to the log.
  const notInField = (what: string, reads: string): Reply => {
    const r = refuse(`${what}, but the field does not show the edit, so it is not done. Do not type it again: look, then correct it with select and edit, or undo.`)
    const body = r.body as Record<string, unknown>
    return { ...r, body: { ...body, error: `${body.error} The field reads "${reads.length > 200 ? `…${reads.slice(-200)}` : reads}".`, effect: "unknown" } }
  }
  // The helper failed on a click or on typing. Unless it says it never got
  // that far, the act may have happened: marked, so no caller repeats it (#3756).
  const actFailed = (error: string, said = error): Reply => {
    const r = refuse(said, 502)
    return NOTHING_DONE.test(error) ? r : { ...r, body: { ...(r.body as Record<string, unknown>), effect: "unknown" } }
  }
  // Where the target was found: a control in the accessibility tree, or
  // text read off the window (#3625).
  let source: "tree" | "ocr" | "icon" | null = null
  const done = (out: Record<string, unknown>, timings: Record<string, number>): Reply => {
    if (state && state.front && (action === "click" || action === "type" || action === "key" || action === "zoom" || action === "select" || action === "menu")) {
      state.last = { app: state.front, what: `${action}${target ? ` "${target.slice(0, 60)}"` : ""}${action === "key" ? ` ${String(body.keys ?? "")}` : ""}${action === "type" ? ` "${text.slice(0, 40)}"` : ""}` }
    }
    const ms = { ...timings, totalMs: now() - t0 }
    deps.log(`[computer] ${agentId} ${action}${target ? ` "${target.slice(0, 40)}"` : ""}${source ? ` source=${source}` : ""} ${Object.entries(ms).map(([k, v]) => `${k}=${v}`).join(" ")}`)
    return { status: 200, body: { ok: true, action, ...out, ...(source ? { source } : {}), ...(narrated ? { spoken: SPOKEN_NOTE } : {}), ms } }
  }
  // `say`: the short line for an action, in the bubble and said aloud as
  // the action starts, the same words together (#3437). Point has its own.
  const line = typeof body.say === "string" ? body.say.trim().slice(0, 160) : ""
  let narrated = false
  const narrate = () => {
    if (!line) return
    deps.pointer(agentId).say(line)
    narrated = deps.speak?.(agentId, line) === true
  }

  // Stop comes before every other check (#3718): nothing may keep a key
  // down, whoever holds the floor and whatever is in front.
  if (action === "stop") {
    const { released, error } = await heldInput.release("stop", heldInput.saidAt(agentId))
    if (error) return refuse(`Not everything was let go: ${error}`, 502)
    return done({ released }, { stopMs: now() - t0 })
  }
  // A step read before a stop and reached after it presses nothing.
  let asOf = heldInput.stops
  const stopped = () => heldInput.stops !== asOf

  if (action !== "look" && action !== "screenshot" && action !== "clear") {
    const other = deps.floorHeldByOther(agentId)
    if (other) return refuse(`${other} holds the floor; nothing is done on screen until it is free.`)
  }
  const acts = action === "click" || action === "type" || action === "key" || action === "hover" || action === "zoom" || action === "select" || action === "menu" || action === "undo" || action === "hold" ||
    action === "down" || action === "move" || action === "steer" || action === "up"
  if (action === "app" && !deps.allowActions(agentId)) {
    return refuse(`Opening, switching and quitting apps is off for ${agentId} (agents.${agentId}.presence.allowActions), the same as clicking. ` +
      "Tell the person which app to open, or ask the owner to allow actions.", 403)
  }
  if (acts && !deps.allowActions(agentId)) {
    return refuse(`Clicking, typing, keys and moving the mouse are off for ${agentId} (agents.${agentId}.presence.allowActions). ` +
      "Point at it with action point and let the person do it, or ask the owner to allow actions.", 403)
  }

  // Moving windows changes the owner's screen: allowed actions, and their
  // yes in this turn before anything moves (the owner, #3412).
  const display = body.display
  const moves = action === "window" || action === "layout" || action === "drag" ||
    (action === "open" && ((display !== undefined && display !== "") || body.tile !== undefined))
  if (moves && !deps.allowActions(agentId)) {
    return refuse(`Moving windows and dragging are off for ${agentId} (agents.${agentId}.presence.allowActions), the same as clicking. ` +
      "Tell the person what to move where, or ask the owner to allow actions.", 403)
  }
  if (moves && !confirmed) {
    return refuse("This moves things on the owner's screen. Say what you will open or move, ask them, and call again with confirmed: true once they said yes.")
  }
  if ((moves || action === "screenshot") && !deps.desk) return refuse("Windows and screenshots are not available on this computer.", 501)
  if (action === "menu" && !deps.menu) return refuse("App menus are not available on this computer.", 501)
  if ((action === "zoom" || action === "select") && !deps.text) return refuse("Zoom and text selection are not available on this computer.", 501)
  // Dictation (#3457): type with no target goes where the cursor is.
  const here = action === "type" && !target
  if (here && !deps.text) return refuse("Typing where the cursor is is not available on this computer; name the field in target.", 501)

  if (state && !here && !KEEPS_CURSOR.has(action)) state.clicked = null
  const clickedAt = (how: { button?: string; modifiers?: string[] }, rect: Rect) => {
    if (state && !how.button && !how.modifiers?.length) state.clicked = { agentId, at: middleOf(rect), when: now() }
  }

  const excluded = deps.excludedApps?.() ?? DEFAULT_EXCLUDED_APPS
  const off = (app: string) => refuse(`${app} is an excluded app (voice.excludedApps): nothing is read or done in it.`, 403)

  let switched = false
  const changed = (moved = false) => {
    if (!state) return
    state.changedAt = now()
    state.openedAt = null
    // Watch the screen settle from now, not from the next call (#3410).
    state.settling = deps.settle ? deps.settle(0, moved).catch(() => null) : null
  }
  // The drawn highlight and the line said with it mark where things were:
  // both go when the screen moves on.
  const drop = () => {
    const p = deps.pointer(agentId)
    p.clear()
    p.say("")
  }
  // Wait for the screen to stop changing before it is read or pointed at.
  const settle = async (): Promise<Record<string, number>> => {
    if (!deps.settle || !(switched || state?.changedAt != null)) return {}
    const t = now()
    // Another app came to the front since: watch from now. Else take the
    // wait the change started, most often already over.
    const started = switched ? null : state?.settling
    await (started ?? deps.settle(state?.changedAt != null ? t - state.changedAt : 0).catch(() => null))
    if (state) { state.changedAt = null; state.settling = null }
    return { settleMs: now() - t }
  }

  // How the point square and focus marks look (#3446); none: green square.
  const style = parseStyle(body.style)
  if (style && "error" in style) return refuse(style.error, 400)

  // Marks over the screen (#3414). They read nothing and touch no app, so
  // any agent may, and they skip the front-app check: the fastest path.
  if (action === "clear") {
    const id = typeof body.id === "string" ? body.id.trim().slice(0, 60) : ""
    const group = typeof body.group === "string" ? body.group.trim().slice(0, 60) : ""
    // A clear of everything takes the point square too; it stays up
    // otherwise until the next point or its timeout.
    if (!id && !group) deps.pointer(agentId).clear()
    // The panel is a mark too: forget it when it goes with the rest.
    if (id ? id === PANEL_ID : !group || group === PANEL_ID) deps.panel?.forget()
    if (deps.annotate) deps.annotate().clear(id || undefined, id ? undefined : group || undefined)
    else if (id || group) return refuse("Drawing on the screen is not available on this computer.", 501)
    return done({ cleared: id || (group ? `group ${group}` : "all") }, {})
  }
  if (action === "draw") {
    if (!deps.annotate) return refuse("Drawing on the screen is not available on this computer.", 501)
    const a = deps.annotate()
    const list = Array.isArray(body.shapes) ? body.shapes : body.shape ? [body.shape] : []
    if (!list.length) return refuse("shapes: [{kind, points or rect, color?, width?, text?, id?}]", 400)
    if (list.length > MAX_SHAPES) return refuse(`At most ${MAX_SHAPES} shapes in one draw.`, 400)
    let at: Rect | null = null
    let timings: Record<string, number> = {}
    if (target) {
      // Words on screen: the shapes without their own place go around them.
      const waited = await settle()
      const t = now()
      const screen = await deps.read({ ocr: true, request: target })
      if (isExcludedApp(screen.app, excluded)) {
        return off(screen.app)
      }
      const hit = pick(target, screen.items)
      at = hit?.rect ? tight(target, hit as ComputerItem & { rect: Rect }) : null
      if (!at) return refuse(`Nothing in ${screen.app} reads "${target}". Look first, or draw at a rect.`, 404)
      timings = { ...waited, readMs: now() - t }
    }
    const group = typeof body.group === "string" ? body.group.trim().slice(0, 60) : ""
    const shapes: Shape[] = []
    for (const [i, v] of list.entries()) {
      const s = parseShape(v, at)
      if ("error" in s) return refuse(`shape ${i + 1}: ${s.error}`, 400)
      // The draw's own group and style hold for shapes without theirs.
      if (group && !s.group) s.group = group
      if (style && s.kind === "focus" && !s.style) s.style = style
      shapes.push(s)
    }
    const fade = typeof body.fade === "number" && Number.isFinite(body.fade) ? body.fade : 0
    const t1 = now()
    narrate()
    // Waits for the helper's word that the marks are on screen: a missing,
    // old or failing helper is a refusal, never "Drew".
    const res = await a.draw(shapes, { fade, ...(proof.taskId ? { runId: proof.taskId } : {}) })
    if ("error" in res) {
      const part = res.ids.length ? ` Drawn before it: ${res.ids.join(", ")}.` : " Nothing was drawn."
      return refuse(`${res.error}${part}`, 502)
    }
    return done({ drawn: res.ids, ...(at ? { at } : {}) }, { ...timings, overlayMs: now() - t1 })
  }

  // The page itself, in the agent Chrome (#3027): client side only, like
  // a mark, so any agent may. The drawn cursor moves with it.
  if (action === "page") return pageAction(deps, body, { agentId, style, refuse, done, now, narrate })

  if (action === "show") {
    const panel = deps.panel
    if (!panel) return refuse("Showing text on the screen is not available on this computer.", 501)
    if (body.close === true) return done({ closed: panel.close() }, {})
    const words = text.trim().slice(0, 200)
    const step = body.size === "bigger" || body.size === "smaller" ? body.size : null
    const up = panel.up
    if (body.size !== undefined && !step && !isPanelSize(body.size)) return refuse(`size is one of ${Object.keys(PANEL_SIZES).join(", ")}, bigger or smaller`, 400)
    if (body.at !== undefined && !PANEL_PLACES.includes(body.at as PanelPlace)) return refuse(`at is one of ${PANEL_PLACES.join(", ")}`, 400)
    if (!words && !up) return refuse("text: the words or emoji to show. Nothing is shown now to resize.", 400)
    if (typeof body.seconds === "number" && body.seconds < 0) return refuse("seconds is 0 (until closed) or more.", 400)
    const t1 = now()
    // Bigger or smaller of what is up, with nothing else asked: one step.
    if (step && !words && body.at === undefined && body.seconds === undefined) {
      const r = await panel.resize(step)
      if (r.error) return refuse(r.error, up ? 409 : 400)
      return done({ shown: up!.text, size: r.size, at: up!.at, seconds: up!.seconds }, { overlayMs: now() - t1 })
    }
    const base: PanelSize = isPanelSize(body.size) ? body.size : up?.size ?? "L"
    const size = step ? (stepSize(base, step) ?? base) : base
    const seconds = typeof body.seconds === "number" && Number.isFinite(body.seconds) ? body.seconds : up && !words ? up.seconds : PANEL_SECONDS
    const shown = { text: words || up!.text, size, at: (body.at as PanelPlace | undefined) ?? up?.at ?? "center", seconds }
    const r = await panel.show(shown)
    if (r.error) return refuse(r.error, 502)
    return done({ shown: shown.text, size, at: shown.at, seconds: panel.up?.seconds ?? seconds }, { overlayMs: now() - t1 })
  }

  // A screenshot masks private and excluded apps itself, so whatever is in
  // front does not stop it. It waits for a moving window to land, so the
  // covers go where the private windows are.
  if (action === "screenshot") {
    const waited = await settle()
    // Marks are hidden from capture unless the shot asks for them.
    const marks = body.marks === true ? deps.annotate?.() : undefined
    const shown = marks?.alive ? marks : undefined
    if (shown) { shown.share(true); await (deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms))))(SHARE_MS) }
    try {
      return await screenshot(deps.desk!, body, excluded, refuse, (out, timings) => done(out, { ...waited, ...timings }), now)
    } finally { shown?.share(false) }
  }
  // Apps by name act on the app named, so the one in front does not stop
  // them; the named app is checked instead.
  if (action === "app") return appAction(deps, body, { target, confirmed, excluded, refuse, off, done, now, drop, changed })

  const front = deps.frontApp ? await deps.frontApp() : undefined
  if (front && isExcludedApp(front, excluded) && action !== "window" && action !== "layout") return off(front)

  // A slow page or app (#3612 case 10): wait for the change, with a limit,
  // and say it is slow. Nothing is pressed.
  if (action === "wait") {
    const seconds = body.seconds === undefined ? WAIT_SECONDS : Number(body.seconds)
    if (!Number.isFinite(seconds) || seconds < 1 || seconds > MAX_WAIT_SECONDS) return refuse(`seconds: 1 to ${MAX_WAIT_SECONDS}`, 400)
    const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
    const until = t0 + seconds * 1000
    // A read that hangs may not outlast the limit (#3880: 81 s of 10).
    const left = () => Math.max(0, until - now())
    // `late`: the words were asked for and not once read.
    let ready = false, late = false, wordsRead = false
    while (!ready) {
      if (target) {
        // The declared controls first: quick, and there while OCR is stuck.
        for (const ocr of [false, true]) {
          const read = await within(deps.read({ ocr, request: target }), left())
          if (ocr) { wordsRead ||= !!read && !read.ocrLate; late = !wordsRead }
          if (!read) break
          if (isExcludedApp(read.app, excluded)) return off(read.app)
          ready = !!pick(target, read.items)
          if (ready || left() <= 0) break
        }
      } else {
        // No words: the screen has stopped changing. Not watched: not ready.
        ready = (deps.settle ? await within(deps.settle(0), left()) : null)?.stable === true
      }
      if (ready || now() >= until) break
      await sleep(Math.min(LOAD_POLL_MS, left()))
    }
    const waitedMs = now() - t0
    if (!ready) {
      return refuse(`Still ${target ? `no "${target}" on screen` : "changing or not watchable"} after ${Math.round(waitedMs / 1000)} s: ${late ? OCR_LATE : "the page or app is slow."} ` +
        "Tell the person it is slow and ask whether to wait more; do not press anything on a screen that has not finished.")
    }
    if (state) { state.changedAt = null; state.settling = null }
    return done({ waited: { ms: waitedMs, for: target || "the screen to stop changing" }, ready: true }, { waitMs: waitedMs })
  }
  // Key, open and a point, scroll or drag that brings its own rects never
  // read the screen, so the front app is their only check: unknown is a no.
  const given = SPOT_ACTIONS.has(action) ? asSpot(body.rect) ?? asSpot({ x: body.x, y: body.y }) : asRect(body.rect)
  const unread = action === "key" || action === "open" || action === "zoom" || here || (action === "hold" && body.keys !== undefined) ||
    (action === "hover" && (given || !target)) || (action === "point" && given) || (action === "scroll" && (given || !target)) ||
    (action === "click" && given && !target) || action === "down" || action === "move" || action === "steer" || action === "up" ||
    (action === "drag" && ((!!given && !!asSpot(body.toRect)) || body.points !== undefined))
  if (front === null && unread) return refuse("The app in front could not be read, so nothing is done; look first and try again.")

  // Another app came forward since the last call: the highlight marks
  // something no longer there, and the new window may still be drawing.
  switched = !!(state?.front && front && front !== state.front)
  if (state && front) state.front = front
  if (switched) drop()
  // What is held was meant for the app it started in. Typed text is not
  // meant for a held key either, nor one agent's keys for another's step.
  const over = !heldInput.active ? null : switched ? "another app came to the front" : action === "type" ? "typing"
    : (action === "down" || action === "steer") && heldInput.agent !== agentId ? `${agentId} took over` : null
  if (over && !stopped()) {
    const { error } = await heldInput.release(over)
    if (error) return refuse(`Not everything was let go: ${error}`, 502)
    asOf = heldInput.stops
  }

  if (action === "zoom") {
    const zoom = parseZoom(body.zoom ?? text ?? target)
    if (!zoom) return refuse("text: in, out or reset", 400)
    const steps = zoom === "reset" ? 1 : Math.min(MAX_ZOOM_STEPS, Math.max(1, Math.round(Number(body.steps ?? 1)) || 1))
    drop()
    let via = ""
    for (let i = 0; i < steps; i++) {
      const m = await deps.text!.zoom(zoom)
      if (m.via) { via = m.via; continue }
      const r = await deps.press({ action: "key", keys: ZOOM_KEYS[zoom] })
      if (r.error) return refuse(`${front ?? "The app"} did not zoom ${zoom}: ${r.error}`, 502)
      via = ZOOM_KEYS[zoom]
    }
    changed()
    return done({ zoomed: zoom, steps, via, ...(front ? { app: front } : {}) }, { zoomMs: now() - t0 })
  }
  if (action === "menu" || action === "undo") {
    // Say the app before acting, so a wrong one is caught: `app` is the
    // one the caller means, and it must be the one in front.
    const meant = typeof body.app === "string" ? body.app.trim() : ""
    if (meant && front && meant.toLowerCase() !== front.toLowerCase()) {
      return refuse(`${front} is in front, not ${meant}; nothing is done. Switch to ${meant} first (action app) and call again.`)
    }
    if (action === "undo") {
      const last = state?.last
      if (!last) return refuse("There is no earlier action of mine to undo.")
      if (front && last.app !== front) return refuse(`My last action was in ${last.app}, but ${front} is in front; nothing is undone. Switch to ${last.app} first.`)
      const k = await deps.press({ action: "key", keys: "cmd+z" })
      if (k.error) return refuse(`${front ?? last.app} did not undo: ${k.error}`, 502)
      if (state) state.last = null
      drop()
      changed()
      return done({ undone: last.what, app: last.app }, {})
    }
    const path = parseMenuPath(target)
    if (path.length < 2) return refuse('target: the menu path, like "File > Export"', 400)
    const risk = menuRisk(path)
    if (risk && !confirmed) return refuse(`"${risk}" may close or delete something: ask the person, and call again with confirmed: true once they said yes.`)
    const r = await deps.menu!(path)
    drop()
    changed()
    const app = front ?? meant
    if (r.error) return refuse(`${app || "The app"} menu failed: ${r.error}`, 502)
    if (r.disabled) return refuse(`"${r.disabled}" is greyed out in ${app}; the app does not allow it now.`)
    if (r.missing) {
      return refuse(`No "${r.missing.at ? r.missing.at + " > " : ""}${path[r.missing.at ? r.missing.at.split(" > ").length : 0]}" in ${app}. That menu holds: ${r.missing.items.join(", ")}.`, 404)
    }
    return done({ clicked: r.clicked, ...(app ? { app } : {}) }, {})
  }
  if (action === "select") return selectText(deps, body, { agentId, target, text, confirmed, excluded, refuse, off, notInField, done, now, drop, changed, settle })

  if (action === "open") {
    if (!target) return refuse("target: the web address or file path to open", 400)
    const app = target.replace(/\/+$/, "").split("/").pop() ?? ""
    if (isExcludedApp(app, excluded)) return off(app)
    drop()
    narrate()
    const r = await deps.open(target)
    if (r.error) return refuse(r.error, 400)
    changed()
    const openedAt = now()
    if (state) state.openedAt = openedAt
    // A link scheme (onepassword://…) can bring an excluded app forward.
    const opened = deps.frontApp ? await deps.frontApp() : undefined
    if (state && opened) state.front = opened
    if (opened && isExcludedApp(opened, excluded)) return off(opened)
    const openMs = now() - t0
    if (!moves) return done({ opened: r.opened }, { openMs })
    // Open on a named display: then move what opened there.
    if (!opened) return refuse(`Opened ${r.opened}, but the app it opened in could not be told, so it was not moved.`)
    const t1 = now()
    const placed = await placeWindow(deps, agentId, { app: opened, tile: body.tile, display, rect: body.rect }, excluded)
    // The outline goes; the line saying what moved stays until the next step.
    deps.pointer(agentId).clear()
    changed()
    if (state) state.openedAt = openedAt
    if ("error" in placed) return refuse(`Opened ${r.opened}, not moved: ${placed.error}`, placed.status)
    return done({ opened: r.opened, moved: placed }, { openMs, placeMs: now() - t1 })
  }

  if (action === "window") {
    drop()
    const placed = await placeWindow(deps, agentId, { app: body.app, title: body.title, tile: body.tile, display, rect: body.rect }, excluded)
    // Moved or not, an app may have been started or brought forward. The
    // line saying what moved stays until the next step.
    deps.pointer(agentId).clear()
    changed()
    if ("error" in placed) return refuse(placed.error, placed.status)
    return done({ moved: placed }, { placeMs: now() - t0 })
  }

  if (action === "layout") {
    const items = Array.isArray(body.items) ? body.items as Record<string, unknown>[] : []
    if (!items.length || items.length > MAX_LAYOUT) return refuse(`items: 1 to ${MAX_LAYOUT} of {app or url, tile, display?}`, 400)
    // Check every item before anything moves.
    for (const [i, it] of items.entries()) {
      if (!it || typeof it !== "object") return refuse(`items[${i}]: {app or url, tile}`, 400)
      const app = typeof it.app === "string" ? it.app.trim() : ""
      const url = typeof it.url === "string" ? it.url.trim() : ""
      if (!app === !url) return refuse(`items[${i}]: give app or url, one of them`, 400)
      if (!isTile(it.tile) && !asRect(it.rect)) return refuse(`items[${i}]: tile is one of ${TILES.join(", ")} (or give rect)`, 400)
      if (app && isExcludedApp(app, excluded)) return off(app)
      // The same pre-check as open: a path's app name before it opens.
      const named = url.replace(/\/+$/, "").split("/").pop() ?? ""
      if (url && isExcludedApp(named, excluded)) return off(named)
    }
    const placed: Placed[] = []
    const failed: string[] = []
    drop()
    for (const it of items) {
      let app = typeof it.app === "string" ? it.app.trim() : ""
      if (!app) {
        const r = await deps.open(String(it.url))
        if (r.error) { failed.push(`${it.url}: ${r.error}`); continue }
        changed()
        app = (deps.frontApp ? await deps.frontApp() : null) ?? ""
        if (!app) { failed.push(`${it.url}: opened, but the app it opened in could not be told`); continue }
        if (isExcludedApp(app, excluded)) return off(app)
      }
      const p = await placeWindow(deps, agentId, { app, title: it.title, tile: it.tile, display: it.display ?? display, rect: it.rect }, excluded)
      if ("error" in p) failed.push(`${app}: ${p.error}`)
      else placed.push(p)
      deps.pointer(agentId).clear()
      changed()
    }
    if (!placed.length) return refuse(`Nothing placed. ${failed.join("; ")}`, 502)
    return done({ placed, failed }, { layoutMs: now() - t0 })
  }

  // The app the keys go to when it is not the one in front (#3504).
  let to: KeysTo | undefined
  if (action === "key") {
    const where = await keysWhere(deps, body, excluded)
    if ("wrong" in where) return refuse(where.wrong)
    to = where.to
  }
  if (action === "key" && body.sequence !== undefined) return keyBurst(deps, body, { to, agentId, target, text, confirmed, excluded, refuse, done, now, drop, changed })

  if (action === "key") {
    const keys = normalizeKeys(String(body.keys ?? text ?? ""))
    if (!keys) return refuse("keys: one key with modifiers (cmd, ctrl, alt, shift, fn), like cmd+l, pagedown, cmd+plus or shift+tab", 400)
    const no = keyRefusal(besideHeld(keys), confirmed, target || text)
    if (no) return refuse(no)
    drop()
    const r = await deps.press({ action: "key", keys, check: true, ...(to ? { to } : {}) })
    if (r.error) return refuse(r.error, 502)
    changed()
    // Reported, not refused: cmd+c or cmd+s rightly change nothing seen.
    const still = r.changed === false ? { note: `Pressed ${keys}, but nothing in the window changed. If it should have, look before going on.` } : {}
    return done({ pressed: keys, ...(to ? { sentTo: to.app } : {}), effect: effectOf(r.changed), ...still }, { keyMs: now() - t0 })
  }

  // Press and hold (#3457): a key, or a mouse button on a rect or on the
  // words in target (found by the read below), for `seconds`.
  const hold = action === "hold" ? holdHow(body) : null
  if (hold && "error" in hold) return refuse(hold.error, 400)
  if (hold?.keys) {
    const no = keyRefusal(besideHeld(hold.keys), confirmed, target || text)
    if (no) return refuse(no)
    drop()
    if (stopped()) return refuse(STOPPED)
    const r = await heldInput.during(agentId, deps, { keys: hold.keys.split("+"), button: null },
      () => deps.press({ action: "hold", keys: hold.keys!, seconds: hold.seconds }))
    if (r.error) return refuse(r.error, 502)
    changed()
    // As a key burst (#3410): a hold that moved nothing says so.
    if (r.changed === false) {
      const dialog = await openDialog(deps, excluded)
      return refuse(`hold had no effect: nothing in the window changed while ${hold.keys} was held for ${hold.seconds} s. ` +
        (dialog ? inTheWay(dialog) : "Something may be in the way, like a dialog, or the key does nothing here: look before holding again."))
    }
    return done({ held: { keys: hold.keys, seconds: hold.seconds }, effect: effectOf(r.changed) }, { holdMs: now() - t0 })
  }
  // The mouse is held on what target names, checked as a click is.
  if (hold && !target) return refuse("keys (one key to hold), or target: the words on what to hold the mouse down on", 400)

  // Dictation: what has keyboard focus takes the text. The helper refuses
  // a field that is not editable, or one that looks like compose or send.
  if (here) {
    if (!text) return refuse("text: what to type where the cursor is", 400)
    if (/[\r\n]/.test(text) && !confirmed) {
      return refuse("A new line in text may submit or send: ask the person, and call again with confirmed: true once they said yes.")
    }
    drop()
    // The field clicked just before is the one meant: the click may not
    // have moved the cursor (#3880: a subject went into To).
    const c = state?.clicked
    const at = c && c.agentId === agentId && now() - c.when < CLICKED_MS && takesText(await deps.text!.under(c.at)) ? c.at : undefined
    const before = await deps.text!.field?.() ?? null
    if (stopped()) return refuse(STOPPED)
    const t1 = now()
    const r = await deps.text!.typeHere(text, confirmed, at)
    changed()
    if (r.error) return actFailed(r.error)
    if (state) state.clicked = null
    const typeMs = now() - t1
    const checked = await readBack(deps, text, before)
    if (checked.landed === false) return notInField("Typed where the cursor is", checked.reads)
    return done({ typed: { here: true, chars: text.length, ...(r.field ? { field: r.field.slice(0, 80) } : {}) }, ...editEffect(checked.landed, !!at && r.unchecked) }, { typeMs, readBackMs: now() - t1 - typeMs })
  }

  // The real pointer to a rect, or a small way from where it is.
  if (action === "hover" && (given || !target)) {
    const by = given ? null : nudge(text)
    if (!given && !by) return refuse("target, rect, or text: a direction and points, like left 40 or a bit down", 400)
    drop()
    const r = await deps.press({ action: "hover", ...(given ? { rect: given } : by!) })
    if (r.error) return refuse(r.error, 502)
    changed()
    return done({ hovered: given ? { rect: given } : { by } }, { hoverMs: now() - t0 })
  }

  // A click at a bare place, no words (#3603, Chili3D 12-20): a canvas has
  // none to find, so it is pressed where asked with no word check. What is
  // at that point is still asked first: send, pay or delete needs the yes.
  if (action === "click" && given && !target) {
    const how = clickHow(body)
    if ("error" in how) return refuse(how.error, 400)
    const t1 = now()
    const hit = await deps.text?.under({ x: given.x + given.width / 2, y: given.y + given.height / 2 })
    const hitMs = now() - t1
    if (hit && isExcludedApp(hit.app, excluded)) return off(hit.app)
    if (hit?.label && riskyClick(hit.label, hit.role) && !confirmed) {
      return refuse(`At that point ${hit.app} shows ${hit.role} "${hit.label}", which commits something: ask the person, and call again with confirmed: true once they said yes.`)
    }
    deps.pointer(agentId).moveTo(given, { highlight: true })
    narrate()
    const t2 = now()
    const r = await deps.press({ action: "click", rect: given, label: "", ...how, ...drive })
    drop()
    changed()
    if (r.error) return actFailed(r.error)
    clickedAt(how, given)
    const none = await noEffect(r.changed, `Clicked at ${center(given)}`, r.via)
    if (none) return none
    return done({ clicked: { at: center(given), rect: given, ...(hit?.label && takesText(hit) ? { field: hit.label.slice(0, 80) } : {}) }, ...how, effect: effectOf(r.changed), ...(r.via ? { via: r.via } : {}) }, { hitMs, actMs: now() - t2 })
  }

  // Up with nothing named: all of it.
  if (action === "up" && body.keys === undefined && body.button === undefined && !given && heldInput.active) {
    const { released, error } = await heldInput.release("up", heldInput.saidAt(agentId))
    if (error) return refuse(`Not everything was let go: ${error}`, 502)
    drop(); changed()
    return done({ released }, { keyMs: now() - t0 })
  }

  // Keys held across other actions (#3457), several at a time and beside a
  // mouse button (#3718): down adds to what is down, up takes those away.
  if ((action === "down" || action === "up") && body.keys !== undefined) {
    if (!deps.keyStep) return refuse("Holding a key down is not available on this computer.", 501)
    const keys = heldKeys(String(body.keys))
    if (!keys) return refuse("keys: the keys to hold down, joined with +, like shift, space or w+d", 400)
    if (action === "up") {
      const was = keys.filter((k) => heldInput.keys.includes(k))
      if (!was.length) return refuse(`${keys.join("+")} is not down.`, 400)
      const r = await deps.keyStep("up", was.join("+"))
      if (r.error) return refuse(r.error, 502)
      heldInput.keys = heldInput.keys.filter((k) => !was.includes(k))
      heldInput.started(`let go of ${was.join("+")}`, t0)
      heldInput.rest()
      drop(); changed()
      return done({ keyStep: { step: "up", keys: was.join("+") } }, { keyMs: now() - t0 })
    }
    const fresh = keys.filter((k) => !heldInput.keys.includes(k))
    const no = heldRefusal(fresh, confirmed, target || text)
    if (no) return refuse(no)
    if (stopped()) return refuse(STOPPED)
    heldInput.touch(agentId, deps)
    if (fresh.length) {
      heldInput.keys.push(...fresh)
      const r = await deps.keyStep("down", fresh.join("+"))
      if (stopped()) { await heldInput.letGo(deps, fresh, null); return refuse(STOPPED) }
      if (r.error) return refuse(r.error, 502)
      heldInput.started(`holds ${fresh.join("+")}`, t0)
    }
    drop(); changed()
    return done({ keyStep: { step: "down", keys: keys.join("+") }, held: heldInput.names, note: HELD_NOTE }, { keyMs: now() - t0 })
  }

  // The mouse keeps moving until the next steer or a stop (#3718).
  if (action === "steer") {
    if (!deps.steer) return refuse("Steering the mouse is not available on this computer.", 501)
    const by = body.dx !== undefined || body.dy !== undefined ? { dx: Number(body.dx ?? 0), dy: Number(body.dy ?? 0) } : steering(text, heldInput.velocity)
    if (!by || !Number.isFinite(by.dx) || !Number.isFinite(by.dy)) {
      return refuse("text: a direction and points a second, like left, up and right 300, faster, slower or straight; or dx and dy", 400)
    }
    if (stopped()) return refuse(STOPPED)
    heldInput.touch(agentId, deps)
    const still = !by.dx && !by.dy
    if (!still) heldInput.velocity = by
    const r = await deps.steer(by.dx, by.dy)
    if (stopped()) { await heldInput.letGo(deps, [], null); return refuse(STOPPED) }
    if (r.error) return refuse(r.error, 502)
    if (still) heldInput.velocity = null
    heldInput.started(still ? "steers straight" : `steers ${by.dx},${by.dy}`, t0)
    heldInput.rest()
    changed()
    return done({ steering: by, held: heldInput.names, ...(still ? {} : { note: HELD_NOTE }) }, { steerMs: now() - t0 })
  }

  if (action === "down" || action === "move" || action === "up") {
    if (!deps.mouse) return refuse("Mouse down, move and up are not available on this computer.", 501)
    // Move and up go with the button that is down; down starts with left.
    const button = String(body.button ?? (action === "down" ? "left" : heldInput.button?.name ?? "left"))
    if (!isButton(button)) return refuse(BUTTON_HINT, 400)
    const at = given ? middleOf(given) : action === "up" && heldInput.button?.name === button ? heldInput.button.at : null
    if (!at) return refuse("x, y (or rect): the screen point, in screen points", 400)
    const said = parseModifiers(String(body.modifiers ?? ""))
    if (!said) return refuse("modifiers: cmd, shift, alt or ctrl, joined with +", 400)
    const modifiers = withHeld(said)
    let hitMs = 0
    if (action === "down") {
      const t1 = now()
      const hit = await deps.text?.under(at)
      hitMs = now() - t1
      if (hit && isExcludedApp(hit.app, excluded)) return off(hit.app)
      if (hit?.label && riskyClick(hit.label, hit.role) && !confirmed) {
        return refuse(`At that point ${hit.app} shows ${hit.role} "${hit.label}", which commits something: ask the person, and call again with confirmed: true once they said yes.`)
      }
      // One button down at a time: let go of the last one first.
      const was = heldInput.button
      if (was) {
        const r = await deps.mouse("up", was.at, was.name as MouseButton, [])
        if (r.error) return refuse(r.error, 502)
        heldInput.button = null
      }
    }
    if (given) deps.pointer(agentId).moveTo(given, { highlight: action !== "move" })
    narrate()
    const t2 = now()
    if (action !== "up") {
      if (stopped()) return refuse(STOPPED)
      if (action === "down" || heldInput.active) heldInput.touch(agentId, deps)
      if (action === "down") heldInput.button = { name: button, at }
    }
    const r = await deps.mouse(action, at, button, modifiers)
    if (action !== "up" && stopped()) {
      if (action === "down") await heldInput.letGo(deps, [], { name: button, at })
      return refuse(STOPPED)
    }
    if (r.error) return refuse(r.error, 502)
    if (action === "move" && heldInput.button) heldInput.button.at = at
    if (action === "up" && heldInput.button?.name === button) heldInput.button = null
    if (action !== "move") { heldInput.started(action === "down" ? `holds the ${button} button` : `let go of the ${button} button`, t0); drop(); changed() }
    heldInput.rest()
    const note = action === "down" ? { held: heldInput.names, note: HELD_NOTE } : {}
    return done({ mouse: { step: action, at: `${at.x},${at.y}`, button, ...(modifiers.length ? { modifiers } : {}) }, ...note }, { hitMs, actMs: now() - t2 })
  }

  // look, point, scroll, hover, click, type: a read of the front window,
  // unless point, scroll or hover came with the rect (the fastest path).
  if (action === "point" && given) {
    const waited = await settle()
    const t1 = now()
    const p = deps.pointer(agentId)
    p.moveTo(given, { highlight: true, ...(style ? { style } : {}) })
    deps.pointed?.(given)
    p.say(text || target)
    const spoken = !!text && deps.speak?.(agentId, text) === true
    return done({ pointed: { rect: given }, ...(spoken ? { spoken: SPOKEN_NOTE } : {}) }, { ...waited, overlayMs: now() - t1 })
  }
  const until = action === "scroll" && typeof body.until === "string" ? body.until.trim().slice(0, 300) : ""
  const scrollCtx = { excluded, refuse, off, done, now, drop, changed, settle }
  if (action === "scroll" && (given || !target)) {
    if (until) return scrollUntil(deps, { ...scrollCtx, until, step: text || "down", over: given })
    drop()
    narrate()
    const err = await deps.scroll(text || "down", given)
    if (err) return refuse(err, 400)
    changed(true)
    return done({ scrolled: text || "down" }, { scrollMs: now() - t0 })
  }

  if (action === "drag") {
    // Held the whole way: option copies, shift keeps a line straight.
    const said = parseModifiers(String(body.modifiers ?? ""))
    if (!said) return refuse("modifiers: cmd, shift, alt or ctrl, joined with +", 400)
    const modifiers = withHeld(said)
    // Right or middle orbits and pans a 3D view.
    const button = String(body.button ?? "left")
    if (!isButton(button)) return refuse(BUTTON_HINT, 400)
    const by = button !== "left" ? { button } : {}
    // A mouse path (#3603): down at the first point, through each, up at
    // the last, in one go, so the button is never left down between calls.
    if (body.points !== undefined) {
      const points = asPoints(body.points)
      if (!points) return refuse(`points: 2 to ${MAX_PATH_POINTS} of {x, y} or [x, y], in screen points`, 400)
      if (!deps.desk!.path) return refuse("A mouse path is not available on this computer.", 501)
      const from = asSpot(points[0])!, to = asSpot(points[points.length - 1])!
      const p = deps.pointer(agentId)
      p.moveTo(from, { highlight: true })
      p.say(text || "Drawing")
      const t1 = now()
      if (stopped()) return refuse(STOPPED)
      const r = await heldInput.during(agentId, deps, { keys: [], button: { name: button, at: middleOf(to) } },
        () => deps.desk!.path!(points, modifiers, button))
      p.clear()
      changed()
      if (r.error) return refuse(r.error, 502)
      return done({ dragged: { from, to, points: points.length, ...by }, ...(modifiers.length ? { modifiers } : {}) }, { dragMs: now() - t1 })
    }
    const fromRect = given
    const toRect = asSpot(body.toRect)
    const toWords = typeof body.to === "string" ? body.to.trim().slice(0, 300) : ""
    if (!fromRect && !target) return refuse("target (the words on what to drag), rect or x, y: where the drag starts; or points: a mouse path", 400)
    if (!toRect && !toWords) return refuse("to (the words on where it goes) or toRect: where the drag ends", 400)
    let from = fromRect, to = toRect, readMs = 0
    let waited: Record<string, number> = {}
    if (!from || !to) {
      waited = await settle()
      const tRead = now()
      const screen = await deps.read({ ocr: true, request: target || toWords })
      readMs = now() - tRead
      if (isExcludedApp(screen.app, excluded)) return off(screen.app)
      const items = screen.items.filter((i) => i.rect)
      if (!from) from = pick(target, items)?.rect ?? null
      if (!to) to = pick(toWords, items)?.rect ?? null
      if (!from) return refuse(`Nothing in ${screen.app} reads "${target}". Look first.`, 404)
      if (!to) return refuse(`Nothing in ${screen.app} reads "${toWords}". Look first.`, 404)
    }
    const p = deps.pointer(agentId)
    p.moveTo(from, { highlight: true })
    p.say(text || `Dragging ${target || "this"} to ${toWords || "here"}`)
    const t1 = now()
    if (stopped()) return refuse(STOPPED)
    const r = await heldInput.during(agentId, deps, { keys: [], button: { name: button, at: middleOf(to) } },
      () => deps.desk!.drag(from!, to!, modifiers, button))
    // Dragged or not, what was under either end may have moved.
    p.moveTo(to, { highlight: true })
    p.clear()
    changed()
    if (r.error) return refuse(r.error, 502)
    return done({ dragged: { from, to, ...by }, ...(modifiers.length ? { modifiers } : {}) },{ ...waited, ...(readMs ? { readMs } : {}), dragMs: now() - t1 })
  }

  const waited = await settle()
  const tRead = now()
  let screen = await deps.read({ ocr: action === "look" && body.ocr === true, request: target || undefined })
  const readMs = now() - tRead
  if (isExcludedApp(screen.app, excluded)) return off(screen.app)
  if (action === "look") {
    const items = screen.items.slice(0, MAX_ITEMS).map(({ words: _w, found: _f, value: _v, ...i }) => i)
    // With target: every place its words are written, each its own rect.
    const matches = target ? matchesOf(target, screen.items) : null
    // Neither the app nor its words name it: the icons that may be it (#3806).
    const t1 = now()
    const seen = matches && !matches.length && screen.ocr ? await lookAtIcons(deps, target, excluded) : null
    if (seen && isExcludedApp(seen.app, excluded)) return off(seen.app)
    const guesses = seen?.app === screen.app ? iconsFor(target, seen.icons).slice(0, MAX_GUESSES).map(asGuess) : []
    return done({ app: screen.app, window: screen.window, ocr: screen.ocr, items, ...(screen.ocrLate ? { note: OCR_LATE } : {}), ...(matches ? { matches } : {}), ...(guesses.length ? { guesses } : {}) },
      { ...waited, readMs, ...(seen ? { iconMs: now() - t1 } : {}) })
  }
  if (!target) return refuse("target: the words on the control or text to find", 400)
  let found = pick(target, screen.items)
  let ocrMs = 0, ocrLate = false
  // Not all in the accessibility tree: read the words off the window
  // (web pages and canvases publish little), and keep the better match.
  if ((!found || !coversRequest(target, found)) && !screen.ocr) {
    const t1 = now()
    const read = await deps.read({ ocr: true, request: target })
    ocrMs = now() - t1
    ocrLate = !!read.ocrLate
    const again = pick(target, read.items)
    if (again && (!found || coversRequest(target, again))) { screen = read; found = again }
  }
  // A page opened moments ago may still be loading (#3407): the settle
  // check passes a blank or half-drawn page. Read again until the words
  // show or the load wait is over.
  let loadMs = 0
  const loadUntil = state?.openedAt != null ? state.openedAt + OPEN_LOAD_MS : 0
  if (!found && now() < loadUntil) {
    const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
    const t1 = now()
    while (!found && now() < loadUntil) {
      await sleep(LOAD_POLL_MS)
      const read = await deps.read({ ocr: true, request: target })
      if (isExcludedApp(read.app, excluded)) return off(read.app)
      screen = read
      ocrLate = !!read.ocrLate
      found = pick(target, read.items)
    }
    loadMs = now() - t1
  }
  if (found && state) state.openedAt = null
  // Pressing changes things: press the one meant, never the first of
  // several that read the same (#3410). A loose match stays refused (#3407).
  if (found && (action === "click" || action === "type" || action === "hover" || action === "hold")) {
    const chosen = pickTarget(target, screen.items, given)
    if (chosen && "ambiguous" in chosen) {
      const list = chosen.ambiguous.slice(0, 5).map((c) => `"${nameOf(c)}" at ${JSON.stringify(c.rect)}`).join("; ")
      return refuse(`${chosen.ambiguous.length} things in ${screen.app} read "${target}": ${list}. ` +
        `Do not pick one: ask the person one short question, which of these they mean. Then call again with rect: the one they chose (from a look), or with more of its words.`)
    }
    if (given) {
      // A rect names one place: press what is there or nothing, never a
      // match somewhere else (#3410, Maps demo 12-17).
      if (!chosen || !coversMost(target, chosen.found)) {
        return refuse(`Nothing at that rect in ${screen.app} reads "${target}". Look again, then call with its rect, or with no rect.`, 404)
      }
      found = chosen.found
    } else if (chosen && coversMost(target, chosen.found)) found = chosen.found
  }
  // A button that is only a picture (#3806): the last thing tried, so a
  // named control is never slower for it.
  let iconMs = 0
  let under: Hit | null = null
  if (!found && (action === "point" || action === "click" || action === "hover" || action === "hold")) {
    const t1 = now()
    const seen = await lookAtIcons(deps, target, excluded)
    if (seen && isExcludedApp(seen.app, excluded)) return off(seen.app)
    if (seen?.error) deps.log(`[computer] ${agentId} icons not read: ${seen.error}`)
    if (seen && seen.app === screen.app) {
      const chosen = chooseIcon(target, seen.icons, given)
      if ("ask" in chosen) {
        if (chosen.ask.length) {
          const list = chosen.ask.slice(0, 5).map((g) => `"${g.name}" (${Math.round(g.confidence * 100)}% sure) at ${JSON.stringify(g.rect)}`).join("; ")
          return refuse(`Nothing in ${screen.app} is named "${target}". Going by the pictures, it may be: ${list}. These are guesses, so nothing was pressed: ` +
            `ask the person one short question, which one they mean, or point at one by its rect. Then call again with the same target and rect: the one they chose.`)
        }
      } else {
        const g = chosen.found
        if (action === "click" || action === "hold") {
          // What the app itself says is there: the guess must be in this
          // app, and not on a word. Without an answer, nothing is pressed.
          under = await deps.text?.under(middleOf(g.rect)) ?? null
          if (under && isExcludedApp(under.app, excluded)) return off(under.app)
          const why = !under ? "what is under it could not be checked"
            : under.app !== screen.app ? `${under.app || "another app"} is on top of it`
            : under.role === "AXStaticText" && /\p{L}{2}/u.test(under.label) ? "there is text at that place" : null
          if (why) return refuse(`The picture of a "${g.name}" icon at ${JSON.stringify(g.rect)} in ${screen.app} may be "${target}", but ${why}, so nothing was pressed. Look first.`)
        }
        found = { ...guessedCandidate(g, -1), rect: g.rect } as ComputerItem
      }
    }
    iconMs = now() - t1
  }
  if (!found?.rect) return refuse(`Nothing in ${screen.app} reads "${target}". ${ocrLate ? `${OCR_LATE} Try again in a minute.` : "Look first, or scroll to bring it into view."}`, 404)
  // Text read off the window often carries an icon read as a letter ("E
  // Files changed"): aim at the words asked for, not the whole line.
  const rect = tight(target, found as ComputerItem & { rect: Rect })
  const name = nameOf(found)
  const guess = found.guessed === undefined ? {} : { guessed: found.guessed }
  source = found.guessed !== undefined ? "icon" : found.role === "OCRText" ? "ocr" : "tree"
  // A guess is checked by every word for that icon, and by the name of the
  // control under it: a picture must not hide a Send or a Close.
  const commits = (f: ComputerItem) => riskyClick(f.label, f.role) ??
    (f.guessed !== undefined ? riskyClick(ICON_WORDS[f.label] ?? "") ?? (under && !PAGE_ROLES.has(under.role) ? riskyClick(under.label, under.role) : null) : null)
  if (under && !PAGE_ROLES.has(under.role) && CLOSE_NAME.test(under.label)) found = { ...found, closes: true }
  // findMs: from the first read to the target in hand, OCR included.
  const timings = { ...waited, readMs, ...(ocrMs ? { ocrMs } : {}), ...(loadMs ? { loadMs } : {}), ...(iconMs ? { iconMs } : {}), findMs: now() - tRead }

  if (action === "point") {
    const t2 = now()
    const p = deps.pointer(agentId)
    p.moveTo(rect, { highlight: true, ...(style ? { style } : {}) })
    deps.pointed?.(rect)
    p.say(text || name)
    const spoken = !!text && deps.speak?.(agentId, text) === true
    return done({ pointed: { label: name, rect, at: center(rect), ...guess }, ...(spoken ? { spoken: SPOKEN_NOTE } : {}) }, { ...timings, overlayMs: now() - t2 })
  }
  if (action === "scroll") {
    if (until) return scrollUntil(deps, { ...scrollCtx, until, step: text || "down", over: rect })
    drop()
    narrate()
    const err = await deps.scroll(text || "down", rect)
    if (err) return refuse(err, 400)
    changed(true)
    return done({ scrolled: text || "down", over: name }, timings)
  }

  if (action === "hover") {
    deps.pointer(agentId).moveTo(rect, { highlight: true })
    const t2 = now()
    const r = await deps.press({ action: "hover", rect })
    drop()
    changed()
    if (r.error) return refuse(r.error, 502)
    return done({ hovered: { label: name, rect, ...guess } }, { ...timings, actMs: now() - t2 })
  }

  if (action === "hold") {
    if (!hold || "error" in hold) return refuse("seconds: how long to hold", 400)
    if (closeBlocked(found, `${target} ${text}`)) return refuse(`"${found.label}" closes a window, tab or app; only when the person asked to close it.`)
    if (commits(found) && !confirmed) {
      return refuse(`"${found.label}" commits something: ask the person, and call again with confirmed: true once they said yes.`)
    }
    deps.pointer(agentId).moveTo(rect, { highlight: true })
    const t3 = now()
    if (stopped()) return refuse(STOPPED)
    const r = await heldInput.during(agentId, deps, { keys: [], button: { name: hold.button ?? "left", at: middleOf(rect) } },
      () => deps.press({ action: "hold", rect, button: hold.button, seconds: hold.seconds, modifiers: hold.modifiers }))
    drop()
    changed()
    if (r.error) return refuse(r.error, 502)
    return done({ held: { label: name, rect, seconds: hold.seconds, ...guess } }, { ...timings, actMs: now() - t3 })
  }

  // click or type
  const how = action === "click" ? clickHow(body) : {}
  if ("error" in how) return refuse(how.error, 400)
  if (action === "type" && !text) return refuse("text: what to type into the field", 400)
  if (action === "type" && /[\r\n]/.test(text) && !confirmed) {
    return refuse("A new line in text may submit or send: ask the person, and call again with confirmed: true once they said yes.")
  }
  if (closeBlocked(found, `${target} ${text}`)) return refuse(`"${found.label}" closes a window, tab or app; only when the person asked to close it.`)
  // Typing clicks its target first, so a button typed "into" is pressed.
  // A yes to type is no yes to send (#3819).
  if (action === "type" && found.role === "AXButton" && riskyClick(found.label, found.role)) {
    return refuse(`"${found.label}" is a button that commits something, not a field to type into. Name the field; pressing the button is a click, with its own yes.`)
  }
  if (action === "click" && commits(found) && !confirmed) {
    return refuse(`"${found.label}" commits something: ask the person, and call again with confirmed: true once they said yes.`)
  }
  if (stopped()) return refuse(STOPPED)
  // Show where first, so the person sees what is about to be pressed.
  deps.pointer(agentId).moveTo(rect, { highlight: true })
  narrate()
  const t3 = now()
  // The hit check (`--expect`) names the words asked for too: the control
  // under the point is "Files changed", not the OCR line "E Files changed".
  // A guess is checked by what the app says is there, its name or its role.
  const label = under ? under.label : found.role === "OCRText" ? wordsOf(found.label, target) : found.label
  let r = await deps.press({ action, rect, label, role: under?.role ?? found.role, ...how, ...drive, ...(action === "type" ? { text, draft: confirmed } : {}) })
  let pressedAt = rect
  // The helper refused before pressing anything (#3612 case 8): try the
  // words on the window once, unless they are where it was just refused.
  // A press that happened is never repeated, nor one with a dialog open.
  if (action === "click" && r.error && NOT_PRESSED.test(r.error)) {
    const words = found.role === "OCRText" || under ? null : await wordsAt(deps, target, rect, given, excluded)
    if (stopped()) { drop(); changed(); return refuse(STOPPED) }
    const dialog = words ? words.dialog : await openDialog(deps, excluded)
    const at = words?.at
    // The words may name more than the control did: same checks again.
    const gated = at && (closeBlocked(at.item, target) || (riskyClick(at.item.label, at.item.role) && !confirmed))
    if (dialog || !at || gated) {
      drop(); changed()
      return refuse(`${r.error}. Nothing was pressed. ${dialog ? inTheWay(dialog)
        : `${words ? "The words on the window gave no other safe place to click. " : ""}Look for what covers it, or reach it with the keyboard: its shortcut, or tab to it.`}`, 502)
    }
    deps.log(`[computer] ${agentId} click refused by the control; trying the words on the window`)
    deps.pointer(agentId).moveTo(at.rect, { highlight: true })
    const first = r.error
    r = await deps.press({ action, rect: at.rect, label: wordsOf(at.item.label, target), role: "OCRText", ...how, ...drive })
    if (r.error) {
      drop(); changed()
      return actFailed(r.error, `${first}. Then the words on the window were tried: ${r.error}. Look for what covers it, or reach it with the keyboard: its shortcut, or tab to it.`)
    }
    pressedAt = at.rect
    source = "ocr"
  }
  // Pressed or not, the press may have changed the screen.
  drop()
  changed()
  if (r.error) return actFailed(r.error)
  if (action === "type") {
    const typeMs = now() - t3
    // What the field held before is known from the tree only; without it
    // the words may have been there already.
    const checked = await readBack(deps, text, found.value ?? null)
    if (checked.landed === false) return notInField(`Typed into "${name}"`, checked.reads)
    return done({ typed: { label: name, rect }, ...editEffect(checked.landed, r.unchecked) }, { ...timings, actMs: typeMs, readBackMs: now() - t3 - typeMs })
  }
  clickedAt(how, pressedAt)
  // Said clicked, changed nothing (Skydive 2048 "Play Again", 12-17).
  const none = await noEffect(r.changed, `Clicked "${name}"`, r.via)
  if (none) return none
  return done({ clicked: { label: name, rect: pressedAt, ...guess, ...(under && /\p{L}{2}/u.test(under.label) && !PAGE_ROLES.has(under.role) ? { control: under.label.slice(0, 80) } : {}) }, ...how, effect: effectOf(r.changed), ...(r.via ? { via: r.via } : {}) }, { ...timings, actMs: now() - t3 })
}

/** Roles that name the page or the window, not the control at a point. */
const PAGE_ROLES = new Set(["AXWebArea", "AXWindow", "AXApplication"])
const CLOSE_NAME = /^(close|quit)\b/i
/** Icons a look offers as guesses, at most. */
const MAX_GUESSES = 20

/** The icons in front, asked for only when the request can mean one, and
 *  never of an app whose picture is private. */
async function lookAtIcons(deps: ComputerDeps, target: string, excluded: string[]): Promise<IconLook | null> {
  return deps.icons && iconsMeant(target).size ? deps.icons([...new Set([...PRIVATE_SHOT_APPS, ...excluded])]) : null
}

const asGuess = (g: IconGuess) => ({ label: g.name, confidence: g.confidence, rect: g.rect })

/** The helper's own check refused the click, so nothing was pressed. Any
 *  other error (a timeout) may have come after the press. */
const NOT_PRESSED = /^refusing to click\b/

/** Errors from before the helper clicked or typed: its own check, no
 *  permission, no helper, or it was still showing where (#3756). */
const NOTHING_DONE = /^refusing to\b|^accessibility permission not granted|\bENOENT\b|\b(?:did not answer|during) point\b/

/** The dialog open in the front window, if any, read after a press that did
 *  nothing (#3612 case 7). Null when there is none or it cannot be read. */
async function openDialog(deps: ComputerDeps, excluded: string[]): Promise<string | null> {
  try {
    const s = await deps.read({ ocr: false })
    return isExcludedApp(s.app, excluded) ? null : s.dialog ?? null
  } catch (e) {
    deps.log(`[computer] could not read the window for a dialog: ${(e as Error).message}`)
    return null
  }
}
const inTheWay = (dialog: string) =>
  `A dialog is open: "${dialog}". Tell the person, and deal with it or ask them before trying again.`

/** Where the target's words are written on the window, when that is one
 *  place and not the one just refused; and the dialog open there. */
async function wordsAt(deps: ComputerDeps, target: string, refused: Rect, near: Rect | null, excluded: string[]):
  Promise<{ dialog: string | null; at: { item: ComputerItem; rect: Rect } | null }> {
  const s = await deps.read({ ocr: true, request: target })
  if (isExcludedApp(s.app, excluded)) return { dialog: null, at: null }
  const dialog = s.dialog ?? null
  const chosen = pickTarget(target, s.items.filter((i) => i.role === "OCRText" && i.rect), near)
  if (!chosen || "ambiguous" in chosen || !coversMost(target, chosen.found)) return { dialog, at: null }
  const rect = tight(target, chosen.found as ComputerItem & { rect: Rect })
  const a = middleOf(rect), b = middleOf(refused)
  return { dialog, at: Math.hypot(a.x - b.x, a.y - b.y) < SAME_PLACE_PX ? null : { item: chosen.found, rect } }
}
/** Closer than this, a second click lands where the first was refused. */
const SAME_PLACE_PX = 4

/** Slow fields show typed text a moment later: one more read after this. */
const FIELD_RETRY_MS = 150

/** Read the focused field after an edit and say if it landed (#3612 case 5).
 *  A new line may have sent the text and emptied the field: not told. */
async function readBack(deps: ComputerDeps, words: string, before: string | null, gone = false): Promise<{ landed: boolean | null; reads: string }> {
  const field = deps.text?.field
  if (!field || (!gone && /[\r\n]/.test(words))) return { landed: null, reads: "" }
  let reads = await field()
  if (editLanded(words, before, reads, gone) === false) {
    await (deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms))))(FIELD_RETRY_MS)
    reads = await field()
  }
  return { landed: editLanded(words, before, reads, gone), reads: reads ?? "" }
}
const editEffect = (landed: boolean | null, unchecked = false) => ({
  effect: landed ? "changed" : "unknown",
  ...(landed && !unchecked ? {} : { note: [landed ? "" : "The field could not be checked: look before you say it is done.", unchecked ? OLD_HELPER : ""].filter(Boolean).join(" ") }),
})

/** Roles a person types into. */
const TYPED_ROLES = new Set(["AXTextField", "AXTextArea", "AXComboBox", "AXSearchField"])
/** A point is on or inside a field. */
const takesText = (hit: Hit | null) => !!hit && [hit.role, ...hit.ancestors.map((a) => a.split(" ")[0] ?? "")].some((r) => TYPED_ROLES.has(r))

/** What `p` answers, or null once `ms` are over. */
async function within<T>(p: Promise<T>, ms: number): Promise<T | null> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try { return await Promise.race([p, new Promise<null>((r) => { timer = setTimeout(() => r(null), ms) })]) } finally { clearTimeout(timer) }
}

/** Longest list of keys one burst takes, how long it may repeat, and
 *  the wait between presses (Skydive 2048 run, 12-17: 60 ms played well). */
export const MAX_BURST_KEYS = 50
export const MAX_BURST_SECONDS = 30
export const BURST_DELAY_MS = 60

/** Where a key meant for `app` or `title` goes (#3817). That app in front:
 *  pressed there. Another one in front: `to`, sent to `app` in the
 *  background (#3504), unless `drive` asks for the real keyboard. `wrong`:
 *  not pressed, as the window is not the one meant or cannot be told. */
async function keysWhere(deps: ComputerDeps, body: Record<string, unknown>, excluded: string[]): Promise<{ wrong: string } | { to?: KeysTo }> {
  const word = (v: unknown) => typeof v === "string" ? v.trim() : ""
  const app = word(body.app), title = word(body.title)
  if (!app && !title) return {}
  const front = await deps.frontWindow?.()
  if (!front) return { wrong: "The window in front could not be read, so no key is pressed; look first and try again." }
  // Whole words, so "Chrome" is Google Chrome but "Code" is not Xcode.
  const isApp = !app || ` ${front.app} `.toLowerCase().includes(` ${app} `.toLowerCase())
  if (!isApp && body.drive !== true) {
    const refuse = [...new Set([...PRIVATE_SHOT_APPS, ...excluded])]
    if (isExcludedApp(app, refuse)) return { wrong: `${app} is a private or excluded app (voice.excludedApps): no key is sent to it in the background.` }
    return { to: { app, ...(title ? { title } : {}), refuse } }
  }
  if (isExcludedApp(front.app, excluded)) return { wrong: `${front.app} is in front and is an excluded app (voice.excludedApps): no key is pressed.` }
  const isWindow = !title || (front.title ?? "").toLowerCase().includes(title.toLowerCase())
  if (isApp && isWindow) return {}
  const meant = [app, title && `"${title}"`].filter(Boolean).join(" ")
  return { wrong: `${front.app}${title && front.title ? ` "${front.title}"` : ""} is in front, not ${meant}; no key is pressed. Bring ${meant} to the front first (action app) and call again.` }
}

/** key with `sequence`: several keys sent by one helper, repeated for
 *  `forSeconds` when given. Each key passes the same checks as one key.
 *  A burst that changed nothing on the window says so, not "pressed". */
async function keyBurst(deps: ComputerDeps, body: Record<string, unknown>, c: {
  to?: KeysTo; agentId: string; target: string; text: string; confirmed: boolean; excluded: string[]
  refuse: (e: string, s?: number) => Reply; done: (o: Record<string, unknown>, t: Record<string, number>) => Reply
  now: () => number; drop: () => void; changed: () => void
}): Promise<Reply> {
  const { refuse, now } = c
  const raw = Array.isArray(body.sequence) ? body.sequence.map(String) : String(body.sequence ?? "").split(",")
  const listed = raw.map((k) => k.trim()).filter(Boolean)
  if (!listed.length) return refuse("sequence: keys in order, like up, right, down, left", 400)
  if (listed.length > MAX_BURST_KEYS) return refuse(`sequence: at most ${MAX_BURST_KEYS} keys; use forSeconds to repeat them`, 400)
  const keys: string[] = []
  for (const k of listed) {
    const key = normalizeKeys(k)
    if (!key) return refuse(`sequence: "${k}" is not a key`, 400)
    const no = keyRefusal(besideHeld(key), c.confirmed, c.target || c.text)
    if (no) return refuse(no)
    keys.push(key)
  }
  const delay = body.delayMs === undefined ? BURST_DELAY_MS : Number(body.delayMs)
  if (!Number.isFinite(delay) || delay < 20 || delay > 1000) return refuse("delayMs: between 20 and 1000", 400)
  const seconds = body.forSeconds === undefined ? 0 : Number(body.forSeconds)
  if (!Number.isFinite(seconds) || seconds < 0 || seconds > MAX_BURST_SECONDS) return refuse(`forSeconds: up to ${MAX_BURST_SECONDS}`, 400)
  c.drop()
  const t0 = now()
  const r = await heldInput.during(c.agentId, deps, { keys: [...new Set(keys.flatMap((k) => k.split("+")))], button: null },
    () => deps.press({ action: "keys", keys, delayMs: delay, ...(seconds ? { forMs: seconds * 1000 } : {}), ...(c.to ? { to: c.to } : {}) }))
  if (r.error) return refuse(r.error, 502)
  c.changed()
  const pressed = r.pressed ?? keys.length
  if (r.changed === false || r.stopped) {
    const what = r.changed === false ? "keys had no effect: nothing in the window changed" : "keys stopped having an effect: the window stopped changing, so the burst stopped"
    // Only the window in front is read for a dialog, not one behind it.
    const dialog = c.to ? null : await openDialog(deps, c.excluded)
    return refuse(`${what} after ${pressed} keys. ` +
      (dialog ? inTheWay(dialog) : "Something may be in the way, like a dialog: look before sending more."))
  }
  return c.done({ pressed, keys, ...(c.to ? { sentTo: c.to.app } : {}), changed: r.changed ?? null, effect: effectOf(r.changed) }, { keyMs: now() - t0 })
}

/** What a press did to the window, in one word (#3612): `unknown` when
 *  it could not be watched, never read as done-and-checked. */
export function effectOf(changed: boolean | null | undefined): "changed" | "no change" | "unknown" {
  return changed === true ? "changed" : changed === false ? "no change" : "unknown"
}

/** Select words on screen, read them back, then replace or delete them
 *  (#3416). Nothing changes unless the read-back is the words asked for. */
async function selectText(deps: ComputerDeps, body: Record<string, unknown>, c: {
  agentId: string; target: string; text: string; confirmed: boolean; excluded: string[]
  refuse: (e: string, s?: number) => Reply; off: (app: string) => Reply
  notInField: (what: string, reads: string) => Reply
  done: (o: Record<string, unknown>, t: Record<string, number>) => Reply; now: () => number
  drop: () => void; changed: () => void; settle: () => Promise<Record<string, number>>
}): Promise<Reply> {
  const { target, text, refuse, now } = c
  if (!target) return refuse("target: the words to select, as they read on screen", 400)
  const edit = body.edit === undefined ? "" : String(body.edit)
  if (edit && edit !== "replace" && edit !== "delete") return refuse("edit: replace or delete", 400)
  if (edit === "replace" && !text) return refuse("text: what replaces the selected words", 400)
  if (edit === "delete" && !c.confirmed) {
    return refuse(`Deleting "${target}" cannot be taken back by the agent: ask the person, and call again with confirmed: true once they said yes.`)
  }
  if (edit === "replace" && /[\r\n]/.test(text) && !c.confirmed) {
    return refuse("A new line in text may submit or send: ask the person, and call again with confirmed: true once they said yes.")
  }
  const waited = await c.settle()
  // Words, not controls: read them off the window, where each line has
  // its own rect.
  const t1 = now()
  const screen = await deps.read({ ocr: true, request: target })
  const readMs = now() - t1
  if (isExcludedApp(screen.app, c.excluded)) return c.off(screen.app)
  const lines = screen.items.filter((i) => i.role === "OCRText" && i.rect)
  const given = asRect(body.rect)
  const chosen = pickTarget(target, lines, given)
  if (chosen && "ambiguous" in chosen) {
    const list = chosen.ambiguous.slice(0, 5).map((x) => `"${x.label}" at ${JSON.stringify(x.rect)}`).join("; ")
    return refuse(`${chosen.ambiguous.length} lines in ${screen.app} read "${target}": ${list}. Do not pick one: ask the person one short question, which of these they mean. Then call again with rect: the one they chose, or with more of its words.`)
  }
  const found = chosen?.found
  if (!found?.rect || !coversMost(target, found)) {
    return refuse(`Nothing in ${screen.app} reads "${target}". Look first, or scroll to bring it into view.`, 404)
  }
  // A double-click presses what is under it: the same gates as click,
  // then only on text, never a button, link or file (#3416 review).
  const words = wordsOf(found.label, target)
  if (closeBlocked(found, `${target} ${text}`)) return refuse(`"${words}" closes a window, tab or app; only when the person asked to close it.`)
  if (riskyClick(words, found.role) && !c.confirmed) {
    return refuse(`"${words}" may commit something when pressed: ask the person, and call again with confirmed: true once they said yes.`)
  }
  const aim = firstWordAim(found.label, found.rect, target)
  const t0 = now()
  const why = notText(await deps.text!.under({ x: aim.rect.x + aim.rect.width / 2, y: aim.rect.y + aim.rect.height / 2 }))
  const hitMs = now() - t0
  if (why) return refuse(`"${words}" in ${screen.app} is not text to select: ${why}. Nothing was pressed; use click for a control.`)
  const shown = narrowToWords(found.label, found.rect, target)
  deps.pointer(c.agentId).moveTo(shown, { highlight: true })
  // Double-click the first word, then extend a word at a time: the
  // selection lands on word edges, wherever the line's letters fall.
  const t2 = now()
  const r = await deps.press({ action: "click", rect: aim.rect, label: /\p{L}{2}/u.test(aim.first) ? aim.first : wordsOf(found.label, target), role: "OCRText", clicks: 2 })
  if (r.error) { c.drop(); c.changed(); return refuse(r.error, 502) }
  for (let i = 0; i < aim.extend; i++) {
    const k = await deps.press({ action: "key", keys: "shift+alt+right" })
    if (k.error) { c.drop(); c.changed(); return refuse(k.error, 502) }
  }
  const selectMs = now() - t2
  const t3 = now()
  const sel = await deps.text!.selected()
  const readBackMs = now() - t3
  c.drop()
  c.changed()
  const timings = { ...waited, readMs, hitMs, selectMs, readBackMs }
  if (sel.text === null) {
    return refuse(`The selection in ${screen.app} could not be read back, so nothing is changed. Point at it and let the person do it.`, 502)
  }
  if (!sameWords(sel.text, target)) {
    return refuse(`Selected "${sel.text.slice(0, 200)}" in ${screen.app}, not "${target}", so nothing is changed. Try again with the words as they read, or with rect.`)
  }
  if (!edit) return c.done({ selected: sel.text, app: screen.app, rect: shown }, timings)
  const before = await deps.text!.field?.() ?? null
  const t4 = now()
  const e = edit === "delete" ? await deps.press({ action: "key", keys: "delete" }) : await deps.text!.typeHere(text, c.confirmed)
  if (e.error) return refuse(`"${sel.text}" is selected but was not ${edit === "delete" ? "deleted" : "replaced"}: ${e.error}`, 502)
  const editMs = now() - t4
  const checked = edit === "delete" ? await readBack(deps, sel.text, before, true) : await readBack(deps, text, before)
  if (checked.landed === false) return c.notInField(`${edit === "delete" ? "Deleted" : "Replaced"} "${sel.text}"`, checked.reads)
  return c.done({ selected: sel.text, app: screen.app, rect: shown, [edit === "delete" ? "deleted" : "replaced"]: edit === "delete" ? sel.text : text, ...editEffect(checked.landed) },
    { ...timings, editMs, checkMs: now() - t4 - editMs })
}

/** Most scrolls one `until` takes. */
export const MAX_UNTIL_SCROLLS = 12

/** Scroll a step at a time until `until`'s words show (#3457). Read
 *  first: words already in view need no scroll. Refused when the steps run
 *  out, or when the window stopped moving (the end of the page). */
async function scrollUntil(deps: ComputerDeps, c: {
  until: string; step: string; over: Rect | null; excluded: string[]
  refuse: Refuse; off: (app: string) => Reply; done: Done; now: () => number
  drop: () => void; changed: (moved?: boolean) => void; settle: () => Promise<Record<string, number>>
}): Promise<Reply> {
  const t0 = c.now()
  let before = ""
  for (let steps = 0; ; steps++) {
    await c.settle()
    const screen = await deps.read({ ocr: true, request: c.until })
    if (isExcludedApp(screen.app, c.excluded)) return c.off(screen.app)
    const hit = pick(c.until, screen.items)
    if (hit?.rect) {
      return c.done({ scrolled: c.step, steps, found: { label: nameOf(hit), rect: tight(c.until, hit as ComputerItem & { rect: Rect }) } },
        { scrollMs: c.now() - t0 })
    }
    const seen = screen.items.map((i) => i.label).join("\n")
    if (steps > 0 && seen === before) return c.refuse(`Scrolled ${c.step} ${steps} times; the window stopped moving before "${c.until}" showed.`, 404)
    if (steps === MAX_UNTIL_SCROLLS) return c.refuse(`Scrolled ${c.step} ${steps} times and "${c.until}" did not show.`, 404)
    before = seen
    c.drop()
    const err = await deps.scroll(c.step, c.over)
    if (err) return c.refuse(err, 400)
    c.changed(true)
  }
}

/** Why a key may not be pressed or held without a yes, else null: app
 *  switching, Spotlight, hide, minimise, quit and Spaces (the owner, #3457),
 *  closing unless the words ask to, Enter, and the risky keys. */
function keyRefusal(keys: string, confirmed: boolean, words: string): string | null {
  const yes = "ask the person, and call again with confirmed: true once they said yes."
  if (leavesApp(keys) && !confirmed) return `${keys} leaves the app in front: ${yes}`
  if (closesByKeys(keys) && !asksToClose(words)) return `${keys} closes a tab or window; only when the person asked to close it (say so in target).`
  if (ENTER.test(keys.split("+").pop() ?? "") && !confirmed) return `Enter may submit or send: ${yes}`
  const risk = riskyKey(keys)
  return risk && !confirmed ? `${keys} may ${risk}: ${yes}` : null
}

/** A press as the app gets it while modifiers are held: with cmd down, "q"
 *  is cmd+q (#3718). */
const besideHeld = (keys: string): string => {
  const parts = keys.split("+"), key = parts.pop() ?? ""
  return [...new Set([...parts, ...heldInput.modifiers].filter((m) => m !== key)), key].join("+")
}

/** Why these may not go down beside what is held (#3718), else null: each
 *  chord they make is checked as if it were pressed on its own. */
function heldRefusal(fresh: string[], confirmed: boolean, words: string): string | null {
  const mods = fresh.filter((k) => parseModifiers(k)), plain = fresh.filter((k) => !mods.includes(k))
  // A new modifier also changes the keys that are down already.
  if (mods.length) plain.push(...heldInput.keys.filter((k) => !parseModifiers(k)))
  const all = [...new Set([...heldInput.modifiers, ...mods])]
  const chords = plain.length ? plain.map((k) => [...all, k].join("+")) : [all.join("+")]
  for (const c of chords) {
    const no = keyRefusal(c, confirmed, words)
    if (no) return no
  }
  return null
}

const HELD_NOTE = `It stays until up or stop, and is let go by itself after ${MAX_DOWN_MS / 1000} s with no new held command.`

/** Longest press and hold. */
export const MAX_HOLD_SECONDS = 10

/** How long, and what, a hold holds (#3457): `keys` one key, else the
 *  mouse `button` with `modifiers`. */
function holdHow(body: Record<string, unknown>):
  { seconds: number; keys?: string; button?: Exclude<MouseButton, "left">; modifiers?: string[] } | { error: string } {
  const seconds = body.seconds === undefined ? 1 : Number(body.seconds)
  if (!Number.isFinite(seconds) || seconds < 0.1 || seconds > MAX_HOLD_SECONDS) return { error: `seconds: 0.1 to ${MAX_HOLD_SECONDS}` }
  if (body.keys !== undefined) {
    const keys = normalizeKeys(String(body.keys))
    return keys ? { seconds, keys } : { error: "keys: one key with modifiers, like shift+a or space" }
  }
  const how = clickHow({ button: body.button, modifiers: body.modifiers })
  if ("error" in how) return how
  return { seconds, ...(how.button ? { button: how.button } : {}), ...(how.modifiers ? { modifiers: how.modifiers } : {}) }
}

/** Double, right, middle, side-button and modifier-clicks, as asked
 *  (#3457); a key left down adds its modifiers. */
function clickHow(body: Record<string, unknown>): { button?: Exclude<MouseButton, "left">; clicks?: number; modifiers?: string[] } | { error: string } {
  const button = String(body.button ?? "left")
  if (!isButton(button)) return { error: BUTTON_HINT }
  const clicks = Number(body.clicks ?? 1)
  if (![1, 2, 3].includes(clicks)) return { error: "clicks: 1, 2 (double) or 3" }
  const said = parseModifiers(String(body.modifiers ?? ""))
  if (!said) return { error: "modifiers: cmd, shift, alt or ctrl, joined with +" }
  const modifiers = withHeld(said)
  return {
    ...(button !== "left" ? { button } : {}),
    ...(clicks > 1 ? { clicks } : {}),
    ...(modifiers.length ? { modifiers } : {}),
  }
}

type Refuse = (error: string, status?: number) => Reply
type Done = (out: Record<string, unknown>, timings: Record<string, number>) => Reply

/** The drawn cursor's glide to the element before a carry starts. */
export const CARRY_LEAD_MS = 400

async function pageAction(deps: ComputerDeps, body: Record<string, unknown>, c: {
  agentId: string; style: FocusStyle | undefined; refuse: Refuse; done: Done; now: () => number; narrate: () => void
}): Promise<Reply> {
  if (!deps.page) return c.refuse("Page changes are not available on this computer.", 501)
  const args = pageArgs(body)
  if ("error" in args) return c.refuse(args.error, 400)
  const t = c.now()
  const tab = await deps.page.front()
  if (!tab) {
    return c.refuse("Page changes need the agent Chrome (scripts/agent-chrome.sh) with a web page in front. " +
      "For other windows, point or draw instead.", 503)
  }
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  if (args.verb !== "restore") c.narrate()
  // A carry starts moving after `lead` ms: the cursor glides onto the
  // element first, then both travel together.
  const r = await deps.page.run(tab, args.verb === "carry" ? { ...args, lead: CARRY_LEAD_MS } : args)
  if (!r.ok) return c.refuse(r.error ?? "The page did not change.", r.error?.startsWith("Nothing on the page") ? 404 : 502)
  if (args.verb !== "restore") {
    const p = deps.pointer(c.agentId)
    const look = { highlight: true, ...(c.style ? { style: c.style } : {}) }
    if (r.from) p.moveTo(r.from, look)
    if (r.to) { await sleep(CARRY_LEAD_MS); p.moveTo(r.to, look) }
    if (args.label) p.say(args.label)
  }
  return c.done({ page: { do: args.verb, url: tab.url, ...(r.label ? { label: r.label } : {}), ...(r.from ? { from: r.from } : {}),
    ...(r.to ? { to: r.to } : {}), ...(r.undone !== undefined ? { undone: r.undone } : {}), ...(args.seconds ? { seconds: args.seconds } : {}) } },
  { cdpMs: c.now() - t })
}

export interface Placed { app: string; title: string; display: string; tile: string | null; rect: Rect }

/** The window an app has, waiting for one when the app is started here. */
async function windowOf(desk: DeskDeps, app: string, title: string, now: () => number): Promise<WindowInfo | { error: string }> {
  const pick = (ws: WindowInfo[]) => {
    const t = title.toLowerCase()
    const named = t ? ws.filter((w) => w.title.toLowerCase().includes(t)) : ws
    return named.find((w) => !w.minimized) ?? named[0] ?? null
  }
  let found = pick(await desk.windows([app]))
  if (found) return found
  if (title && (await desk.windows([app])).length) return { error: `${app} has no window titled "${title}".` }
  const started = await desk.launch(app)
  if (started.error) return { error: started.error }
  const sleep = desk.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const until = now() + LAUNCH_WAIT_MS
  do {
    await sleep(250)
    found = pick(await desk.windows([started.app ?? app]))
  } while (!found && now() < until)
  return found ?? { error: `${app} started but showed no window${title ? ` titled "${title}"` : ""}.` }
}

/** Move one app's window to a tile, a rect or a named display, saying so
 *  in the agent's bubble first. */
async function placeWindow(
  deps: ComputerDeps,
  agentId: string,
  want: { app: unknown; title?: unknown; tile?: unknown; display?: unknown; rect?: unknown },
  excluded: string[],
): Promise<Placed | { error: string; status: number }> {
  const desk = deps.desk!
  const now = deps.now ?? Date.now
  const app = typeof want.app === "string" ? want.app.trim().slice(0, 80) : ""
  if (!app) return { error: "app: the app whose window to move", status: 400 }
  if (isExcludedApp(app, excluded)) return { error: `${app} is an excluded app (voice.excludedApps): nothing is read or done in it.`, status: 403 }
  const rect = asRect(want.rect)
  const tile = want.tile === undefined || want.tile === null || want.tile === "" ? null : want.tile
  if (tile !== null && !isTile(tile)) return { error: `tile is one of ${TILES.join(", ")}`, status: 400 }
  const hasDisplay = want.display !== undefined && want.display !== null && want.display !== ""
  if (!rect && tile === null && !hasDisplay) return { error: `tile (${TILES.join(", ")}), rect {x, y, width, height} or display: where the window goes`, status: 400 }
  const title = typeof want.title === "string" ? want.title.trim().slice(0, 120) : ""

  const win = await windowOf(desk, app, title, now)
  if ("error" in win) return { error: win.error, status: 404 }
  if (isExcludedApp(win.app, excluded)) return { error: `${win.app} is an excluded app (voice.excludedApps): nothing is read or done in it.`, status: 403 }
  const displays = await desk.displays()
  const disp = pickDisplay(displays, want.display, win.rect)
  if (!disp) return { error: `No display "${String(want.display)}". Displays: ${displays.map((d) => `${d.index} ${d.name}${d.primary ? " (main)" : ""}`).join(", ")}.`, status: 404 }
  const goal: Rect = rect ?? (tile !== null ? tileRect(tile as never, disp.visible) : keepSize(win.rect, disp.visible))
  const where = rect ? `${goal.x},${goal.y}` : `${tile ?? "the middle"} of ${disp.name}`
  const p = deps.pointer(agentId)
  p.moveTo(goal)
  p.say(`Moving ${win.app} to ${where}`)
  const r = await desk.place(win.app, win.index, goal)
  if (r.error || !r.rect) return { error: r.error ?? "the window did not move", status: 502 }
  return { app: win.app, title: win.title, display: disp.name, tile: rect ? null : (tile as string | null), rect: r.rect }
}

/** Open, focus, minimize, restore, full screen, hide or quit an app by
 *  name (#3413). The name must be one installed app for sure. */
async function appAction(
  deps: ComputerDeps,
  body: Record<string, unknown>,
  c: { target: string; confirmed: boolean; excluded: string[]; refuse: Refuse; off: (app: string) => Reply; done: Done; now: () => number; drop: () => void; changed: () => void },
): Promise<Reply> {
  const { refuse } = c
  if (!deps.apps) return refuse("Opening apps by name is not available on this computer.", 501)
  const name = typeof body.app === "string" ? body.app.trim().slice(0, 80) : ""
  if (!name) return refuse("app: the app's name, as in the Applications folder", 400)
  const verb = body.do === undefined || body.do === "" ? "open" : body.do
  if (!isAppVerb(verb)) return refuse(`do is one of ${APP_VERBS.join(", ")}`, 400)
  const t0 = c.now()
  const found = resolveApp(name, deps.apps.installed())
  if ("near" in found) {
    return refuse(found.near.length
      ? `No app is named "${name}" for sure. Close matches: ${found.near.join(", ")}. Ask which one, then call again with its full name.`
      : `No installed app is named "${name}", nor close to it. Ask the person for the app's name.`, 404)
  }
  const app = found.app
  if (isExcludedApp(app, c.excluded)) return c.off(app)
  if (verb === "quit" && !c.confirmed) {
    return refuse(`Quitting ${app} may lose unsaved work: ask the person, and call again with confirmed: true once they said yes.`)
  }
  const opts: { target?: string; profile?: string; title?: string } = {}
  const title = typeof body.title === "string" ? body.title.trim().slice(0, 120) : ""
  if (title) {
    if (verb !== "minimize" && verb !== "fullscreen" && verb !== "close") return refuse("title picks a window only with do: minimize, fullscreen or close.", 400)
    opts.title = title
  }
  if (c.target) {
    if (verb !== "open") return refuse("target opens only with do: open.", 400)
    const t = openTarget(c.target)
    if ("error" in t) return refuse(t.error, 400)
    opts.target = t.value
  }
  const profile = typeof body.profile === "string" ? body.profile.trim().slice(0, 80) : ""
  if (profile) {
    if (verb !== "open") return refuse("profile opens only with do: open.", 400)
    if (!PROFILE_APPS[app]) return refuse(`${app} has no profiles to pick; only ${Object.keys(PROFILE_APPS).join(", ")} do.`, 400)
    const p = resolveProfile(profile, deps.apps.profiles(app))
    if ("names" in p) return refuse(`${app} has no profile "${profile}". Its profiles: ${p.names.join(", ") || "none found"}.`, 404)
    opts.profile = p.dir
  }
  const resolveMs = c.now() - t0
  // Closing a window (#3779): two matches means ask which one, never guess;
  // afterwards, done only when the named window is actually seen gone.
  let closeTarget: { title: string; sameTitleBefore: number; openBefore: number } | null = null
  if (verb === "close" && deps.desk) {
    const beforeAll = await safeWindows(deps.desk, app)
    if (beforeAll !== null) {
      const openBefore = beforeAll.filter((w) => !w.minimized)
      const matches = matchWindowsByTitle(openBefore, title)
      if (!matches.length) {
        return refuse(`${app} has no open window${title ? ` matching "${title}"` : ""} on screen.`, 404)
      }
      if (matches.length > 1) {
        const names = matches.slice(0, 6).map((w) => `"${w.title}"`).join(", ")
        return refuse(`${matches.length} open windows in ${app}${title ? ` match "${title}"` : ""}: ${names}. Ask the person which one they mean, then call again with its full title.`, 409)
      }
      const picked = matches[0]!.title
      const pickedLower = picked.toLowerCase()
      closeTarget = {
        title: picked,
        sameTitleBefore: openBefore.filter((w) => w.title.toLowerCase() === pickedLower).length,
        openBefore: openBefore.length,
      }
      if (!opts.title && picked) opts.title = picked
    }
  }
  c.drop()
  const t1 = c.now()
  // A minimize needs no window list around it: the helper and the script
  // fallback both read the window's own AXMinimized back before they answer (#3476),
  // and each list cost a script start.
  const err = await deps.apps.run(app, verb, opts)
  c.changed()
  if (err) return refuse(`${app} was not ${DONE_WORD[verb]}: ${err}`, 502)
  if (verb === "close" && closeTarget && deps.desk) {
    const afterAll = await safeWindows(deps.desk, app)
    if (afterAll !== null) {
      const openAfter = afterAll.filter((w) => !w.minimized)
      const targetLower = closeTarget.title.toLowerCase()
      const sameTitleAfter = openAfter.filter((w) => w.title.toLowerCase() === targetLower).length
      if (sameTitleAfter >= closeTarget.sameTitleBefore || openAfter.length >= closeTarget.openBefore) {
        return refuse(`${app} was not closed: its window "${closeTarget.title || title}" is still open.`, 502)
      }
    }
  }
  return c.done({ app, did: verb, ...(opts.target ? { opened: opts.target } : {}), ...(profile ? { profile } : {}), ...(title ? { title } : {}), ...(closeTarget?.title ? { closed: closeTarget.title } : {}) }, { resolveMs, appMs: c.now() - t1 })
}

/** Open windows of `app` matching `title` (exact case-insensitive match first,
 *  else substring match). Empty `title` returns all open windows (#3779). */
export function matchWindowsByTitle(windows: WindowInfo[], title: string): WindowInfo[] {
  const open = windows.filter((w) => !w.minimized)
  const t = title.trim().toLowerCase()
  if (!t) return open
  const exact = open.filter((w) => w.title.toLowerCase() === t)
  if (exact.length) return exact
  return open.filter((w) => w.title.toLowerCase().includes(t))
}

async function safeWindows(desk: DeskDeps, app: string): Promise<WindowInfo[] | null> {
  try { return await desk.windows([app]) } catch { return null }
}

const DONE_WORD: Record<AppVerb, string> = {
  open: "opened", focus: "brought forward", minimize: "minimized", restore: "restored",
  fullscreen: "made full screen", hide: "hidden", quit: "quit", close: "closed",
}

/** The same size, centered on a display's visible frame (shrunk to fit). */
function keepSize(w: Rect, v: Rect): Rect {
  const width = Math.min(w.width, v.width), height = Math.min(w.height, v.height)
  return { x: Math.round(v.x + (v.width - width) / 2), y: Math.round(v.y + (v.height - height) / 2), width, height }
}

/** A screenshot of all displays, one display, one app's window or a framed
 *  region, with the windows of private and excluded apps painted over. A
 *  shot whose private windows cannot be listed or covered is deleted. */
async function screenshot(desk: DeskDeps, body: Record<string, unknown>, excluded: string[], refuse: Refuse, done: Done, now: () => number): Promise<Reply> {
  const t0 = now()
  const hidden = [...new Set([...PRIVATE_SHOT_APPS, ...excluded])]
  const app = typeof body.app === "string" ? body.app.trim().slice(0, 80) : ""
  const framed = asRect(body.rect)
  const has = (v: unknown) => v !== undefined && v !== null && v !== ""
  if (app && (isExcludedApp(app, hidden))) return refuse(`${app} is private: screenshots always cover it.`, 403)
  let region: Rect | null = framed
  let what = framed ? "region" : "screen"
  if (!region && app) {
    const ws = (await desk.windows([app])).filter((w) => !w.minimized)
    const t = typeof body.title === "string" ? body.title.trim().toLowerCase() : ""
    // The largest such window (#3475): the first listed may be a small
    // popover or panel, not the window the person is looking at.
    const w = ws.filter((x) => !t || x.title.toLowerCase().includes(t))
      .reduce<WindowInfo | undefined>((a, x) => (!a || x.rect.width * x.rect.height > a.rect.width * a.rect.height ? x : a), undefined)
    if (!w) return refuse(`${app} shows no window${t ? ` titled "${body.title}"` : ""} on screen.`, 404)
    if (isExcludedApp(w.app, hidden)) return refuse(`${w.app} is private: screenshots always cover it.`, 403)
    region = w.rect
    what = "window"
  }
  if (!region) {
    const displays = await desk.displays()
    if (has(body.display)) {
      const d = pickDisplay(displays, body.display)
      if (!d) return refuse(`No display "${String(body.display)}". Displays: ${displays.map((x) => `${x.index} ${x.name}`).join(", ")}.`, 404)
      region = d.frame
      what = d.name
    } else if (displays.length) {
      const xs = displays.map((d) => d.frame)
      const x = Math.min(...xs.map((f) => f.x)), y = Math.min(...xs.map((f) => f.y))
      region = { x, y, width: Math.max(...xs.map((f) => f.x + f.width)) - x, height: Math.max(...xs.map((f) => f.y + f.height)) - y }
    }
  }
  // List the private windows and banners before the shot, so a failure
  // leaves no file. Banners belong to Notification Center, not to the app
  // whose message they preview, so all of them are covered.
  let privateWins: WindowInfo[]
  try { privateWins = (await Promise.all([desk.windows(hidden), desk.banners()])).flat() } catch (e: any) {
    return refuse(`No screenshot: the private apps' windows or notification banners could not be listed (${e?.message ?? e}), so they could not be covered.`, 502)
  }
  // A colour grid (#3476): cells of average colour, no picture file. Colours
  // of a private window would still leak its look, so none may be in frame.
  if (body.grid !== undefined && body.grid !== null) {
    if (!desk.grid) return refuse("A colour grid is not available on this computer.", 501)
    const g = body.grid as { cols?: unknown; rows?: unknown }
    const cols = Math.floor(Number(g.cols)), rows = Math.floor(Number(g.rows))
    if (!(cols >= 1 && cols <= 32 && rows >= 1 && rows <= 32)) return refuse("grid needs cols and rows, each 1 to 32.", 400)
    if (region && privateWins.some((w) => !w.minimized && intersect(w.rect, region!))) return refuse("A private window is in that area, so no colours are read from it.", 403)
    if (!region && privateWins.some((w) => !w.minimized)) return refuse("A private window is on screen, so no colours are read without a window or rect.", 403)
    let g2: { cells: string[][]; region: Rect }
    try { g2 = await desk.grid(region, cols, rows) } catch (e: any) { return refuse(`No colour grid: ${e?.message ?? e}`, 502) }
    return done({ of: what, region: g2.region, cols, rows, cells: g2.cells }, { gridMs: now() - t0 })
  }
  let shot: { path: string; region: Rect }
  try { shot = await desk.capture(region) } catch (e: any) { return refuse(`No screenshot: ${e?.message ?? e}`, 502) }
  const shotMs = now() - t0
  let masked: number
  try { masked = await desk.mask(shot.path, shot.region, privateWins) } catch (e: any) {
    desk.remove(shot.path)
    return refuse(`No screenshot: the private windows could not be covered (${e?.message ?? e}), so the picture was deleted.`, 502)
  }
  return done({ path: shot.path, of: what, region: shot.region, masked }, { shotMs, maskMs: now() - t0 - shotMs })
}

/** The tool's answer, for the agent: what happened, or why not. */
export function describeComputer(data: any, status: number): string {
  if (!data || data.ok !== true) return `Not done (${status}): ${data?.error ?? "no answer from the daemon"}`
  // Where the target was found, so the agent knows a text match from a
  // declared control (#3625).
  const via = data.source === "tree" ? ["found in the Accessibility tree"] : data.source === "ocr" ? ["found by reading the window's text"]
    : data.source === "icon" ? [`a guess from the icon's picture, ${Math.round(100 * ((data.clicked ?? data.pointed ?? data.hovered ?? data.held)?.guessed ?? 0))}% sure: say which icon it was`] : []
  if (data.action === "click" && data.via) via.push(data.via === "accessibility" ? "pressed through Accessibility" : data.via === "background" ? "clicked in the background" : "clicked with the pointer")
  if (data.action === "key" && data.sentTo) via.push(`sent to ${data.sentTo} in the background`)
  const parts = [...via, ...Object.entries(data.ms ?? {}).map(([k, v]) => `${k.replace(/Ms$/, "")} ${v} ms`)]
  const ms = parts.length ? ` (${parts.join(", ")})` : ""
  const r = (x: Rect) => `${x.x},${x.y} ${x.width}x${x.height}`
  // A press's effect (#3612) on its own line: the agent reads it, while
  // the first line, the one a voice talk says, stays as it was.
  const board = data.board && !data.board.error
    ? `\nBoard: ${data.board.changed} of ${data.board.total} cells changed${data.board.region ? ` in ${r(data.board.region)}` : ""} (frame ${data.board.frameAgeMs} ms old).` +
      (data.board.cells.length ? ` ${data.board.cells.map((c: { col: number; row: number; was: string; now: string }) => `col ${c.col} row ${c.row} ${c.was} to ${c.now}`).join("; ")}.` : "")
    : data.board?.error ? `\nBoard: not read (${data.board.error}).` : ""
  const effect = (data.effect ? `\nEffect: ${data.effect}.${data.note ? ` ${data.note}` : ""}` : data.board && data.note ? `\n${data.note}` : "") + board
  switch (data.action) {
    case "wait": return `Ready: ${data.waited.for} showed after ${data.waited.ms} ms${ms}.`
    case "look": {
      const items = (data.items ?? []) as ComputerItem[]
      return [`${data.app}${data.window ? ` — "${data.window}"` : ""}: ${items.length} items${data.ocr ? " (with text read off the window)" : ""}${ms}`,
        ...items.map((i) => `${i.role} "${(i.shown ?? i.label).slice(0, 80)}"${i.rect ? ` @ ${r(i.rect)}` : ""}${i.closes ? " [closes]" : ""}`),
        ...((data.guesses ?? []) as Array<{ label: string; confidence: number; rect: Rect }>).map((g) => `Guess from its picture: ${g.label} icon, ${Math.round(g.confidence * 100)}% sure @ ${r(g.rect)}. Ask before pressing it.`), ...(data.note ? [data.note] : [])].join("\n")
    }
    case "point": return `Pointing at ${data.pointed?.label ? `"${data.pointed.label}"` : r(data.pointed.rect)}${ms}.`
    case "scroll": return data.found
      ? `"${data.found.label}" shows at ${r(data.found.rect)} after ${data.steps} scroll${data.steps === 1 ? "" : "s"} ${data.scrolled}${ms}.`
      : `Scrolled ${data.scrolled}${data.over ? ` over "${data.over}"` : ""}${ms}.`
    case "open": return `Opened ${shortLink(String(data.opened))}${data.moved ? `, ${placedLine(data.moved)}` : ""}${ms}.`
    case "window": return `Moved ${placedLine(data.moved)}${ms}.`
    case "layout": return [`Placed ${data.placed.length} window${data.placed.length === 1 ? "" : "s"}${ms}:`,
      ...data.placed.map((p: Placed) => `- ${placedLine(p)}`),
      ...(data.failed?.length ? [`Not placed: ${data.failed.join("; ")}`] : [])].join("\n")
    case "drag": return `Dragged from ${r(data.dragged.from)} to ${r(data.dragged.to)}${data.dragged.points ? ` through ${data.dragged.points} points` : ""}${data.modifiers ? ` holding ${data.modifiers.join("+")}` : ""}${ms}.`
    case "screenshot": if (data.cells) return `Colours of the ${data.of} at ${r(data.region)}, ${data.cols}x${data.rows} cells, rows from the top, hex rrggbb${ms}:\n${(data.cells as string[][]).map((row) => row.join(" ")).join("\n")}`
      return `Screenshot of the ${data.of} at ${r(data.region)}${data.masked ? `, ${data.masked} private window${data.masked === 1 ? "" : "s"} covered` : ""}${ms}:\n${data.path}\nOpen it with your Read tool.`
    case "click": {
      const kind = [data.modifiers?.join("+"), data.button, data.clicks === 2 ? "double" : data.clicks === 3 ? "triple" : ""].filter(Boolean).join(" ")
      return `Clicked${kind ? ` (${kind})` : ""} ${data.clicked?.label ? `"${data.clicked.label}"` : `at ${data.clicked?.at}`}${data.clicked?.field ? `, in the field "${data.clicked.field}"` : ""}${ms}.${effect}`
    }
    case "hover": return data.hovered?.by
      ? `Moved the mouse by ${data.hovered.by.dx},${data.hovered.by.dy}${ms}.`
      : `Mouse over ${data.hovered?.label ? `"${data.hovered.label}"` : r(data.hovered.rect)}${ms}.`
    case "type": return data.typed?.here ? `Typed ${data.typed.chars} characters where the cursor is${data.typed.field ? `, in "${data.typed.field}"` : ""}${ms}.${effect}` : `Typed into "${data.typed?.label}"${ms}.${effect}`
    case "hold": return `Held ${data.held?.keys ?? (data.held?.label ? `the mouse on "${data.held.label}"` : "the mouse")} for ${data.held?.seconds} s${ms}.${effect}`
    case "key": return `Pressed ${data.pressed}${typeof data.pressed === "number" ? " keys" : ""}${ms}.${effect}`
    case "draw": return `Drew ${data.drawn.length} mark${data.drawn.length === 1 ? "" : "s"} (${data.drawn.join(", ")})${data.at ? ` around ${r(data.at)}` : ""}${ms}. They stay until clear, their fade, or 10 minutes with no draw; hidden from your screenshots unless marks: true.`
    case "app": return `${data.app}: ${DONE_WORD[data.did as AppVerb] ?? data.did}${data.opened ? ` with ${data.opened}` : ""}${data.profile ? ` in profile ${data.profile}` : ""}${ms}.`
    case "stop": return data.released.length ? `Stopped: let go of ${data.released.join(", ")}${ms}.` : `Stopped; nothing was held${ms}.`
    case "steer": return !data.steering.dx && !data.steering.dy ? `The mouse stopped moving${ms}.`
      : `Steering ${data.steering.dx},${data.steering.dy} points a second${ms}. ${data.note}`
    case "down": case "move": case "up":
      if (data.released) return `Let go of ${data.released.join(", ")}${ms}.`
      if (data.keyStep?.step === "down") return `Holding ${data.keyStep.keys}${ms}. Down now: ${data.held.join(", ")}. ${data.note}`
      if (data.keyStep) return `Let go of ${data.keyStep.keys}${ms}.`
      return `${data.mouse.step === "down" ? "Pressed" : data.mouse.step === "up" ? "Let go of" : "Moved"} ${data.mouse.step === "move" ? "the mouse" : `the ${data.mouse.button} button`} at ${data.mouse.at}${ms}.`
    case "show": return data.closed !== undefined
      ? (data.closed ? `Closed the panel${ms}.` : `No panel was up${ms}.`)
      : `Showing "${data.shown}" at size ${data.size}, ${data.at}${data.seconds ? ` for ${data.seconds} s` : " until closed"}${ms}. Hidden from your screenshots unless marks: true.`
    case "clear": return data.cleared === "all" ? `Cleared every mark${ms}.` : `Cleared ${data.cleared}${ms}.`
    case "zoom": return `Zoomed ${data.zoomed}${data.steps > 1 ? ` ${data.steps} times` : ""}${data.app ? ` in ${data.app}` : ""} (${data.via})${ms}.`
    case "menu": return `Chose ${data.clicked}${data.app ? ` in ${data.app}` : ""}${ms}.`
    case "undo": return `Undid ${data.undone} in ${data.app}${ms}.`
    case "page": {
      const pg = data.page
      if (pg.do === "restore") return `Put the page back as it was (${pg.undone} change${pg.undone === 1 ? "" : "s"} undone)${ms}.`
      const what = pg.do === "carry" ? `Carrying "${pg.label}" from ${r(pg.from)} to ${r(pg.to)}` : `Outlined "${pg.label}" at ${r(pg.from)}`
      return `${what} on ${pg.url}${ms}. Only this tab's view changed; it is undone after ${pg.seconds} s, by do: restore, or by a reload.`
    }
    case "select": return data.deleted !== undefined ? `Deleted "${data.deleted}" in ${data.app}${ms}.${effect}`
      : data.replaced !== undefined ? `Replaced "${data.selected}" with "${data.replaced}" in ${data.app}${ms}.${effect}`
      : `Selected "${data.selected}" in ${data.app}${ms}.`
    default: return JSON.stringify(data)
  }
}

/** A long link by its start and length: all of it was opened. */
const shortLink = (s: string) => s.length <= 200 ? s : `${s.slice(0, 200)}… (the whole link, ${s.length} characters)`

function placedLine(p: Placed): string {
  return `${p.app}${p.title ? ` "${p.title.slice(0, 60)}"` : ""} to ${p.tile ? `${p.tile} of ` : ""}${p.display} (${p.rect.x},${p.rect.y} ${p.rect.width}x${p.rect.height})`
}
