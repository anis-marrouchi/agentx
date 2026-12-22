// --- Caption mode acts on a short pause (#3668, #3410) ---
//
// The words are written down on the endpointer's "pause" (400 ms of quiet
// after short speech, 600 ms after longer speech). Most can be acted on
// then. These wait for the full pause (voice.live.turnPauseMs):
//   - a sentence still open: "open the", "ouvre la", "write to Sam and"
//   - a lone word that is no command: "Open."
//   - typing: dictated words have no end of their own
//   - anything that sends, deletes, pays, posts or confirms, and a yes to a
//     question. Their ask-first gate is not here and does not change.
// "Stop" never waits.

import { instantCommand } from "../instant"
import { isSpokenYes, riskyClick, riskyKey } from "../safety"
import { isStop } from "../talk"
import { unfinished } from "./claude-voice"

/** French and Arabic last words that leave a sentence open; English ones are in `unfinished`. */
const OPEN_ENDS = new Set((
  "et ou mais donc puis alors le la les un une des du de à au aux pour avec dans sur que qui si mon ma mes ton ta tes son sa ses euh " +
  "و أو او ثم لكن في من إلى الى على عن مع أن ان إذا اذا متاع باش"
).split(" "))

/** English last words that need an object, beyond the shared list. */
const NEEDS_MORE = new Set("in on at from into by it's is are i".split(" "))

/** Dictation: the words to write have no end of their own. */
const WRITES = /^(?:please )?(?:type|write|dictate|écris|écrire|tape|taper|اكتب)(?=\s|$)/u

/** Return sends in most apps. */
const RETURN_KEY = /(?:press|hit|push|appuie sur|tape|اضغط)\s+(?:the\s+)?(?:enter|return|entrée|retour)(?=\s|$)/u

/** Why these words wait for the full pause, or null when they can be acted on now. */
export function waitsForFullPause(words: string): "open" | "one word" | "typing" | "risky" | null {
  const said = words.trim()
  if (isStop(said)) return null
  const plain = said.toLowerCase().replace(/’/g, "'").replace(/[.!?,;:،؟…]+/gu, " ").trim().split(/\s+/)
  const last = plain.at(-1) ?? ""
  const cmd = instantCommand(said)
  // "Zoom in" is whole; "click the button in" is not.
  if (unfinished(said) || OPEN_ENDS.has(last) || (!cmd && NEEDS_MORE.has(last))) return "open"
  if (isSpokenYes(said) || riskyClick(said)) return "risky"
  if ((cmd?.kind === "key" && riskyKey(cmd.keys)) || RETURN_KEY.test(plain.join(" "))) return "risky"
  if (cmd?.kind === "type" || WRITES.test(plain.join(" "))) return "typing"
  return !cmd && plain.length < 2 ? "one word" : null
}
