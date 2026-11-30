import { areasOfText } from "./areas"
import type { OpenIssue, PrecedentCard, PrecedentStore } from "./store"

// --- Cards attached to a new brief (#2619 item 2) ---
//
// A new issue, request or hand-off is shown the cards of the areas it
// touches, and the open issues of those areas, so two pieces of work on the
// same gate meet before either is built.

export const MAX_CARDS = 6
/** Rule cards fill at most this many of the MAX_CARDS places. */
export const MAX_RULES = 2
export const MAX_ISSUES = 5

export interface Brief {
  /** What identifies the brief in the attach log: a chat id or a ref. */
  ref: string
  text: string
  /** The project the brief belongs to (`owner/repo`), when known. */
  project: string | null
  /** The issue the brief is, `owner/repo#12`: never attached to itself. */
  self?: string | null
  /** Replay only: see the cards as they stood at this time (ms). */
  before?: number
}

export interface Attached { areas: string[]; cards: PrecedentCard[]; issues: OpenIssue[]; namedClosed: number }

const overlap = (a: readonly string[], b: readonly string[]) => a.filter((x) => b.includes(x)).length

function rank(cards: PrecedentCard[], areas: string[]): PrecedentCard[] {
  return cards
    .map((c) => ({ c, n: overlap(c.areas, areas) }))
    .filter((x) => x.n > 0)
    .sort((x, y) => y.n - x.n || y.c.at - x.c.at)
    .map((x) => x.c)
}

/** True when the brief names the card's item: `#12` of a PR, a request id. */
function names(text: string, card: PrecedentCard): boolean {
  if (card.kind === "pr") {
    const n = card.ref.split("#")[1]
    return !!n && new RegExp(`(?:^|[^\\w])#${n}\\b`).test(text)
  }
  return card.kind === "request" && text.includes(card.ref)
}

export function attachFor(store: PrecedentStore, brief: Brief): Attached {
  const areas = areasOfText(brief.text)
  if (!areas.length) return { areas, cards: [], issues: [], namedClosed: 0 }
  const self = brief.self ?? null
  const all = store.all().filter((c) => brief.before == null || c.at < brief.before)
  // A brief with no project gets no cards: a client chat must never see
  // another project's PR or request headlines (#2789 review B1).
  if (!brief.project) return { areas, cards: [], issues: [], namedClosed: 0 }
  const own = all.filter((c) => c.project === brief.project)
  const work = rank(own.filter((c) => c.kind !== "rule" && c.ref !== self), areas)
  // Founding rules reach only briefs of their own project (C4).
  const rules = rank(own.filter((c) => c.kind === "rule"), areas)
  const ruleTake = Math.min(MAX_RULES, rules.length)
  const cards = [...work.slice(0, MAX_CARDS - ruleTake), ...rules.slice(0, ruleTake)]
  const selfNumber = self ? Number(self.split("#")[1]) : NaN
  const issues = store.openIssues(brief.project)
    .filter((i) => i.number !== selfNumber && overlap(i.areas, areas) > 0)
    .sort((x, y) => overlap(y.areas, areas) - overlap(x.areas, areas) || y.number - x.number)
    .slice(0, MAX_ISSUES)
  const namedClosed = cards.filter((c) => c.kind !== "rule" && names(brief.text, c)).length
  return { areas, cards, issues, namedClosed }
}

const day = (at: number) => new Date(at).toISOString().slice(0, 10)

/** The block a run is given. Empty when nothing matched. */
export function formatAttached(a: Attached): string {
  if (!a.cards.length && !a.issues.length) return ""
  const lines = [
    `Precedent cards: what AgentX already decided in the areas this work touches (${a.areas.join(", ")}).`,
    "Check the work against them. If it changes or undoes one, say so in the plan and link it.",
  ]
  for (const c of a.cards) lines.push(`- ${c.decision} (${c.kind}, ${day(c.at)}, ${c.areas.join("/") || "no area"}) ${c.link}`)
  if (a.issues.length) {
    lines.push("Open issues in the same areas (link them if this work touches the same thing):")
    for (const i of a.issues) lines.push(`- #${i.number} ${i.title} ${i.link}`)
  }
  return lines.join("\n")
}

/** Builds the block for a brief and logs what was attached. */
export function attachAndLog(store: PrecedentStore, brief: Brief, now: number): string {
  const a = attachFor(store, brief)
  const block = formatAttached(a)
  if (block) {
    store.logAttach({
      brief: brief.ref, project: brief.project, cards: a.cards.map((c) => `${c.kind}:${c.ref}`),
      issues: a.issues.map((i) => `${i.repo}#${i.number}`), namedClosed: a.namedClosed, at: now,
    })
  }
  return block
}
