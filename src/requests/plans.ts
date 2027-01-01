import type { RequestRecord } from "./store"
import { CHOICE_LIMITS } from "@/approvals/choices"
import { STEP_TEXT_MAX, type NewStep, type PlanStep } from "./plan-store"
import { goalLine } from "./goals"
import { PROOF_SCHEMAS, isProofSchema } from "./proof-schemas"
import { planWithoutOutcome } from "./outcome"
import { describeCount, parseCountSpec, readCountSpec } from "./checkers/count"

// --- What a plan is made of, and what each party is told (#788) ---
//
// Validation of the steps an agent sends with `accept`, and the words of
// every turn and notice the plan check sends. No I/O here.

export interface PlanSettings {
  /** Plans are recorded and followed. Needs requests.enabled as well. */
  enabled: boolean
  /** A step with no progress for this long gets a nudge. */
  stallMinutes: number
  /** Nudges per step before it counts as blocked and the owner is told. */
  maxNudges: number
  /** Step kinds the owner approves once, when the plan is made. */
  approveKinds: string[]
  /** Agents that may not open a plan. */
  disabledAgents: string[]
  /** Kinds of work that need a plan before they start (#1048). */
  requireForWork: string[]
  /** Work estimated over this many minutes needs a plan. 0: off. */
  requireOverMinutes: number
  /** Start the next turn on a step when one ends with progress (#1568). */
  continue?: ContinueSettings
}

export interface ContinueSettings {
  enabled: boolean
  /** Only plans of these request or goal ids. Empty: every plan. */
  only: string[]
  /** Turns started on their own, per goal per day, before the owner is told. */
  maxTurnsPerDay: number
  /** What those turns may cost, per goal per day, in USD. */
  maxCostUsdPerDay: number
}


export const DEFAULT_CONTINUE_SETTINGS: ContinueSettings = {
  enabled: false, only: [], maxTurnsPerDay: 10, maxCostUsdPerDay: 5,
}

export const DEFAULT_PLAN_SETTINGS: PlanSettings = {
  enabled: true, stallMinutes: 30, maxNudges: 3, approveKinds: ["message"], disabledAgents: [],
  requireForWork: ["code"], requireOverMinutes: 30, continue: DEFAULT_CONTINUE_SETTINGS,
}

/** The kind the daemon carries out itself: it sends the message. */
export const MESSAGE_KIND = "message"
export const MIN_STEPS = 2
export const MAX_STEPS = 20
const NAME_MAX = 120
const KIND_RE = /^[a-z][a-z0-9_-]{0,30}$/

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "")

/** Plans are off for this agent, or everywhere. */
export function plansOffFor(settings: PlanSettings, agentId: string): string | null {
  if (!settings.enabled) return "Plans are turned off on this node (requests.plans.enabled)."
  if (settings.disabledAgents.includes(agentId)) return `Plans are turned off for ${agentId} (requests.plans.disabledAgents).`
  return null
}

/** What an agent says about the work when it accepts a request: its
 *  kind (code, research…) and how long it expects it to take. */
export interface WorkDeclaration {
  work?: string
  estimateMinutes?: number
}

/** The optional `work` and `estimateMinutes` of accept. A string when
 *  one is malformed. */
export function parseWork(input: Record<string, unknown>): WorkDeclaration | string {
  const out: WorkDeclaration = {}
  if (input.work !== undefined && input.work !== null && input.work !== "") {
    const work = str(input.work).toLowerCase()
    if (!KIND_RE.test(work)) return `work "${work}" must be a short lower-case word (code, research, writing…)`
    out.work = work
  }
  if (input.estimateMinutes !== undefined && input.estimateMinutes !== null && input.estimateMinutes !== "") {
    const n = Number(input.estimateMinutes)
    if (!Number.isFinite(n) || n < 0) return "estimateMinutes must be a number of minutes, 0 or more"
    out.estimateMinutes = n
  }
  return out
}

/** The plan gate is set for this agent (#1048): some kind of work or an
 *  estimate can need a plan, so an accept must say what the work is. */
export function planGateOn(settings: PlanSettings, agentId: string): boolean {
  if (plansOffFor(settings, agentId)) return false
  const kinds = settings.requireForWork ?? DEFAULT_PLAN_SETTINGS.requireForWork
  const over = settings.requireOverMinutes ?? DEFAULT_PLAN_SETTINGS.requireOverMinutes
  return kinds.length > 0 || over > 0
}

/** The plan gate (#1048): why this work needs a plan before it starts,
 *  or null when it does not. Not every task: only the kinds of work the
 *  owner listed, and work estimated over the threshold. A node or agent
 *  without plans is never gated: it could not make one. */
export function planRequiredFor(settings: PlanSettings, agentId: string, w: WorkDeclaration): string | null {
  if (plansOffFor(settings, agentId)) return null
  const kinds = settings.requireForWork ?? DEFAULT_PLAN_SETTINGS.requireForWork
  const over = settings.requireOverMinutes ?? DEFAULT_PLAN_SETTINGS.requireOverMinutes
  if (w.work && kinds.includes(w.work)) return `${w.work} work needs a plan before it starts`
  if (over > 0 && w.estimateMinutes !== undefined && w.estimateMinutes > over) {
    return `work estimated at ${Math.round(w.estimateMinutes)} minutes (over ${over}) needs a plan before it starts`
  }
  return null
}

/** Check the steps an agent sent. Each needs a name and a "done when"
 *  check; the owner defaults to the agent writing the plan. */
export function parseSteps(
  raw: unknown,
  opts: { createdBy: string; hasAgent: (id: string) => boolean; settings: PlanSettings },
): { ok: true; steps: NewStep[] } | { ok: false; error: string } {
  if (!Array.isArray(raw)) return { ok: false, error: "steps must be a list" }
  if (raw.length < MIN_STEPS) return { ok: false, error: `a plan needs ${MIN_STEPS} or more steps; for one step, accept without steps` }
  if (raw.length > MAX_STEPS) return { ok: false, error: `a plan has at most ${MAX_STEPS} steps` }
  const steps: NewStep[] = []
  for (const [i, item] of raw.entries()) {
    const at = `step ${i + 1}`
    if (!item || typeof item !== "object") return { ok: false, error: `${at} must be an object` }
    const s = item as Record<string, unknown>
    const name = str(s.name)
    if (!name) return { ok: false, error: `${at} needs a name` }
    if (name.length > NAME_MAX) return { ok: false, error: `${at}: name is longer than ${NAME_MAX} characters` }
    const kind = (str(s.kind) || "task").toLowerCase()
    if (!KIND_RE.test(kind)) return { ok: false, error: `${at}: kind "${kind}" must be a short lower-case word (task, deploy, verify, message…)` }
    const agentId = str(s.agent) || opts.createdBy
    if (!opts.hasAgent(agentId)) return { ok: false, error: `${at}: "${agentId}" is not an agent on this node` }
    const step: NewStep = { name, kind, agentId, doneWhen: "", needsApproval: opts.settings.approveKinds.includes(kind) }

    if (kind === MESSAGE_KIND) {
      const message = str(s.message)
      const to = (s.to && typeof s.to === "object" ? s.to : {}) as Record<string, unknown>
      if (!message) return { ok: false, error: `${at}: a message step needs message: the text to send` }
      // It goes on the approval card as its draft.
      if (message.length > CHOICE_LIMITS.draft) return { ok: false, error: `${at}: message is longer than ${CHOICE_LIMITS.draft} characters` }
      if (!str(to.channel) || !str(to.chatId)) return { ok: false, error: `${at}: a message step needs to: {channel, chatId}, where to send it` }
      Object.assign(step, { message, toChannel: str(to.channel), toChat: str(to.chatId), toAccount: str(to.accountId) || null })
      step.doneWhen = str(s.done) || `sent to ${str(to.channel)} chat ${str(to.chatId)}`
    } else {
      step.doneWhen = str(s.done)
      if (!step.doneWhen) return { ok: false, error: `${at} needs done: what proves it is finished` }
    }
    if (step.doneWhen.length > STEP_TEXT_MAX) return { ok: false, error: `${at}: done is longer than ${STEP_TEXT_MAX} characters` }

    if (s.check !== undefined) {
      const check = (s.check && typeof s.check === "object" ? s.check : {}) as Record<string, unknown>
      if (check.count !== undefined) {
        // An open-count check (#1568): "open issues in owner/repo = 0".
        const spec = parseCountSpec((check.count && typeof check.count === "object" ? check.count : {}) as Record<string, unknown>)
        if (typeof spec === "string") return { ok: false, error: `${at}: check.${spec}` }
        step.checkCount = JSON.stringify(spec)
      }
      const url = str(check.url)
      if (url || check.count === undefined) {
        if (!/^https?:\/\/\S+$/i.test(url)) return { ok: false, error: `${at}: check.url must be an http(s) address` }
        step.checkUrl = url
        step.checkContains = str(check.contains) || null
      }
    }
    if (s.stallMinutes !== undefined) {
      const n = Number(s.stallMinutes)
      if (!(n > 0) || n > 7 * 24 * 60) return { ok: false, error: `${at}: stallMinutes must be a positive number of minutes (at most a week)` }
      step.stallMinutes = n
    }
    if (s.depends_on !== undefined) {
      const deps = s.depends_on
      if (!Array.isArray(deps) || !deps.every((d) => Number.isInteger(d) && d >= 1 && d <= i) || new Set(deps).size !== deps.length) {
        return { ok: false, error: `${at}: depends_on must list earlier step numbers (1 to ${i}), each once, got ${JSON.stringify(deps)}` }
      }
      step.dependsOn = deps as number[]
    }
    if (s.proof !== undefined) {
      const id = str(s.proof)
      if (!isProofSchema(id)) return { ok: false, error: `${at}: proof must be one of ${Object.keys(PROOF_SCHEMAS).join(", ")}` }
      // Either would finish the step without the proof.
      if (kind === MESSAGE_KIND || s.check !== undefined) return { ok: false, error: `${at}: a step the daemon finishes itself (a message, or a check) takes no proof` }
      step.proofSchema = id
    }
    steps.push(step)
  }
  // Some step must name what the owner sees (#2467 item 11).
  const blind = planWithoutOutcome(steps)
  if (blind) return { ok: false, error: blind }
  return { ok: true, steps }
}

const clip = (s: string, n: number) => {
  const flat = s.replace(/\s+/g, " ").trim()
  return flat.length > n ? `${flat.slice(0, n - 1)}…` : flat
}

const STATE_WORD: Record<string, string> = {
  pending: "not started", active: "in progress", done: "done", blocked: "blocked", skipped: "skipped",
}

/** One line per step, for agents and notices. */
export function stepLines(steps: PlanStep[]): string[] {
  return steps.map((s) => {
    const extra = s.state === "done" && s.evidence ? `: ${clip(s.evidence, 200)}`
      : (s.state === "blocked" || s.state === "skipped") && s.note ? `: ${clip(s.note, 200)}` : ""
    return `${s.idx}. ${s.name} (${s.agentId}) [${STATE_WORD[s.state] ?? s.state}]${extra}`
  })
}

function reportHow(r: RequestRecord, s: PlanStep): string {
  const schema = s.proofSchema ? PROOF_SCHEMAS[s.proofSchema] : undefined
  return [
    `When it is done, report it with agentx_request: {action:"step", id:"${r.id}", step:${s.idx}, status:"done", ${schema ? `proof:${schema.describe}} (this step takes ${s.proofSchema}).` : `evidence:"<link or proof>"}.`}`,
    `While it is still under way, report status:"progress" with a note, so you are not nudged. If you cannot go on, report status:"blocked" with the reason: the owner is told.`,
  ].join(" ")
}

/** The turn that hands a step to its owner agent. */
export function dispatchText(r: RequestRecord, steps: PlanStep[], s: PlanStep): string {
  return [
    `[agentx:plan-step id=${r.id} step=${s.idx}]`,
    `You own step ${s.idx} of ${steps.length} in the plan for the owner's request ${r.id}: "${s.name}".`,
    "",
    "What the owner asked:",
    clip(r.text, 800),
    "",
    ...goalLine(r.goal),
    `Done when: ${s.doneWhen}`,
    ...(s.checkUrl ? [`The daemon also checks ${s.checkUrl}${s.checkContains ? ` for "${s.checkContains}"` : ""} and marks the step done when it answers.`] : []),
    ...countLines(s),
    "",
    "The plan:",
    ...stepLines(steps),
    "",
    `Do it now. ${reportHow(r, s)}`,
  ].join("\n")
}

function countLines(s: PlanStep): string[] {
  const spec = readCountSpec(s.checkCount)
  if (!spec) return []
  return [`The daemon counts ${describeCount(spec)} and marks the step done when it is met${s.lastCount !== null ? ` (last count: ${s.lastCount})` : ""}.`]
}

/** The turn the daemon starts on its own when the last one on the step
 *  ended with progress (#1568). */
export function continueText(r: RequestRecord, steps: PlanStep[], s: PlanStep, moved: string, turn: number, max: number): string {
  return [
    `[agentx:plan-continue id=${r.id} step=${s.idx}]`,
    `Your last turn on step ${s.idx} of the plan for request ${r.id}, "${s.name}", moved it on (${moved}). The daemon starts this turn so the work goes on without waiting for a nudge. Continue turn ${turn} of at most ${max} today.`,
    `Done when: ${s.doneWhen}`,
    ...countLines(s),
    "",
    "The plan:",
    ...stepLines(steps),
    "",
    `Go on with the next piece of work now, in this turn. Work you leave running in the background is not seen as progress. ${reportHow(r, s)}`,
  ].join("\n")
}

/** The turn that nudges a step that went quiet. */
export function nudgeText(r: RequestRecord, steps: PlanStep[], s: PlanStep, minutes: number, nudge: number, max: number): string {
  return [
    `[agentx:plan-nudge id=${r.id} step=${s.idx}]`,
    `Step ${s.idx} of the plan for request ${r.id}, "${s.name}", has had no progress for ${Math.round(minutes)} minutes. This is nudge ${nudge} of ${max}; after that the owner is told it is blocked.`,
    `Done when: ${s.doneWhen}`,
    "",
    "The plan:",
    ...stepLines(steps),
    "",
    `Go on with it now. ${reportHow(r, s)}`,
  ].join("\n")
}

/** The owner's notice for a blocked step. */
export function blockedText(r: RequestRecord, steps: PlanStep[], s: PlanStep): string {
  return [
    `Step ${s.idx} of ${steps.length}, "${s.name}" (${s.agentId}), is blocked: ${clip(s.note ?? "no reason given", 300)}`,
    `You said: ${clip(r.text, 240)}`,
    ...stepLines(steps),
    `To go on: answer the agent, or run \`agentx requests step ${r.id} ${s.idx} --retry\` (or --skip).`,
  ].join("\n")
}

/** The owner's one notice when every step is finished. */
export function summaryText(r: RequestRecord, steps: PlanStep[]): string {
  return [
    `Done: every step ${r.agentId} planned is finished.`,
    ...stepLines(steps),
    `You said (${r.channel}): ${clip(r.text, 240)}`,
  ].join("\n")
}

/** A step's evidence, cut short, with the first picture or recording it
 *  names kept: the cut used to drop it, so the close showed the version
 *  answer and not the screenshot (#2467 item 11). */
function stepEvidence(evidence: string): string {
  const cut = clip(evidence, 120)
  const seen = evidence.match(/(?:https?:\/\/|[~/])[^\s"'<>()]+\.(?:png|jpe?g|webp|gif|mp4|mov|webm)\b/i)?.[0]
  return seen && !cut.includes(seen) ? `${cut} (seen: ${seen})` : cut
}

/** What a finished request is closed with. */
export function planEvidence(steps: PlanStep[]): string {
  const done = steps.filter((s) => s.state === "done" && s.evidence).map((s) => `${s.idx}. ${stepEvidence(s.evidence!)}`)
  return done.length ? `Plan finished. ${done.join(" · ")}` : "Plan finished."
}

/** The approval card's question and draft for a step. */
export function approvalCardInput(r: RequestRecord, s: PlanStep): { title: string; ask: string; recommend: string; draft?: string; context: string } {
  const isMessage = s.kind === MESSAGE_KIND && s.message
  return {
    title: clip(`Plan step ${s.idx}: ${s.name}`, 120),
    ask: clip(isMessage
      ? `Send this to ${s.toChannel} chat ${s.toChat} as soon as the earlier steps are done, without asking you again?`
      : `Let ${s.agentId} do "${s.name}" when its turn in the plan comes, without asking you again?`, 300),
    recommend: "Yes, if it is right: approve it now so the plan does not stop for you later. Edit the text first if needed.",
    ...(isMessage ? { draft: s.message! } : {}),
    context: clip(`Request ${r.id} to ${r.agentId}: ${r.text}`, 600),
  }
}
