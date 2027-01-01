// --- What the situation check changed (#2490) ---
//
// Two counts, read from what is already kept: how scheduled runs ended
// their check (the run records), and how often the owner said no to a card
// a scheduled run raised, before the checks began and since. A card belongs
// to a run when its agent raised it while that run was going. A run record
// names its job, not its agent: the caller says whose job it is.

import { existsSync, readdirSync, readFileSync } from "fs"
import { resolve } from "path"
import { listCards } from "@/approvals/cards"
import { runFileTime } from "@/crons/run-history"

const DAY_MS = 86_400_000

export interface Rejections { runs: number; rejected: number; from: string; to: string }
export interface SituationCounts {
  days: number
  /** The first run on record that stated an outcome; null: none yet. */
  since: string | null
  proceeded: number
  adjusted: number
  asked: number
  /** Runs since then that stated none: command jobs, failed runs, or the line was left out. */
  unstated: number
  before: Rejections | null
  after: Rejections | null
}

interface Run { agent?: string; start: number; end: number; outcome?: string }

function readRuns(root: string, agentOf: (job: string) => string | undefined): Run[] {
  const dir = resolve(root, ".agentx/cron/runs")
  if (!existsSync(dir)) return []
  const out: Run[] = []
  for (const job of readdirSync(dir, { withFileTypes: true })) {
    if (!job.isDirectory()) continue
    for (const name of readdirSync(resolve(dir, job.name))) {
      const at = runFileTime(name)
      if (at === null) continue
      try {
        const r = JSON.parse(readFileSync(resolve(dir, job.name, name), "utf-8"))
        // A precheck that found nothing, or a limit, started no run.
        if (r.skipped || r.held) continue
        const end = Date.parse(r.completedAt)
        out.push({ agent: agentOf(job.name), start: at, end: Number.isFinite(end) ? end : at, ...(r.situation?.outcome ? { outcome: String(r.situation.outcome) } : {}) })
      } catch { /* a record that does not parse is not counted */ }
    }
  }
  return out
}

export function situationCounts(root: string, opts: { days: number; now: number; agentOf: (job: string) => string | undefined }): SituationCounts {
  const { days, now } = opts
  const runs = readRuns(root, opts.agentOf)
  const first = runs.filter((r) => r.outcome).reduce((m, r) => Math.min(m, r.start), Infinity)
  const none = { days, since: null, proceeded: 0, adjusted: 0, asked: 0, unstated: 0, before: null, after: null }
  if (!Number.isFinite(first)) return none
  const from = Math.max(first, now - days * DAY_MS)
  const recent = runs.filter((r) => r.start >= from && r.start <= now)
  const count = (o: string) => recent.filter((r) => r.outcome === o).length
  const no = listCards(root).filter((c) => c.status === "decided" && c.verdict === "no" && !c.node)
  const rejections = (a: number, b: number): Rejections => {
    const inside = runs.filter((r) => r.start >= a && r.start < b)
    const rejected = no.filter((c) => {
      const at = Date.parse(c.created_at)
      return inside.some((r) => r.agent === c.raised_by && at >= r.start && at <= r.end)
    }).length
    return { runs: inside.length, rejected, from: new Date(a).toISOString(), to: new Date(b).toISOString() }
  }
  return {
    days, since: new Date(first).toISOString(),
    proceeded: count("proceeded"), adjusted: count("adjusted"), asked: count("asked"),
    unstated: recent.filter((r) => !r.outcome).length,
    before: rejections(first - days * DAY_MS, first), after: rejections(from, now + 1),
  }
}

export function countLines(c: SituationCounts): string[] {
  if (!c.since || !c.before || !c.after) return ["No scheduled run has stated the outcome of a situation check yet."]
  const of = (r: Rejections) => `${r.rejected} card(s) answered no, from ${r.runs} run(s)`
  return [
    `Situation checks, last ${c.days} days (first one ${c.since.slice(0, 10)})`,
    `Went ahead: ${c.proceeded}   Adjusted: ${c.adjusted}   Asked: ${c.asked}   Not stated: ${c.unstated}`,
    `Owner's no, the ${c.days} days before: ${of(c.before)}`,
    `Owner's no, since: ${of(c.after)}`,
  ]
}
