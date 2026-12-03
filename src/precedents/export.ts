import type { PrecedentCard, PrecedentStore } from "./store"

// --- The repo copy and the weekly counts (#2619) ---

/** Only merged PRs and founding rules go to the public repo. Request cards
 *  stay in the daemon: their words can name people, clients or money (C1). */
export const EXPORT_KINDS = ["pr", "rule"] as const

/** One markdown file per month, `YYYY-MM.md`, newest card first. */
export function exportFiles(cards: readonly PrecedentCard[]): Map<string, string> {
  const byMonth = new Map<string, PrecedentCard[]>()
  for (const c of cards) {
    if (!(EXPORT_KINDS as readonly string[]).includes(c.kind)) continue
    const month = new Date(c.at).toISOString().slice(0, 7)
    byMonth.set(month, [...(byMonth.get(month) ?? []), c])
  }
  const out = new Map<string, string>()
  for (const [month, list] of [...byMonth].sort()) {
    const rows = [...list].sort((a, b) => b.at - a.at || a.ref.localeCompare(b.ref)).map((c) =>
      `- ${new Date(c.at).toISOString().slice(0, 10)} · ${c.kind} · ${c.areas.join(", ") || "no area"} · [${c.ref.replace(/^rule:[^:]+:/, "rule: ")}](${c.link}) ${c.decision}`)
    out.set(`${month}.md`, [
      `# Precedent cards, ${month}`,
      "",
      "Written by the AgentX daemon and copied here by `agentx precedents export`. Merged pull requests and founding rules only.",
      "",
      ...rows,
      "",
    ].join("\n"))
  }
  return out
}

export const REGRESSION_WINDOW_MS = 14 * 86_400_000

export interface Counts {
  since: number
  /** End of the window, exclusive (the weekly report's next Monday). */
  until: number
  /** Merged fix or revert PRs in an area another PR changed in the 14 days before. */
  regressions: number
  /** Briefs that raised, by its number, an item a card shows as closed. */
  closedReminders: number
  /** Reviews and comments that failed a change on Rule A, Rule B or Orca. */
  ruleViolations: number
}

export function countsSince(store: PrecedentStore, since: number, until = Number.MAX_SAFE_INTEGER): Counts {
  const inWindow = (at: number) => at >= since && at < until
  const prs = store.all({ kinds: ["pr"], since: since - REGRESSION_WINDOW_MS })
  const regressions = prs.filter((c) => inWindow(c.at) && /^Merged:\s*(fix|revert)\b/i.test(c.decision) && prs.some((o) =>
    o.ref !== c.ref && o.at < c.at && o.at >= c.at - REGRESSION_WINDOW_MS && o.areas.some((a) => c.areas.includes(a)))).length
  return {
    since,
    until,
    regressions,
    closedReminders: store.attaches(since).filter((r) => inWindow(r.at) && r.namedClosed > 0).length,
    ruleViolations: store.ruleCites(since).filter((r) => inWindow(r.at)).length,
  }
}

/** Rule names a review or comment cites. */
export function citedRules(text: string): string[] {
  const out: string[] = []
  if (/\bRule A\b|impact sweep/i.test(text)) out.push("Rule A")
  if (/\bRule B\b|progressive disclosure/i.test(text)) out.push("Rule B")
  if (/\bOrca\b/i.test(text)) out.push("Orca")
  return out
}

/** A review or comment that fails a change: a changes-requested review, or
 *  a verdict line saying CHANGES or FAIL. */
export function isFailingVerdict(text: string, reviewState?: string): boolean {
  return reviewState === "changes_requested"
    || /\b[Vv]erdict\b[^\n]*?\b(?:CHANGES|FAIL)\b/.test(text)
    || /\*\*(?:CHANGES|FAIL)\*\*|\bCHANGES REQUESTED\b/.test(text)
}
