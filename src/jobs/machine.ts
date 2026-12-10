import { JOB_STATES, type JobState } from "./columns"

// --- The job state machine (#3194 section 10) ---
//
// One table: for each job state, the states a job may move to next. It
// is plain data, so the Jobs page, the CLI and the tests read the same
// table. A job with no state yet (a row just opened, or an owner request
// before any run declared) may move to any state.
//
// In this first step the table is a guard in shadow: every move is still
// written, and each one is logged in `job_events` with whether the table
// allows it (src/jobs/outbox.ts). The moves the table would refuse are
// the input for the next step, where one `transition()` enforces it.

export const JOB_MOVES: Readonly<Record<JobState, readonly JobState[]>> = {
  // A run is on it: it ends with a state, or the daemon finds it stalled.
  working: ["continue", "waiting", "blocked", "stalled", "done", "dropped"],
  // Work left: the resume run moves it to working. A request's own move
  // (#3194 PR 1b) can also put it on the owner (waitOnOwner) or flag it
  // (needsAttention) before the wake fires.
  continue: ["working", "waiting", "blocked", "stalled", "done", "dropped"],
  // On someone or a fact: the event or the check time brings a run. A
  // request's due time arms a wake on it (armDueWake), and the request's
  // attention flag blocks it.
  waiting: ["working", "continue", "blocked", "stalled", "done", "dropped"],
  // Needs a decision: the requester answers, or drops it. A run stopped at
  // its time limit is marked blocked (timed out) by its own end, and the
  // time-limit hand-off turns that block into a wake (wake.ts
  // timeLimitStopped, #1861): blocked → continue (#3194 PR 1c).
  blocked: ["working", "continue", "stalled", "done", "dropped"],
  // Found with no run, no wake, no waiter: resumed or closed.
  stalled: ["working", "done", "dropped"],
  // Final: only a reopen (requester or owner, with a reason): back to
  // work, the owner asked on close (waiting), or the owner check failed
  // (blocked, as needs_attention reads; #3194 v2.1 §2).
  done: ["working", "waiting", "blocked"],
  dropped: ["working", "waiting", "blocked"],
}

export type MoveCheck = { allowed: true } | { allowed: false; why: string }

/** Does the table allow a move from `from` to `to`? `null` is a row with
 *  no job state: from it any move is allowed, and a move back to it
 *  (the row reads its request state again) is allowed too. */
export function checkMove(from: string | null, to: string | null): MoveCheck {
  if (from === null || to === null) return { allowed: true }
  if (!isJobState(from)) return { allowed: false, why: `"${from}" is not a job state` }
  if (!isJobState(to)) return { allowed: false, why: `"${to}" is not a job state` }
  if (from === to) return { allowed: true }
  return JOB_MOVES[from].includes(to) ? { allowed: true } : { allowed: false, why: `${from} → ${to} is not in the job state table` }
}

export function isJobState(s: string): s is JobState {
  return (JOB_STATES as readonly string[]).includes(s)
}


// The request state as a projection of the job state (#3194 v2.1/v2.2):
// the one SQL source lives in ./request-label, which imports nothing, so
// the request store can use it without an import cycle.
export { REQUEST_KINDS, requestLabelSql, requestKindSql, followLabelSql, type RequestKind, type LabelInput } from "./request-label"
