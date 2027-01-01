import { resolveScheduleCaller } from "@/crons/schedule-tool"
import { workHint } from "./work-hint.js"
import { callerHeaders } from "@/calls/service"
import { awaitingQa, describeQa } from "./qa"
import { NO_PROJECT } from "./project"
import type { GoalSummary } from "./goals"
import { describeGoalCheck, type GoalRecord } from "./goal-store"
import { describeFlow } from "./flow"
import { describeThread } from "./thread-store"
import { waitsText } from "./plan-store"
import { describeDue } from "./due-times"
import { doerOf, dueWords } from "./due-words"
import { warnText } from "./before-close"

// --- Agent-facing `agentx_request` tool (#356) ---
//
// Lets an agent say what it is doing with the owner's request, so the
// request stays visible until it is closed:
//   accept   I am taking this on; keep it open after this turn. With
//            `steps` (two or more): a tracked plan the daemon follows (#788).
//            `work` and `estimateMinutes` say what it is: code work or a
//            long estimate is refused without steps (#1048). `goal`
//            names the goal it serves (#1168)
//   step     report on one step of a plan: progress, done, blocked; or reassign it
//   wait     the next step is the owner's answer to this question
//   done     finished, with a link to the evidence, or a typed proof
//            (link, test, output, check; #1138 D). On a loop with a
//            closeWhen the daemon runs its check first (#1039). A promise
//            closed with a proof leaves a dated wiki fact
//   decline  I will not do it, with the reason. reasonKind "superseded"
//            with a link: newer work or a later word of the owner
//            replaced it (#2082)
//   promise  I owe someone something (owedTo, text, due, closeWhen):
//            an open loop of its own, listed with the open requests
//   describe what it is (headline) and what is needed from the owner
//            (need), for every card, push and Desk line (#1126). accept,
//            wait and promise take the two as well
//   qa       a QA verdict on a request (#1188): block, risk or pass, with
//            a note. accept, wait, promise and describe take needsQa to
//            ask for one
//   list     what is still open
//   goals    every goal requests name: progress and cost (#1168)
//   goal     one goal record (#1568): goalAction show (default), create
//            (goal {id, title}, doneWhen, check), close (evidence) or
//            drop (reason). A goal with a check closes by itself when it
//            is met; a cron that names it stops running then
//   flow     the daily flow rate: today's, then one line per day (#1542)
//   standing a standing order: "every day/week" work. Names
//            the number that proves each period (number, its rhythm,
//            optional cron). Its agent can no longer close it: only the
//            owner ends it
//   project  the project a request belongs to (#2587): its key, or
//            "none" for No project. Any agent may move any request
// It talks to the daemon's /requests endpoints. Dropping a request is the
// owner's alone; there is no action for it here.

export interface RequestToolDeps {
  daemonUrl: string
  fetch?: typeof fetch
  env?: NodeJS.ProcessEnv
}

/** A done on a loop with a check waits for it: the slowest is an issue
 *  check, three forge calls of up to 10 s each. */
export const DONE_TIMEOUT_MS = 45_000

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "")

const STATE_WORDS: Record<string, string> = {
  in_progress: "in progress",
  waiting_owner: "waiting on the owner",
  waiting_other: "waiting on another agent",
  needs_attention: "needs attention",
}

/** A loop check's state in words; the two "met but open" ones (#692). */
const VERIFY_WORDS: Record<string, string> = {
  held: "met, held: the owner found this result does not match their words",
  proof_missing: "met, waits for a proof link per item",
}

/** What the owner's words ask for, numbered, and the items with a link
 *  (close-proof.ts, #692). Empty when not read or only one. */
export function describeDeliverables(r: any): string {
  const list: unknown = r?.deliverables
  if (!Array.isArray(list) || list.length < 2) return ""
  const proofs: Array<{ deliverable: string }> = Array.isArray(r.deliverableProofs) ? r.deliverableProofs : []
  const has = (name: string, i: number) => proofs.some((p) => p.deliverable.toLowerCase() === name.toLowerCase() || p.deliverable === String(i + 1))
  return ` Deliverables: ${list.map((n: string, i: number) => `${i + 1}. ${n}${has(n, i) ? " (linked)" : ""}`).join("; ")}.`
}

/** The proof links kept per deliverable, after a close (#1943): a met
 *  check's evidence names only the check, so the agent sees its links
 *  were kept for the close reviewer too. */
export function describeProofLinks(r: any): string {
  const proofs: Array<{ deliverable: string; link: string }> = Array.isArray(r?.deliverableProofs) ? r.deliverableProofs : []
  if (!proofs.length) return ""
  return ` Proof links kept for the close reviewer: ${proofs.map((p) => `${p.deliverable}: ${p.link}`).join("; ")}.`
}

const whenUtc = (at: number) => `${new Date(at).toISOString().slice(0, 16).replace("T", " ")} UTC`
const capital = (s: string) => s[0].toUpperCase() + s.slice(1)

/** One line per open request, oldest first. */
export function describeOpen(items: any[]): string {
  if (!items.length) return "No open requests."
  return items.map((r) => {
    const when = new Date(r.createdAt).toISOString().slice(0, 16).replace("T", " ")
    const extra = r.state === "waiting_owner" && r.question ? ` Question: ${r.question}`
      : r.state === "needs_attention" && r.attentionReason ? ` ${r.attentionReason}` : ""
    const words = String(r.text).replace(/\s+/g, " ").trim()
    const loop = [
      r.promise && r.owedTo ? ` Promised to ${r.owedTo}.` : "",
      r.dueAt || r.promise ? ` ${capital(dueWords(r, whenUtc))}.` : "",
      r.closeWhen ? ` Closes on its check (${r.closeWhen.kind})${r.verifyState ? `: ${VERIFY_WORDS[r.verifyState] ?? r.verifyState}` : ""}.` : "",
      describeDeliverables(r),
      awaitingQa(r) ? " Awaiting QA." : r.qa ? ` QA: ${describeQa(r.qa)}.` : "",
      r.goal ? ` Goal: ${r.goal.title} (${r.goal.id}).` : "",
      r.project ? ` Project: ${r.project}.` : "",
    ].join("")
    return `- ${r.id} [${STATE_WORDS[r.state] ?? r.state}] ${when} UTC, ${r.channel}, ${r.agentId}: ${words.length > 160 ? `${words.slice(0, 159)}…` : words}.${extra}${loop}`
  }).join("\n")
}

/** Dollars, to the cent; under a cent, to the tenth of one. */
export function usd(n: number): string {
  return `$${n > 0 && n < 0.01 ? n.toFixed(3) : n.toFixed(2)}`
}

/** One line per goal, most recently active first (#1168). */
export function describeGoals(goals: GoalSummary[], records: GoalRecord[] = []): string {
  if (!goals.length) return "No request names a goal."
  const byId = new Map(records.map((g) => [g.id, g]))
  return goals.map((g) => {
    const far = g.progress === null ? "nothing open or done" : `${Math.round(g.progress * 100)}% done`
    const unpriced = g.unpriced ? `, ${g.unpriced} of ${g.runs} runs without a cost` : ""
    const rec = byId.get(g.id)
    const state = rec ? ` [${rec.state}${rec.ownerAgent ? `, owner ${rec.ownerAgent}` : ""}]` : ""
    return `- ${g.id} "${rec?.title ?? g.title}"${state}: ${g.open} open, ${g.done} done${g.dropped ? `, ${g.dropped} declined or dropped` : ""} (${far}). Cost ${usd(g.costUsd)}${unpriced}.`
  }).join("\n")
}

/** One goal record in a line (#1568). */
export function describeGoalRecord(g: GoalRecord): string {
  const check = g.check ? ` Check: ${describeGoalCheck(g.check)}${g.lastCheck ? ` (last: ${g.lastCheck})` : ""}.` : ""
  const closed = g.state !== "active" && g.evidence ? ` Closed: ${g.evidence}.` : ""
  return `${g.id} "${g.title}" [${g.state}${g.ownerAgent ? `, owner ${g.ownerAgent}` : ""}].${g.doneWhen ? ` Done when: ${g.doneWhen}.` : ""}${check}${closed}`
}

async function goalTool(args: Record<string, unknown>, deps: RequestToolDeps, base: string, doFetch: typeof fetch): Promise<string> {
  const op = (str(args.goalAction) || "show").toLowerCase()
  const goalArg = args.goal && typeof args.goal === "object" ? args.goal as Record<string, unknown> : null
  const id = str(args.id) || str(goalArg?.id)
  if (op === "show") {
    if (!id) return "Error: show needs id: the goal's id (goals lists them)."
    const res = await doFetch(`${base}/requests/goals/${encodeURIComponent(id)}`, { signal: AbortSignal.timeout(10_000) })
    const data = await res.json().catch(() => ({})) as any
    if (!res.ok) return `Error: ${data?.error || `HTTP ${res.status}`}`
    const s = data.summary as GoalSummary | null
    return [
      data.goal ? describeGoalRecord(data.goal) : `${id} has no record yet: it is a label on its requests. Make one with goalAction create.`,
      s ? `Requests: ${s.open} open, ${s.done} done${s.dropped ? `, ${s.dropped} declined or dropped` : ""}. Cost ${usd(s.costUsd)}.` : "No request names it yet.",
    ].join("\n")
  }
  const env = deps.env ?? process.env
  const caller = resolveScheduleCaller(args, env)
  if (!caller) return "Error: couldn't tell which agent you are. Pass callerAgentId."
  const res = await doFetch(`${base}/requests/goals`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...callerHeaders(env) },
    body: JSON.stringify({
      action: op, agentId: caller.agentId, id, goal: args.goal, doneWhen: args.doneWhen,
      check: args.check ?? args.closeWhen, evidence: args.evidence, reason: args.reason,
    }),
    signal: AbortSignal.timeout(10_000),
  })
  const data = await res.json().catch(() => ({})) as any
  if (!res.ok) return `Error: ${data?.error || `HTTP ${res.status}`}`
  const g = data.goal as GoalRecord
  if (op === "create") {
    return `Goal ${res.status === 201 ? "made" : "updated"}: ${describeGoalRecord(g)}${g.check ? " The daemon runs its check and closes it when it is met." : ` Close it with {action:"goal", goalAction:"close", id:"${g.id}", evidence:"<link>"} when it is reached.`} A cron with goal "${g.id}" stops running once it is closed.`
  }
  return `Goal ${g.id} is ${g.state}. Crons that name it no longer run.`
}

/** One line per plan step. */
export function describeSteps(steps: any[]): string[] {
  return (steps ?? []).map((s) => `${s.idx}. ${s.name} (${s.agentId}, ${s.kind}) [${s.state}]${s.dependsOn ? ` after: ${s.dependsOn.join(", ") || "nothing"}` : ""}${s.proofSchema ? ` proof: ${s.proofSchema}` : ""}${s.needsApproval ? ` approval: ${s.approval}` : ""}${waitsText(s)}`)
}

/** Returns the text the agent sees. Every refusal is text, never a throw. */
export async function runRequestTool(args: Record<string, unknown>, deps: RequestToolDeps): Promise<string> {
  const doFetch = deps.fetch ?? fetch
  const base = deps.daemonUrl.replace(/\/$/, "")
  const action = (str(args.action) || "list").toLowerCase()

  try {
    if (action === "goals") {
      const res = await doFetch(`${base}/requests/goals`, { signal: AbortSignal.timeout(10_000) })
      const data = await res.json().catch(() => ({})) as any
      if (!res.ok) return `Error: ${data?.error || `HTTP ${res.status}`}`
      const records: GoalRecord[] = data.records ?? []
      const named = new Set((data.goals ?? []).map((g: GoalSummary) => g.id))
      const bare = records.filter((g) => !named.has(g.id))
      return [
        `${data.count} goal${data.count === 1 ? "" : "s"}, most recently active first.\n${describeGoals(data.goals ?? [], records)}`,
        ...(bare.length ? ["Goal records no request names yet:", ...bare.map((g) => `- ${describeGoalRecord(g)}`)] : []),
      ].join("\n")
    }

    if (action === "goal") return await goalTool(args, deps, base, doFetch)

    // A request's thread after the last id read (#2150).
    if (action === "read") {
      const id = str(args.id)
      if (!id) return "Error: read needs the request id (id)."
      const after = typeof args.after === "number" && args.after >= 0 ? Math.floor(args.after) : 0
      const res = await doFetch(`${base}/requests/${encodeURIComponent(id)}/thread?after=${after}`, { signal: AbortSignal.timeout(10_000) })
      const data = await res.json().catch(() => ({})) as any
      if (!res.ok) return `Error: ${data?.error || `HTTP ${res.status}`}`
      return describeThread(id, after, data.items ?? [])
    }

    if (action === "flow") {
      const days = typeof args.days === "number" ? `?days=${Math.floor(args.days)}` : ""
      const res = await doFetch(`${base}/requests/flow${days}`, { signal: AbortSignal.timeout(10_000) })
      const data = await res.json().catch(() => ({})) as any
      if (!res.ok) return `Error: ${data?.error || `HTTP ${res.status}`}`
      if (!data.enabled) return "Requests are turned off on this node (requests.enabled), so nothing is recorded."
      return describeFlow(data)
    }

    if (action === "list") {
      const res = await doFetch(`${base}/requests`, { signal: AbortSignal.timeout(10_000) })
      const data = await res.json().catch(() => ({})) as any
      if (!res.ok) return `Error: ${data?.error || `HTTP ${res.status}`}`
      if (!data.enabled) return "Requests are turned off on this node (requests.enabled), so nothing is recorded."
      return `${data.count} open request${data.count === 1 ? "" : "s"}, oldest first.\n${describeOpen(data.items ?? [])}`
    }

    const env = deps.env ?? process.env
    const caller = resolveScheduleCaller(args, env)
    if (!caller) return "Error: couldn't tell which agent you are. Pass callerAgentId."
    const res = await doFetch(`${base}/requests`, {
      method: "POST",
      // The headers name this run: the daemon refuses a write that does
      // not come from a running turn of the agent.
      headers: { "Content-Type": "application/json", ...callerHeaders(env) },
      body: JSON.stringify({
        action, agentId: caller.agentId,
        id: args.id, question: args.question, evidence: args.evidence, proof: args.proof, proofs: args.proofs, reason: args.reason,
        reasonKind: args.reasonKind, link: args.link,
        steps: args.steps, work: args.work, estimateMinutes: args.estimateMinutes, step: args.step, status: args.status, note: args.note, waitUntil: args.waitUntil, reassign: args.reassign, home: args.home,
        owedTo: args.owedTo, text: args.text, due: args.due, closeWhen: args.closeWhen,
        priority: args.priority, dueSource: args.dueSource, makeRoom: args.makeRoom,
        headline: args.headline, need: args.need, needsQa: args.needsQa, verdict: args.verdict, goal: args.goal,
        number: args.number, cron: args.cron, rhythm: args.rhythm,
        // Sent only when given: a missing project must reach the daemon's
        // 400, not quietly move the request to No project.
        ...(action === "project" && args.project !== undefined ? { project: args.project } : {}),
      }),
      // A step done with a proof waits for its check too (#2150).
      signal: AbortSignal.timeout(action === "done" || (action === "step" && args.proof) ? DONE_TIMEOUT_MS : 10_000),
    })
    const data = await res.json().catch(() => ({})) as any
    if (!res.ok) return `Error: ${data?.error || `HTTP ${res.status}`}`
    const r = data.request
    const serves = r.goal ? ` It serves the goal "${r.goal.title}" (${r.goal.id}).` : ""
    // The due time the daemon gave from the queue (#1909).
    const due = (data.due ? `\n${describeDue(data.due)}${data.due.queued ? "" : " Tell the requester this time."}` : "") +
      // Someone else's time never replaces the doer's (#3340).
      (data.keptGuess ? `\nThe time you gave is kept in the history as a guess: ${doerOf(r)} owes this and has set their own, which stands.` : "")
    if (action === "accept" && data.plan) {
      return [
        `Request ${r.id} is open with a plan of ${data.steps.length} steps.${serves} The daemon hands each step to its agent once the steps it depends on are finished (in order, unless a step has depends_on), nudges a step that goes quiet, and tells the owner when it is finished or blocked.`,
        ...describeSteps(data.steps),
        `Steps the owner approves get a decision card now; an approved message is sent by the daemon itself. Report your own steps with {action:"step", id:"${r.id}", step:<n>, status:"progress"|"done"|"blocked"}.`,
      ].join("\n") + due
    }
    if (action === "step" && typeof data.proofsAdded === "number") {
      return `${data.proofsAdded} proof link${data.proofsAdded === 1 ? "" : "s"} kept on ${r.id}.${describeDeliverables(r)}`
    }
    if (action === "step" && typeof data.reassigned === "number") {
      return [`Step ${data.reassigned} now belongs to ${args.reassign}; its old agent is told at the next plan check. Plan of ${r.id}:`, ...describeSteps(data.steps)].join("\n")
    }
    if (action === "step") return [`Step reported. Plan of ${r.id}:`, ...describeSteps(data.steps)].join("\n")
    if (action === "qa") return `Verdict recorded on ${r.id}: ${describeQa(r.qa)}. It shows on the request's card; nobody is told.`
    if (action === "project") return `Request ${r.id} is now under ${r.project ? `project ${r.project}` : `"${NO_PROJECT}"`}.`
    if (action === "describe") return `Request ${r.id} now reads "${r.headline ?? "(no headline)"}" on the owner's cards. Needed from them: ${r.need ?? "what follows from where it stands"}.`
    if (action === "accept") return `Request ${r.id} is open and in progress.${serves} Close it with done (and a link to the evidence) or decline (and the reason); it stays on the owner's list until then.${due}`
    if (action === "wait") return `Request ${r.id} is waiting on the owner with your question. Ask them the question now, once.`
    if (action === "promise" && data.reused) {
      // This run follows an open loop (#2079): it was moved on, not doubled.
      return `No new promise: this run follows ${r.id}, so ${r.id} was updated instead: ` +
        `${dueWords(r, whenUtc)}. ` +
        `Close it with {action:"done", id:"${r.id}"${workHint(r)}, evidence:"<link>"} when it is kept.` + due
    }
    if (action === "promise") {
      return `Promise ${r.id} is open, owed to ${r.owedTo}, ${dueWords(r, whenUtc)}. ` +
        (r.closeWhen ? "The daemon checks its evidence and closes it once the check is met." : `Close it with {action:"done", id:"${r.id}"${workHint(r)}, evidence:"<link>"} when it is kept.`) + due
    }
    if (action === "done" && data.verify === "reading") {
      return `Request ${r.id} stays open: ${data.detail}. Say done again in a minute.`
    }
    if (action === "done" && data.verify === "unverified") {
      return `Request ${r.id} stays open: its check could not say whether it is finished (${data.detail}). It is marked unverified; the daemon checks again, and the owner can close it by hand.`
    }
    if (action === "standing") {
      const s = r.standing
      return `Request ${r.id} is a standing order now (${s?.rhythm}, proved by number "${s?.numberId}"${s?.cronId ? `, run by cron ${s.cronId}` : ""}). ` +
        "It stays open: only the owner ends it. Each period, record its number with agentx_numbers."
    }
    if (action === "done") {
      const fact = r.factId ? ` It left fact ${r.factId} in the wiki (agentx wiki facts show ${r.factId}).` : ""
      // The owner-words check before the close, warn mode (#2047).
      const ow = data.ownerWords
      const warn = ow ? `\n${warnText({ why: ow.why ?? "", uncovered: ow.uncovered ?? [], reopens: ow.reopens !== false })}` : ""
      return `Request ${r.id} is closed as done${data.verified ? " (its check was met)" : ""}. Evidence: ${r.evidence}${describeProofLinks(r)}${fact}${warn}`
    }
    if (r.closeKind === "superseded" && r.proof?.value) {
      return `Request ${r.id} is closed as declined, superseded by ${r.proof.value}. Reason: ${r.closeReason}`
    }
    return `Request ${r.id} is closed as declined. Reason: ${r.closeReason}`
  } catch (e: any) {
    return `Error: couldn't reach the daemon (${e?.message ?? e}).`
  }
}
