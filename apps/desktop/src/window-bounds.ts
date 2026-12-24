// Which Hub window size is kept for the next launch, and when it is saved
// (#3769). No Electron import, so plain Node can test it.

import type { BrowserWindow, Rectangle } from "electron"

/** Dragging an edge sends many events: save once they stop. */
const SAVE_AFTER_MS = 500

type Bounded = Pick<BrowserWindow, "isFullScreen" | "getBounds" | "getNormalBounds">

/**
 * The bounds to open with next time. On macOS a window that fills the screen
 * counts as maximized, and its "normal" bounds are the older, smaller ones,
 * so its real bounds are kept there. Full screen keeps the size from before.
 */
export function boundsToKeep(w: Bounded, platform: string): Rectangle {
  return platform === "darwin" && !w.isFullScreen() ? w.getBounds() : w.getNormalBounds()
}

/** Calls `save` shortly after the window was moved or resized, not only on close. */
export function keepBounds(w: BrowserWindow, save: (w: BrowserWindow) => void): void {
  let timer: NodeJS.Timeout | undefined
  const later = (): void => {
    clearTimeout(timer)
    timer = setTimeout(() => save(w), SAVE_AFTER_MS)
  }
  w.on("resize", later)
  w.on("move", later)
  w.on("closed", () => clearTimeout(timer))
}
