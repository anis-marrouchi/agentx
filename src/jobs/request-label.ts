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

/** The label a request row should show, as a SQL `CASE`. `p` is the row
 *  prefix: "" in a plain SELECT, "NEW." in a trigger, "r." with an alias. */
export function requestLabelSql(p = ""): string {
  return `CASE
  WHEN ${p}kind = 'candidate' THEN 'candidate'
  WHEN ${p}kind = 'job' THEN 'job'
  WHEN ${p}job_state = 'done' THEN 'done'
  WHEN ${p}job_state = 'dropped' THEN CASE WHEN COALESCE(${p}declined, 0) = 1 THEN 'declined' ELSE 'dropped' END
  WHEN ${p}job_state IN ('blocked', 'stalled') OR ${p}attention_reason IS NOT NULL THEN 'needs_attention'
  WHEN ${p}job_state IN ('working', 'continue') THEN 'in_progress'
  WHEN ${p}job_state = 'waiting' AND ${p}waiting_on = 'owner' THEN 'waiting_owner'
  WHEN ${p}job_state = 'waiting' THEN 'waiting_other'
  ELSE 'no_state' END`
}

/** The kind of a row from its stored state: how rows from before the
 *  `kind` column, or written by an older release, get theirs. */
export function requestKindSql(p = ""): string {
  return `CASE ${p}state WHEN 'job' THEN 'job' WHEN 'candidate' THEN 'candidate' ELSE 'request' END`
}
