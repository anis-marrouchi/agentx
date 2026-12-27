// Helper OCR is the fallback for a thin Accessibility tree, and each call can
// start a macOS Neural Engine model compile that writes GBs of disk (#3846).
// So: one OCR at a time, and none while the node's gate is closed. A skipped
// OCR is safe: readScreen already answers from the tree when OCR fails.
// That compile can take over a minute (#3880), so a caller may say how long
// it waits: the OCR itself runs on, and the next one finds the model ready.

let gateClosed: () => Promise<boolean> = async () => false
let tail: Promise<unknown> = Promise.resolve()
/** When the OCR now running started; null while none runs. */
let startedAt: number | null = null

/** The OCR did not answer within the caller's wait. */
export class OcrLate extends Error {
  constructor() { super("the text reader did not answer in time") }
}

/** The daemon says how to tell that the node gate is closed. */
export function setOcrGate(fn: () => Promise<boolean>): void { gateClosed = fn }

/** Runs `fn` after any OCR already running; null (not run) while the gate is closed.
 *  With `waitMs`, rejects with OcrLate once that is over, and at once when
 *  the running OCR is already older than that. */
export function guardedOcr<T>(fn: () => Promise<T>, waitMs?: number): Promise<T | null> {
  if (waitMs !== undefined && startedAt !== null && Date.now() - startedAt >= waitMs) return Promise.reject(new OcrLate())
  let gaveUp = false
  const run = tail.then(async () => {
    // Nobody waits for this one any more: do not make the next one queue behind it.
    if (gaveUp) return null
    let closed = false
    try { closed = await gateClosed() } catch { closed = false }
    if (closed) return null
    startedAt = Date.now()
    try { return await fn() } finally { startedAt = null }
  })
  tail = run.catch(() => undefined)
  if (waitMs === undefined) return run
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { gaveUp = true; reject(new OcrLate()) }, waitMs)
    run.then(resolve, reject).finally(() => clearTimeout(timer))
  })
}
