// --- The request state as a projection of the job state (#3194 v2.1/v2.2) ---
//
// `requests.state` is what the owner sees on a request. It is not a second
// state machine: it is read from `job_state`, `waiting_on`,
// `attention_reason`, `declined` and `kind`. This SQL is the one source
// for it: the drift trigger (src/requests/projection.ts) and every reader
// use this same text, and there is no TypeScript copy.
//
// `kind` says what a row is: `candidate` (a person's turn that has not
// ended), `request` (an open or closed request) or `job` (a job only,
// #1861). A request row with no job state is not a candidate: it reads
// `no_state`, which is never shown and is counted as drift.

export const REQUEST_KINDS = ["candidate", "request", "job"] as const
export type RequestKind = (typeof REQUEST_KINDS)[number]

/** The columns the label is read from. */
export type LabelInput = "kind" | "job_state" | "waiting_on" | "attention_reason" | "declined"

/** The label a request row should show, as a SQL `CASE`. `p` is the row
 *  prefix: "" in a plain SELECT, "NEW." in a trigger, "r." with an alias.
 *  `set` gives a column the SQL an UPDATE writes to it (#3194 PR 1c): in
 *  an UPDATE every SET reads the row as it was, so a job move that writes
 *  `state` too reads the label of the values it writes. */
export function requestLabelSql(p = "", set: Partial<Record<LabelInput, string>> = {}): string {
  const c = (col: LabelInput) => set[col] !== undefined ? `(${set[col]})` : `${p}${col}`
  return `CASE
  WHEN ${c("kind")} = 'candidate' THEN 'candidate'
  WHEN ${c("kind")} = 'job' THEN 'job'
  WHEN ${c("job_state")} = 'done' THEN 'done'
  WHEN ${c("job_state")} = 'dropped' THEN CASE WHEN COALESCE(${c("declined")}, 0) = 1 THEN 'declined' ELSE 'dropped' END
  WHEN ${c("job_state")} IN ('blocked', 'stalled') OR ${c("attention_reason")} IS NOT NULL THEN 'needs_attention'
  WHEN ${c("job_state")} IN ('working', 'continue') THEN 'in_progress'
  WHEN ${c("job_state")} = 'waiting' AND ${c("waiting_on")} = 'owner' THEN 'waiting_owner'
  WHEN ${c("job_state")} = 'waiting' THEN 'waiting_other'
  ELSE 'no_state' END`
}

/** The SET part that keeps a request row's stored state on its label when
 *  a job move writes `set` (#3194 PR 1c). A job row keeps `state = 'job'`.
 *  `now` (epoch ms) moves `state_changed_at` when the state changes. */
export function followLabelSql(set: Partial<Record<LabelInput, string>>, now?: number): string {
  const label = requestLabelSql("", set)
  const state = `state = CASE WHEN kind = 'request' THEN ${label} ELSE state END`
  if (now === undefined) return state
  // Inlined, not a parameter, so each writer keeps its own parameter list.
  // A number only: never text from outside.
  const at = Number.isFinite(now) ? Math.round(now) : "state_changed_at"
  return `${state}, state_changed_at = CASE WHEN kind = 'request' AND state IS NOT (${label}) THEN ${at} ELSE state_changed_at END`
}

/** The kind of a row from its stored state: how rows from before the
 *  `kind` column, or written by an older release, get theirs. */
export function requestKindSql(p = ""): string {
  return `CASE ${p}state WHEN 'job' THEN 'job' WHEN 'candidate' THEN 'candidate' ELSE 'request' END`
}
