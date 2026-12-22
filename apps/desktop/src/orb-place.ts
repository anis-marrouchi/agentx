// Where the orb window sits, as plain rules (no Electron), so they can be
// tested with plain Node (test/orb-place.test.mjs). The place is kept in
// orb-state.json next to the Hub window's window-state.json.

export interface Point {
  x: number
  y: number
}

export interface Area {
  x: number
  y: number
  width: number
  height: number
}

/** Space kept between the orb and the screen edge on the first launch. */
const MARGIN = 24

/** A saved place, or null when the file held something else. */
export function parsePlace(raw: unknown): Point | null {
  const o = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {}
  return Number.isFinite(o.x) && Number.isFinite(o.y) ? { x: Math.round(o.x as number), y: Math.round(o.y as number) } : null
}

/**
 * The top-left corner for a window of `size`: the saved place when the
 * window still lands on one of the screens' work areas, else the bottom
 * right of the main screen (also after a screen was unplugged).
 */
export function orbPlace(saved: Point | null, size: { width: number; height: number }, areas: readonly Area[], main: Area): Point {
  if (saved && areas.some((a) => fits(saved, size, a))) return saved
  return { x: main.x + main.width - size.width - MARGIN, y: main.y + main.height - size.height - MARGIN }
}

// The orb itself (the top middle of the window) must be on the area.
function fits(p: Point, size: { width: number; height: number }, a: Area): boolean {
  const cx = p.x + size.width / 2
  const cy = p.y + 40
  return cx >= a.x && cx <= a.x + a.width && cy >= a.y && cy <= a.y + a.height
}

/**
 * The window's new bounds when its content changes size: the orb keeps its
 * place on screen, so the window grows around the top middle.
 */
export function regrow(now: Area, width: number, height: number, area?: Area): Area {
  const w = Math.max(1, Math.round(width))
  const h = Math.max(1, Math.round(height))
  const b = { x: Math.round(now.x + (now.width - w) / 2), y: now.y, width: w, height: h }
  return area ? clampTo(b, area) : b
}

/**
 * C2 (#2493 review): a window that grew past the screen's work area is moved
 * back onto it (the bottom-right default would push the pill off screen).
 * A window larger than the area keeps its top left on the area.
 */
export function clampTo(b: Area, area: Area): Area {
  const x = Math.max(area.x, Math.min(b.x, area.x + area.width - b.width))
  const y = Math.max(area.y, Math.min(b.y, area.y + area.height - b.height))
  return { ...b, x: Math.round(x), y: Math.round(y) }
}

/** The smallest the Hub window may be made (its minWidth in main.ts). */
export const HUB_MIN_WIDTH = 720

export interface Docked {
  orb: Area
  /** Set only when no free spot exists: the Hub is narrowed to leave a strip for the orb. */
  hub?: Area
}

const overlaps = (a: Area, b: Area): boolean =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height

const inside = (a: Area, area: Area): boolean =>
  a.x >= area.x && a.y >= area.y && a.x + a.width <= area.x + area.width && a.y + a.height <= area.y + area.height

const clamp = (v: number, lo: number, hi: number): number => Math.round(Math.max(lo, Math.min(v, Math.max(lo, hi))))

/**
 * #1000: the orb window (the pill and the voice card grow inside it) never
 * covers the Hub window. When it overlaps, it moves to the nearest free spot
 * beside the Hub (right, left, below or above) on any screen. When the Hub
 * fills every screen so no spot is free, the Hub is narrowed (never under
 * HUB_MIN_WIDTH) and the orb sits in the strip on its right. Null: no overlap.
 */
export function clearOfHub(orb: Area, hub: Area, areas: readonly Area[]): Docked | null {
  if (!overlaps(orb, hub)) return null
  const spots: Area[] = []
  for (const a of areas) {
    const x = clamp(orb.x, a.x, a.x + a.width - orb.width)
    const y = clamp(orb.y, a.y, a.y + a.height - orb.height)
    for (const p of [
      { x: hub.x + hub.width, y },
      { x: hub.x - orb.width, y },
      { x, y: hub.y + hub.height },
      { x, y: hub.y - orb.height },
    ]) {
      const s = { ...p, width: orb.width, height: orb.height }
      if (inside(s, a) && !overlaps(s, hub)) spots.push(s)
    }
  }
  const dist = (s: Area): number => Math.hypot(s.x - orb.x, s.y - orb.y)
  const best = spots.sort((p, q) => dist(p) - dist(q))[0]
  if (best) return { orb: best }
  // No free spot: leave a strip on the right of the Hub's own screen.
  const area = areas.find((a) => overlaps(hub, a))
  if (!area) return null
  const width = area.x + area.width - orb.width - hub.x
  if (width < HUB_MIN_WIDTH || orb.width > area.width) return null
  return {
    hub: { ...hub, width },
    orb: { ...orb, x: area.x + area.width - orb.width, y: clamp(orb.y, area.y, area.y + area.height - orb.height) },
  }
}
