// --- The words of a spoken answer, said before its drawing is written (#3967) ---
//
// A spoken answer may end with an agentx:ui block that holds its drawing.
// Writing that block takes seconds, and the voice never waits for it: the
// words before it are whole as soon as the block starts.

import { spokenParts } from "@/channels/ui-directive"
import { startsToolCall } from "./first-line"

export interface WholeWordsWatch {
  /** The run's onDelta: the text so far, over all of its steps. */
  onDelta: (delta: string, full: string) => void
  /** The run's onEvent: a raw runtime event. */
  onEvent: (event: unknown) => void
  /** The final answer without what was written before the last tool call: a
   *  one-shot run returns the text of all its steps. */
  answer: (content: string) => string
}

/** Calls `whole` once, with the words after the last tool call, when the block after them starts. */
export function watchWholeWords(whole: (words: string) => void): WholeWordsWatch {
  let text = ""
  let from = 0
  let over = false
  return {
    onDelta: (_delta, full) => {
      if (full.length < from) from = 0 // the runtime began its text again
      text = full
      if (over) return
      const { words, blocks, open } = spokenParts(full.slice(from))
      // A fence that is not named yet may still be ordinary code.
      if (!(blocks.length || (open && /agentx:ui/i.test(full.slice(from)))) || !words.trim()) return
      over = true
      whole(words.trim())
    },
    // What was written before a tool call is not the answer (first-line.ts).
    // Once the words are out they are the answer, also when a tool runs after them.
    onEvent: (event) => { if (!over && startsToolCall(event)) from = text.length },
    answer: (content) => {
      const last = text.slice(from).trim()
      const all = content.trim()
      // A runtime that returns only its last step leaves out words already said.
      return last && (all.endsWith(last) || (over && last.endsWith(all))) ? last : content
    },
  }
}
