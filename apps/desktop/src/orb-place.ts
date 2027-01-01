// Where the orb sits, as plain rules (no Electron), so they can be tested
// with plain Node (test/orb-place.test.mjs).
//
// The orb is a small ball in a square cell (the ball and the room for its
// glow). It rests on the left or the right side of a screen (#3920). The cell
// is what is placed, moved and kept in orb-state.json. On macOS the window is
// the whole screen and the page puts the ball in it; elsewhere the window grows
// from the cell towards the inside of the screen (windowAt), so that the ball
// never moves when the words open.

export interface Point {
  x: number
  y: number
}

export interface Size {
  width: number
  height: number
}

export interface Area extends Point, Size {}

/** Which corner of the window holds the ball: the page lays itself out by it. */
export interface Dock {
  side: "left" | "right"
  /** In the lower half of the screen: the words grow upwards. */
  up: boolean
}

/** The ball's cell: 42px of ball, 14px around it (.stage in orb.css). At rest
 *  it touches the screen edge, so the ball is 14px from it. */
export const CELL = 70

/** How long a glide takes, at most. */
export const GLIDE_MS = 800

/** The part of a drag that gives its speed: what came before is forgotten. */
const TRAIL_MS = 90

/** A saved place, or null when the file held something else. */
export function parsePlace(raw: unknown): Point | null {
  const o = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {}
  return Number.isFinite(o.x) && Number.isFinite(o.y) ? { x: Math.round(o.x as number), y: Math.round(o.y as number) } : null
}

/**
 * Where the ball rests: at the side of the screen it was saved on, else the
 * bottom right of the main screen (first launch, or that screen is gone).
 */
export function orbPlace(saved: Point | null, areas: readonly Area[], main: Area): Point {
  const on = saved && areas.find((a) => holds(saved, a))
  if (saved && on) return settle(saved, { x: 0, y: 0 }, on)
  return { x: main.x + main.width - CELL, y: main.y + main.height - CELL }
}

function holds(cell: Point, a: Area): boolean {
  const cx = cell.x + CELL / 2
  const cy = cell.y + CELL / 2
  return cx >= a.x && cx <= a.x + a.width && cy >= a.y && cy <= a.y + a.height
}

/**
 * Let go at `cell` with speed `v` (px per second): the place it glides to, on
 * the side nearest to where the throw points, at the height it points to.
 */
export function settle(cell: Point, v: Point, area: Area): Point {
  const aim = { x: cell.x + v.x * 0.16, y: cell.y + v.y * 0.16 }
  const left = aim.x + CELL / 2 < area.x + area.width / 2
  return {
    x: left ? area.x : area.x + area.width - CELL,
    y: Math.round(Math.max(area.y, Math.min(aim.y, area.y + area.height - CELL))),
  }
}

/** The picture while it is pulled (#3941), all from the ball's centre: its four
 *  edges, and the hand that has it (x, y). */
export interface Pull extends Point {
  left: number
  right: number
  top: number
  bottom: number
}

export function parsePull(raw: unknown): Pull | null {
  const o = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {}
  const n = [o.x, o.y, o.left, o.right, o.top, o.bottom]
  if (!n.every(Number.isFinite)) return null
  const [x, y, left, right, top, bottom] = n as number[]
  return left < right && top < bottom ? { x, y, left, right, top, bottom } : null
}

/** What stays free between the picture and the edge of the screen (GAP in orb-shape.js). */
const GAP = 8

/**
 * Like settle(), for an open picture: what counts is where the picture is, not
 * its ball. It stays at the height it was let go at, as far as it fits, and the
 * ball takes the corner of it that it has in that half of the screen.
 */
export function settlePicture(cell: Point, v: Point, area: Area, p: Pull): Point {
  const height = p.bottom - p.top
  const middle = cell.x + CELL / 2 + (p.left + p.right) / 2 + v.x * 0.16
  const top = Math.max(area.y + GAP, Math.min(cell.y + CELL / 2 + p.top + v.y * 0.16, area.y + area.height - GAP - height))
  const near = Math.min(-p.top, p.bottom) // from the ball to the edge it is at
  const up = top + height / 2 > area.y + area.height / 2
  const at = { x: middle < area.x + area.width / 2 ? area.x : area.x + area.width - CELL, y: (up ? top + height - near : top + near) - CELL / 2 }
  return settle(at, { x: 0, y: 0 }, area)
}

/** The speed of a drag when let go, px per second, from its last moments. */
export function speedOf(trail: readonly (Point & { t: number })[], now: number): Point {
  const recent = trail.filter((p) => now - p.t <= TRAIL_MS)
  if (recent.length < 2) return { x: 0, y: 0 }
  const a = recent[0]
  const b = recent[recent.length - 1]
  const dt = Math.max(16, b.t - a.t) / 1000
  return { x: (b.x - a.x) / dt, y: (b.y - a.y) / dt }
}

/** The place `ms` into a glide: a soft spring that lands on `to`. */
export function glideAt(from: Point, to: Point, ms: number): Point {
  if (ms >= GLIDE_MS) return to
  const t = Math.max(0, ms) / 1000
  const k = Math.exp(-10 * t) * (Math.cos(7 * t) + (10 / 7) * Math.sin(7 * t))
  return { x: Math.round(to.x + (from.x - to.x) * k), y: Math.round(to.y + (from.y - to.y) * k) }
}

export function dockOf(cell: Point, area: Area): Dock {
  return {
    side: cell.x + CELL / 2 < area.x + area.width / 2 ? "left" : "right",
    up: cell.y + CELL / 2 > area.y + area.height / 2,
  }
}

/** Where someone asks it to go; what is left out stays as it is. */
export interface Place {
  side?: "left" | "right"
  /** 0 is the top of the screen, 1 the bottom. */
  height?: number
}

/** That place on the screen `area`, from where the ball is now. */
export function placeIn(area: Area, to: Place, now: { side: "left" | "right"; cell: Point; area: Area }): Point {
  const room = (a: Area): number => Math.max(1, a.height - CELL)
  const height = typeof to.height === "number" && Number.isFinite(to.height) ? to.height : (now.cell.y - now.area.y) / room(now.area)
  return {
    x: (to.side ?? now.side) === "left" ? area.x : area.x + area.width - CELL,
    y: Math.round(area.y + Math.max(0, Math.min(1, height)) * room(area)),
  }
}

/** The window for a content of `size`: the cell in its docked corner. With
 *  `area` (at rest), a window larger than the room it has is kept on it. */
export function windowAt(cell: Point, size: Size, dock: Dock, area?: Area): Area {
  const width = Math.max(CELL, Math.round(size.width))
  const height = Math.max(CELL, Math.round(size.height))
  const b = {
    x: dock.side === "left" ? cell.x : cell.x + CELL - width,
    y: dock.up ? cell.y + CELL - height : cell.y,
    width,
    height,
  }
  if (!area) return b
  return {
    ...b,
    x: Math.max(area.x, Math.min(b.x, area.x + area.width - width)),
    y: Math.max(area.y, Math.min(b.y, area.y + area.height - height)),
  }
}
