// --- Lean job wakes, with a hand-over to a full run (#2891 cut 2) ---
//
// A job wake runs on the agent's full model and reads its whole start
// (~45k tokens), then takes 15-18 turns on average (task_traces,
// 2026-12-09 04:00Z → 12-10): most of them to look again at work that is
// waiting on someone else. A row in `decisions.routing.jobModels` for
// `wake:job` already puts that run on a smaller model; on its own that
// would also put real work (code, a build, a review) on the smaller model.
//
// So a job wake that the table moved to a smaller model gets one more
// line: check, do short work, and hand anything bigger over. The hand-over
// is a job state, `State: continue — <what is left> [full run]`. The job
// is then woken at once, outside the agent's hourly batch, as the wake
// kind `job-full`, which no table row names: that run is on the agent's
// own model, as before this change.
//
// Off by itself: with no `wake:job` row, no run is lean and nothing here
// fires. Rolling back is taking the rows out of the config.

/** The words that hand a job over to a full run, in a continue state. */
export const FULL_RUN_MARK = "[full run]"

const FULL_RUN = /\[full run\]/i

/** Does this job state, or job note, ask for a full run? */
export function wantsFullRun(text: string | null | undefined): boolean {
  return !!text && FULL_RUN.test(text)
}

/** The line a lean job wake gets before its message. */
export function leanWakeNote(model: string): string {
  return [
    `[Lean wake] This job wake runs on a smaller model (${model}) to check the job, not to do big work.`,
    "Check what changed since the last run and do short work yourself: a status check, a reply, a note, a merge or CI check, a state.",
    "If the job needs real work (writing or changing code, a build, a design, reviewing a diff, a fix, anything more than a few steps), do not start it here.",
    `End with \`State: continue — <what is left> ${FULL_RUN_MARK}\` instead. The daemon then wakes the job at once on your full model.`,
  ].join("\n")
}

/** The lean line for this run, or undefined. Only a job wake that the
 *  job → model table moved, and that runs on that row's model (no edge
 *  upgrade, no warm resume kept on its own model). */
export function leanWakeNoteFor(opts: {
  wakeKind: string | undefined
  rowModel: string | undefined
  turnModel: string | undefined
  same: (a: string, b: string) => boolean
}): string | undefined {
  if (opts.wakeKind !== "job" || !opts.rowModel || !opts.turnModel) return undefined
  return opts.same(opts.turnModel, opts.rowModel) ? leanWakeNote(opts.turnModel) : undefined
}
