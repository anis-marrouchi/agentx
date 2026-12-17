// --- Marks drawn over the live screen (#3414) ---
//
// apps/mac-helper `annotate` keeps a transparent, click-through panel over
// every display and draws what it is sent: lines, arrows, boxes, ellipses,
// freehand paths, text and highlights. Nothing is copied from the screen;
// the app underneath keeps running and keeps the person's mouse.
//
// It is kept warm: the first draw starts it, every later draw is one line
// on its stdin, so a mark is on screen within a frame of the call. One
// overlay for the whole machine, shared by every agent, so "draw the road,
// then add the sun" builds one picture. Its pid is kept with the presence
// overlays' (presenceDir), and the daemon's start ends a leftover one.

import { spawn, type ChildProcessWithoutNullStreams } from "child_process"
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "fs"
import { join } from "path"
import { endRecorded, presenceDir } from "@/voice/presence"
import type { Rect } from "@/voice/presence"

export const SHAPE_KINDS = ["line", "arrow", "path", "rect", "ellipse", "underline", "highlight", "text"] as const
export type ShapeKind = (typeof SHAPE_KINDS)[number]

export interface Shape {
  kind: ShapeKind
  id?: string
  /** line, arrow, path: [x, y] screen points, top-left origin. */
  points?: [number, number][]
  /** rect, ellipse, underline, highlight; text: its top-left (x, y). */
  rect?: Rect
  text?: string
  /** "#RRGGBB", "#RRGGBBAA" or a plain name (red, yellow, …). */
  color?: string
  width?: number
  fill?: boolean
  /** text size in points. */
  size?: number
}

/** At most this many shapes in one call, and points in one path. */
export const MAX_SHAPES = 50
export const MAX_POINTS = 500
/** The overlay exits after this long with no draw, and its marks go. */
export const ANNOTATE_IDLE_SECONDS = 600
/** The registry key for the overlay's pid, beside the agents' own. */
export const ANNOTATE_KEY = "_annotate"

const BY_RECT = new Set<ShapeKind>(["rect", "ellipse", "underline", "highlight"])
const isKind = (v: unknown): v is ShapeKind => SHAPE_KINDS.includes(v as ShapeKind)
const finite = (v: unknown) => typeof v === "number" && Number.isFinite(v)

function rectOf(v: unknown): Rect | null {
  const r = v as Record<string, unknown> | null
  if (!r || typeof r !== "object") return null
  const [x, y, width, height] = [r.x, r.y, r.width ?? r.w ?? 0, r.height ?? r.h ?? 0].map(Number)
  return [x, y, width, height].every(Number.isFinite) ? { x, y, width, height } : null
}

/** One shape from the tool's input, or why not. `at` stands in for a
 *  missing rect (a target found on screen). */
export function parseShape(v: unknown, at: Rect | null = null): Shape | { error: string } {
  const o = v as Record<string, unknown> | null
  if (!o || typeof o !== "object") return { error: "a shape is an object with a kind" }
  if (!isKind(o.kind)) return { error: `kind is one of ${SHAPE_KINDS.join(", ")}` }
  const kind = o.kind
  const shape: Shape = { kind }
  if (typeof o.id === "string" && o.id.trim()) shape.id = o.id.trim().slice(0, 60)
  if (typeof o.color === "string") shape.color = o.color.trim().slice(0, 20)
  if (finite(o.width)) shape.width = Math.min(40, Math.max(1, o.width as number))
  if (finite(o.size)) shape.size = Math.min(200, Math.max(8, o.size as number))
  if (o.fill === true) shape.fill = true
  if (kind === "line" || kind === "arrow" || kind === "path") {
    const pts = Array.isArray(o.points) ? o.points : []
    const points = pts.slice(0, MAX_POINTS).filter((p): p is [number, number] =>
      Array.isArray(p) && p.length >= 2 && finite(p[0]) && finite(p[1])).map((p) => [p[0], p[1]] as [number, number])
    if (points.length < 2) {
      // A line or arrow at a target: under it, or pointing at it from above left.
      if (at && kind !== "path") {
        const below = at.y + at.height + 4
        shape.points = kind === "arrow"
          ? [[at.x - 80, at.y - 60], [at.x - 4, at.y + at.height / 2]]
          : [[at.x, below], [at.x + at.width, below]]
        return shape
      }
      return { error: `${kind}: points [[x, y], [x, y], …], at least two` }
    }
    shape.points = points
    return shape
  }
  const rect = rectOf(o.rect) ?? at
  if (kind === "text") {
    const text = typeof o.text === "string" ? o.text.slice(0, 200) : ""
    if (!text.trim()) return { error: "text: the words to write" }
    if (!rect) return { error: "text: rect {x, y} where its top-left goes" }
    shape.text = text
    shape.rect = rect
    return shape
  }
  if (!rect || rect.width <= 0 || rect.height <= 0) return { error: `${kind}: rect {x, y, width, height}, or a target on screen` }
  // A ring around a target sits just outside it, not on its edge.
  shape.rect = at && !o.rect && BY_RECT.has(kind) && kind !== "underline"
    ? { x: at.x - 6, y: at.y - 6, width: at.width + 12, height: at.height + 12 }
    : rect
  return shape
}

/** The helper's stdin line for a shape. */
export function shapeLine(s: Shape, id: string, fade: number): Record<string, unknown> {
  const r = s.rect
  return {
    cmd: "shape", id, kind: s.kind,
    ...(s.points ? { points: s.points } : {}),
    ...(r ? { x: r.x, y: r.y, w: r.width, h: r.height } : {}),
    ...(s.text ? { text: s.text } : {}),
    ...(s.color ? { color: s.color } : {}),
    ...(s.width ? { width: s.width } : {}),
    ...(s.fill ? { fill: true } : {}),
    ...(s.size ? { size: s.size } : {}),
    ...(fade > 0 ? { fade } : {}),
  }
}

/** What draws marks. The overlay implements it on macOS; tests record. */
export interface Annotator {
  draw(shapes: Shape[], opts?: { fade?: number }): string[]
  clear(id?: string): void
  /** Show the marks to screen capture (a screenshot that asks for them). */
  share(on: boolean): void
  readonly alive: boolean
  close(): void
}

/** The helper's `annotate` process, kept warm, the only one on this machine. */
export class AnnotateOverlay implements Annotator {
  private child: ChildProcessWithoutNullStreams | null = null
  private serial = 0
  private sent = new Map<string, number>()

  constructor(private helper: string, private log: (m: string) => void = () => {}, private dir = presenceDir()) {}

  get alive(): boolean { return this.child !== null }

  /** Start it before the first draw, so that draw is not the cold one. */
  warm(): void { this.ensure() }

  draw(shapes: Shape[], opts: { fade?: number } = {}): string[] {
    const fade = Math.max(0, Math.min(3600, opts.fade ?? 0))
    const ids: string[] = []
    for (const s of shapes) {
      const id = s.id ?? `m${++this.serial}`
      ids.push(id)
      this.sent.set(id, Date.now())
      this.send(shapeLine(s, id, fade))
    }
    return ids
  }

  clear(id?: string): void {
    if (!this.child) return
    this.send(id ? { cmd: "clear", id } : { cmd: "clear" })
  }

  share(on: boolean): void { if (this.child) this.send({ cmd: "share", on }) }

  /** EOF: the helper exits and its marks go. */
  close(): void { this.child?.stdin.end(); this.child = null }

  private ensure(): ChildProcessWithoutNullStreams | null {
    if (this.child) return this.child
    if (!existsSync(this.helper)) return null
    endRecorded(ANNOTATE_KEY, this.dir)
    const child = spawn(this.helper, ["annotate", "--parent", String(process.pid), "--idle", String(ANNOTATE_IDLE_SECONDS)]) as ChildProcessWithoutNullStreams
    this.child = child
    const file = join(this.dir, `${ANNOTATE_KEY}.pid`)
    if (child.pid) {
      try { mkdirSync(this.dir, { recursive: true }); writeFileSync(file, String(child.pid)) } catch { /* best effort */ }
    }
    const gone = () => {
      if (this.child === child) this.child = null
      try { if (readFileSync(file, "utf8").trim() === String(child.pid)) unlinkSync(file) } catch { /* not ours */ }
    }
    child.on("error", gone)
    child.on("exit", gone)
    child.stdin.on("error", () => {})
    // {"event":"shown","id":…} once a mark is on screen: log write to screen.
    let pending = ""
    child.stdout.on("data", (d: Buffer) => {
      pending += d.toString("utf8")
      const lines = pending.split("\n")
      pending = lines.pop() ?? ""
      for (const line of lines) {
        try {
          const o = JSON.parse(line)
          const at = this.sent.get(o?.id)
          if (at === undefined) continue
          this.sent.delete(o.id)
          this.log(`[annotate] ${o.event} ${o.id} ${Date.now() - at} ms after the call`)
        } catch { /* not a line of ours */ }
      }
    })
    return child
  }

  private send(o: Record<string, unknown>): void {
    this.ensure()?.stdin.write(JSON.stringify(o) + "\n")
  }
}
