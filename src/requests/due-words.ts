// --- How a due time reads, on every surface (#3340) ---
//
// One wording for the CLI, the agent tool, the notices and the Hub. No
// imports: the browser pages use it too.

/** Shown when the doer gave no time. */
export const NO_ESTIMATE = "no estimate yet"

interface Due {
  owedBy?: string | null
  agentId: string
  dueAt?: number | null
  dueBy?: string | null
}

/** Who owes the work, and so whose time counts. */
export function doerOf(r: Pick<Due, "owedBy" | "agentId">): string {
  return r.owedBy || r.agentId
}

/** A time not written by the doer. An author not recorded is not the doer. */
export function isGuess(r: Due): boolean {
  return r.dueAt != null && r.dueBy !== doerOf(r)
}

/** "no estimate yet (guess: <time> by <author>)". */
export function guessWords(time: string, by: string | null | undefined): string {
  return `${NO_ESTIMATE} (guess: ${time}${by ? ` by ${by}` : ", author not recorded"})`
}

/** The one due time in words: "due <time>", a guess with its author, or
 *  "no estimate yet". */
export function dueWords(r: Due, when: (at: number) => string): string {
  if (r.dueAt == null) return NO_ESTIMATE
  return isGuess(r) ? guessWords(when(r.dueAt), r.dueBy) : `due ${when(r.dueAt)}`
}

/** After a time already named in a sentence: ", a guess by <author>", or
 *  nothing when it is the doer's own. */
export function guessNote(r: Due): string {
  return !isGuess(r) ? "" : r.dueBy ? `, a guess by ${r.dueBy}` : ", a guess, author not recorded"
}
