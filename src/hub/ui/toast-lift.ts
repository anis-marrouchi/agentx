// Toasts sit bottom right, where the chat box's Send button is (#3240). An
// incident toast never times out, so it would cover Send until closed. Each
// chat box carries `data-toast-clear`; while one is docked at the bottom
// under the toasts, `--ax-toast-lift` on <html> holds its height and the
// Toaster's bottom offset adds it (ui/sonner.tsx), so the toasts stand above it.

export const LIFT_VAR = "--ax-toast-lift"
/** The toaster's lane on a wide screen: Sonner's 356 px width plus its 24 px offset. */
const LANE = 380
/** Under this width Sonner spans the toasts across the screen. */
const PHONE = 600

type Box = { top: number; bottom: number; left: number; right: number }

/** How far the toasts go up: the tallest chat box in the lower half of the
 *  screen that reaches into the toasts' lane, measured from the screen's bottom. */
export function toastLift(boxes: Box[], vw: number, vh: number): number {
  let lift = 0
  for (const b of boxes) {
    if (b.bottom <= b.top || b.top >= vh || b.bottom < vh / 2) continue
    if (vw > PHONE && b.right <= vw - LANE) continue
    lift = Math.max(lift, Math.ceil(vh - b.top))
  }
  return Math.min(lift, Math.floor(vh / 2))
}

/** Keeps `--ax-toast-lift` in step with the chat boxes on the page; returns the stop. */
export function watchToastLift(): () => void {
  const root = document.documentElement
  let frame = 0
  let watched: Element[] = []
  const sizes = new ResizeObserver(() => schedule())
  const measure = () => {
    frame = 0
    const els = Array.from(document.querySelectorAll("[data-toast-clear]"))
    if (els.length !== watched.length || els.some((e, i) => e !== watched[i])) {
      sizes.disconnect()
      els.forEach((e) => sizes.observe(e))
      watched = els
    }
    const lift = toastLift(els.map((e) => e.getBoundingClientRect()), window.innerWidth, window.innerHeight)
    root.style.setProperty(LIFT_VAR, lift + "px")
  }
  function schedule() { if (!frame) frame = requestAnimationFrame(measure) }
  // Pages swap their chat box in and out without a reload (hash routes, the old Hub).
  const dom = new MutationObserver(schedule)
  dom.observe(document.body, { childList: true, subtree: true })
  window.addEventListener("resize", schedule)
  measure()
  return () => {
    if (frame) cancelAnimationFrame(frame)
    dom.disconnect()
    sizes.disconnect()
    window.removeEventListener("resize", schedule)
    root.style.removeProperty(LIFT_VAR)
  }
}
