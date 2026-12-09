// --- Accuracy check over many runs (#3138) ---
//
// `agentx trace flow --check --since 7d`: for the newest finished Claude
// runs with tokens, draw each flow and count how many add up exactly to
// their run row. This is the proof the diagram's numbers can be trusted.
// Reads only. Bounded by `limit` (each run reads a session log).

import type Database from "better-sqlite3"
import { homedir } from "os"
import { isClaudeModel } from "@/daemon/token-tracker"
import { getTrace } from "@/storage/traces"
import { readRunFlow } from "./build"

export interface FlowCheckReport {
  since: number
  /** Runs read. */
  runs: number
  /** Runs whose log was found. */
  matched: number
  /** Runs whose calls add up to the run row exactly. */
  exact: number
  /** Found by session id, not by time window. */
  bySession: number
  /** Runs that did not add up, or had no log: id and why. */
  misses: Array<{ taskId: string; agentId: string; why: string }>
}

export function checkFlows(db: Database.Database, opts: { since: number; limit: number; workspaceOf: (agentId: string) => string | null | undefined; home?: string; agentId?: string }): FlowCheckReport {
  // The same model rule as the Flow tab (build.ts), so the check counts
  // every run the tab draws: ids only, filtered here, then the limit.
  const ids = (db.prepare(`
    SELECT task_id, model FROM task_traces
     WHERE started_at >= ? AND status = 'ok' AND input_tokens IS NOT NULL ${opts.agentId ? "AND agent_id = ?" : ""}
     ORDER BY started_at DESC
  `).all(...[opts.since, ...(opts.agentId ? [opts.agentId] : [])]) as Array<{ task_id: string; model: string | null }>)
    .filter((r) => !r.model || isClaudeModel(r.model))
    .slice(0, opts.limit)
  const report: FlowCheckReport = { since: opts.since, runs: 0, matched: 0, exact: 0, bySession: 0, misses: [] }
  for (const { task_id } of ids) {
    const rec = getTrace(db, task_id)
    if (!rec) continue
    report.runs++
    const flow = readRunFlow(rec.task, rec.steps, opts.workspaceOf, opts.home ?? homedir())
    if (!flow.source) {
      report.misses.push({ taskId: task_id, agentId: rec.task.agentId, why: flow.gaps[0] ?? "no log" })
      continue
    }
    report.matched++
    if (flow.source.matchedBy === "session") report.bySession++
    const sums = flow.checks[0]
    if (sums?.ok) report.exact++
    else report.misses.push({ taskId: task_id, agentId: rec.task.agentId, why: `sums differ ${JSON.stringify(sums?.detail)}` })
  }
  return report
}
