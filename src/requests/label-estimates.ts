import { DEFAULT_DROP_ORDER, DEFAULT_SIZE_CUTS, FACETS, type Facet, type Labels, type SizeCuts } from "./labels"

// --- Estimates from finished work with the same labels (#3342) ---
//
// Pure functions. Start from every label a job has. With fewer than
// MIN_SAMPLE finished jobs like it, drop the label that says least about
// how long the work takes and look again: down to the agent and the kind
// of work, then the agent alone. Under MIN_SAMPLE there: no estimate.

export const MIN_SAMPLE = 5

export interface HistoryRow {
  /** The finished job, for its words. */
  id?: string
  labels: Labels
  /** Minutes its runs took. */
  active: number
  /** Minutes from the ask to done. */
  elapsed: number
  home: string | null
  closedAt: number
}

/** Typical (half end by then) and slow (nine in ten do), in minutes. */
export interface Range { p50: number; p90: number }

export interface LabelEstimate {
  /** The labels it was read from; empty: the agent alone. */
  on: Labels
  /** Finished jobs it was read from. */
  sample: number
  active: Range
  elapsed: Range
}

/** The value `q` of the way through sorted numbers, between neighbours. */
export function quantile(sorted: number[], q: number): number {
  if (!sorted.length) return 0
  const at = (sorted.length - 1) * q
  const lo = Math.floor(at)
  return sorted[lo] + (sorted[Math.min(lo + 1, sorted.length - 1)] - sorted[lo]) * (at - lo)
}

const ascending = (xs: number[]) => [...xs].sort((a, b) => a - b)
const round1 = (n: number) => Math.round(n * 10) / 10

export function rangeOf(xs: number[]): Range {
  const s = ascending(xs)
  return { p50: round1(quantile(s, 0.5)), p90: round1(quantile(s, 0.9)) }
}

const matches = (row: Labels, want: Labels) => FACETS.every((f) => want[f] === undefined || row[f] === want[f])

/** The combinations tried, most specific first; the last is the agent alone. */
export function combinations(labels: Labels, dropOrder: readonly Facet[] = DEFAULT_DROP_ORDER): Labels[] {
  const out: Labels[] = []
  const left: Labels = { ...labels }
  const has = () => Object.keys(left).length > 0
  if (has()) out.push({ ...left })
  // A facet the learned order does not name is dropped first.
  const order = [...FACETS.filter((f) => f !== "kind" && !dropOrder.includes(f)), ...dropOrder.filter((f) => f !== "kind"), "kind" as const]
  for (const f of order) {
    if (left[f] === undefined) continue
    delete left[f]
    if (has()) out.push({ ...left })
  }
  out.push({})
  return out
}

/** The estimate for work with these labels, or null: no estimate yet. */
export function estimateFrom(history: readonly HistoryRow[], labels: Labels, dropOrder?: readonly Facet[]): LabelEstimate | null {
  for (const on of combinations(labels, dropOrder)) {
    const like = history.filter((h) => matches(h.labels, on))
    if (like.length < MIN_SAMPLE) continue
    return { on, sample: like.length, active: rangeOf(like.map((h) => h.active)), elapsed: rangeOf(like.map((h) => h.elapsed)) }
  }
  return null
}

/** Where small and medium end for this kind of work of this agent: a third
 *  and two thirds of its finished jobs. */
export function sizeCutsOf(history: readonly HistoryRow[], kind: string | undefined): SizeCuts {
  const ofKind = history.filter((h) => h.labels.kind === kind)
  const rows = ofKind.length >= MIN_SAMPLE ? ofKind : history
  if (rows.length < MIN_SAMPLE) return DEFAULT_SIZE_CUTS
  const s = ascending(rows.map((h) => h.active))
  return { small: quantile(s, 1 / 3), medium: quantile(s, 2 / 3) }
}

/** How often a requester must have asked for the same kind of work before
 *  its typical time says something about the next one. */
const SAME_ASKER_MIN = 3

/** The typical active minutes of earlier work like this: on the same
 *  issue, else the same kind from the same requester or schedule. */
export function earlierMinutes(history: readonly HistoryRow[], labels: Labels, home: string | null): number | null {
  const sameHome = home ? history.filter((h) => h.home === home) : []
  const rows = sameHome.length ? sameHome
    : labels.requester ? history.filter((h) => h.labels.requester === labels.requester && h.labels.kind === labels.kind) : []
  if (!rows.length || (!sameHome.length && rows.length < SAME_ASKER_MIN)) return null
  return quantile(ascending(rows.map((h) => h.active)), 0.5)
}

/** The order to drop labels in, from this agent's own history: the label
 *  whose removal changes the typical time least goes first. Measured as
 *  the change between "the agent with this label" and "the agent alone",
 *  weighted by how many jobs carry each value. */
export function learnDropOrder(history: readonly HistoryRow[]): Array<{ facet: Facet; change: number }> {
  if (history.length < MIN_SAMPLE) return []
  const typical = (rows: readonly HistoryRow[]) => Math.max(0.1, quantile(ascending(rows.map((h) => h.active)), 0.5))
  const all = typical(history)
  const out: Array<{ facet: Facet; change: number }> = []
  for (const facet of DEFAULT_DROP_ORDER) {
    const byValue = new Map<string, HistoryRow[]>()
    for (const h of history) {
      const v = h.labels[facet]
      if (v !== undefined) byValue.set(v, [...(byValue.get(v) ?? []), h])
    }
    let weight = 0
    let sum = 0
    for (const rows of byValue.values()) {
      if (rows.length < MIN_SAMPLE) continue
      weight += rows.length
      sum += rows.length * Math.abs(Math.log(typical(rows) / all))
    }
    out.push({ facet, change: weight ? Math.round((sum / weight) * 1000) / 1000 : 0 })
  }
  // Same change: the default order stands (sort is stable).
  return out.sort((a, b) => a.change - b.change)
}

// ── In words ──────────────────────────────────────────────────────────────

/** "20 min", "2 h", "1.5 days" */
export function minutesInWords(m: number): string {
  if (m < 1) return "under 1 min"
  if (m < 90) return `${Math.round(m)} min`
  if (m < 36 * 60) return `${Number((m / 60).toFixed(m < 600 ? 1 : 0))} h`
  const days = Number((m / 1440).toFixed(1))
  return `${days} day${days === 1 ? "" : "s"}`
}

/** "coding, medium, hub-ui" or "all its work". */
export function combinationInWords(on: Labels): string {
  const parts = (["kind", "size", "area", "project", "requester", "channel"] as const)
    .filter((f) => on[f] !== undefined)
    .map((f) => (f === "requester" ? `asked by ${on[f]}` : f === "channel" ? `via ${on[f]}` : on[f]!))
  return parts.length ? parts.join(", ") : "all its work"
}

export const NO_ESTIMATE_YET = "no estimate yet"

/** "about 2 h of work, usually done within 1 day (from 12 jobs: coding,
 *  medium; …)". "Usually" is nine in ten: the same minutes a slot ends by. */
export function estimateInWords(e: LabelEstimate | null): string {
  if (!e) return NO_ESTIMATE_YET
  return `about ${minutesInWords(e.active.p50)} of work, usually done within ${minutesInWords(e.elapsed.p90)} ` +
    `(from ${e.sample} jobs: ${combinationInWords(e.on)}; half are done within ${minutesInWords(e.elapsed.p50)}, slow ones take ${minutesInWords(e.active.p90)} of work)`
}
