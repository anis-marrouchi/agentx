// What the daemon sends, turned into the agent components' input (#2755
// wave 1). With types.ts, the only file that changes if the input becomes
// the AI SDK's UIMessage parts (decision 2 on the issue). The components
// never fetch; a page reads its data and passes it through here.
import type { ApprovalPart, PartProof, PartState, PlanStepPart } from "./types"

/** A plan step's daemon state (StepState in src/requests/plan-store.ts) as the one state set. */
export function stepPartState(state: string): PartState {
  switch (state) {
    case "done": return "done"
    case "active": return "running"
    case "blocked": return "waiting"
    case "skipped": return "skipped"
    default: return "pending"
  }
}

/** A proof: a web link opens, anything else is shown as text. */
export function proofPart(evidence: string | null | undefined): PartProof | null {
  if (!evidence) return null
  return /^https?:\/\//.test(evidence) ? { href: evidence, text: "Proof" } : { href: null, text: evidence }
}

/** The parts of a plan step (task-data TaskPlanStep) the plan reads. */
export interface PlanStepLike { idx: number; name: string; agentId: string; state: string; doneWhen: string; evidence: string | null; note: string | null }

/** A request's plan, with each owner by display name. */
export function planParts(plan: PlanStepLike[], nameOf: (agentId: string) => string): PlanStepPart[] {
  return plan.map((s) => ({
    id: String(s.idx),
    title: s.name,
    state: stepPartState(s.state),
    owner: s.agentId ? nameOf(s.agentId) : undefined,
    doneWhen: s.doneWhen || undefined,
    note: s.note || undefined,
    proof: proofPart(s.evidence),
  }))
}

/** The parts of an owner card the approval card reads. */
export interface OwnerCardLike { id: string; title: string; ask?: string; recommend?: string; silence?: string }

/** An owner card (wall-api ownerCards) as a question waiting on a person:
 *  what it asks when that is more than its title, what the agent suggests,
 *  and what happens with no answer. */
export function approvalPart(card: OwnerCardLike): ApprovalPart {
  const facts: [string, string][] = []
  if (card.ask && card.ask !== card.title) facts.push(["Asks", card.ask])
  if (card.recommend) facts.push(["Suggests", card.recommend])
  if (card.silence) facts.push(["If no answer", card.silence])
  return { id: card.id, title: card.title, facts }
}
