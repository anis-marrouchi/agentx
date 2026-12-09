// --- The shell's panel edges and the hooks behind them (#2101 P, restored) ---
//
// What the controls do and why is at the top of panels.ts.
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent, type PointerEvent } from "react"
import { HUB_PANEL_STEP, HUB_HIST_TOP_KEY, histCan, readShellPanels, saveShellPanels, shellPanelWidth, type HubPanelId, type HubPanels } from "./panels"
import { cn } from "../ui"

/** The window's width, kept up to date; 1440 in the tests' server render. */
export function useViewport(): number {
  return useSyncExternalStore(
    (cb) => { window.addEventListener("resize", cb); return () => window.removeEventListener("resize", cb) },
    () => window.innerWidth,
    () => 1440,
  )
}

/** The saved panels, with the moves the shell makes on them. Reset layout
 *  in the status bar clears the key: the shell reads it again then. */
export function useShellPanels(viewport: number) {
  const [p, setP] = useState<HubPanels>(() => readShellPanels(typeof window === "undefined" ? 1440 : window.innerWidth))
  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      const t = e.target as Element | null
      // After the old page script's own click handler has written the key.
      if (t?.closest?.("[data-panel-reset]")) setTimeout(() => setP(readShellPanels(window.innerWidth)), 0)
    }
    document.addEventListener("click", onClick)
    return () => document.removeEventListener("click", onClick)
  }, [])
  const keep = useCallback((next: HubPanels) => { setP(next); saveShellPanels(next) }, [])
  /** A width from a drag or the arrows; kept when `save`. */
  const setWidth = useCallback((id: HubPanelId, w: number, others: number, save: boolean) => {
    setP((cur) => {
      const next = { ...cur, [id]: { ...cur[id], w: shellPanelWidth(id, w, viewport, others) } }
      if (save) saveShellPanels(next)
      return next
    })
  }, [viewport])
  const resetWidth = useCallback((id: HubPanelId) => keep({ ...p, [id]: { ...p[id], w: null } }), [keep, p])
  const foldCx = useCallback((folded: boolean) => keep({ ...p, cx: { ...p.cx, folded } }), [keep, p])
  return { p, setWidth, resetWidth, foldCx }
}

type Nav = { canGoBack?: boolean; canGoForward?: boolean; addEventListener?: (t: string, f: () => void) => void; removeEventListener?: (t: string, f: () => void) => void }
const navApi = (): Nav | undefined => (window as unknown as { navigation?: Nav }).navigation

function histSnapshot(): string {
  let top = 0
  try { top = Number(sessionStorage.getItem(HUB_HIST_TOP_KEY)) || 0 } catch { top = 0 }
  const c = histCan(navApi(), history.state, top)
  return (c.back ? "1" : "0") + (c.fwd ? "1" : "0")
}

function onHist(cb: () => void): () => void {
  const nav = navApi()
  // The old page script updates the entry's index on the same events, before this.
  const later = () => setTimeout(cb, 0)
  nav?.addEventListener?.("currententrychange", later)
  window.addEventListener("popstate", later)
  window.addEventListener("hashchange", later)
  return () => {
    nav?.removeEventListener?.("currententrychange", later)
    window.removeEventListener("popstate", later)
    window.removeEventListener("hashchange", later)
  }
}

/** Whether Back and Forward can go anywhere in this tab. */
export function useHistoryNav(): { back: boolean; fwd: boolean } {
  const s = useSyncExternalStore(onHist, histSnapshot, () => "00")
  return { back: s[0] === "1", fwd: s[1] === "1" }
}

export interface PanelGripProps {
  id: HubPanelId
  /** The width it has now, and how far it can go in this window. */
  width: number
  min: number
  max: number
  /** A new width; `done` at the end of a drag or for an arrow key. */
  onWidth: (w: number, done: boolean) => void
  onReset: () => void
  onFold: () => void
  /** What the edge resizes, said to a screen reader; by `id` when not given. */
  label?: string
}

/** The edge you drag (orca-design P11): the menu's right edge or the right
 *  column's left one. Double-click: the default width. Focused: ← → move
 *  it 16 px, Enter folds the panel. */
export function PanelGrip({ id, width, min, max, onWidth, onReset, onFold, label: said }: PanelGripProps) {
  const [drag, setDrag] = useState(false)
  const from = useRef<{ x: number; w: number } | null>(null)
  // The menu grows to the right, the right column to the left.
  const dir = id === "nav" ? 1 : -1
  const at = (x: number) => from.current ? from.current.w + dir * (x - from.current.x) : width
  const down = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    e.preventDefault()
    from.current = { x: e.clientX, w: width }
    setDrag(true)
    // The old Hub's CSS (HUB_PANELS_CSS) keeps the col-resize cursor and no text selection while dragging.
    document.body.classList.add("axp-dragging")
    try { e.currentTarget.setPointerCapture(e.pointerId) } catch { /* the pointer is gone already */ }
  }
  const move = (e: PointerEvent<HTMLDivElement>) => { if (from.current) onWidth(at(e.clientX), false) }
  const up = (e: PointerEvent<HTMLDivElement>) => {
    if (!from.current) return
    onWidth(at(e.clientX), true)
    from.current = null
    setDrag(false)
    document.body.classList.remove("axp-dragging")
  }
  const key = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
      e.preventDefault()
      onWidth(width + (e.key === "ArrowRight" ? dir : -dir) * HUB_PANEL_STEP, true)
    } else if (e.key === "Enter") {
      e.preventDefault()
      onFold()
    }
  }
  const label = said ?? (id === "nav" ? "Resize the side menu" : "Resize the right column")
  return (
    <div
      role="separator" aria-orientation="vertical" aria-label={label} title="Drag to resize. Double-click to reset."
      aria-valuemin={min} aria-valuemax={max} aria-valuenow={Math.min(max, Math.max(min, Math.round(width)))}
      tabIndex={0} data-slot="panel-grip" data-panel={id} data-state={drag ? "drag" : "idle"}
      onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onDoubleClick={onReset} onKeyDown={key}
      className={cn(
        "absolute inset-y-0 z-10 w-2 cursor-col-resize touch-none outline-none",
        id === "nav" ? "-right-1" : "-left-1",
        // A hairline that shows on hover, while dragging and (3 px) on focus.
        "after:absolute after:inset-y-0 after:left-[3px] after:w-px after:bg-transparent after:transition-colors after:duration-100 motion-reduce:after:transition-none",
        "can-hover:hover:after:bg-ring data-[state=drag]:after:bg-ring focus-visible:after:left-0.5 focus-visible:after:w-[3px] focus-visible:after:bg-ring/50",
      )}
    />
  )
}
