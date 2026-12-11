import { cardsAwaitingAgentNotice, expireCards, markAgentNotified, verdictMessage, type DecisionCard } from "./cards"
import { listInbox, type InboxContext, type InboxItem } from "./inbox"
import { readOwnerList, type OwnerList } from "@/desk/owner-list"
import { readInboxState, recordDigest, writeInboxState } from "./state"
import type { PopupRunnerSettings } from "./popup-runner"
import type { CheckinSettings } from "./checkin"
import { HUB_NAME, HUB_NEEDS_YOU } from "@/daemon/ui/hub-name"

// --- The daemon's approvals sweep ---
//
// Runs every minute inside the daemon:
//   1. Expiry: a pending card past `expires` gets its `if_silent` applied.
//   2. Tell the agent: every decided or expired card is sent to the agent
//      that raised it, once. Decisions made in the CLI or the dashboard
//      (other processes) reach the agent through here too. A one-time
//      schedule whose time passed unanswered leaves the owner's list, and
//      the agent that asked is told so once (#3275).
//   3. Digest: at most one message a day to the operator, with the count
//      and the most urgent item. Never one message per card. The count is
//      the owner's one list (desk/owner-list.ts, #1138 step C), the same
//      the Desk and the Approvals page show.
//
// Every step is isolated: a failure is logged and the next step runs.

export interface ApprovalSettings {
  defaultExpiryDays: number
  maxExpiryDays: number
  laterHours: number
  notifyAgent: boolean
  /** The mesh peer this node's cards go to (forward.ts, #668). Unset: they stay here. */
  forwardTo?: string
  digest: {
    enabled: boolean
    /** Local time, HH:MM. */
    time: string
    /** A second list later the same day, HH:MM (#2467 item 6). Unset: one a day. */
    secondTime?: string
    timezone?: string
    destination?: { channel: string; chatId: string; accountId?: string }
  }
  /** Optional so older callers and tests keep compiling; the config always sets it. */
  popup?: PopupRunnerSettings
  checkin?: CheckinSettings
}

export interface SweepDeps {
  ctx: InboxContext
  settings: ApprovalSettings
  /** Operator notification target when digest.destination is unset. */
  fallbackDestination?: { channel: string; chatId: string; accountId?: string }
  /** Run a short turn on the agent with the result. */
  tellAgent?: (agentId: string, text: string, card: DecisionCard) => Promise<void>
  /** True when the agent exists on this node. */
  hasAgent?: (agentId: string) => boolean
  /** Hand a card forwarded from `node` back there with its result
   *  (forward.ts deliverResult). Rejects when that node did not take it. */
  tellPeer?: (node: string, card: DecisionCard) => Promise<void>
  sendDigest?: (dest: { channel: string; chatId: string; accountId?: string }, text: string) => Promise<void>
  /** A schedule's goal card (#863, crons/goal-answer.ts): the daemon
   *  applies the operator's answer before the owner is told. Idempotent;
   *  a failure is retried at the job's next fire. */
  applyCronGoal?: (card: DecisionCard) => Promise<unknown>
  /** A short turn on the agent whose one-time schedule's time passed
   *  before the owner answered (#3275): told once, never on the owner's list. */
  tellPassed?: (agentId: string, text: string, key: string) => Promise<void>
  /** Told about every decided or expired card, once (open requests, #356). */
  onCardResult?: (card: DecisionCard) => void
  /** Where the operator opens the inbox, for the digest. */
  dashboardUrl?: string
  /** How this node is named on the owner's list. */
  node?: { url: string; name: string }
  /** The nags kept back for the digest (#1126): their one line, and how
   *  to clear them once the digest went out. */
  nags?: { line(): { line: string; ids: number[] } | null; done(ids: number[]): void }
  /** The number's line for the morning digest (#1936, notify/unanswered.ts).
   *  Read only once a digest is going out: it never makes one go out. */
  numberLine?: () => Promise<string | null>
  log: (msg: string) => void
}

export interface SweepResult {
  expired: number
  notified: number
  digest: "sent" | "not-due" | "empty" | "no-destination" | "disabled" | "failed"
}

/** "YYYY-MM-DD" and minutes since midnight, in `timezone` (default: this machine's). */
export function localClock(now: number, timezone?: string): { date: string; minutes: number } {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timezone,
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hour12: false,
  }).formatToParts(new Date(now))
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "00"
  const hour = Number(get("hour")) % 24
  return { date: `${get("year")}-${get("month")}-${get("day")}`, minutes: hour * 60 + Number(get("minute")) }
}

/** Is a digest due now. `date` is the slot to record once it goes: the
 *  local day for the first time of the day, "<day>#2" for the second
 *  (#2467 item 6), so each goes once a day. Before the day's first time
 *  nothing is due; a daemon that was down past both sends the later one
 *  only. */
export function digestDue(settings: Pick<ApprovalSettings["digest"], "time" | "timezone" | "secondTime">, lastDigest: string | undefined, now: number): { due: boolean; date: string } {
  const { date, minutes } = localClock(now, settings.timezone)
  const at = (t: string) => { const [h, m] = t.split(":").map(Number); return h * 60 + m }
  const first = at(settings.time)
  const second = settings.secondTime ? at(settings.secondTime) : null
  if (second !== null && second > first && minutes >= second) {
    const slot = `${date}#2`
    return { due: lastDigest !== slot, date: slot }
  }
  return { due: lastDigest !== date && lastDigest !== `${date}#2` && minutes >= first, date }
}

export function digestText(list: Pick<OwnerList, "count" | "later" | "items">, dashboardUrl?: string, nagLine?: string, numberLine?: string): string {
  const top = list.items[0]
  const later = list.later ? ` (and ${list.later} you put off for later)` : ""
  // A digest of nags alone does not open with "0 waiting".
  const lines = list.count || list.later || !nagLine ? [`${list.count} waiting for you on the Desk${later}.`] : []
  if (top) {
    const expires = top.expires ? ` Expires ${top.expires.slice(0, 16).replace("T", " ")} UTC${top.ifSilent ? `, then: ${top.ifSilent}` : ""}.` : ""
    const ask = top.ask ?? top.need
    lines.push(`Most urgent: ${top.title}${ask ? `: ${ask}` : ""}${expires}`)
  }
  // System nags kept back for this digest instead of a push each (#1126).
  if (nagLine) lines.push(nagLine)
  // Yesterday's number and its guards (#1936): only measured, one line.
  if (numberLine) lines.push(numberLine)
  lines.push(dashboardUrl ? `Open ${dashboardUrl.replace(/\/$/, "")}${HUB_NEEDS_YOU}, or run: agentx approvals list` : `Open Waiting on you on the ${HUB_NAME}, or run: agentx approvals list`)
  return lines.join("\n")
}

/** How long a result for a card from another node is retried when that
 *  node cannot be reached. After that the card is marked told, like one
 *  whose agent is gone. */
export const FORWARDED_RESULT_RETRY_MS = 24 * 3_600_000

/** A card forwarded here from another node (#668): the result goes back
 *  over the mesh, and the card is marked told only once that node took
 *  it. A peer that is down for a minute must not lose a verdict; the
 *  handoff is one quick request, not a model turn, so a retry is cheap.
 *  Returns true when the node took it this time. */
async function tellForwardedCard(card: DecisionCard, deps: SweepDeps, now: number): Promise<boolean> {
  const { ctx, settings, log } = deps
  const done = () => {
    markAgentNotified(ctx.root, card.id, now)
    try { deps.onCardResult?.(card) } catch (e: any) { log(`[approvals] ${card.id}: result listener failed: ${e?.message ?? e}`) }
  }
  if (!settings.notifyAgent || !deps.tellPeer) { done(); return false }
  try {
    await deps.tellPeer(card.node!, card)
    done()
    return true
  } catch (e: any) {
    const since = Date.parse(card.decided_at ?? card.created_at)
    const giveUp = Number.isFinite(since) && now - since > FORWARDED_RESULT_RETRY_MS
    log(`[approvals] couldn't send ${card.id}'s result to ${card.node} for ${card.raised_by}: ${e?.message ?? e}${giveUp ? "; giving up" : "; will retry"}`)
    if (giveUp) done()
    return false
  }
}

/** What the agent hears when its one-time schedule's time passed unanswered. */
export function passedMessage(item: Pick<InboxItem, "key" | "title" | "detail">): string {
  const id = item.key.replace(/^schedule:/, "")
  return [
    `Your request for the one-time schedule "${id}" (${item.title}) was not answered before its time passed.`,
    `It is off the owner's list now and is yours to settle: if it is still needed, ask again with a new time; if not, remove it (agentx_schedule delete "${id}").`,
  ].join(" ")
}

/** Tell each agent, once, that its passed one-time schedule left the
 *  owner's list (#3275). Marked first, like a card's notice: a turn that
 *  hangs must not tell it twice. A request raised again with a new time is
 *  told again. Keys no longer passed are forgotten. Returns how many were told. */
async function tellPassedSchedules(deps: SweepDeps): Promise<number> {
  const { ctx, settings, log } = deps
  if (!settings.notifyAgent || !deps.tellPassed) return 0
  const passed = listInbox(ctx, { kinds: ["schedule"] }).items.filter((i) => i.passed)
  const state = readInboxState(ctx.root)
  const before = state.passedTold ?? {}
  const told: Record<string, string> = {}
  const due: InboxItem[] = []
  for (const i of passed) {
    told[i.key] = i.created_at
    if (before[i.key] !== i.created_at) due.push(i)
  }
  const changed = due.length > 0 || Object.keys(before).some((k) => !(k in told))
  if (changed) writeInboxState(ctx.root, { ...state, passedTold: told })
  let n = 0
  for (const i of due) {
    if (deps.hasAgent && !deps.hasAgent(i.raised_by)) {
      log(`[approvals] ${i.key}: agent "${i.raised_by}" isn't on this node; passed schedule not told`)
      continue
    }
    try {
      await deps.tellPassed(i.raised_by, passedMessage(i), i.key)
      n++
    } catch (e: any) {
      log(`[approvals] couldn't tell ${i.raised_by} that ${i.key} passed: ${e?.message ?? e}`)
    }
  }
  return n
}

export async function runApprovalsSweep(deps: SweepDeps): Promise<SweepResult> {
  const { ctx, settings, log } = deps
  const now = ctx.now ?? Date.now()
  const result: SweepResult = { expired: 0, notified: 0, digest: "not-due" }

  try {
    for (const card of expireCards(ctx.root, now)) {
      result.expired++
      log(`[approvals] ${card.id} from ${card.raised_by} expired; default applied: ${card.if_silent}`)
    }
  } catch (e: any) {
    log(`[approvals] expiry failed: ${e?.message ?? e}`)
  }

  try {
    for (const card of cardsAwaitingAgentNotice(ctx.root)) {
      if (card.node) {
        if (await tellForwardedCard(card, deps, now)) result.notified++
        continue
      }
      // Marked first: a turn that hangs or crashes must not tell it twice.
      markAgentNotified(ctx.root, card.id, now)
      try { deps.onCardResult?.(card) } catch (e: any) { log(`[approvals] ${card.id}: result listener failed: ${e?.message ?? e}`) }
      if (card.origin?.kind === "cron-goal" && deps.applyCronGoal) {
        try { await deps.applyCronGoal(card) } catch (e: any) { log(`[approvals] ${card.id}: goal answer not applied, retried at the job's next fire: ${e?.message ?? e}`) }
      }
      // A workflow step's card resumes its run (onCardResult): the run
      // is what acts on it, not a turn on the agent (#788).
      if (card.origin?.kind === "workflow") continue
      // A plan step's card is acted on by the plan check (#788), not by a turn.
      if (card.origin?.kind === "plan-step") continue
      // A merge-policy card updates the PR's status (#1047), not a turn.
      if (card.origin?.kind === "merge-policy") continue
      // An MCP write card (#1736): the waiting tool call got the answer.
      if (card.origin?.kind === "mcp-write") continue
      // Learned templates (#1990): the daemon sealed the owner's answer
      // itself; no agent raised the card.
      if (card.origin?.kind === "learned-drafts") continue
      // A step-raised card (noqta#910): the workflow's next run reads the
      // answer itself; a turn would invite the agent to act on it too.
      if (card.origin?.kind === "step-raised") continue
      if (!settings.notifyAgent || !deps.tellAgent) continue
      if (deps.hasAgent && !deps.hasAgent(card.raised_by)) {
        log(`[approvals] ${card.id}: agent "${card.raised_by}" isn't on this node; result not delivered`)
        continue
      }
      try {
        await deps.tellAgent(card.raised_by, verdictMessage(card), card)
        result.notified++
      } catch (e: any) {
        log(`[approvals] couldn't tell ${card.raised_by} about ${card.id}: ${e?.message ?? e}`)
      }
    }
  } catch (e: any) {
    log(`[approvals] agent notices failed: ${e?.message ?? e}`)
  }

  try {
    const told = await tellPassedSchedules(deps)
    if (told) { result.notified += told; log(`[approvals] told ${told} agent(s) their one-time schedule passed`) }
  } catch (e: any) {
    log(`[approvals] passed schedule notices failed: ${e?.message ?? e}`)
  }

  try {
    if (!settings.digest.enabled) { result.digest = "disabled"; return result }
    const { due, date } = digestDue(settings.digest, readInboxState(ctx.root).lastDigest, now)
    if (!due) return result
    const dest = settings.digest.destination ?? deps.fallbackDestination
    if (!dest || !deps.sendDigest) { result.digest = "no-destination"; return result }
    // Put-off items are named apart: "later" hides them from the list, not from the day's total.
    const list = readOwnerList(ctx, deps.node ?? { url: "", name: "this computer" })
    let nags: { line: string; ids: number[] } | null = null
    try { nags = deps.nags?.line() ?? null } catch (e: any) { log(`[approvals] digest: nags not read: ${e?.message ?? e}`) }
    if (list.count === 0 && list.later === 0 && !nags) { result.digest = "empty"; return result }
    recordDigest(ctx.root, date)
    let number: string | null = null
    try { number = (await deps.numberLine?.()) ?? null } catch (e: any) { log(`[approvals] digest: the number not read: ${e?.message ?? e}`) }
    try {
      await deps.sendDigest(dest, digestText(list, deps.dashboardUrl, nags?.line, number ?? undefined))
      if (nags) deps.nags!.done(nags.ids)
      result.digest = "sent"
      log(`[approvals] digest sent: ${list.count} waiting, ${list.later} later${nags ? `, ${nags.ids.length} nags` : ""}`)
    } catch (e: any) {
      result.digest = "failed"
      log(`[approvals] digest failed: ${e?.message ?? e}`)
    }
  } catch (e: any) {
    result.digest = "failed"
    log(`[approvals] digest failed: ${e?.message ?? e}`)
  }
  return result
}
