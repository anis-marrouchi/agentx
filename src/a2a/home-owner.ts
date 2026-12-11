// --- One owner per home (#2467 item 7) ---
//
// Too many agents on one issue write over each other and nobody owns the
// result: on 27 Nov noqta/noqta#613 was touched by 12 agents in a day,
// and in the week to 4 Dec noqta/noqta#409 by 6. A hand-off on a home
// counts the agents that acted on it (asked or were asked) in the last
// day, this one included. Over the limit, the callee is told how many
// there are and which one agent owns the home, so it hands its part to
// that owner instead of acting beside four others.
//
// The owner is the agent that took the most hand-offs on the home in the
// window; a tie goes to the one that took its first one earliest. An
// unnamed caller ("?") is never counted nor named.
//
// Advisory only: this file never grants nor refuses work. Who may act on
// a home right now is the lease in `coord_leases` (#2150, src/coord/
// leases.ts); the note below only names that holder too, when there is one.

/** One hand-off on a home: who asked, who was asked, when. */
export interface HomeActor {
  caller: string
  callee: string
  startedAt: number
}

/** How the note to a callee on a crowded home starts. */
export const CROWDED_HOME_MARKER = "[agentx:crowded-home]"

/** The default most agents on one home in a day before the warning. */
export const HOME_AGENT_LIMIT = 5

/** The window the agents are counted in. */
export const HOME_WINDOW_MS = 24 * 3_600_000

const UNNAMED = "?"

/** The distinct agents in these hand-offs, in the order they first acted. */
export function agentsOf(rows: readonly HomeActor[]): string[] {
  const seen = new Set<string>()
  for (const r of [...rows].sort((a, b) => a.startedAt - b.startedAt)) {
    for (const a of [r.caller, r.callee]) if (a && a !== UNNAMED) seen.add(a)
  }
  return [...seen]
}

/** The one owner of a home: the agent that took the most hand-offs on it;
 *  a tie goes to the one that took its first one earliest. Undefined with
 *  no hand-off taken. */
export function ownerOf(rows: readonly HomeActor[]): string | undefined {
  const took = new Map<string, { n: number; first: number }>()
  for (const r of rows) {
    if (!r.callee || r.callee === UNNAMED) continue
    const t = took.get(r.callee)
    if (t) { t.n++; t.first = Math.min(t.first, r.startedAt) } else took.set(r.callee, { n: 1, first: r.startedAt })
  }
  let best: [string, { n: number; first: number }] | undefined
  for (const e of took) {
    if (!best || e[1].n > best[1].n || (e[1].n === best[1].n && e[1].first < best[1].first)) best = e
  }
  return best?.[0]
}

/** What a hand-off on a crowded home reads: the count, the owner, who
 *  holds the home's lease now (`holders`, #2150) and what to do. Null when
 *  the home has `limit` agents or fewer. */
export function crowdedHome(rows: readonly HomeActor[], home: string, limit: number, callee: string, holders: readonly string[] = []):
  { agents: string[]; owner: string; note: string } | null {
  const agents = agentsOf(rows)
  if (limit <= 0 || agents.length <= limit) return null
  const owner = ownerOf(rows) ?? callee
  const head = `${CROWDED_HOME_MARKER} ${agents.length} agents acted on ${home} in the last day (${agents.join(", ")}); the most is ${limit}.`
  const note = owner === callee
    ? `${head} You own ${home}: you are the one who answers for it. Gather the others' work there; ask them to send their parts to you rather than act on it themselves.`
    : `${head} Its owner is ${owner}. Do your part only if it cannot wait, and send what you find or change to ${owner} instead of acting on ${home} yourself.`
  const now = holders.length ? ` On ${home} now: ${holders.join(", ")}.` : ""
  return { agents, owner, note: `${note}${now}` }
}
