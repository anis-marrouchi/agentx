import { noul } from "../questions"
import { askSeat, getSeatMode } from "../seat"
import type { NoulAnswer } from "../types"

// The screen-done seat (#3382). After an action of a hands-free task, a
// small model can say the goal is already met, which saves the planner turn
// that would only say "done". Off by default. Shadow records its answers,
// does not hold the lesson up and changes nothing. It sends the goal, what
// was done and the names of the controls on screen.

export const SCREEN_DONE_SEAT = "screen-done"

export const screenDoneQuestions = {
  done: noul("The goal of this task is already fully met on the screen now, and nothing more has to be clicked, typed or pressed.", {
    true: "The result the goal asks for is visible: the page or item is open, the message shows as sent, the form shows as saved.",
    false: "A step is still to be done, the result is still loading, or the screen does not show whether it worked.",
  }),
}

/** High: ending early leaves the task half done, and asking the planner only costs time. */
const DONE_ABOVE = 0.9
const TIMEOUT_MS = 800

export interface ScreenDoneInput {
  goal: string
  app: string
  window: string | null
  /** What was done so far, oldest first. */
  done: string
  /** The names of the controls on screen. */
  screen: string
}

/** Is the task over? False when the seat is off, in shadow, slow or failing:
 *  the planner then decides, as without it. */
export async function screenDone(input: ScreenDoneInput): Promise<boolean> {
  const mode = getSeatMode(SCREEN_DONE_SEAT)
  if (mode === "off") return false
  const asked = askSeat(SCREEN_DONE_SEAT, { ...input }, screenDoneQuestions, {
    timeoutMs: TIMEOUT_MS,
    signal: AbortSignal.timeout(TIMEOUT_MS),
    // A decision model: the default "local" chat model does not answer in 0.8 s.
    fallbackBackend: "typesafe",
  })
  if (mode === "shadow") return false
  const result = await asked
  return result?.mode === "active" && (result.answers.done as NoulAnswer).noul >= DONE_ABOVE
}
