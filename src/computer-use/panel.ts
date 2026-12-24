// --- The big text panel (#3415) ---
//
// Words or emoji in very large type on a dark card over the live screen:
// "show rock, paper, scissors", then "make it bigger". One panel for the
// machine, a mark of the marks overlay (annotate.ts) with a fixed id, so a
// new text or size replaces it in place. Like every mark it is hidden from
// screen capture unless a screenshot asks for marks.
//
// It remembers what it shows, so "bigger", "smaller" and "close" need no
// words from the model: the voice path runs them with no model at all.

import type { Annotator, PanelPlace } from "@/computer-use/annotate"

/** Text size in points for each named size. */
export const PANEL_SIZES = { XXS: 16, XS: 22, S: 36, M: 64, L: 96, XL: 140, XXL: 200 } as const
export type PanelSize = keyof typeof PANEL_SIZES
/** Captions start here (#3822), with one step down left for "smaller". */
export const CAPTION_SIZE: PanelSize = "XS"
const ORDER = Object.keys(PANEL_SIZES) as PanelSize[]

/** The panel's mark id and group. */
export const PANEL_ID = "agentx-panel"
/** How long it stays when the call does not say; 0 keeps it until closed
 *  (or the overlay's own 10 minutes with no draw). */
export const PANEL_SECONDS = 30
export const MAX_PANEL_SECONDS = 3600

export type PanelStep = "bigger" | "smaller"

export interface PanelShown {
  text: string
  size: PanelSize
  at: PanelPlace
  seconds: number
}

export const isPanelSize = (v: unknown): v is PanelSize => typeof v === "string" && v in PANEL_SIZES

/** The next size up or down, or null at the end of the scale. */
export function stepSize(size: PanelSize, step: PanelStep): PanelSize | null {
  const i = ORDER.indexOf(size) + (step === "bigger" ? 1 : -1)
  return i >= 0 && i < ORDER.length ? ORDER[i] : null
}

export class PanelHost {
  private shown: (PanelShown & { until: number | null; run: number }) | null = null
  /** The draw whose answer is awaited; null when none is, or it was closed since. */
  private drawing: object | null = null

  constructor(private annotator: () => Annotator | undefined, private now: () => number = Date.now) {}

  /** What is on screen now; null once closed, timed out, or gone with the
   *  overlay (it exits after ANNOTATE_IDLE_SECONDS with no draw), even if a
   *  later draw has started a new helper since. */
  get up(): PanelShown | null {
    const s = this.shown
    const a = s ? this.annotator() : undefined
    if (s && ((s.until !== null && this.now() >= s.until) || !a?.alive || a.runs !== s.run)) this.shown = null
    if (!this.shown) return null
    const { text, size, at, seconds } = this.shown
    return { text, size, at, seconds }
  }

  /** Show `text` (replacing what is up); resolves once it is on screen. */
  async show(p: PanelShown): Promise<{ error: string | null }> {
    const a = this.annotator()
    if (!a) return { error: "Showing text on the screen is not available on this computer." }
    if (!(p.seconds >= 0)) return { error: "seconds is 0 (until closed) or more." }
    const seconds = Math.min(MAX_PANEL_SECONDS, p.seconds)
    const drawing = this.drawing = {}
    const res = await a.draw([{ kind: "panel", id: PANEL_ID, group: PANEL_ID, text: p.text, size: PANEL_SIZES[p.size], at: p.at }], { fade: seconds })
    const latest = this.drawing === drawing
    if (latest) this.drawing = null
    if ("error" in res) return { error: res.error }
    // Closed or replaced while it was drawn: it is not what is up.
    if (latest) this.shown = { ...p, seconds, until: seconds > 0 ? this.now() + seconds * 1000 : null, run: a.runs }
    return { error: null }
  }

  /** One size up or down; its time starts again. */
  async resize(step: PanelStep): Promise<{ error: string | null; size?: PanelSize }> {
    const up = this.up
    if (!up) return { error: "Nothing is shown. Show text first." }
    const size = stepSize(up.size, step)
    if (!size) return { error: `It is already the ${step === "bigger" ? "biggest" : "smallest"} size, ${up.size}.` }
    const r = await this.show({ ...up, size })
    return r.error ? r : { error: null, size }
  }

  /** Take it off the screen, one still being drawn too. False when nothing was up. */
  close(): boolean {
    if (this.up === null && !this.drawing) return false
    this.forget()
    this.annotator()?.clear(PANEL_ID)
    return true
  }

  /** The overlay cleared it (a clear of its id, its group or everything). */
  forget(): void { this.shown = null; this.drawing = null }
}
