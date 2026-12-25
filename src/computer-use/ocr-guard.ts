// Helper OCR is the fallback for a thin Accessibility tree, and each call can
// start a macOS Neural Engine model compile that writes GBs of disk (#3846).
// So: one OCR at a time, and none while the node's gate is closed. A skipped
// OCR is safe: readScreen already answers from the tree when OCR fails.

let gateClosed: () => Promise<boolean> = async () => false
let tail: Promise<unknown> = Promise.resolve()

/** The daemon says how to tell that the node gate is closed. */
export function setOcrGate(fn: () => Promise<boolean>): void { gateClosed = fn }

/** Runs `fn` after any OCR already running; null (not run) while the gate is closed. */
export function guardedOcr<T>(fn: () => Promise<T>): Promise<T | null> {
  const run = tail.then(async () => {
    let closed = false
    try { closed = await gateClosed() } catch { closed = false }
    return closed ? null : fn()
  })
  tail = run.catch(() => undefined)
  return run
}
