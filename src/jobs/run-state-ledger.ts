import { INFERRED_MARK } from "@/agents/infer-job-state"
import { parseDue } from "@/requests/loops"
import type { JobState as RunJobState } from "@/agents/run-state"
import { endsUnstated, NOTICES_ENDED_PROOF } from "./headline"
import { wantsFullRun } from "./lean-wake"
import type { JobDeclaration, JobStore } from "./store"

// --- What a run said about its job, written on the job (#1861 phase 2) ---
//
// The registry checks the state a run of agent work ends with
// (agents/run-state.ts) and says what happened: the run stated a state,
// it was asked for one, or it stayed silent and its job stalled. This
// writes that on the run's job, when the run belongs to one. A run no
// door opened a job for is left alone.

/** A continue or a wait with no time it can read: the job is looked at
 *  again after this long, not never. */
export const DEFAULT_STATE_WAIT_MS = 60 * 60_000

export type RunStateEvent =
  | { kind: "stated"; state: RunJobState; inferred?: boolean }
  | { kind: "asked" }
  | { kind: "stalled"; reason: string }

/** A `when` that means there is nothing to wait for. */
const AT_ONCE = /^(?:(?:right )?now|immediately|at once|asap)\.?$/i

export interface DeclareOptions {
  /** A continue that names no time has nothing to wait for: its wake is
   *  due now (#3194 B5). Off: it waits DEFAULT_STATE_WAIT_MS, as before.
   *  `events.jobResume`, default on. */
  resumeNow?: boolean
}

/** The declaration the job store takes for a state a run gave. */
export function toDeclaration(s: RunJobState, now: number, { resumeNow = true }: DeclareOptions = {}): JobDeclaration {
  const at = (v: string | undefined) => {
    const t = parseDue(v, now)
    return typeof t === "number" ? t : now + DEFAULT_STATE_WAIT_MS
  }
  switch (s.state) {
    case "done": return { state: "done", proof: s.proof }
    case "blocked": return { state: "blocked", why: s.why }
    case "continue": {
      // A lean wake's hand-over (#2891 cut 2) is woken at once, whatever
      // time it names. So is a continue with no time (#3194 B5). A time it
      // names is kept; words that name a later one ("tonight") wait the
      // default.
      const atOnce = wantsFullRun(s.left) || wantsFullRun(s.when)
        || (resumeNow && (!s.when || AT_ONCE.test(s.when.trim())))
      return { state: "continue", wakeAt: atOnce ? now : at(s.when), note: s.when && typeof parseDue(s.when, now) !== "number" ? `${s.left} (${s.when})` : s.left }
    }
    case "waiting": return { state: "waiting", on: s.on, until: at(s.until), ...(s.until && typeof parseDue(s.until, now) !== "number" ? { note: `until ${s.until}` } : {}) }
  }
}

/** A declaration read by the small model from the run's end (#3264): its
 *  text carries the mark, so the job row shows it was not stated. */
export function inferredDeclaration(d: JobDeclaration): JobDeclaration {
  const tag = (v: string | undefined) => (v ? `${INFERRED_MARK} ${v}` : INFERRED_MARK)
  switch (d.state) {
    case "done": return { ...d, proof: tag(d.proof) }
    case "continue": return { ...d, note: tag(d.note) }
    case "waiting": return { ...d, note: tag(d.note) }
    case "blocked": return { ...d, why: tag(d.why) }
  }
}

/** Write the event on the job of the first of these runs that has one.
 *  Returns the job id, or null when none of the runs belongs to a job. */
export function recordRunState(
  store: Pick<JobStore, "byRun" | "declare" | "markStateAsked" | "markStalled" | "markRequesterTold">,
  runIds: Array<string | undefined>,
  ev: RunStateEvent,
  now: number,
  opts: DeclareOptions = {},
): string | null {
  const ids = runIds.filter((id): id is string => !!id)
  const job = ids.map((id) => store.byRun(id)).find((j) => !!j)
  if (!job) return null
  if (ev.kind === "asked") store.markStateAsked(job.id, now)
  else if (ev.kind === "stated") {
    const d = toDeclaration(ev.state, now, opts)
    store.declare(job.id, ev.inferred ? inferredDeclaration(d) : d, { runId: ids[0], now })
  }
  else if (endsUnstated(job)) store.declare(job.id, { state: "done", proof: NOTICES_ENDED_PROOF }, { runId: ids[0], now })
  else if (store.markStalled(job.id, ev.reason, now)) {
    // The stalled line goes back in the run's own answer: that told them.
    store.markRequesterTold(job.id, now)
  }
  return job.id
}
