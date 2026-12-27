// --- Ask the agent about a waiting item (#2499 part 1) ---
//
// The agent may end its reply with one line `[[answer: <choice>]]`
// (src/daemon/assistant-about.ts). The line is never shown. When it names
// one of the item's choices word for word (or yes / no on an item without
// choices), the panel offers "Yes, record it": the owner's click sends the
// answer through the same route as every other surface (DECIDE_URL).
// Anything else draws nothing (review C1).
import type { WaitingItem, WizardAction } from "./waiting"

const MARKER = /\n?[ \t]*\[\[answer:[ \t]*([^\]\n]*?)[ \t]*\]\][ \t]*$/i

/** The reply without its last-line marker, and what the marker named. */
export function answerMarker(text: string): { text: string; answer: string | null } {
  const s = String(text ?? "").replace(/\s+$/, "")
  const m = MARKER.exec(s)
  if (!m) return { text: String(text ?? ""), answer: null }
  return { text: s.slice(0, m.index).replace(/\s+$/, ""), answer: m[1].trim() || null }
}

/** The answer the marker stands for, or null when it matches nothing the
 *  item offers. Choices match exactly (case and outer spaces aside). */
export function markerAnswer(
  item: Pick<WaitingItem, "choices">, answer: string | null,
): { action: WizardAction; choice: number | null; words: string } | null {
  if (!answer) return null
  const want = answer.trim().toLowerCase()
  const choices = item.choices ?? []
  if (choices.length) {
    const n = choices.findIndex((c) => c.trim().toLowerCase() === want)
    return n < 0 ? null : { action: "yes", choice: n, words: choices[n] }
  }
  if (want === "yes") return { action: "yes", choice: null, words: "Yes" }
  if (want === "no") return { action: "no", choice: null, words: "No" }
  return null
}

/** The panel's width: remembered in this browser, kept in its bounds. */
export const ASK_WIDTH_KEY = "ax.hub.askWidth"
export const ASK_WIDTH = { min: 320, max: 640, initial: 420 } as const

export function askWidth(raw: string | null | undefined): number {
  const n = Number(raw)
  if (!raw || !Number.isFinite(n)) return ASK_WIDTH.initial
  return Math.min(ASK_WIDTH.max, Math.max(ASK_WIDTH.min, Math.round(n)))
}
