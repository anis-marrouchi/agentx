// When a scroll's wheel actually turned (#3410): the voice timings lines
// measure "end of speech -> wheel turned" from it, so a cut in the delay
// is measured, not guessed.

type Watcher = (at: number) => void

const watchers = new Set<Watcher>()

/** Hear each wheel turn as it lands. Returns the stop. */
export function onWheelTurned(f: Watcher): () => void {
  watchers.add(f)
  return () => { watchers.delete(f) }
}

/** A wheel turn landed now. */
export function wheelTurned(at = Date.now()): void {
  for (const f of watchers) {
    try { f(at) } catch { /* a watcher's fault never stops a scroll */ }
  }
}
