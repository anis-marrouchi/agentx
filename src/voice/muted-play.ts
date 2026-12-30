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

// afplay cannot start in the middle of a file; the system's own player can.
// The place is worked out here, not by the caller, so that the time it
// takes to start is not lost.
const JOIN = `ObjC.import("AVFoundation")
function run(a) {
  const p = $.AVAudioPlayer.alloc.initWithContentsOfURLError($.NSURL.fileURLWithPath(a[0]), null)
  const at = (Date.now() - Number(a[1])) / 1000
  if (at >= p.duration) return
  p.volume = Number(a[2]); p.currentTime = at
  if (!p.play) throw new Error("cannot play")
  while (p.playing) $.NSRunLoop.currentRunLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(0.1))
}`

/** One MP3 frame at 44.1 kHz, the unit mpg123 skips by. */
const FRAME_MS = 1152 / 44.1

/** The command that plays an audio file. */
export function fileCommand(file: string, how: PlayHow, platform: string = process.platform, now = Date.now()): [string, string[]] {
  if (platform === "darwin") {
    if (how.since !== undefined) return ["osascript", ["-l", "JavaScript", "-e", JOIN, file, String(how.since), how.muted ? "0" : "1"]]
    return ["afplay", how.muted ? ["-v", "0", file] : [file]]
  }
  const skip = how.since === undefined ? [] : ["-k", String(Math.max(0, Math.round((now - how.since) / FRAME_MS)))]
  return ["mpg123", ["-q", ...(how.muted ? ["-f", "0"] : []), ...skip, file]]
}

/** The host's own voice has no volume of its own: a muted line is a wait
 *  about as long as the words take. Seconds. */
export function silentSeconds(text: string, wpm: number, how: PlayHow, now = Date.now()): number {
  const words = text.split(/\s+/).filter(Boolean).length
  const passed = how.since === undefined ? 0 : (now - how.since) / 1000
  return Math.max(0, Math.round(((words / wpm) * 60 - passed) * 10) / 10)
}
