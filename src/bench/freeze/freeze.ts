// --- Benchmark freeze: today's numbers as a fixed baseline (#3138) ---
//
// `agentx bench freeze <label>` reads finished Claude runs of a window from
// task_traces, describes every group (agent × trigger × fresh/resumed), and
// picks a fixed list of cases per group that later phases replay. Each case
// is read through the flow reader of PR 1 and kept only if its calls add up
// exactly to its run row, so a case's numbers are proven, not assumed.
//
// Reads only. Writes baseline.json and cases.json to the output folder, which
// stays on the machine (.agentx/ is not in git): cases point at real runs.

import type Database from "better-sqlite3"
import { createHash } from "crypto"
import { existsSync, mkdirSync, writeFileSync } from "fs"
import { join } from "path"
import { homedir } from "os"
import { isClaudeModel } from "@/daemon/token-tracker"
import { getTrace } from "@/storage/traces"
import { readRunFlow } from "@/traces/flow/build"
import type { PromptBlock } from "@/traces/flow/types"
import { bySize, groupRuns, groupStats, pickCases, spread, type BenchRun, type GroupStats, type Spread } from "./stats"

export const BENCH_FORMAT = 1

export interface FreezeOptions {
  label: string
  since: number
  until: number
  /** Cases per group with enough runs. */
  perGroup: number
  /** Runs a group needs before it gets cases and a verdict. */
  minRuns: number
  workspaceOf: (agentId: string) => string | null | undefined
  home?: string
  /** Called after each case is read, for progress lines. */
  onCase?: (done: number, total: number) => void
}

export interface BenchCase {
  taskId: string
  group: string
  agentId: string
  trigger: string
  resumed: boolean
  startedAt: number
  /** Place in the group from smallest (0) to largest by input-side tokens. */
  position: number
  groupRuns: number
  startTokens: number | null
  inputSide: number
  output: number
  calls: number
  tools: number
  ms: number | null
  /** Call 1's prompt by block (sizes measured in chars, tokens an estimate). */
  blocks: PromptBlock[]
  matchedBy: "session" | "window"
}

export interface Baseline {
  format: number
  label: string
  frozenAt: string
  window: { since: string; until: string }
  selection: { perGroup: number; minRuns: number; order: string; accept: string }
  totals: { runs: number; groups: number; groupsWithEnough: number; startTokens: Spread; inputSide: Spread; output: Spread; turns: Spread; ms: Spread }
  groups: GroupStats[]
  /** Over the cases: proof each case's calls add up to its run row. */
  accuracy: { casesWanted: number; cases: number; tried: number; rejected: Array<{ taskId: string; why: string }> }
  /** Call 1's prompt blocks over all cases: median estimated tokens per block. */
  blocks: Array<{ name: string; cases: number; p50Tokens: number | null; p90Tokens: number | null }>
  /** sha256 of cases.json, so the frozen case list cannot change unseen. */
  casesSha256: string
}

/** Finished Claude runs with tokens in [since, until). */
export function readBenchRuns(db: Database.Database, since: number, until: number): BenchRun[] {
  const rows = db.prepare(`
    SELECT task_id, agent_id, wake_kind, resumed, started_at, start_tokens, model,
           input_tokens, output_tokens, cache_read_tokens, cache_create_tokens, num_turns, duration_ms
      FROM task_traces
     WHERE started_at >= ? AND started_at < ? AND status = 'ok' AND input_tokens IS NOT NULL
     ORDER BY started_at
  `).all(since, until) as Array<Record<string, any>>
  return rows
    .filter((r) => !r.model || isClaudeModel(r.model))
    .map((r) => ({
      taskId: r.task_id, agentId: r.agent_id, trigger: r.wake_kind || "message", resumed: r.resumed === 1,
      startedAt: r.started_at, startTokens: r.start_tokens ?? null,
      inputSide: (r.input_tokens ?? 0) + (r.cache_read_tokens ?? 0) + (r.cache_create_tokens ?? 0),
      output: r.output_tokens ?? 0, turns: r.num_turns ?? null, ms: r.duration_ms ?? null,
    }))
}

export function freezeBaseline(db: Database.Database, opts: FreezeOptions): { baseline: Baseline; cases: BenchCase[] } {
  const runs = readBenchRuns(db, opts.since, opts.until)
  const groups = [...groupRuns(runs).entries()]
    .map(([key, list]) => ({ stats: groupStats(key, list, opts.minRuns), list }))
    .sort((a, b) => b.stats.runs - a.stats.runs || (a.stats.key < b.stats.key ? -1 : 1))

  const rejected: Array<{ taskId: string; why: string }> = []
  let tried = 0
  const wanted = groups.filter((g) => g.stats.enough).reduce((n, g) => n + Math.min(opts.perGroup, g.list.length), 0)
  const cases: BenchCase[] = []
  for (const g of groups.filter((x) => x.stats.enough)) {
    const sorted = bySize(g.list)
    const picked = pickCases(sorted, opts.perGroup, (r) => {
      tried++
      const rec = getTrace(db, r.taskId)
      if (!rec) { rejected.push({ taskId: r.taskId, why: "no trace" }); return null }
      const flow = readRunFlow(rec.task, rec.steps, opts.workspaceOf, opts.home ?? homedir())
      if (!flow.source) { rejected.push({ taskId: r.taskId, why: flow.gaps[0] ?? "no log" }); return null }
      if (!flow.checks[0]?.ok) { rejected.push({ taskId: r.taskId, why: `sums differ ${JSON.stringify(flow.checks[0]?.detail)}` }); return null }
      return flow
    })
    for (const { run, position, found } of picked) {
      cases.push({
        taskId: run.taskId, group: g.stats.key, agentId: run.agentId, trigger: run.trigger, resumed: run.resumed,
        startedAt: run.startedAt, position, groupRuns: g.list.length,
        startTokens: run.startTokens, inputSide: run.inputSide, output: run.output,
        calls: found.boxes.filter((b) => b.kind === "call").length,
        tools: found.boxes.filter((b) => b.kind === "tool").length,
        ms: run.ms, blocks: found.boxes.find((b) => b.kind === "prompt")?.blocks ?? [],
        matchedBy: found.source!.matchedBy,
      })
      opts.onCase?.(cases.length, wanted)
    }
  }

  const blockNames = new Map<string, number[]>()
  for (const c of cases) for (const b of c.blocks) {
    // "Tool schemas (41)" and "(43)" are the same block.
    const name = b.name.replace(/ \(\d+\)$/, "")
    const list = blockNames.get(name)
    if (list) list.push(b.estTokens)
    else blockNames.set(name, [b.estTokens])
  }
  const blocks = [...blockNames.entries()]
    .map(([name, v]) => { const s = spread(v); return { name, cases: s.n, p50Tokens: s.p50, p90Tokens: s.p90 } })
    .sort((a, b) => (b.p50Tokens ?? 0) - (a.p50Tokens ?? 0))

  const casesJson = casesFile(cases)
  const baseline: Baseline = {
    format: BENCH_FORMAT, label: opts.label, frozenAt: new Date().toISOString(),
    window: { since: new Date(opts.since).toISOString(), until: new Date(opts.until).toISOString() },
    selection: {
      perGroup: opts.perGroup, minRuns: opts.minRuns,
      order: "group runs sorted by input-side tokens then task id; cases evenly spaced from smallest to largest",
      accept: "a case is kept only if its Claude Code log is found and its calls add up exactly to the run row; else the nearest neighbour is tried",
    },
    totals: {
      runs: runs.length, groups: groups.length, groupsWithEnough: groups.filter((g) => g.stats.enough).length,
      startTokens: spread(runs.map((r) => r.startTokens)), inputSide: spread(runs.map((r) => r.inputSide)),
      output: spread(runs.map((r) => r.output)), turns: spread(runs.map((r) => r.turns)), ms: spread(runs.map((r) => r.ms)),
    },
    groups: groups.map((g) => g.stats),
    accuracy: { casesWanted: wanted, cases: cases.length, tried, rejected },
    blocks,
    casesSha256: createHash("sha256").update(casesJson).digest("hex"),
  }
  return { baseline, cases }
}

export const casesFile = (cases: readonly BenchCase[]): string => JSON.stringify({ format: BENCH_FORMAT, cases }, null, 2) + "\n"

/** Write the frozen files. A label is frozen once: refuses to overwrite unless `force`. */
export function writeFrozen(dir: string, frozen: { baseline: Baseline; cases: BenchCase[] }, force = false): { baseline: string; cases: string } {
  const out = { baseline: join(dir, "baseline.json"), cases: join(dir, "cases.json") }
  if (!force && (existsSync(out.baseline) || existsSync(out.cases))) {
    throw new Error(`${dir} is already frozen; a baseline is never overwritten (use a new label, or --force)`)
  }
  mkdirSync(dir, { recursive: true })
  writeFileSync(out.cases, casesFile(frozen.cases))
  writeFileSync(out.baseline, JSON.stringify(frozen.baseline, null, 2) + "\n")
  return out
}
