// --- The drawing in an answer that is said while it is written (#3967) ---
//
// A spoken answer may end with an agentx:ui block that holds its drawing.
// The tap gives on the words and keeps the block back, so it is never read
// aloud, and hands out the checked drawing as soon as the block is whole.

import { spokenParts, spokenWordsSoFar, splitSpokenAnswer } from "@/channels/ui-directive"
import type { Drawing } from "@/agents/visual-answers"

export interface TappedDraw {
  draw: Drawing[]
  /** Why a drawing was left out. */
  refused: string[]
}

export class DrawTap {
  private full = ""
  private given = 0
  private taken = 0

  /** One piece of the answer in; the part to say out. */
  push(delta: string): string {
    this.full += delta
    return this.next(spokenWordsSoFar(this.full))
  }

  /** The end of the answer: what was held back, to say. */
  flush(): string {
    return this.next(spokenWordsSoFar(this.full, true))
  }

  /** What a block brought since the last call; null when no new one is whole.
   *  `end`: the answer is over, so a block still open is a broken one. */
  take(end = false): TappedDraw | null {
    const { blocks, open } = spokenParts(this.full)
    if (blocks.length === this.taken) {
      return end && open ? { draw: [], refused: ["the block could not be read"] } : null
    }
    this.taken = blocks.length
    const { draw, refused } = splitSpokenAnswer(this.full)
    return { draw: draw ?? [], refused }
  }

  private next(words: string): string {
    const out = words.slice(this.given)
    this.given = Math.max(this.given, words.length)
    return out
  }
}
