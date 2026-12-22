// --- Benchmark freeze: groups, percentiles and case picking (#3138) ---
//
// Pure functions, no I/O. A run belongs to one group: agent × trigger ×
// fresh/resumed. Inside a group the spread is large (p90 several times the
// median), so a benchmark compares the same cases, never two weeks' averages.
// These pick those cases and describe each group.

export interface BenchRun {
  taskId: string
  agentId: string
  /** wake_kind, or "message" when the run was woken by a plain message. */
  trigger: string
  resumed: boolean
  startedAt: number
  /** Prompt size of call 1 as AgentX recorded it (start_tokens). */
  startTokens: number | null
  /** input + cache read + cache write. */
  inputSide: number
  output: number
  turns: number | null
  ms: number | null
}

export interface Spread { n: number; p50: number | null; p90: number | null }

export interface GroupStats {
  key: string
  agentId: string
  trigger: string
  resumed: boolean
  runs: number
  /** Fewer runs than the minimum: no cases, no verdict, only "not enough cases". */
  enough: boolean
  startTokens: Spread
  inputSide: Spread
  output: Spread
  turns: Spread
  ms: Spread
}

export const groupKey = (r: Pick<BenchRun, "agentId" | "trigger" | "resumed">): string =>
  `${r.agentId} · ${r.trigger} · ${r.resumed ? "resumed" : "fresh"}`

/** Percentile by linear interpolation between closest ranks (the usual "type 7"). */
export function quantile(sorted: readonly number[], q: number): number | null {
  if (!sorted.length) return null
  const at = (sorted.length - 1) * q
  const lo = Math.floor(at)
  const hi = Math.ceil(at)
  return Math.round(sorted[lo] + (sorted[hi] - sorted[lo]) * (at - lo))
}

export function spread(values: ReadonlyArray<number | null>): Spread {
  const v = values.filter((x): x is number => x != null).sort((a, b) => a - b)
  return { n: v.length, p50: quantile(v, 0.5), p90: quantile(v, 0.9) }
}

export function groupRuns(runs: readonly BenchRun[]): Map<string, BenchRun[]> {
  const groups = new Map<string, BenchRun[]>()
  for (const r of runs) {
    const k = groupKey(r)
    const list = groups.get(k)
    if (list) list.push(r)
    else groups.set(k, [r])
  }
  return groups
}

export function groupStats(key: string, runs: readonly BenchRun[], minRuns: number): GroupStats {
  const r0 = runs[0]
  return {
    key, agentId: r0.agentId, trigger: r0.trigger, resumed: r0.resumed,
    runs: runs.length, enough: runs.length >= minRuns,
    startTokens: spread(runs.map((r) => r.startTokens)),
    inputSide: spread(runs.map((r) => r.inputSide)),
    output: spread(runs.map((r) => r.output)),
    turns: spread(runs.map((r) => r.turns)),
    ms: spread(runs.map((r) => r.ms)),
  }
}

/** A group's runs smallest to largest by input-side tokens; ties by id, so the order never changes. */
export function bySize(runs: readonly BenchRun[]): BenchRun[] {
  return [...runs].sort((a, b) => a.inputSide - b.inputSide || (a.taskId < b.taskId ? -1 : a.taskId > b.taskId ? 1 : 0))
}

/**
 * Where to take `count` cases in a size-sorted group of `n`: evenly spaced
 * from the smallest to the largest, so small, median and large runs are all
 * in the set.
 */
export function targetPositions(n: number, count: number): number[] {
  if (n <= 0 || count <= 0) return []
  if (count === 1) return [Math.floor((n - 1) / 2)]
  const out: number[] = []
  for (let i = 0; i < Math.min(count, n); i++) {
    const p = Math.round((i * (n - 1)) / (Math.min(count, n) - 1))
    if (!out.includes(p)) out.push(p)
  }
  return out
}

/**
 * Pick cases: at each target position take the run if `usable` says its
 * numbers can be trusted, else the nearest unused neighbour (up to `tries`
 * steps away). Deterministic for the same runs and the same `usable`.
 */
export function pickCases<T>(sorted: readonly BenchRun[], count: number, usable: (r: BenchRun) => T | null, tries = 6): Array<{ run: BenchRun; position: number; found: T }> {
  const used = new Set<number>()
  const picked: Array<{ run: BenchRun; position: number; found: T }> = []
  for (const target of targetPositions(sorted.length, count)) {
    for (let step = 0; step <= tries; step++) {
      const cands = step === 0 ? [target] : [target + step, target - step]
      let hit = false
      for (const p of cands) {
        if (p < 0 || p >= sorted.length || used.has(p)) continue
        used.add(p)
        const found = usable(sorted[p])
        if (found != null) { picked.push({ run: sorted[p], position: p, found }); hit = true; break }
      }
      if (hit) break
    }
  }
  return picked.sort((a, b) => a.position - b.position)
}
