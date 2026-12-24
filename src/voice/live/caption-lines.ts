// --- An agent's reply as captions (#3822) ---
//
// Short lines of at most eight words, shown one after the other. A sentence
// is a line; a longer one breaks after a comma, else into even parts.

export const CAPTION_WORDS = 8
/** A line gives up its place no sooner than this. */
const MIN_READ_MS = 1_200
/** About 17 characters a second, the usual pace for subtitles. */
const READ_MS_PER_CHAR = 60

export function captionLines(reply: string): string[] {
  return reply.split(/(?<=[.!?…؟])\s+|\n+/).flatMap((sentence) => {
    const words = sentence.trim().split(/\s+/).filter(Boolean)
    const lines: string[] = []
    while (words.length > CAPTION_WORDS) {
      let n = CAPTION_WORDS
      while (n > 2 && !/[,;:،؛]$/.test(words[n - 1])) n--
      if (n <= 2) n = Math.ceil(words.length / Math.ceil(words.length / CAPTION_WORDS))
      lines.push(words.splice(0, n).join(" "))
    }
    return words.length ? [...lines, words.join(" ")] : lines
  })
}

/** How long a line stays before the next one may take its place. */
export const readingMs = (line: string): number => Math.max(MIN_READ_MS, line.length * READ_MS_PER_CHAR)
