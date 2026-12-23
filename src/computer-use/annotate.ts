// --- Marks drawn over the live screen (#3414) ---
//
// apps/mac-helper `annotate` keeps a transparent, click-through panel over
// every display and draws what it is sent: lines, arrows, boxes, ellipses,
// freehand paths, text, highlights and `focus` (the animated square of
// `point`, as a mark: several at once). A rect mark may carry a `label`,
// written beside it with a short arrow to it, and a `group`, cleared
// together (#3446: teaching a concept on screen). Nothing is copied from the screen;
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

export const SHAPE_KINDS = ["line", "arrow", "path", "rect", "ellipse", "underline", "highlight", "focus", "text", "panel"] as const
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
  /** focus: how it looks and moves. */
  style?: FocusStyle
  /** rect, ellipse, highlight, focus: words written beside the area, with
   *  a short arrow to it; `labelAt` the side, default where there is room. */
  label?: string
  labelAt?: LabelSide
  /** Marks of one group are cleared together. */
  group?: string
  /** The mark moves with the page when the person scrolls (#3414). */
  follow?: boolean
  /** panel: where the helper puts it (#3415); it sizes the card itself. */
  at?: PanelPlace
}

/** Where a panel goes: on the display under the mouse; `pointer` beside it. */
export const PANEL_PLACES = ["center", "top", "bottom", "top-left", "top-right", "bottom-left", "bottom-right", "pointer"] as const
export type PanelPlace = (typeof PANEL_PLACES)[number]

export const LABEL_SIDES = ["above", "below", "left", "right"] as const
export type LabelSide = (typeof LABEL_SIDES)[number]

export const FOCUS_SHAPES = ["square", "rounded", "circle"] as const
export const FOCUS_MOTIONS = ["spin", "pulse", "both", "none"] as const

/** The animated highlight of `point` and of a `focus` mark (#3446). Every
 *  field is optional: what is left out is the green square of #3445. */
export interface FocusStyle {
  shape?: (typeof FOCUS_SHAPES)[number]
  /** One colour, or several for a gradient that runs round the border. */
  colors?: string[]
  animate?: (typeof FOCUS_MOTIONS)[number]
  /** Border width in points. */
  width?: number
  /** How long it stays; 0 until it is cleared. */
  seconds?: number
}

/** The colour names the helper knows (Annotate.named). */
export const COLOR_NAMES = ["red", "orange", "yellow", "green", "blue", "teal", "purple", "pink", "brown", "black", "white", "gray", "grey"]
const isColor = (v: string) => /^#([0-9a-f]{6}|[0-9a-f]{8})$/i.test(v) || COLOR_NAMES.includes(v.toLowerCase())

/** A style from the tool's input, or why not. Nothing given: undefined. */
export function parseStyle(v: unknown): FocusStyle | undefined | { error: string } {
  if (v === undefined || v === null) return undefined
  const o = v as Record<string, unknown>
  if (typeof o !== "object" || Array.isArray(o)) return { error: "style is {shape?, color? or colors?, animate?, width?, seconds?}" }
  const style: FocusStyle = {}
  if (o.shape !== undefined) {
    if (!FOCUS_SHAPES.includes(o.shape as never)) return { error: `style.shape is one of ${FOCUS_SHAPES.join(", ")}` }
    style.shape = o.shape as FocusStyle["shape"]
  }
  const colors = Array.isArray(o.colors) ? o.colors : typeof o.color === "string" ? [o.color] : []
  if (colors.length) {
    const list = colors.slice(0, 6).map((c) => (typeof c === "string" ? c.trim() : ""))
    const bad = list.find((c) => !isColor(c))
    if (bad !== undefined) return { error: `style colour "${bad}": #RRGGBB, #RRGGBBAA or one of ${COLOR_NAMES.join(", ")}` }
    style.colors = list
  }
  if (o.animate !== undefined) {
    if (!FOCUS_MOTIONS.includes(o.animate as never)) return { error: `style.animate is one of ${FOCUS_MOTIONS.join(", ")}` }
    style.animate = o.animate as FocusStyle["animate"]
  }
  if (finite(o.width)) style.width = Math.min(12, Math.max(1, o.width as number))
  if (finite(o.seconds)) style.seconds = Math.min(3600, Math.max(0, o.seconds as number))
  return style
}

/** At most this many shapes in one call, and points in one path. */
export const MAX_SHAPES = 50
export const MAX_POINTS = 500
/** The overlay exits after this long with no draw, and its marks go. */
export const ANNOTATE_IDLE_SECONDS = 600
/** Default lifetime (seconds) for a large filled area (a whiteboard) when no
 *  `fade` is given (#3776). Its deadline is never reset by another draw. */
export const BOARD_DEFAULT_FADE_SECONDS = 120
/** Area threshold (points²) for a filled shape to count as a board (#3776). */
export const BOARD_MIN_AREA = 200_000
/** The registry key for the overlay's pid, beside the agents' own. */
export const ANNOTATE_KEY = "_annotate"

/** True when `s` is a large filled area (a whiteboard) that can obscure the
 *  screen behind it (#3776). */
export function isBoardShape(s: Shape): boolean {
  if (!s.rect || s.rect.width <= 0 || s.rect.height <= 0) return false
  const filled = ((s.kind === "rect" || s.kind === "ellipse") && s.fill === true) || s.kind === "highlight"
  return filled && s.rect.width * s.rect.height >= BOARD_MIN_AREA
}

const BY_RECT = new Set<ShapeKind>(["rect", "ellipse", "underline", "highlight", "focus"])
const LABELLED = new Set<ShapeKind>(["rect", "ellipse", "highlight", "focus"])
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
  if (o.follow === true) shape.follow = true
  if (typeof o.group === "string" && o.group.trim()) shape.group = o.group.trim().slice(0, 60)
  if (o.style !== undefined) {
    if (kind !== "focus") return { error: "style: only on a focus mark" }
    const style = parseStyle(o.style)
    if (style && "error" in style) return style
    if (style) shape.style = style
  }
  if (o.label !== undefined) {
    if (!LABELLED.has(kind)) return { error: `label: only on ${[...LABELLED].join(", ")}` }
    const label = typeof o.label === "string" ? o.label.trim().slice(0, 120) : ""
    if (!label) return { error: "label: the words to write beside it" }
    shape.label = label
    if (o.labelAt !== undefined) {
      if (!LABEL_SIDES.includes(o.labelAt as never)) return { error: `labelAt is one of ${LABEL_SIDES.join(", ")}` }
      shape.labelAt = o.labelAt as LabelSide
    }
  }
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
  if (kind === "panel") {
    // Big words or emoji on a dark card; the helper measures and places it.
    const text = typeof o.text === "string" ? o.text.trim().slice(0, 200) : ""
    if (!text) return { error: "panel: text, the words or emoji to show" }
    if (o.at !== undefined && !PANEL_PLACES.includes(o.at as never)) return { error: `panel: at is one of ${PANEL_PLACES.join(", ")}` }
    shape.text = text
    shape.at = (o.at as PanelPlace | undefined) ?? "center"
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

/** The helper's stdin line for a shape. A focus mark's own `seconds`
 *  stands for the draw's fade. */
export function shapeLine(s: Shape, id: string, fade: number): Record<string, unknown> {
  const r = s.rect
  if (s.style?.seconds !== undefined) fade = s.style.seconds
  return {
    cmd: "shape", id, kind: s.kind,
    ...(s.points ? { points: s.points } : {}),
    ...(r ? { x: r.x, y: r.y, w: r.width, h: r.height } : {}),
    ...(s.text ? { text: s.text } : {}),
    ...(s.color ? { color: s.color } : {}),
    ...(s.width ? { width: s.width } : {}),
    ...(s.fill ? { fill: true } : {}),
    ...(s.follow ? { follow: true } : {}),
    ...(s.size ? { size: s.size } : {}),
    ...(s.style ? { style: s.style } : {}),
    ...(s.label ? { label: s.label } : {}),
    ...(s.labelAt ? { labelAt: s.labelAt } : {}),
    ...(s.group ? { group: s.group } : {}),
    ...(s.at ? { at: s.at } : {}),
    ...(fade > 0 ? { fade } : {}),
  }
}

/** The order the helper paints one call's marks in (#3537): filled areas
 *  first, text last, the rest as given, so a card is never drawn over its
 *  words. Stable within each layer. */
export function layered<T extends Shape>(shapes: T[]): T[] {
  const layer = (s: Shape) => s.kind === "text" ? 2 : s.kind === "highlight" || (s.fill && (s.kind === "rect" || s.kind === "ellipse")) ? 0 : 1
  return shapes.map((s, i) => ({ s, i })).sort((a, b) => layer(a.s) - layer(b.s) || a.i - b.i).map((x) => x.s)
}

/** A draw's answer: the ids on screen, or why nothing (more) was drawn. */
export type DrawResult = { ids: string[] } | { error: string; ids: string[] }

/** What draws marks. The overlay implements it on macOS; tests record. */
export interface Annotator {
  /** Resolves once the helper says every mark is on screen, or why not. */
  draw(shapes: Shape[], opts?: { fade?: number; runId?: string }): Promise<DrawResult>
  /** Every mark; or the one `id`; or every mark of `group`. */
  clear(id?: string, group?: string): void
  /** Show the marks to screen capture (a screenshot that asks for them). */
  share(on: boolean): void
  readonly alive: boolean
  /** True while at least one mark or panel is currently on screen (#3776). */
  readonly hasMarks?: boolean
  /** Clear marks drawn at or after `since` (ms epoch); returns cleared ids. */
  clearSince?(since: number): string[]
  /** Called when the helper itself clears the overlay (button, Esc twice, fade, exit). */
  onCleared?(fn: (by: string) => void): () => void
  /** How many times the helper has started: a mark drawn under an older
   *  count went with that helper, even if a new one is up now. */
  readonly runs: number
  close(): void
}

/** How long a draw waits for the helper's "shown": a cold start, then warm. */
export const SHOWN_COLD_MS = 3_000
export const SHOWN_WARM_MS = 1_000

const REINSTALL = "Run agentx desktop install to update the AgentX Helper, then draw again."

type Waiter = (error: string | null) => void

interface ActiveMark {
  group?: string
  drawnAt: number
  expiresAt: number | null
  runId?: string
  board: boolean
}

/** The helper's `annotate` process, kept warm, the only one on this machine. */
export class AnnotateOverlay implements Annotator {
  private child: ChildProcessWithoutNullStreams | null = null
  private serial = 0
  private sent = new Map<string, number>()
  private waiting = new Map<string, Waiter[]>()
  /** Marks currently on screen, with their deadline and owning run (#3776). */
  private active = new Map<string, ActiveMark>()
  /** Marks sent to the helper awaiting `"shown"`, promoted on confirmation. */
  private pendingMeta = new Map<string, ActiveMark>()
  private clearedListeners = new Set<(by: string) => void>()
  /** The helper has answered once: later draws use the warm limit. */
  private warmed = false

  constructor(
    private helper: string,
    private log: (m: string) => void = () => {},
    private dir = presenceDir(),
    private limits = { cold: SHOWN_COLD_MS, warm: SHOWN_WARM_MS },
    private now: () => number = Date.now,
  ) {}

  get alive(): boolean { return this.child !== null }

  get hasMarks(): boolean {
    this.prune()
    return this.alive && this.active.size > 0
  }

  private started = 0
  get runs(): number { return this.started }

  onCleared(fn: (by: string) => void): () => void {
    this.clearedListeners.add(fn)
    return () => { this.clearedListeners.delete(fn) }
  }

  /** Start it before the first draw, so that draw is not the cold one. */
  warm(): void { this.ensure() }

  private prune(): void {
    const t = this.now()
    for (const [id, m] of this.active) {
      if (m.expiresAt !== null && t >= m.expiresAt) this.active.delete(id)
    }
  }

  /** Clear any board (and its group) left up by an earlier run (#3776). */
  private clearOlderRunBoards(runId: string): void {
    const groups = new Set<string>()
    const ids = new Set<string>()
    for (const [id, m] of this.active) {
      if (!m.board || !m.runId || m.runId === runId) continue
      if (m.group) groups.add(m.group)
      else ids.add(id)
    }
    for (const group of groups) this.clear(undefined, group)
    for (const id of ids) this.clear(id)
  }

  /** Remaining seconds of an active board in `group`, or 0 when none. */
  private boardRemainingSeconds(group: string | undefined, at: number): number {
    if (!group) return 0
    let soonest: number | null = null
    for (const m of this.active.values()) {
      if (m.board && m.group === group && m.expiresAt !== null) {
        soonest = soonest === null ? m.expiresAt : Math.min(soonest, m.expiresAt)
      }
    }
    if (soonest === null) return 0
    return Math.max(1, Math.ceil((soonest - at) / 1000))
  }

  async draw(shapes: Shape[], opts: { fade?: number; runId?: string } = {}): Promise<DrawResult> {
    const requestedFade = Math.max(0, Math.min(3600, opts.fade ?? 0))
    if (!existsSync(this.helper)) return { error: `The AgentX Helper is not installed on this computer. ${REINSTALL}`, ids: [] }
    this.prune()
    if (opts.runId) this.clearOlderRunBoards(opts.runId)
    const limit = this.warmed ? this.limits.warm : this.limits.cold
    const now = this.now()
    const hasBoard = shapes.some(isBoardShape)
    // Ids in the caller's order; sent in paint order.
    const marks = shapes.map((s) => ({ ...s, id: s.id ?? `m${++this.serial}` }))
    const ids = marks.map((m) => m.id)
    const answers = marks.map((m) => this.awaitShown(m.id, limit))
    for (const m of layered(marks)) {
      const fade = m.style?.seconds !== undefined
        ? m.style.seconds
        : requestedFade > 0
          ? requestedFade
          : hasBoard
            ? BOARD_DEFAULT_FADE_SECONDS
            : this.boardRemainingSeconds(m.group, now)
      const board = isBoardShape(m)
      this.pendingMeta.set(m.id, {
        ...(m.group ? { group: m.group } : {}),
        drawnAt: now,
        expiresAt: fade > 0 ? now + fade * 1000 : null,
        ...(opts.runId ? { runId: opts.runId } : {}),
        board,
      })
      this.sent.set(m.id, Date.now())
      this.send(shapeLine(m, m.id, fade))
    }
    const errors = await Promise.all(answers)
    const shown = ids.filter((_, i) => errors[i] === null)
    const first = errors.find((e) => e !== null)
    return first ? { error: first, ids: shown } : { ids }
  }

  clear(id?: string, group?: string): void {
    if (id) {
      this.active.delete(id)
      this.pendingMeta.delete(id)
    } else if (group) {
      for (const [k, m] of this.active) if (m.group === group) this.active.delete(k)
      for (const [k, m] of this.pendingMeta) if (m.group === group) this.pendingMeta.delete(k)
    } else {
      this.active.clear()
      this.pendingMeta.clear()
    }
    if (!this.child) return
    this.send(id ? { cmd: "clear", id } : group ? { cmd: "clear", group } : { cmd: "clear" })
  }

  /** Clear every mark drawn at or after `since` (ms epoch) (#3776). */
  clearSince(since: number): string[] {
    this.prune()
    const matched: string[] = []
    for (const [id, m] of this.active) {
      if (m.drawnAt >= since) matched.push(id)
    }
    if (!matched.length) return []
    if (matched.length === this.active.size) {
      this.clear()
    } else {
      for (const id of matched) this.clear(id)
    }
    return matched
  }

  share(on: boolean): void { if (this.child) this.send({ cmd: "share", on }) }

  /** EOF: the helper exits and its marks go. */
  close(): void {
    this.active.clear()
    this.pendingMeta.clear()
    this.child?.stdin.end()
    this.child = null
  }

  private notifyCleared(by: string): void {
    for (const fn of this.clearedListeners) {
      try { fn(by) } catch { /* listener error must not break helper stream */ }
    }
  }

  private awaitShown(id: string, limit: number): Promise<string | null> {
    return new Promise((resolve) => {
      let settled = false
      const finish: Waiter = (error) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        const list = this.waiting.get(id)?.filter((w) => w !== finish) ?? []
        if (list.length) this.waiting.set(id, list); else this.waiting.delete(id)
        if (error !== null) this.pendingMeta.delete(id)
        resolve(error)
      }
      const timer = setTimeout(() => finish(`The AgentX Helper did not show mark ${id} within ${limit} ms. ${REINSTALL}`), limit)
      this.waiting.set(id, [...(this.waiting.get(id) ?? []), finish])
    })
  }

  private answer(id: string, error: string | null): void {
    for (const w of this.waiting.get(id) ?? []) w(error)
  }

  private ensure(): ChildProcessWithoutNullStreams | null {
    if (this.child) return this.child
    if (!existsSync(this.helper)) return null
    endRecorded(ANNOTATE_KEY, this.dir)
    const child = spawn(this.helper, ["annotate", "--parent", String(process.pid), "--idle", String(ANNOTATE_IDLE_SECONDS)]) as ChildProcessWithoutNullStreams
    this.child = child
    this.started++
    const file = join(this.dir, `${ANNOTATE_KEY}.pid`)
    if (child.pid) {
      try { mkdirSync(this.dir, { recursive: true }); writeFileSync(file, String(child.pid)) } catch { /* best effort */ }
    }
    // An older helper has no annotate verb: it says so on stderr and exits.
    let stderr = ""
    child.stderr.on("data", (d: Buffer) => { stderr = (stderr + d.toString("utf8")).slice(-400) })
    const gone = (why: string) => {
      if (this.child === child) { this.child = null; this.warmed = false }
      this.active.clear()
      this.pendingMeta.clear()
      this.notifyCleared("exit")
      try { if (readFileSync(file, "utf8").trim() === String(child.pid)) unlinkSync(file) } catch { /* not ours */ }
      const said = stderr.trim().split("\n").pop() ?? ""
      const reason = /unknown verb/.test(said)
        ? `The AgentX Helper on this computer is too old to draw. ${REINSTALL}`
        : `The AgentX Helper stopped (${why}${said ? `: ${said.slice(0, 160)}` : ""}). ${REINSTALL}`
      for (const id of [...this.waiting.keys()]) this.answer(id, reason)
    }
    child.on("error", (e) => gone(e.message))
    // close, not exit: stdout is read to the end first, so a drawn mark counts as shown.
    child.on("close", (code, signal) => gone(signal ? `signal ${signal}` : `exit ${code}`))
    child.stdin.on("error", () => {})
    // {"event":"shown"|"refused"|"faded"|"cleared",...}: overlay state updates.
    let pending = ""
    child.stdout.on("data", (d: Buffer) => {
      pending += d.toString("utf8")
      const lines = pending.split("\n")
      pending = lines.pop() ?? ""
      for (const line of lines) {
        let o: { event?: string; id?: string; by?: string }
        try { o = JSON.parse(line) } catch { continue }
        if (o?.event === "cleared") {
          this.active.clear()
          this.pendingMeta.clear()
          this.log(`[annotate] cleared by ${o.by ?? "helper"}`)
          this.notifyCleared(String(o.by ?? "helper"))
          continue
        }
        if (o?.event === "faded" && typeof o.id === "string") {
          this.active.delete(o.id)
          continue
        }
        if (typeof o?.id !== "string") continue
        if (o.event === "shown") {
          this.warmed = true
          const meta = this.pendingMeta.get(o.id)
          if (meta) {
            this.pendingMeta.delete(o.id)
            this.active.set(o.id, meta)
          }
        }
        const at = this.sent.get(o.id)
        if (at !== undefined) {
          this.sent.delete(o.id)
          this.log(`[annotate] ${o.event} ${o.id} ${Date.now() - at} ms after the call`)
        }
        if (o.event === "shown") this.answer(o.id, null)
        else if (o.event === "refused") {
          this.pendingMeta.delete(o.id)
          this.answer(o.id, `The AgentX Helper refused mark ${o.id}: its shape could not be drawn, or the helper is older than this kind of mark. ${REINSTALL}`)
        }
      }
    })
    return child
  }

  private send(o: Record<string, unknown>): void {
    this.ensure()?.stdin.write(JSON.stringify(o) + "\n")
  }
}
