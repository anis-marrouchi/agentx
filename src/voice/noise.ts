// --- Transcripts with no words ---
//
// Speech to text writes what it heard when nobody spoke: "[background
// noise]", "(mumbling)". /ask drops such a transcript before any agent is
// woken (#614: each one cost a full agent turn to answer "I didn't catch
// that").

/** voice.noiseFilter.markers' default: what the transcribers wrote on the
 *  Mac in three days of voice turns, plus Whisper's own. */
export const NOISE_MARKERS = [
  "background noise", "noise", "mumbling", "babbling", "unintelligible",
  "inaudible", "muffled speech", "pause", "silence", "music",
  "outro jingle", "blank audio",
]

/** What the caller hears instead of an agent's answer. */
export const NOISE_REPLY = "I didn't catch that."

const key = (s: string) => s.toLowerCase().replace(/[_\s]+/g, " ").trim()

/**
 * True when a transcript holds no words: empty after trimming, or nothing
 * but bracketed markers from the list ("[background noise]", "(Mumbling)
 * [pause]"). A marker beside real speech is speech, and so is a short
 * answer such as "Yes".
 */
export function isNoiseTranscript(text: string, markers: string[] = NOISE_MARKERS): boolean {
  const known = new Set(markers.map(key))
  const rest = text.replace(/\[([^\][]*)\]|\(([^()]*)\)/g, (group, square, round) =>
    known.has(key(square ?? round)) ? "" : group)
  return !/[\p{L}\p{N}]/u.test(rest)
}

/** Sounds speech to text writes for a noise, not words (#2848). */
const FILLER = new Set(["uh", "uhh", "um", "umm", "uhm", "hm", "hmm", "mm", "mmm", "mhm", "ah", "ahh", "er", "erm", "eh"])

/**
 * Live talk (Claude voice) hears the room the whole time, so it drops more:
 * any tag ("[noise]", "(children talking)", "*cough*"), not only the known
 * markers, and filler alone ("Hmm."). Room noise taken as speech, not
 * something said to the agent; dropped with no spoken line (#2848, the owner
 * 12-01). Words beside a tag are still speech.
 */
export function isLiveNoise(words: string): boolean {
  const left = words
    .replace(/\[[^\]]*\]|\([^)]*\)|\*[^*]*\*/g, " ")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s']/gu, " ")
    .split(/\s+/)
    .filter(Boolean)
  return left.every((w) => FILLER.has(w))
}
