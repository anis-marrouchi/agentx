import { noul } from "../questions"
import { askSeat, getSeatMode } from "../seat"
import type { NoulAnswer } from "../types"

// The screen-risk seat (#3382). The fixed words in src/voice/safety.ts catch
// the controls that say what they do. This one is for those that do not (an
// icon button, "Done" on a payment sheet). It is asked only when the words
// found nothing, and can only add a spoken confirmation. Off by default;
// shadow records its answers and changes nothing.

export const SCREEN_RISK_SEAT = "screen-risk"

export const screenRiskQuestions = {
  commits: noul("Carrying out this step on screen would send, delete, pay for or publish something that cannot easily be undone.", {
    true: "Sends a message or form, deletes content, spends or moves money, places an order, publishes or shares.",
    false: "Opens, selects, searches, navigates, focuses a field, or edits a draft that nothing has sent yet.",
  }),
}

/** Below "more likely than not": a needless question costs a word, a wrong send does not undo. */
const ASK_ABOVE = 0.35
const TIMEOUT_MS = 800

export interface ScreenRiskInput {
  app: string
  window: string | null
  action: string
  /** The control's name, or the keys. */
  target: string
  goal: string
}

/** Should the person be asked first? False when the seat is off, in shadow,
 *  slow or failing: the fixed words still hold. */
export async function screenRisk(input: ScreenRiskInput): Promise<boolean> {
  if (getSeatMode(SCREEN_RISK_SEAT) === "off") return false
  const result = await askSeat(SCREEN_RISK_SEAT, { ...input }, screenRiskQuestions, {
    timeoutMs: TIMEOUT_MS,
    signal: AbortSignal.timeout(TIMEOUT_MS),
    incumbent: { commits: "no" },
    // A decision model: the default "local" chat model does not answer in 0.8 s.
    fallbackBackend: "typesafe",
  })
  return result?.mode === "active" && (result.answers.commits as NoulAnswer).noul >= ASK_ABOVE
}
