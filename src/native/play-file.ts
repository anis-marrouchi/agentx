// --- Playing an audio file aloud, on each OS ---
//
// macOS: afplay, or the system's own player to join a line under way.
// Other systems: mpg123.

import type { PlayHow } from "../voice/muted-play"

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

/** One MP3 frame, the unit mpg123 skips by, at the 44.1 kHz the queue asks
 *  ElevenLabs for (speaker.ts); at another rate the join would be off. */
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
