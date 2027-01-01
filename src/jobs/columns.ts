// The columns a job adds to `requests` (#1861). Their own file, with no
// imports, so the request store can add them as well (#3194: every
// request row has a job state now) without an import cycle.
export const JOB_COLUMNS: Array<[string, string]> = [
  ["door", "TEXT"], ["job_state", "TEXT"], ["requester", "TEXT"], ["parent_id", "TEXT"],
  ["wake_at", "INTEGER"], ["wake_count", "INTEGER"], ["waiting_on", "TEXT"], ["job_note", "TEXT"],
  ["declared_at", "INTEGER"], ["declared_run", "TEXT"], ["state_asked_at", "INTEGER"],
  ["stalled_at", "INTEGER"], ["requester_told_at", "INTEGER"],
  ["peer", "TEXT"], ["remote_id", "TEXT"], ["extra_cost_usd", "REAL"],
  // Who started the chain, and its root id (#3341): a RootInitiator as JSON.
  ["origin_json", "TEXT"],
]

/** The job states (#1861), here for the same reason: the state machine
 *  (./machine) and transition() are used by the request store. */
export const JOB_STATES = ["working", "continue", "waiting", "blocked", "stalled", "done", "dropped"] as const
export type JobState = (typeof JOB_STATES)[number]
