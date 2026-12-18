// --- Cutting streamed text into speakable sentences ---
//
// Speech starts when the first sentence is complete, not when the whole
// reply is: that is most of the latency a listener hears. A sentence ends
// at . ! ? or … followed by whitespace, or at a line break. Short
// abbreviations ("e.g.", "Dr.") would split early; a spoken turn rarely
// has them, and splitting early costs only a slightly odd pause.

import { sayNumbers } from "./spoken-numbers"

const END = /([.!?…]+["')\]]*\s+|\n+)/g

/** A numbered list's mark alone ("2.", "- 3)"): not a sentence of its own,
 *  so the item's words stay with it and its mark is dropped (#3545). */
const LIST_NUMBER = /^(?:[-*+•]\s*)?\d{1,2}[.)]$/

export class SentenceCutter {
  private buf = ""

  /** Feed a text delta; returns the sentences it completed. */
  push(delta: string): string[] {
    this.buf += delta
    const out: string[] = []
    let last = 0
    END.lastIndex = 0
    for (let m = END.exec(this.buf); m; m = END.exec(this.buf)) {
      const s = this.buf.slice(last, m.index + m[1].length).trim()
      if (LIST_NUMBER.test(s) && !m[1].includes("\n")) continue
      if (s) out.push(s)
      last = m.index + m[1].length
    }
    this.buf = this.buf.slice(last)
    return out
  }

  /** Whatever is left once the stream ends. */
  flush(): string[] {
    const s = this.buf.trim()
    this.buf = ""
    return s ? [s] : []
  }
}

/** Markdown's line structure, which a voice reads out as noise (#3545):
 *  headings, quote marks, rules, list marks and table rows. A table row
 *  is said as its cells, one after another. */
export function withoutMarkup(text: string): string {
  return text
    // A sources list is for reading: its heading and its link-only lines go.
    .replace(/^[ \t]*(?:#{1,6}[ \t]+)?[*_]*(?:sources?|references?|links?|liens|المصادر|المراجع)[*_]*[ \t]*:?[*_]*[ \t]*$/gimu, "")
    .replace(/^[ \t]*(?:[-*+•][ \t]+|\d{1,2}[.)][ \t]+)?\[[^\]\n]*\]\([^)\n]*\)[ \t]*[.,;]?[ \t]*$/gm, "")
    .replace(/^[ \t]*\|?(?:[ \t]*:?-{3,}:?[ \t]*\|?)+[ \t]*$/gm, "")
    .replace(/^[ \t]*(?:[-*_=][ \t]*){3,}$/gm, "")
    .replace(/^[ \t]*#{1,6}[ \t]+/gm, "")
    .replace(/^[ \t]*(?:>[ \t]?)+/gm, "")
    .replace(/^[ \t]*(?:[-*+•][ \t]+)?(?:\d{1,2}[.)][ \t]+)?/gm, (mark) => (/[-*+•\d]/.test(mark) ? "" : mark))
    .replace(/^[ \t]*\|(.*?)\|?[ \t]*$/gm, (_all, row: string) =>
      row.split("|").map((c) => c.trim()).filter(Boolean).join(", ") + ".")
}

/** The agent's own words are spoken as written, so a path or link it wrote
 *  would be read out (#3481 review). Each becomes "a file" / "a link":
 *  an absolute or home path, a relative one with two or more slashes,
 *  or one that ends in a file name. "and/or" stays. */
export function withoutPaths(text: string): string {
  return text
    // A segment never ends on ".", so the sentence's full stop stays.
    .replace(/\b(?:https?:\/\/|www\.)\S*[^\s.,;:!?)'"]/g, "a link")
    .replace(/(?<![\w/])(?:~|\.{1,2})?(?:\/[\w.@+-]*[\w@+-])+\/?/g, "a file")
    .replace(/(?<![\w/])[\w.@+-]*[\w@+-](?:\/[\w.@+-]*[\w@+-]){2,}\/?/g, "a file")
    .replace(/(?<![\w/])[\w.@+-]+\/[\w.@+-]*\.\w{1,5}\b/g, "a file")
}

/** A file name a voice would spell out: "voice-talk.test.ts", "agentx.json".
 *  Not .js: "Node.js" is a name people say. */
const FILE_NAME = /(?<![\w/.])[\w-]+(?:\.[\w-]+)*\.(?:ts|tsx|json|jsonl|md|py|swift|sh|ya?ml|toml|txt|html|css|log|plist|sql)\b/g

/** Make a line fit for speech: no markdown, lists, links, code, paths,
 *  emoji or stage cues, and numbers said as words (#2856, #3545). */
export function speakable(text: string): string {
  const plain = withoutPaths(withoutMarkup(text)
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/https?:\/\/\S+/g, ""))
    .replace(FILE_NAME, "a file")
    // snake_case reads as its words.
    .replace(/(?<=[A-Za-z0-9])_(?=[A-Za-z0-9])/g, " ")
  return sayNumbers(plain)
    .replace(/[*_`#>|]+/g, "")
    .replace(/\p{Extended_Pictographic}️?/gu, "")
    .replace(/\s+([,.;:!?])/g, "$1")
    .replace(/\s+/g, " ")
    .trim()
}
