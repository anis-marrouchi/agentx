// The speaker mute of the speaking queue: a line goes on in time, only
// without sound, so whatever follows its words stays with it. Muting or
// unmuting in the middle of a line swaps its player for one that joins at
// the place the voice would have reached.

/** How to play a line. */
export interface PlayHow {
  muted: boolean
  /** The line is already under way since this time (ms): join it there. */
  since?: number
}

/** The host's own voice has no volume of its own: a muted line is a wait
 *  about as long as the words take. Seconds. */
export function silentSeconds(text: string, wpm: number, how: PlayHow, now = Date.now()): number {
  const words = text.split(/\s+/).filter(Boolean).length
  const passed = how.since === undefined ? 0 : (now - how.since) / 1000
  return Math.max(0, Math.round(((words / wpm) * 60 - passed) * 10) / 10)
}
