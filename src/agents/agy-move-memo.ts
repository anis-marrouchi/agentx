// --- The memo a chat carries when it moves off Antigravity (#3077) ---
//
// A move drops the native session: the new CLI gets the chat history but
// not the work the Antigravity session did (files read and changed,
// commands run, how far a failed turn got). This memo is built by the
// node from what it saw of the Antigravity runs, with no model call: agy
// is out of room, and a call on the target would spend the room the move
// is for. A move off a full Claude still makes none (design 7257588874,
// blocker 5).

/** What the node saw of the chat's last Antigravity run. */
export interface AgyWork {
  /** The message the run worked on. */
  request: string
  /** Its tool steps, one short line each (AgyStream.toolSteps). */
  steps: string[]
  /** The answer so far, when the run failed before it ended. */
  partial?: string
}

const MAX_STEPS = 20

/** The memo a move from the agent's own `fromTier` pins, or null: only a
 *  move off Antigravity with a run seen makes one. */
export function moveMemo(fromTier: string, work: AgyWork | undefined, to: string, why: string): string | null {
  return fromTier === "antigravity-cli" && work ? agyMoveMemo(work, to, why) : null
}

/** The pinned memo for the new session on `to`. */
export function agyMoveMemo(work: AgyWork, to: string, why: string): string {
  const steps = work.steps.slice(-MAX_STEPS)
  const lines = [
    `- This chat moved from Antigravity to ${to} (${why}); the Antigravity session is not resumed.`,
    `- The last request on Antigravity: ${work.request.replace(/\s+/g, " ").slice(0, 300)}`,
  ]
  if (steps.length) {
    const cut = work.steps.length - steps.length
    lines.push(`- Its tool steps${cut ? ` (last ${steps.length} of ${work.steps.length})` : ""}, check their effect before redoing them:`)
    for (const s of steps) lines.push(`  - ${s}`)
  } else {
    lines.push("- It ran no tool steps.")
  }
  if (work.partial) lines.push(`- It stopped mid-answer at: ${work.partial.replace(/\s+/g, " ").slice(-400)}`)
  return lines.join("\n")
}
