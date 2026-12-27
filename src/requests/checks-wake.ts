import { JOB_NOTE_MAX } from "@/jobs/store"
import type { WakeKind } from "@/jobs/wake"
import { parseRef } from "./checkers/issue"
import type { CheckResult, ChecksSpec } from "./checkers"
import type { RequestRecord, RequestStore } from "./store"
import { workHint } from "./work-hint.js"

// --- A pull or merge request's checks finished: wake the agent that waits
// (#3873) ---
//
// The other checks close their loop when met. Finished CI does not finish
// the work: green has a next step and red has to be fixed. So a met
// `checks` check wakes the loop's agent with the result, once, and leaves
// the loop open without the check. The wake is armed on the loop's job and
// the check is taken off in one transaction, so a second delivery or a
// daemon restart never wakes it twice and never loses it.

/** Red checks that finished less than this ago wait for the next look: the
 *  red-CI wake (channels/ci-fix.ts) may not have heard of them yet. */
const RED_SETTLE_MS = 60_000

const DETAIL_MAX = 420
const WORDS_MAX = 140

export interface ChecksWakeDeps {
  wakeJob?: (requestId: string, note: string) => boolean
  jobBusy?: (requestId: string) => boolean
  tellAgent?: (agentId: string, text: string, request: RequestRecord, kind?: WakeKind) => Promise<void>
  hasAgent?: (agentId: string) => boolean
  /** What the red-CI wake did for this commit: still deciding, the agent
   *  it woke, or null when it woke nobody. */
  redWake?: (provider: ChecksSpec["provider"], project: string, number: number, commit: string) => "pending" | { agentId: string } | null
}

/** woken: told now. later: asked again at the next look. covered: the
 *  red-CI wake told the same agent already. nobody: no way to reach it. */
export type ChecksWakeOutcome = "woken" | "later" | "covered" | "nobody" | "gone"

const clip = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}…` : s)

export function checksDoneText(r: RequestRecord, detail: string, provider: ChecksSpec["provider"]): string {
  return [
    `[agentx:checks-done id=${r.id}] ${clip((r.headline ?? r.text).replace(/\s+/g, " ").trim(), WORDS_MAX)}`,
    clip(detail, DETAIL_MAX),
    `Go on with the work now. This stays open: close it with agentx_request {action:"done", id:"${r.id}"${workHint(r)}, evidence:"<link>"}. ` +
      `After a new push, wait again with accept and closeWhen {kind:"checks", provider:"${provider}", ref, commit:"<new hash>"}.`,
  ].join("\n")
}

/** Act on the met `checks` check of `r`. `event`: a finished run was just
 *  delivered, so the red-CI wake has heard of it. */
export function checksFinished(
  store: RequestStore, r: RequestRecord, spec: ChecksSpec, res: CheckResult,
  opts: { now: number; event?: boolean; log: (msg: string) => void }, deps: ChecksWakeDeps,
): ChecksWakeOutcome {
  if (res.ci?.red) {
    const ref = parseRef(spec.provider, spec.ref)
    // That wake knows a pipeline by the commit it ran on.
    const wakes = ref ? res.ci.commits.map((c) => deps.redWake?.(spec.provider, ref.project, ref.number, c) ?? null) : []
    const red = wakes.find((w) => w === "pending") ?? wakes.find((w) => typeof w === "object" && w?.agentId === r.agentId) ?? wakes.find((w) => w) ?? null
    if (red === "pending") return "later"
    if (red && red.agentId === r.agentId) {
      if (!store.takeCheck(r.id, spec, opts.now)) return "gone"
      opts.log(`[requests] ${r.id}: ${res.detail} ${r.agentId} was already woken for it by the red-CI wake`)
      return "covered"
    }
    const at = res.ci.finishedAt
    if (!red && deps.redWake && !opts.event && at !== null && opts.now - at < RED_SETTLE_MS) return "later"
  }
  // The run on the job would never see the note: the wake waits for it.
  if (deps.jobBusy?.(r.id)) return "later"

  const text = checksDoneText(r, res.detail, spec.provider)
  const turn = !!deps.tellAgent && (!deps.hasAgent || deps.hasAgent(r.agentId))
  const how = store.tx((): "job wake" | "turn" | "nobody" | "gone" => {
    if (!store.takeCheck(r.id, spec, opts.now)) return "gone"
    if (text.length <= JOB_NOTE_MAX && deps.wakeJob?.(r.id, text)) return "job wake"
    if (turn) return "turn"
    store.setLoop(r.id, { closeWhen: spec }, opts.now)
    return "nobody"
  })
  if (how === "gone" || how === "nobody") return how
  if (how === "turn") {
    void deps.tellAgent!(r.agentId, text, r, "checks-done")
      .catch((e: any) => opts.log(`[requests] ${r.id}: could not wake ${r.agentId} for its checks: ${e?.message ?? e}`))
  }
  opts.log(`[requests] ${r.id}: ${r.agentId} woken (${how}): ${res.detail}`)
  return "woken"
}
