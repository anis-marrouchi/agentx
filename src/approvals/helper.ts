import { appendFileSync, existsSync, mkdirSync, readFileSync } from "fs"
import { resolve } from "path"
import { askSeat } from "@/decisions/seat"
import { DESK_TRIAGE_SEAT, deskTriageQuestions, deskTriageState, NEVER_ALONE, toDeskClass, type DeskClass, type DeskTriageAnswers } from "@/decisions/seats/desk-triage"
import { approvalsDir, listCards, type DecisionCard } from "./cards"

// --- The decision helper, in shadow (#2499 part 4) ---
//
// One step of the check-in pass (checkin.ts), not a schedule of its own
// (noqta#609). For each card that has waited too long, or expires soon, it
// works out what it would do:
//   - "decide": the owner gave the same answer on at least `minMatches`
//     earlier cards of the same kind, the card's class is not client,
//     money, production or public (C4), it is not popup-only, and the
//     desk-triage seat is sure enough;
//   - "park": an idea or a minor personal card with no matching answer
//     (the existing "later");
//   - "discard": the same, when the card's own silence default is discard;
//   - "leave": everything else stays for the owner, with the reason.
//
// In shadow nothing is changed: each plan is written to helper.jsonl and
// shown on Waiting on you as "Would decide". Turning it on is a separate
// change (rule #741), after Anis sees the shadow numbers.

export interface HelperSettings {
  enabled: boolean
  /** A card waiting longer than this, or expiring within it, is looked at. */
  staleHours: number
  /** Earlier owner answers of the same kind, all the same, needed to decide. */
  minMatches: number
  /** Least seat probability for the card's class. */
  minConfidence: number
  /** Most cards one pass looks at. */
  maxPerPass: number
}

export const DEFAULT_HELPER_SETTINGS: HelperSettings = { enabled: false, staleHours: 24, minMatches: 2, minConfidence: 0.9, maxPerPass: 20 }

/** A helper decision is held this long before the raising agent is told (Q2). */
export const HELPER_HOLD_HOURS = 4

export type HelperAction = "decide" | "park" | "discard" | "leave"

export interface HelperPlan {
  at: string
  card: string
  title: string
  raised_by: string
  action: HelperAction
  /** Plain reason, shown to the owner. */
  why: string
  kind?: DeskClass
  probability?: number
  verdict?: "yes" | "no"
  choice?: string
  /** The earlier cards the answer is based on. */
  based_on?: { card: string; at: string }[]
  /** When the raising agent would be told (decide only). */
  hold_until?: string
  mode: "shadow"
}

const H = 3_600_000

/** Pending cards that waited more than staleHours, or expire within it. Oldest first. */
export function staleCards(cards: DecisionCard[], now: number, s: HelperSettings): DecisionCard[] {
  return cards
    .filter((c) => c.status === "pending")
    .filter((c) => now - Date.parse(c.created_at) > s.staleHours * H || Date.parse(c.expires) - now < s.staleHours * H)
    .sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at))
}

/** Same kind: same raiser and same origin kind, or the same source link. */
export function sameKind(a: DecisionCard, b: DecisionCard): boolean {
  if (a.source && b.source && a.source === b.source) return true
  return a.raised_by === b.raised_by && (a.origin?.kind ?? "card") === (b.origin?.kind ?? "card")
}

/** Answered by the owner: not by expiry, not by the helper, not closed by the agent. */
export function ownerAnswered(c: DecisionCard): boolean {
  return c.status === "decided" && !!c.verdict && c.decided_by !== "expiry" && !String(c.decided_by ?? "").startsWith("helper:")
}

/** Earlier owner answers of the same kind, newest first, when they all agree. */
export function earlierMatch(card: DecisionCard, history: DecisionCard[]): { verdict: "yes" | "no"; choice?: string; cards: DecisionCard[] } | null {
  const same = history
    .filter((h) => h.id !== card.id && ownerAnswered(h) && sameKind(card, h))
    .sort((a, b) => Date.parse(b.decided_at ?? b.created_at) - Date.parse(a.decided_at ?? a.created_at))
  if (!same.length) return null
  const first = same[0]
  if (!same.every((h) => h.verdict === first.verdict && (h.choice ?? "") === (first.choice ?? ""))) return null
  // A choice the card does not offer cannot be given to it.
  if (first.choice && !(card.choices ?? []).includes(first.choice)) return null
  return { verdict: first.verdict!, ...(first.choice ? { choice: first.choice } : {}), cards: same }
}

const day = (iso: string) => iso.slice(0, 10)

/** What the helper would do with one card. Pure: the seat's answer comes in. */
export function planFor(
  card: DecisionCard,
  cls: { kind: DeskClass; probability: number } | null,
  history: DecisionCard[],
  s: HelperSettings,
  now: number,
): HelperPlan {
  const base = { at: new Date(now).toISOString(), card: card.id, title: card.title, raised_by: card.raised_by, mode: "shadow" as const,
    ...(cls ? { kind: cls.kind, probability: Math.round(cls.probability * 100) / 100 } : {}) }
  const leave = (why: string): HelperPlan => ({ ...base, action: "leave", why })
  if (card.popup_only) return leave("Takes a yes only in the Mac popup.")
  if (!cls) return leave("Not classed: the desk-triage seat gave no answer.")
  if (NEVER_ALONE.includes(cls.kind)) return leave(`About ${cls.kind === "production" ? "something live" : cls.kind}: always yours.`)
  if (cls.probability < s.minConfidence) return leave(`Not sure what it is about (${Math.round(cls.probability * 100)}%).`)
  const match = earlierMatch(card, history)
  if (match && match.cards.length >= s.minMatches) {
    const used = match.cards.slice(0, s.minMatches)
    return {
      ...base, action: "decide", verdict: match.verdict, ...(match.choice ? { choice: match.choice } : {}),
      why: `Based on your answers on ${used.map((c) => day(c.decided_at ?? c.created_at)).join(", ")}.`,
      based_on: used.map((c) => ({ card: c.id, at: c.decided_at ?? c.created_at })),
      hold_until: new Date(now + HELPER_HOLD_HOURS * H).toISOString(),
    }
  }
  if (cls.kind === "idea" || cls.kind === "personal-minor") {
    return card.if_silent === "discard"
      ? { ...base, action: "discard", why: "A small item with no earlier answer; it would be dropped on expiry anyway." }
      : { ...base, action: "park", why: "A small item with no earlier answer: back in 30 days." }
  }
  return leave(match ? `Only ${match.cards.length} earlier answer of this kind.` : "No earlier answer of this kind.")
}

export function helperLogPath(root: string): string {
  return resolve(approvalsDir(root), "helper.jsonl")
}

export interface HelperDeps {
  root: string
  settings: HelperSettings
  /** Classes one card. Default: the desk-triage seat. */
  classify?: (card: DecisionCard) => Promise<{ kind: DeskClass; probability: number } | null>
  log: (msg: string) => void
  now?: number
}

async function seatClass(card: DecisionCard) {
  const res = await askSeat(DESK_TRIAGE_SEAT, deskTriageState({
    title: card.title, ask: card.ask, choices: card.choices, raisedBy: card.raised_by, origin: card.origin?.kind, source: card.source,
  }), deskTriageQuestions, { features: { raisedBy: card.raised_by, origin: card.origin?.kind ?? "card" }, incumbent: { kind: "business" } })
  return toDeskClass((res?.answers as DeskTriageAnswers) ?? null)
}

/** One helper pass: plans for the stale cards, written to helper.jsonl. Never throws. */
export async function runHelperPass(deps: HelperDeps): Promise<HelperPlan[]> {
  const { root, settings: s, log } = deps
  const now = deps.now ?? Date.now()
  const plans: HelperPlan[] = []
  try {
    const all = listCards(root)
    const history = all.filter(ownerAnswered)
    for (const card of staleCards(all, now, s).slice(0, s.maxPerPass)) {
      let cls: { kind: DeskClass; probability: number } | null = null
      try {
        cls = await (deps.classify ?? seatClass)(card)
      } catch (e: any) {
        log(`[helper] card:${card.id}: couldn't class it: ${e?.message ?? e}`)
      }
      plans.push(planFor(card, cls, history, s, now))
    }
    if (plans.length) {
      mkdirSync(approvalsDir(root), { recursive: true })
      appendFileSync(helperLogPath(root), plans.map((p) => JSON.stringify(p)).join("\n") + "\n")
    }
    const n = (a: HelperAction) => plans.filter((p) => p.action === a).length
    log(`[helper] shadow pass: ${plans.length} looked at, would decide ${n("decide")}, park ${n("park")}, discard ${n("discard")}, left ${n("leave")}`)
  } catch (e: any) {
    log(`[helper] pass failed: ${e?.message ?? e}`)
  }
  return plans
}

/** The latest plan per card from today's passes, for cards still pending. */
export function todaysPlans(root: string, now: number = Date.now()): HelperPlan[] {
  const path = helperLogPath(root)
  if (!existsSync(path)) return []
  const today = new Date(now).toISOString().slice(0, 10)
  const pending = new Set(listCards(root, "pending").map((c) => c.id))
  const latest = new Map<string, HelperPlan>()
  for (const line of readFileSync(path, "utf8").split("\n")) {
    if (!line.trim()) continue
    try {
      const p = JSON.parse(line) as HelperPlan
      if (p.at?.startsWith(today) && pending.has(p.card)) latest.set(p.card, p)
    } catch {
      // A torn line from a crashed write: skip it, keep the rest.
    }
  }
  return [...latest.values()]
}
