// The orb beside the pointer, or beside the thing a talk explains (#3942).
// The side model chooses which of the two, or neither; this file works out the
// spot and keeps the orb there. Kept free of Electron, so it is tested with
// plain Node (test/orb-follow.test.mjs).
//
// It is near the pointer and never on it, nor on the thing. It keeps still
// while it is near enough: an orb that moves with every move of the hand is in
// the way. It goes there only through the one control ({ near }), so what the
// person does with the orb wins, and its own place stays the saved one.

import { CELL, dockOf, type Area, type Dock, type Point } from "./orb-place.js"
import type { OrbAnswer, OrbAsk } from "./orb-preload.js"

export type FollowSize = "orb" | "words" | "picture"

const TICK_MS = 140
/** While the pointer keeps moving it goes after it at most this often. */
const STEP_MS = 700
/** This far from the pointer or the thing is still beside it, px. */
const ENOUGH = 260
const POINTER_ROOM = 24
const THING_ROOM = 12
/** A spot where the shape must open another way has to be this much better, px. */
const TURN_COST = 200
const BALL_ROOM = CELL / 2
/** How far the shape reaches from the ball towards the middle of the screen (orb-shape.js). */
const REACH: Record<FollowSize, { x: number; y: number }> = {
  orb: { x: BALL_ROOM, y: BALL_ROOM },
  words: { x: 291, y: 130 },
  picture: { x: 491, y: 310 },
}

interface Box { left: number; right: number; top: number; bottom: number }

/** What the shape covers with the ball's centre at `p`. */
function shapeAt(p: Point, d: Dock, size: FollowSize): Box {
  const { x, y } = REACH[size]
  return {
    left: p.x - (d.side === "left" ? BALL_ROOM : x),
    right: p.x + (d.side === "left" ? x : BALL_ROOM),
    top: p.y - (d.up ? y : BALL_ROOM),
    bottom: p.y + (d.up ? BALL_ROOM : y),
  }
}
const padded = (a: Area, by: number): Box => ({ left: a.x - by, right: a.x + a.width + by, top: a.y - by, bottom: a.y + a.height + by })
const hits = (a: Box, b: Box): boolean => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom
const inside = (a: Box, b: Box): boolean => a.left >= b.left && a.right <= b.right && a.top >= b.top && a.bottom <= b.bottom
const clamp = (v: number, from: number, to: number): number => Math.max(from, Math.min(Math.max(from, to), v))
const far = (p: Point, b: Box): number => Math.hypot(Math.max(b.left - p.x, 0, p.x - b.right), Math.max(b.top - p.y, 0, p.y - b.bottom))
const dockAt = (p: Point, area: Area): Dock => dockOf({ x: p.x - BALL_ROOM, y: p.y - BALL_ROOM }, area)
const DOCKS: Dock[] = (["left", "right"] as const).flatMap((side) => [true, false].map((up) => ({ side, up })))

export interface SpotAsk {
  pointer: Point
  /** What is explained; null: beside the pointer. */
  thing: Area | null
  /** Also kept free: the text cursor. */
  avoid?: Area[]
  size: FollowSize
  /** The work area of the screen the pointer, or the thing, is on. */
  area: Area
  /** The ball's centre now. */
  now: Point
  /** The shape got larger since the last look: it may have opened over the pointer. */
  grown?: boolean
}

/** Where the ball's centre goes; null: it stays, as it is near enough or nowhere is free. */
export function spotFor({ pointer, thing, avoid = [], size, area, now, grown }: SpotAsk): Point | null {
  const tip: Area = { ...pointer, width: 0, height: 0 }
  const screen = padded(area, 0)
  const keep = [padded(tip, POINTER_ROOM), ...[...(thing ? [thing] : []), ...avoid].map((a) => padded(a, THING_ROOM))]
  const anchor = thing ? padded(thing, THING_ROOM) : keep[0]

  const here = shapeAt(now, dockAt(now, area), size)
  // The person goes to the orb: it does not run away.
  if (Math.hypot(pointer.x - now.x, pointer.y - now.y) < BALL_ROOM) return null
  const onIt = hits(here, padded(tip, 0))
  if (onIt && !grown) return null
  const covers = onIt || [...(thing ? [thing] : []), ...avoid].some((a) => hits(here, padded(a, 0)))
  const ballOn = now.x >= area.x && now.x <= area.x + area.width && now.y >= area.y && now.y <= area.y + area.height
  if (ballOn && !covers && far(now, anchor) <= ENOUGH) return null

  const middle = { x: (anchor.left + anchor.right) / 2, y: (anchor.top + anchor.bottom) / 2 }
  const was = dockAt(now, area)
  let best: { at: Point; cost: number } | null = null
  for (const d of DOCKS) {
    const reach = shapeAt({ x: 0, y: 0 }, d, size)
    const fit = (p: Point): Point => ({
      x: Math.round(clamp(p.x, area.x - reach.left, area.x + area.width - reach.right)),
      y: Math.round(clamp(p.y, area.y - reach.top, area.y + area.height - reach.bottom)),
    })
    const spots = [
      { x: anchor.right - reach.left + 1, y: middle.y },
      { x: anchor.left - reach.right - 1, y: middle.y },
      { x: middle.x, y: anchor.bottom - reach.top + 1 },
      { x: middle.x, y: anchor.top - reach.bottom - 1 },
    ].map(fit)
    for (const at of spots) {
      // The half the ball is in says which way the shape opens, not the wish.
      const real = dockAt(at, area)
      if (real.side !== d.side || real.up !== d.up) continue
      const box = shapeAt(at, d, size)
      if (!inside(box, screen) || keep.some((k) => hits(box, k))) continue
      const turns = d.side !== was.side || d.up !== was.up
      const cost = far(at, anchor) + Math.hypot(at.x - now.x, at.y - now.y) + (turns ? TURN_COST : 0)
      if (!best || cost < best.cost) best = { at, cost }
    }
  }
  return best?.at ?? null
}

export interface OrbFollowOptions {
  pointer: () => Point
  /** The ball's centre; null while it is closed or held. */
  ball: () => Point | null
  /** The work area of the screen at a point. */
  area: (at: Point) => Area
  /** The text cursor, where it is known. */
  caret: () => Area | null
  typing: () => boolean
  move: (ask: OrbAsk) => Promise<OrbAnswer | null>
  /** It went there: the first step counts as a move of the side model. */
  moved?: () => void
  log: (message: string, err?: unknown) => void
  now?: () => number
}

/** Keeps the orb beside the pointer or the thing until stop(). */
export class OrbFollow {
  private on = false
  private thing: Area | null = null
  private size: FollowSize = "words"
  private grown = false
  private away = false // a step was sent: the orb may be off its own place
  private blocked = false // the person chose its place or its size in this talk
  private busy = false
  private stepAt = -Infinity
  private last: Point | null = null
  private timer: ReturnType<typeof setTimeout> | null = null

  constructor(private readonly o: OrbFollowOptions) {}

  private now = (): number => (this.o.now ?? Date.now)()

  /** Follows the pointer, or (thing) goes beside that and stays there. */
  start(thing: Area | null): void {
    if (this.blocked) return
    this.thing = thing
    this.on = true
    this.timer ??= setTimeout(this.tick, TICK_MS)
  }

  resize(size: FollowSize): void {
    if (REACH[size].x > REACH[this.size].x) this.grown = true
    this.size = size
  }

  /** The first step, to send in one call with a new size; null: none is needed. */
  first(): Point | null {
    return this.on && !this.away ? this.spot() : null
  }

  /** What the control said to a step that was sent with `first()`. */
  sent(done: OrbAnswer | null): void {
    if (!done) return
    if (done.ok && done.changed.some((c) => c.startsWith("place kept"))) {
      this.blocked = true
      return this.halt()
    }
    this.stepAt = this.now()
    if (done.ok) {
      this.grown = false
      if (!this.away) this.o.moved?.()
      this.away = true
    } else if (!done.why.startsWith("too soon") && !done.why.startsWith("full screen")) {
      // Those two pass: it goes on once the 4 s are over, or full screen is left.
      this.o.log(`orb: it does not follow (${done.why})`)
      this.stop()
    }
  }

  /** Back to its own place. */
  stop(): void {
    this.halt()
    if (!this.away && !this.busy) return
    this.away = false
    void this.o.move({ at: { near: null } }).catch((err) => this.o.log("orb: could not go back to its place", err))
  }

  /** The talk is over: the person's hold on the place ends with it. */
  end(): void {
    this.stop()
    this.blocked = this.grown = false
    this.size = "words"
  }

  private halt(): void {
    this.on = false
    this.thing = this.last = null
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
  }

  private spot(): Point | null {
    const now = this.o.ball()
    if (!now || this.o.typing()) return null
    const pointer = this.o.pointer()
    const { thing, size, grown } = this
    const caret = this.o.caret()
    const area = this.o.area(thing ? { x: thing.x + thing.width / 2, y: thing.y + thing.height / 2 } : pointer)
    return spotFor({ pointer, thing, avoid: caret ? [caret] : [], size, area, now, grown })
  }

  private tick = (): void => {
    this.timer = null
    if (!this.on) return
    this.timer = setTimeout(this.tick, TICK_MS)
    const p = this.o.pointer()
    const still = !!this.last && Math.hypot(p.x - this.last.x, p.y - this.last.y) < 3
    this.last = p
    if (this.busy || (!still && this.now() - this.stepAt < STEP_MS)) return
    const near = this.spot()
    if (near) void this.step(near)
    else if (this.o.ball()) this.grown = false
  }

  private async step(near: Point): Promise<void> {
    this.busy = true
    try {
      const done = await this.o.move({ at: { near } })
      // Stopped while it was under way: stop() has already sent it home.
      if (this.on) this.sent(done)
    } catch (err) {
      this.o.log("orb: could not follow", err)
      this.halt()
    } finally {
      this.busy = false
    }
  }
}
