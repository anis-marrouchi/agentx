// --- The words of a spoken answer, said before its drawing is written (#3967) ---
//
// A spoken answer may end with an agentx:ui block that holds its drawing.
// Writing that block takes seconds, and the voice never waits for it: the
// words before it are whole as soon as the block starts.

import { stripUiDirectiveForPreview } from "@/channels/ui-directive"
import { startsToolCall } from "./first-line"

export interface WholeWordsWatch {
  /** The run's onDelta: the text so far, over all of its steps. */
  onDelta: (delta: string, full: string) => void
  /** The run's onEvent: a raw runtime event. */
  onEvent: (event: unknown) => void
}

/** Calls `whole` once, with the words after the last tool call, when the block after them starts. */
export function watchWholeWords(whole: (words: string) => void): WholeWordsWatch {
  let length = 0
  let from = 0
  let over = false
  return {
    onDelta: (_delta, full) => {
      if (full.length < from) from = 0 // the runtime began its text again
      length = full.length
      if (over) return
      const answer = full.slice(from)
      const words = stripUiDirectiveForPreview(answer)
      if (words === answer || !words.trim()) return
      over = true
      whole(words.trim())
    },
    // What was written before a tool call is not the answer (first-line.ts).
    onEvent: (event) => { if (startsToolCall(event)) from = length },
  }
}
