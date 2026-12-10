// --- Lean wakes, with a hand-over to a full run (#2891 cut 2, cut 2b) ---
//
// A job wake runs on the agent's full model and reads its whole start
// (~45k tokens), then takes 15-18 turns on average (task_traces,
// 2026-12-09 04:00Z → 12-10): most of them to look again at work that is
// waiting on someone else. A row in `decisions.routing.jobModels` for
// `wake:job` already puts that run on a smaller model; on its own that
// would also put real work (code, a build, a review) on the smaller model.
//
// So a wake that the table moved to a smaller model gets one more line:
// check, do short work, and hand anything bigger over. The hand-over is a
// job state, `State: continue — <what is left> [full run]`. The same wake
// then starts again at once, outside the agent's hourly batch, as the
// kind `<kind>-full`, which no table row names: that run is on the
// agent's own model, as before this change.
//
// Cut 2 did this for job wakes. Cut 2b adds the request wakes that a row
// can move too: plan-nudge, pr-due, overdue and no-due. They run in the
// request's pick-up chat, whose state the registry does not check, so
// the daemon reads the hand-over from the run's answer
// (`fullRunHandOver`) and starts the full run itself.
//
// Off by itself: with no `wake:<kind>` row, no run is lean and nothing
// here fires. Rolling back is taking the rows out of the config.

import { jobStateInText, type JobState } from "@/agents/run-state"

/** The words that hand a job over to a full run, in a continue state. */
export const FULL_RUN_MARK = "[full run]"

const FULL_RUN = /\s*\[full run\]/gi

/** Does this job state, or job note, ask for a full run? */
export function wantsFullRun(text: string | null | undefined): boolean {
  return !!text && /\[full run\]/i.test(text)
}

/** The text without the mark: a full run that started does not hand
 *  itself over again (cut 2b, the sticky mark). Null when nothing is left. */
export function withoutFullRun(text: string | null | undefined): string | null {
  const out = (text ?? "").replace(FULL_RUN, "").trim()
  return out || null
}

/** Request wakes a row may make lean, besides the job wake itself. */
export const LEAN_REQUEST_KINDS = ["plan-nudge", "pr-due", "overdue", "no-due"] as const
export type LeanRequestKind = (typeof LEAN_REQUEST_KINDS)[number]
export type FullRunKind = "job-full" | `${LeanRequestKind}-full`

/** Wake kinds that get the lean line when a row moved them. */
const LEAN_KINDS: ReadonlySet<string> = new Set(["job", ...LEAN_REQUEST_KINDS])

export function isLeanRequestKind(kind: string | undefined): kind is LeanRequestKind {
  return !!kind && (LEAN_REQUEST_KINDS as readonly string[]).includes(kind)
}

/** The kind of the full run a lean wake of this kind hands over to. */
export function fullKindOf(kind: "job" | LeanRequestKind): FullRunKind {
  return `${kind}-full`
}

/** Is this a full run a lean wake handed over to? */
export function isFullRunKind(kind: string | null | undefined): boolean {
  return !!kind && kind.endsWith("-full") && LEAN_KINDS.has(kind.slice(0, -"-full".length))
}

/** The line a lean wake gets before its message. */
export function leanWakeNote(model: string): string {
  return [
    `[Lean wake] This wake runs on a smaller model (${model}) to check the work, not to do big work.`,
    "Check what changed since the last run and do short work yourself: a status check, a reply, a note, a merge or CI check, a state.",
    "If it needs real work (writing or changing code, a build, a design, reviewing a diff, a fix, anything more than a few steps), do not start it here.",
    `End your answer with the line \`State: continue — <what is left> ${FULL_RUN_MARK}\` instead. The daemon then starts it again at once on your full model.`,
  ].join("\n")
}

/** The lean line for this run, or undefined. Only a wake of a lean kind
 *  that the job → model table moved, and that runs on that row's model
 *  (no edge upgrade, no warm resume kept on its own model). */
export function leanWakeNoteFor(opts: {
  wakeKind: string | undefined
  rowModel: string | undefined
  turnModel: string | undefined
  same: (a: string, b: string) => boolean
}): string | undefined {
  if (!opts.wakeKind || !LEAN_KINDS.has(opts.wakeKind) || !opts.rowModel || !opts.turnModel) return undefined
  return opts.same(opts.turnModel, opts.rowModel) ? leanWakeNote(opts.turnModel) : undefined
}

/** The hand-over a run's end gives: a continue state with the mark, from
 *  the state the registry read (tool or last line) or from the answer's
 *  last lines. Null for an error, any other state, or no mark. */
export function fullRunHandOver(res: { error?: string; content?: string; jobState?: JobState | { state: "stalled" } | null }): Extract<JobState, { state: "continue" }> | null {
  if (res.error) return null
  const stated = res.jobState && res.jobState.state !== "stalled" ? res.jobState : null
  const state = stated ?? jobStateInText(res.content)
  if (!state || state.state !== "continue") return null
  return wantsFullRun(state.left) || wantsFullRun(state.when) ? state : null
}

/** The hand-over a job wake's end gives (#2891, after cut 2b): only a
 *  lean `job` run hands over. A `job-full` run still shows [full run] in
 *  why it was woken and may echo it; it never hands over again, so it
 *  cannot loop on the full model. */
export function jobHandOver(kind: string, res: Parameters<typeof fullRunHandOver>[0]): ReturnType<typeof fullRunHandOver> {
  return kind === "job" ? fullRunHandOver(res) : null
}

/** The full run a lean request wake's end asks for (#2891 cut 2b): the
 *  same wake again as `<kind>-full`, with what the check left. Null for
 *  any other kind (a full run never hands over again) or no hand-over. */
export function requestHandOver(kind: string, text: string, res: Parameters<typeof fullRunHandOver>[0]): { kind: FullRunKind; text: string } | null {
  if (!isLeanRequestKind(kind)) return null
  const handOver = fullRunHandOver(res)
  return handOver ? { kind: fullKindOf(kind), text: fullRunText(text, handOver) } : null
}

/** The message of the full run a lean request wake handed over: the same
 *  wake, with what the lean run left. */
export function fullRunText(text: string, handOver: Extract<JobState, { state: "continue" }>): string {
  const left = withoutFullRun(handOver.left)
  return [
    "A lean check of this handed it over for a full run: do the work now.",
    ...(left ? [`What the check left: ${left}`] : []),
    "",
    text,
  ].join("\n")
}
