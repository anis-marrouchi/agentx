import type { DecisionCard } from "@/approvals/cards"
import { workHint } from "./work-hint.js"
import { CLOSED_STATES, firstLink, type RequestRecord, type RequestStore } from "./store"
import { isRefusedLink, normLink } from "./close-proof"
import { checkUrl } from "./checkers/url"
import type { ForgeCounter } from "./checkers/count"
import { moveRequest, refreshCount } from "./plan-continue"
import { cardWords } from "./card-view"
import { closingRecord, uncoveredText, type BeforeCloseCtx } from "./before-close"
import { PLAN_BY, type OwnerVerdict } from "./owner-check"
import { FINISHED_STEP_STATES, unmetDeps, type PlanRecord, type PlanStep, type PlanStore } from "./plan-store"
import { matchProof } from "./proof-schemas"
import type { WakeKind } from "@/jobs/wake"
import {
  approvalCardInput, blockedText, dispatchText, MESSAGE_KIND, nudgeText, planEvidence, summaryText, type PlanSettings,
} from "./plans"

// --- The daemon's plan check, once a minute (#788) ---
//
// For every active plan, in order:
//   1. Approval: each step whose kind the owner approves (approveKinds)
//      gets one decision card when the plan is new. A yes approves it (with
//      the owner's edit of a message); a no skips it; an expired card
//      blocks it.
//   2. Every ready step (not done or skipped, and every step it depends
//      on is; without depends_on, every earlier one), so several may be
//      active at once (#2150):
//        - a work step is handed to its owner agent as a turn, once;
//        - a message step is sent by the daemon, once it is approved;
//        - a step with a URL check is marked done when the address answers.
//      A step that finishes here lets those waiting on it start in the
//      same check. A blocked step holds only the steps that depend on it.
//   3. Stall: a work step with no progress for its stall time gets a
//      nudge, logged, up to maxNudges. One more stall and it is blocked.
//   4. Blocked: the request needs attention. The requests check tells the
//      owner once, in the plan's words (planNotice): one escalation path
//      for every loop (#1138 D).
//   5. Finished: every step done or skipped. The request closes as done
//      and the owner gets one summary.
// A plan whose request was closed some other way stops. Every plan is
// isolated: a failure is logged and the next plan runs.

export interface PlanSweepDeps {
  requests: RequestStore
  plans: PlanStore
  settings: PlanSettings
  /** Start a turn on an agent. Fire and forget: the check never waits on
   *  a model. Throws when the turn could not even be asked for. */
  /** Resolves "held" when the turn was kept for the agent's next run
   *  instead of starting one, "merged" when it only replaced such a line
   *  still waiting (requests/wake-gate.ts, #2891). */
  tellAgent?: (agentId: string, text: string, request: RequestRecord, step: PlanStep, kind: WakeKind) => Promise<void | "held" | "merged">
  /** Tell an agent something that is not a step of its own (#2739: a step
   *  moved away from it). A failure never blocks a step. */
  tellNotice?: (agentId: string, text: string, request: RequestRecord) => Promise<void>
  /** Send an approved message to its channel and chat. */
  send?: (step: PlanStep, text: string) => Promise<void>
  /** Tell the owner, through the daemon's notify path. */
  notify?: (title: string, message: string, request: RequestRecord) => Promise<void>
  /** Raise a decision card for a step the owner approves. Returns its id. */
  raiseCard?: (request: RequestRecord, step: PlanStep, input: ReturnType<typeof approvalCardInput>) => string
  readCard?: (id: string) => DecisionCard | null
  /** Fetch a step's check address. */
  fetch?: typeof fetch
  /** Read open counts, for steps with a count check (#1568). */
  counter?: ForgeCounter
  hasAgent?: (agentId: string) => boolean
  /** When a run of `agentId` on the request was last at work (#2891): now
   *  while one runs, its end time after; null when none ran lately. A run
   *  on the request is not a quiet step, so it is not nudged. */
  runActivity?: (agentId: string, requestId: string) => number | null
  /** The owner-words check before the plan closes its request (#2047).
   *  Unset or mode off: closes as before. */
  beforeClose?: BeforeCloseCtx
  log: (msg: string) => void
  now?: number
}

export interface PlanSweepResult {
  dispatched: number
  nudged: number
  sent: number
  blocked: number
  finished: number
}

const MINUTE = 60_000
/** A count check reads the forge at most this often. */
const COUNT_EVERY = 5 * MINUTE

const isFinished = (s: PlanStep) => FINISHED_STEP_STATES.includes(s.state)

/** The request waits by design: on the owner's answer (until its due
 *  time, if it has one), or on someone else until a due time still ahead.
 *  Past the due time the requests check's overdue loop takes it up. */
const waitsUntilDue = (r: RequestRecord, now: number) =>
  r.state === "waiting_owner" ? r.dueAt === null || r.dueAt > now
    : r.state === "waiting_other" && r.dueAt !== null && r.dueAt > now

/** Block a step: the request needs attention. The owner hears it through
 *  the requests check, the one escalation of every loop (#1138 D), told
 *  once and in the plan's own words (planNotice). */
export function blockStep(requests: RequestStore, plans: PlanStore, step: PlanStep, reason: string, now: number): void {
  plans.updateStep(step.requestId, step.idx, { state: "blocked", note: reason, notifiedAt: null, updatedAt: now })
  plans.event(step.requestId, step.idx, "blocked", reason, now)
  const why = `Step ${step.idx} "${step.name}" (${step.agentId}) is blocked: ${reason}`
  // Already needing attention (an earlier step): told again, for this step.
  if (!requests.needsAttention(step.requestId, why, now) && requests.get(step.requestId)?.state === "needs_attention") {
    requests.markNotified(step.requestId, null)
  }
}

/** The words the requests check tells the owner a request with a blocked
 *  plan step in, instead of its generic notice: the step, the plan, and
 *  how to go on. A plain notice, not a nag: a blocked step stops the plan.
 *  `told` records it on the step. Null: no blocked step. */
export function planNotice(plans: PlanStore, r: RequestRecord): { title: string; text: string; kind: "notice"; told: (now: number) => void } | null {
  if (plans.get(r.id)?.state !== "active") return null
  const steps = plans.steps(r.id)
  const s = steps.find((x) => x.state === "blocked" && x.notifiedAt === null) ?? steps.find((x) => x.state === "blocked")
  if (!s) return null
  return {
    title: `Plan step blocked: ${cardWords(r, 80).headline}`,
    text: blockedText(r, steps, s),
    kind: "notice",
    told: (now) => {
      plans.updateStep(s.requestId, s.idx, { notifiedAt: now })
      plans.event(s.requestId, s.idx, "owner-told", "blocked", now)
    },
  }
}

/** A plan turn the daemon writes: a hand-off (dispatchText), a nudge
 *  (nudgeText, #2966) or a continue (continueText). On a line of its own,
 *  not only the first: a same-work note may come before it (work-lane.ts). */
const STEP_MARK = /^\[agentx:plan-(step|nudge|continue) id=(\S+) step=(\d+)\]/m
const TURN_NAME: Record<string, string> = { step: "hand-off", nudge: "nudge", continue: "continue turn" }

/** A plan turn that waited, asked again when its turn comes (#2280) and
 *  again just before its run starts (#2966): while it waited, the request
 *  may have been closed, the step done, or a running session of the same
 *  agent may have taken it up. Then it is not run, and the drop is written
 *  in the request's log with the reason. `queuedAt` null: no progress
 *  check, only the request, plan and step states. `requestState` reads the
 *  request's state, so a closed request counts before the sweep closes its
 *  plan. Returns what was logged; null for any other message, and for a
 *  step still open. */
export function outdatedStepTurn(plans: PlanStore, agentId: string, text: string, queuedAt: number | null, now: number, requestState?: (id: string) => string | undefined): string | null {
  const m = STEP_MARK.exec(text)
  if (!m) return null
  const [kind, requestId, idx] = [TURN_NAME[m[1]], m[2], Number(m[3])]
  const plan = plans.get(requestId)
  if (!plan) return null
  const step = plans.step(requestId, idx)
  const rState = requestState?.(requestId)
  let reason: string | null = null
  if (rState && CLOSED_STATES.includes(rState as any)) reason = `the request is already ${rState}`
  else if (plan.state !== "active") reason = `the plan is already ${plan.state}`
  else if (!step) reason = `the plan has no step ${idx}`
  else if (isFinished(step)) reason = `step ${idx} is already ${step.state}`
  else if (step.state !== "active") reason = `step ${idx} is ${step.state}`
  else if (step.agentId !== agentId) reason = `step ${idx} now belongs to ${step.agentId}`
  else if (queuedAt !== null) {
    const taken = plans.stepEvents(requestId, idx, "progress", 20)
      .find((e) => e.at >= queuedAt && e.detail.startsWith(`${agentId}:`))
    if (taken) reason = `${agentId} already took step ${idx} up in a running session`
  }
  if (!reason) return null
  const detail = `queued ${kind} to ${agentId} not run: ${reason}`
  plans.event(requestId, step ? idx : null, "dropped", detail, now)
  return detail
}

/** A step whose turn a daemon restart cut off: not blocked (nothing went
 *  wrong with the work), active again and handed to its agent by the next
 *  sweep, as `requests step --retry` would. Plans used to block here, and
 *  the step waited for the owner to retry it by hand. */
export function requeueInterruptedStep(requests: RequestStore, plans: PlanStore, step: PlanStep, reason: string, now: number): void {
  restartStep(requests, plans, step, now, true)
  plans.event(step.requestId, step.idx, "interrupted", reason, now)
}

/** At startup, for a plan step turn the last process left open: a crash
 *  (kill -9, panic, power loss) never ran the turn's end, so its step is
 *  still active and marked as handed out. Hand it out again, as the drain
 *  path does. A step handed out after the run started (by this process's
 *  sweep, or one the drain path already requeued) is left alone. Returns
 *  the step requeued, or null. */
export function requeueCrashedStep(requests: RequestStore, plans: PlanStore, requestId: string, agentId: string, startedAt: number, now: number): PlanStep | null {
  const step = plans.steps(requestId).find((s) =>
    s.state === "active" && s.agentId === agentId && s.dispatchedAt !== null && s.dispatchedAt <= startedAt)
  if (!step) return null
  requeueInterruptedStep(requests, plans, step, "cut off: the daemon stopped without finishing the turn", now)
  return step
}

/** The turn's error says a daemon restart stopped it (not a stall). */
export function cutByRestart(error: string | undefined, errorKind: string | undefined): boolean {
  return errorKind === "interrupted" && /restart/i.test(error ?? "")
}

/** Unblock or restart a step: active again, with a fresh count of nudges. */
function restartStep(requests: RequestStore, plans: PlanStore, step: PlanStep, now: number, redispatch: boolean): void {
  plans.updateStep(step.requestId, step.idx, {
    state: "active", note: null, nudges: 0, lastNudgeAt: null, backoff: 0, notifiedAt: null, updatedAt: now,
    ...(redispatch ? { dispatchedAt: null } : {}),
  })
  moveRequest(requests, plans, step.requestId, now)
}

const oneLine = (s: string) => s.replace(/\s+/g, " ").trim()
/** The words of a progress report kept in the plan's log, with room left
 *  for the reset note after them. */
const REPORT_MAX = 960
const resetNote = (nudges: number) => ` (nudges reset from ${nudges})`

/** Nudge back-off (#3265): after each nudge that got no progress of the
 *  agent's own, the next waits 60, then 120, then at most 240 minutes. */
const BACKOFF_MINUTES = [60, 120, 240]
/** A report this soon after a nudge is the reply to it. */
const NUDGE_REPLY_MS = 60 * MINUTE
const nudgeReply = (s: Pick<PlanStep, "lastNudgeAt">, now: number) => s.lastNudgeAt !== null && now - s.lastNudgeAt < NUDGE_REPLY_MS
/** Quiet minutes before the step's next nudge. */
export function nudgeAfterMinutes(s: Pick<PlanStep, "backoff">, stallMinutes: number): number {
  return s.backoff > 0 ? Math.max(stallMinutes, BACKOFF_MINUTES[Math.min(s.backoff, BACKOFF_MINUTES.length) - 1]) : stallMinutes
}
const sameWords = (s: string) => oneLine(s).replace(/ \(nudges reset from \d+\)$/, "").slice(0, REPORT_MAX).toLowerCase()

/** A progress report says something the step's last one did not: new
 *  words, not the same status line again. The reset note on the last
 *  report is not part of its words. */
function isNewProgress(plans: PlanStore, step: PlanStep, detail: string): boolean {
  const last = plans.stepEvents(step.requestId, step.idx, "progress", 1)[0]
  return !last || sameWords(last.detail) !== sameWords(detail)
}

export type StepStatus = "progress" | "done" | "blocked"

/** An agent reports on a step it owns (or on any step of a plan it wrote).
 *  Returns an error in words, or null. */
export function reportStep(
  requests: RequestStore,
  plans: PlanStore,
  input: {
    requestId: string; step: number; status: StepStatus; agentId: string; evidence?: string; note?: string
    /** progress only: the step waits until then (#1764). A progress report
     *  without it ends an earlier wait. */
    waitUntil?: number | null
    /** progress only: the report never resets the step's nudges. For a
     *  report the daemon files for the agent (waiting-step.ts), which is
     *  not the agent moving the step: a reset there on every run would
     *  keep the step from ever being blocked (#2320 review C1). */
    keepNudges?: boolean
    /** done only: the typed proof a step with a proof schema takes (#2150). */
    proof?: unknown
    /** A guest reports as the step's agent (#2150 PR D): it is never the
     *  plan's writer, so only the step's own agent counts. */
    asGuest?: boolean
  },
  now: number,
): string | null {
  const plan = plans.get(input.requestId)
  if (!plan) return `request "${input.requestId}" has no plan`
  if (plan.state !== "active") {
    // Reopened after its plan was closed: say how to go on (a new plan).
    const r = requests.get(input.requestId)
    const reopened = !!r && r.state !== "candidate" && !CLOSED_STATES.includes(r.state as any)
    return `the plan of "${input.requestId}" is already ${plan.state === "done" ? "finished" : "closed"}` +
      (reopened ? ": the request is open again, so accept it with new steps to write a new plan" : "")
  }
  const step = plans.step(input.requestId, input.step)
  if (!step) return `the plan of "${input.requestId}" has no step ${input.step}`
  const writer = !input.asGuest && plan.createdBy === input.agentId
  if (step.agentId !== input.agentId && !writer) return `step ${step.idx} belongs to ${step.agentId}`
  let evidence = (input.evidence ?? "").trim()
  const note = (input.note ?? "").trim()
  if (input.status === "done" && step.proofSchema) {
    const matched = matchProof(step.proofSchema, input.proof)
    if ("error" in matched) return matched.error
    // The proof's own words come first: its link is the step's proof.
    evidence = evidence && evidence !== matched.evidence ? `${matched.evidence} · ${evidence}` : matched.evidence
  }
  // The step's first link is its proof (planDeliverables). The request's
  // home or its check's own issue proves nothing (refusedLinks), so a step
  // whose proof would be one of them is refused here, while it can still be
  // fixed, not at the close (req-01M8EHFX).
  const r = requests.get(input.requestId)
  const link = input.status === "done" ? firstLink(evidence) : null
  const refused = !!r && !!link && isRefusedLink(r, link)
  if (refused) {
    return `${link} is the request's own ${normLink(link) === normLink(r!.home?.link ?? "") ? "home" : "checked issue"}, which proves nothing: ` +
      "put the link that shows the step done first (the PR, the commit, the comment)"
  }
  if (step.state === "done" && input.status === "done" && link && step.kind !== MESSAGE_KIND) {
    // A done step's proof may be replaced by a new link (req-01M8EHFX):
    // its old evidence could be refused at the close, with no other way
    // to give the step a proof.
    if (normLink(firstLink(step.evidence ?? "") ?? "") === normLink(link)) return `step ${step.idx} already has ${link} as its proof`
    plans.updateStep(step.requestId, step.idx, { evidence: evidence.slice(0, 1000), updatedAt: now })
    plans.event(step.requestId, step.idx, "evidence", `${input.agentId}: ${evidence}`, now)
    requests.touch(step.requestId, now)
    return null
  }
  if (isFinished(step)) {
    return `step ${step.idx} is already ${step.state}` + (step.state === "done" ? ": to give it a new proof, report done again with evidence that starts with the new link" : "")
  }
  if (input.status === "done") {
    const waits = unmetDeps(plans.steps(step.requestId), step)
    if (waits.length) return `step ${step.idx} waits for step ${waits.map((w) => w.idx).join(", ")}: it cannot be finished before`
    if (!evidence) return `a finished step needs evidence: what shows "${step.doneWhen}"`
    if (step.kind === MESSAGE_KIND) return "the daemon sends a message step itself once the earlier steps are done"
    plans.updateStep(step.requestId, step.idx, { state: "done", evidence: evidence.slice(0, 1000), note: null, updatedAt: now })
    plans.event(step.requestId, step.idx, "done", `${input.agentId}: ${evidence}`, now)
    moveRequest(requests, plans, step.requestId, now)
    return null
  }
  if (input.status === "blocked") {
    if (!note) return "a blocked step needs a reason (note)"
    blockStep(requests, plans, step, `${input.agentId}: ${note}`, now)
    return null
  }
  const waitUntil = input.waitUntil ?? null
  let detail = `${input.agentId}: ${note || "under way"}`
  // Progress the agent reports on its own, not in reply to a nudge, ends
  // the nudge back-off (#3265).
  if (!input.keepNudges && step.backoff > 0 && !nudgeReply(step, now)) plans.updateStep(step.requestId, step.idx, { backoff: 0 })
  if (step.state === "blocked") restartStep(requests, plans, step, now, false)
  // A wait the owner of the step names is news even in the same words.
  else if (!input.keepNudges && step.nudges > 0 && (waitUntil !== null || isNewProgress(plans, step, detail))) {
    // Real progress: the step is moving, so the nudges so far no longer
    // count toward blocking it (#1568). A report that only
    // repeats the last one ("11 open" twice) keeps the count.
    // lastNudgeAt stays: a second report in the same reply is still a reply (#3265).
    plans.updateStep(step.requestId, step.idx, { updatedAt: now, nudges: 0 })
    // The log says why the next nudge counts from 1 again (#1572).
    detail = oneLine(detail).slice(0, REPORT_MAX) + resetNote(step.nudges)
  } else plans.updateStep(step.requestId, step.idx, { updatedAt: now })
  if (waitUntil !== null || step.waitUntil !== null) plans.updateStep(step.requestId, step.idx, { waitUntil })
  if (waitUntil !== null) detail = `${oneLine(detail).slice(0, REPORT_MAX)} (waits until ${new Date(waitUntil).toISOString()})`
  plans.event(step.requestId, step.idx, "progress", detail, now)
  requests.touch(step.requestId, now)
  return null
}

export type OwnerStepAction = "retry" | "skip" | "done"

/** The owner moves a step on: retry (hand it over again), skip it, or
 *  mark it done. The owner's word needs no evidence. */
export function ownerStepAction(
  requests: RequestStore,
  plans: PlanStore,
  input: { requestId: string; step: number; action: OwnerStepAction; detail?: string },
  now: number,
): string | null {
  const plan = plans.get(input.requestId)
  if (!plan) return `request "${input.requestId}" has no plan`
  if (plan.state !== "active") return `the plan of "${input.requestId}" is already ${plan.state === "done" ? "finished" : "closed"}`
  const step = plans.step(input.requestId, input.step)
  if (!step) return `the plan of "${input.requestId}" has no step ${input.step}`
  const detail = (input.detail ?? "").trim()
  if (input.action === "retry") {
    if (isFinished(step)) return `step ${step.idx} is already ${step.state}`
    // A message whose card expired is approved by retrying it: the owner said so now.
    if (step.needsApproval && step.approval !== "approved") plans.updateStep(step.requestId, step.idx, { approval: "approved" })
    restartStep(requests, plans, step, now, true)
    plans.event(step.requestId, step.idx, "retry", `owner${detail ? `: ${detail}` : ""}`, now)
    return null
  }
  if (isFinished(step)) return `step ${step.idx} is already ${step.state}`
  if (input.action === "skip") {
    plans.updateStep(step.requestId, step.idx, { state: "skipped", note: detail || "skipped by the owner", updatedAt: now })
    plans.event(step.requestId, step.idx, "skipped", `owner${detail ? `: ${detail}` : ""}`, now)
  } else {
    plans.updateStep(step.requestId, step.idx, { state: "done", evidence: detail || "marked done by the owner", note: null, updatedAt: now })
    plans.event(step.requestId, step.idx, "done", `owner${detail ? `: ${detail}` : ""}`, now)
  }
  moveRequest(requests, plans, step.requestId, now)
  return null
}

/** Give a step to another agent (#2739): the plan named the wrong one.
 *  `by` is who moved it ("operator", or the agent that asked); the caller
 *  checks it may. A pending step just changes hands. An active step, or a
 *  blocked work step, is handed to the new agent with the normal step turn
 *  at the next check; a wait it was given stays. The nudges count from 0.
 *  The old agent is told by the check (tellReassigned). Returns an error
 *  in words, or null. */
export function reassignStep(
  requests: RequestStore,
  plans: PlanStore,
  input: { requestId: string; step: number; to: string; by: string; note?: string; hasAgent: (agentId: string) => boolean },
  now: number,
): string | null {
  const plan = plans.get(input.requestId)
  if (!plan) return `request "${input.requestId}" has no plan`
  if (plan.state !== "active") return `the plan of "${input.requestId}" is already ${plan.state === "done" ? "finished" : "closed"}`
  const step = plans.step(input.requestId, input.step)
  if (!step) return `the plan of "${input.requestId}" has no step ${input.step}`
  if (isFinished(step)) return `step ${step.idx} is already ${step.state}: a finished step keeps its agent`
  const to = input.to.trim()
  if (!to || !input.hasAgent(to)) return `agent "${to}" is not on this node`
  if (to === step.agentId) return `step ${step.idx} already belongs to ${to}`
  const handOver = step.state === "active" || (step.state === "blocked" && step.kind !== MESSAGE_KIND)
  plans.updateStep(step.requestId, step.idx, {
    agentId: to, nudges: 0, lastNudgeAt: null, backoff: 0, updatedAt: now,
    ...(handOver ? { state: "active", note: null, notifiedAt: null, dispatchedAt: null } : {}),
  })
  const note = (input.note ?? "").trim()
  plans.event(step.requestId, step.idx, "reassigned", `${step.agentId} → ${to} (by ${input.by})${note ? `: ${note}` : ""}`, now)
  if (step.state === "blocked" && handOver) moveRequest(requests, plans, step.requestId, now)
  else requests.touch(step.requestId, now)
  return null
}

const REASSIGNED = /^(\S+) → (\S+)/

/** The old agent of a reassigned step hears once that it left it. Marked
 *  told before the turn is asked for: a failure is logged, not retried
 *  every minute. */
async function tellReassigned(deps: PlanSweepDeps, r: RequestRecord, now: number): Promise<void> {
  if (!deps.tellNotice) return
  const { plans } = deps
  const events = plans.events(r.id, 100)
  for (const [i, e] of events.entries()) {
    if (e.kind !== "reassigned" || e.step === null) continue
    if (events.slice(i + 1).some((x) => x.kind === "reassign-told" && x.step === e.step && x.detail === e.detail)) continue
    const m = REASSIGNED.exec(e.detail)
    const step = plans.step(r.id, e.step)
    if (!m || !step) continue
    plans.event(r.id, e.step, "reassign-told", e.detail, now)
    const text = [
      `[agentx:plan-reassign id=${r.id} step=${e.step}] Step ${e.step} "${step.name}" of the plan of request ${r.id} is no longer yours: it now belongs to ${m[2]}.`,
      `Change: ${e.detail}`,
      "",
      `Stop any work on it and do not report on it: ${m[2]} does that now. Nothing else is asked of you in this run.`,
    ].join("\n")
    try {
      await deps.tellNotice(m[1], text, r)
    } catch (err: any) {
      plans.event(r.id, e.step, "reassign-tell-failed", `${m[1]}: ${err?.message ?? err}`, now)
    }
  }
}

/** Step 1: cards for the steps the owner approves, and their answers. */
function settleApprovals(deps: PlanSweepDeps, r: RequestRecord, steps: PlanStep[], now: number): void {
  const { plans, requests, log } = deps
  for (const s of steps) {
    if (!s.needsApproval || isFinished(s)) continue
    if (s.approval === "none" && !s.cardId) {
      if (!deps.raiseCard) continue
      try {
        const id = deps.raiseCard(r, s, approvalCardInput(r, s))
        plans.updateStep(r.id, s.idx, { cardId: id, approval: "pending" })
        plans.event(r.id, s.idx, "approval-asked", `card ${id}`, now)
      } catch (e: any) {
        // A card that cannot be raised (too many waiting) is tried again next check.
        log(`[plans] ${r.id} step ${s.idx}: couldn't raise the approval card: ${e?.message ?? e}`)
      }
      continue
    }
    if (s.approval !== "pending" || !s.cardId || !deps.readCard) continue
    const card = deps.readCard(s.cardId)
    if (!card) {
      plans.updateStep(r.id, s.idx, { approval: "expired" })
      blockStep(requests, plans, s, `its approval card ${s.cardId} is gone`, now)
      continue
    }
    if (card.status === "pending") continue
    if (card.status === "decided" && card.verdict === "yes") {
      // The owner's edit of the draft is what goes out.
      const text = s.kind === MESSAGE_KIND && card.text?.trim() ? card.text : undefined
      plans.updateStep(r.id, s.idx, { approval: "approved", ...(text ? { message: text } : {}) })
      plans.event(r.id, s.idx, "approved", `card ${card.id}${text && text !== s.message ? " (text edited)" : ""}`, now)
    } else if (card.status === "decided") {
      plans.updateStep(r.id, s.idx, { approval: "declined", state: "skipped", note: `the owner said no${card.note ? `: ${card.note}` : ""}`, updatedAt: now })
      plans.event(r.id, s.idx, "declined", `card ${card.id}`, now)
    } else {
      plans.updateStep(r.id, s.idx, { approval: "expired" })
      blockStep(requests, plans, s, "its approval card expired unanswered", now)
    }
  }
}

/** Steps 2 and 3 on the current step. True when it finished, so the next
 *  one can start in this same check. */
async function advance(deps: PlanSweepDeps, r: RequestRecord, steps: PlanStep[], s: PlanStep, now: number, result: PlanSweepResult): Promise<boolean> {
  const { plans, requests, settings, log } = deps
  if (s.state === "blocked") return false
  if (s.state === "pending") {
    plans.updateStep(r.id, s.idx, { state: "active", updatedAt: now })
    plans.event(r.id, s.idx, "started", s.agentId, now)
    s = { ...s, state: "active", updatedAt: now }
  }

  if (s.kind === MESSAGE_KIND) {
    if (s.needsApproval && s.approval !== "approved") return false
    if (!deps.send) return false
    try {
      await deps.send(s, s.message ?? "")
      const evidence = `sent to ${s.toChannel} chat ${s.toChat} at ${new Date(now).toISOString().slice(0, 16).replace("T", " ")} UTC`
      plans.updateStep(r.id, s.idx, { state: "done", evidence, updatedAt: now })
      plans.event(r.id, s.idx, "sent", evidence, now)
      moveRequest(requests, plans, r.id, now)
      result.sent++
      log(`[plans] ${r.id} step ${s.idx}: message ${evidence}`)
      return true
    } catch (e: any) {
      const tries = s.nudges + 1
      plans.updateStep(r.id, s.idx, { nudges: tries, lastNudgeAt: now })
      plans.event(r.id, s.idx, "send-failed", `${e?.message ?? e}`, now)
      if (tries >= settings.maxNudges) {
        blockStep(requests, plans, s, `the message could not be sent (${tries} tries): ${e?.message ?? e}`, now)
        result.blocked++
      }
      return false
    }
  }

  if (s.checkUrl) {
    // The url checker of the loops (#1039): one check for plans and loops.
    const res = await checkUrl({ kind: "url", url: s.checkUrl, ...(s.checkContains ? { contains: s.checkContains } : {}) }, { fetch: deps.fetch })
    if (res.verdict === "met") {
      plans.updateStep(r.id, s.idx, { state: "done", evidence: res.detail, updatedAt: now })
      plans.event(r.id, s.idx, "done", `check: ${res.detail}`, now)
      moveRequest(requests, plans, r.id, now)
      return true
    }
    // Not live yet, or not reachable: the step stays as it is.
    if (res.verdict === "unverifiable") log(`[plans] ${r.id} step ${s.idx}: check ${s.checkUrl} failed: ${res.detail}`)
  }

  if (s.checkCount && (s.lastCountAt === null || now - s.lastCountAt >= COUNT_EVERY)) {
    const res = await refreshCount(plans, s, deps.counter, now)
    if (res?.verdict === "met") {
      plans.updateStep(r.id, s.idx, { state: "done", evidence: res.detail, updatedAt: now })
      plans.event(r.id, s.idx, "done", `check: ${res.detail}`, now)
      moveRequest(requests, plans, r.id, now)
      return true
    }
    if (res?.verdict === "unverifiable") log(`[plans] ${r.id} step ${s.idx}: count check failed: ${res.detail}`)
  }

  if (deps.hasAgent && !deps.hasAgent(s.agentId)) {
    blockStep(requests, plans, s, `agent "${s.agentId}" is not on this node`, now)
    result.blocked++
    return false
  }

  if (s.dispatchedAt === null) {
    if (!deps.tellAgent) return false
    plans.updateStep(r.id, s.idx, { dispatchedAt: now, updatedAt: now })
    try {
      const held = await deps.tellAgent(s.agentId, dispatchText(r, steps, s), r, s, "plan-dispatch")
      plans.event(r.id, s.idx, "dispatched", held ? `${s.agentId} (held for its next run)` : s.agentId, now)
      requests.touch(r.id, now)
      result.dispatched++
    } catch (e: any) {
      blockStep(requests, plans, s, `could not hand it to ${s.agentId}: ${e?.message ?? e}`, now)
      result.blocked++
    }
    return false
  }

  // A request that waits (on the owner's answer, or on someone else until
  // its due time) is not quiet: no nudge, no block before then (#1661).
  if (waitsUntilDue(r, now)) return false
  // A step whose owner said it waits until a time is not quiet before
  // then; after it, the stall time counts from that time (#1764).
  if (s.waitUntil !== null && now < s.waitUntil) return false
  const stallMinutes = nudgeAfterMinutes(s, s.stallMinutes ?? settings.stallMinutes)
  // A run of the step's agent on this request, live or just ended, is not
  // quiet (#2891): its nudge would only start a same-work run beside it.
  const ranAt = deps.runActivity?.(s.agentId, r.id) ?? 0
  const quietSince = Math.max(s.updatedAt, s.dispatchedAt, s.lastNudgeAt ?? 0, s.waitUntil ?? 0, ranAt)
  if (now - quietSince < stallMinutes * MINUTE) return false
  if (s.nudges >= settings.maxNudges) {
    blockStep(requests, plans, s, `no progress after ${s.nudges} nudge${s.nudges === 1 ? "" : "s"}`, now)
    result.blocked++
    return false
  }
  if (!deps.tellAgent) return false
  const nudge = s.nudges + 1
  plans.updateStep(r.id, s.idx, { nudges: nudge, lastNudgeAt: now, backoff: s.backoff + 1 })
  const quietMinutes = (now - quietSince) / MINUTE
  try {
    const held = await deps.tellAgent(s.agentId, nudgeText(r, steps, s, quietMinutes, nudge, settings.maxNudges), r, s, "plan-nudge")
    // It only replaced a nudge still waiting for the agent's next run
    // (#2891): nothing new reached the agent, so it does not count toward
    // the block. The stall time counts from now. A new held line counts:
    // the agent reads it.
    if (held === "merged") {
      plans.updateStep(r.id, s.idx, { nudges: s.nudges, backoff: s.backoff })
      plans.event(r.id, s.idx, "nudge-held", `${s.agentId}: kept for its next run, quiet ${Math.round(quietMinutes)} min`, now)
      return false
    }
    plans.event(r.id, s.idx, "nudged", `${s.agentId}, nudge ${nudge} of ${settings.maxNudges}, quiet ${Math.round(quietMinutes)} min`, now)
    // The plan is followed: the request is not quiet.
    requests.touch(r.id, now)
    result.nudged++
    log(`[plans] ${r.id} step ${s.idx}: nudged ${s.agentId} (${nudge}/${settings.maxNudges})`)
  } catch (e: any) {
    plans.event(r.id, s.idx, "nudge-failed", `${s.agentId}: ${e?.message ?? e}`, now)
  }
  return false
}

async function followPlan(deps: PlanSweepDeps, plan: PlanRecord, now: number, result: PlanSweepResult): Promise<void> {
  const { plans, requests } = deps
  const r = requests.get(plan.requestId)
  if (!r || CLOSED_STATES.includes(r.state as any)) {
    if (plans.finish(plan.requestId, "closed", now)) plans.event(plan.requestId, null, "closed", `request ${r ? r.state : "deleted"}`, now)
    return
  }
  await tellReassigned(deps, r, now)
  settleApprovals(deps, r, plans.steps(r.id), now)
  // Every step whose dependencies are finished is advanced, once per check
  // (#2150). advance() returns true when it finished the step, which may
  // free others, so the steps are read again.
  const visited = new Set<number>()
  for (let guard = 0; guard <= 2 * plans.steps(r.id).length; guard++) {
    const steps = plans.steps(r.id)
    if (steps.every(isFinished)) {
      // Read again: advance() awaited, so `r` may be stale (#2047 review B3).
      const fresh = requests.get(r.id)
      if (!fresh || CLOSED_STATES.includes(fresh.state as any)) {
        if (plans.finish(r.id, "closed", now)) plans.event(r.id, null, "closed", `request ${fresh ? fresh.state : "deleted"}`, now)
        return
      }
      const evidence = planEvidence(steps)
      const judged = judgePlanClose(deps, fresh, evidence, now)
      // Not answered yet: the close waits for a later sweep (review B2).
      if (!judged.ready) return
      const v = judged.v
      if (v?.verdict === "mismatch" && deps.beforeClose?.mode === "block") {
        holdPlan(deps, fresh, v, now)
        return
      }
      if (plans.finish(r.id, "done", now)) {
        plans.event(r.id, null, "finished", `${steps.length} steps`, now)
        if (!requests.close(r.id, "done", evidence, now, null, PLAN_BY)) {
          // A standing order is closed by its owner alone: the plan ends.
          deps.log(`[plans] ${r.id}: every step finished; the request stays ${requests.get(r.id)?.state ?? "deleted"}`)
          return
        }
        if (v) {
          deps.beforeClose?.keep?.(r.id, v, now)
          if (v.verdict === "mismatch") {
            plans.event(r.id, null, "owner-words-warn", uncoveredText(v), now)
            deps.log(`[plans] ${r.id}: owner-words before close (warn): ${v.why}`)
          }
        }
        result.finished++
        deps.log(`[plans] ${r.id}: every step finished`)
      }
      return
    }
    const next = steps.find((s) => !isFinished(s) && !visited.has(s.idx) && unmetDeps(steps, s).length === 0)
    if (!next) return
    visited.add(next.idx)
    await advance(deps, r, steps, next, now, result)
  }
}

/** The owner-words judge on a plan's close, before it is written (#2047).
 *  Never awaited inside the sweep (review B2): the first sweep starts it,
 *  a later one reads its verdict. v null: off, or no answer (the close goes
 *  through as before). The judge keeps its verdict per prompt, so a held
 *  plan costs one call. */
function judgePlanClose(deps: PlanSweepDeps, r: RequestRecord, evidence: string, now: number): { ready: true; v: OwnerVerdict | null } | { ready: false } {
  const ctx = deps.beforeClose
  if (!ctx || ctx.mode === "off" || !ctx.judgeLater) return { ready: true, v: null }
  const record = closingRecord(deps.requests, r.id, PLAN_BY, evidence, now)
  if (!record) return { ready: true, v: null }
  try {
    return ctx.judgeLater(record, ctx.seconds * 1000)
  } catch (e: any) {
    deps.log(`[plans] ${r.id}: owner-words before close failed, closing: ${e?.message ?? e}`)
    return { ready: true, v: null }
  }
}

export const PLAN_HELD = "Every step finished, but the close is held"

/** Block mode: a plan whose close does not do what the owner asked is not
 *  finished. The request needs attention, so the requests check tells the
 *  owner once and it shows on their cards (Hakim's review of #2047: a held
 *  plan never sits unseen), and its agent is woken once. Held again on the
 *  same evidence: nothing new. */
function holdPlan(deps: PlanSweepDeps, r: RequestRecord, v: OwnerVerdict, now: number): void {
  const { plans, requests } = deps
  const reason = `${PLAN_HELD}: the proof does not show ${uncoveredText(v)}`
  if (plans.events(r.id, 50).some((e) => e.kind === "owner-words-held" && e.detail === reason)) return
  plans.event(r.id, null, "owner-words-held", reason, now)
  if (!requests.needsAttention(r.id, reason, now) && requests.get(r.id)?.state === "needs_attention") requests.markNotified(r.id, null)
  deps.log(`[plans] ${r.id}: owner-words before close (block) held the close: ${v.why}`)
  if (!deps.tellAgent) return
  const last = plans.steps(r.id).at(-1)
  if (!last) return
  const text = [
    `[agentx:request-held id=${r.id}] Every step of your tracked plan finished, but the close is held: the owner-words check finds it does not do what the owner asked.`,
    "",
    `Why: ${v.why || "the close does not match the owner's words"}`,
    ...(v.uncovered.length ? [`Not shown by the proof: ${v.uncovered.join("; ")}`] : []),
    "",
    "Do what is still missing now. Do not repeat an outside action you already took: check first.",
    `When it is really done, close it with agentx_request {action:"done", id:"${r.id}"${workHint(r)}, evidence:"<link>", proofs:[{deliverable:<number>, link:"<url>"}]}. The owner sees it as needing attention until then.`,
  ].join("\n")
  deps.tellAgent(r.agentId, text, r, last, "owner-words").catch((e: any) => plans.event(r.id, null, "owner-words-wake-failed", `${r.agentId}: ${e?.message ?? e}`, now))
}

/** Step 5: one summary per finished plan. */
async function tellFinished(deps: PlanSweepDeps, now: number): Promise<void> {
  const { plans, requests, log } = deps
  for (const plan of plans.awaitingSummary()) {
    plans.markNotified(plan.requestId, now)
    const r = requests.get(plan.requestId)
    if (!r || !deps.notify) continue
    try {
      await deps.notify(`Plan finished: ${cardWords(r, 80).headline}`, summaryText(r, plans.steps(r.id)), r)
      plans.event(r.id, null, "owner-told", "finished", now)
    } catch (e: any) {
      plans.markNotified(plan.requestId, null)
      log(`[plans] couldn't send the summary of ${r.id}, will try again: ${e?.message ?? e}`)
    }
  }
}

export async function runPlansSweep(deps: PlanSweepDeps): Promise<PlanSweepResult> {
  const now = deps.now ?? Date.now()
  const result: PlanSweepResult = { dispatched: 0, nudged: 0, sent: 0, blocked: 0, finished: 0 }
  if (!deps.settings.enabled) return result
  try {
    for (const plan of deps.plans.listActive()) {
      try {
        await followPlan(deps, plan, now, result)
      } catch (e: any) {
        deps.log(`[plans] ${plan.requestId} failed: ${e?.message ?? e}`)
      }
    }
  } catch (e: any) {
    deps.log(`[plans] check failed: ${e?.message ?? e}`)
  }
  try { await tellFinished(deps, now) } catch (e: any) { deps.log(`[plans] summaries failed: ${e?.message ?? e}`) }
  return result
}
