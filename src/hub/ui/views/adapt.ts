// What the daemon keeps, turned into the data views' input (#2755). With
// types.ts, the one place that knows the daemon's records. The views never
// fetch; a page reads its data and passes it through here (V8).
import type { PartState } from "../agent/types"
import { stepPartState } from "../agent/adapt"
import type { DayTokensPart, LaneStepPart, UsageWindowPart, WaterfallStepPart } from "./types"

/** The parts of a plan step (plan-store PlanStep) the lanes read. */
export interface LaneStepLike { idx: number; name: string; agentId: string; state: string; dispatchedAt: number | null; updatedAt: number }

/** A request's plan, each step in its owner's lane. A finished step ends at
 *  its last update; an open one runs to now. */
export function laneParts(plan: LaneStepLike[], nameOf: (agentId: string) => string): LaneStepPart[] {
  return plan.map((s) => {
    const state = stepPartState(s.state)
    return {
      id: String(s.idx),
      title: s.name,
      owner: s.agentId ? nameOf(s.agentId) : "Unassigned",
      state,
      startAt: s.dispatchedAt,
      endAt: s.dispatchedAt !== null && (state === "done" || state === "skipped") ? s.updatedAt : null,
    }
  })
}

/** A run step's status (WorkflowRun history) as the one state set. */
export function runStepState(status: string): PartState {
  switch (status) {
    case "ok": case "completed": case "done": return "done"
    case "failed": case "timeout": case "error": return "failed"
    case "running": return "running"
    case "paused": case "waiting": return "waiting"
    case "skipped": return "skipped"
    case "canceled": case "cancelled": return "cancelled"
    default: return "pending"
  }
}

/** The parts of a run's history entry (WorkflowRun history) the waterfall
 *  reads. Not the run record: it drops pauses, and a pause is where a run
 *  waits for a child run or a person. */
export interface RunEntryLike { nodeId: string; status: string; startedAt?: string; at: string; durationMs?: number; note?: string }

/** A run's history on one axis. A pause and its resume become one dashed
 *  wait row ("Wait: link check", short enough for 390 px); a pause with no resume yet is
 *  still waiting, up to the run's last entry. */
export function waterfallParts(history: RunEntryLike[], titleOf: (nodeId: string) => string = (id) => id): WaterfallStepPart[] {
  const out: WaterfallStepPart[] = []
  const paused = new Map<string, number>()
  let prevAt: number | null = null
  for (const h of history) {
    const at = Date.parse(h.at)
    const start = h.startedAt ? Date.parse(h.startedAt) : prevAt ?? at
    if (h.status === "paused") paused.set(h.nodeId, start)
    else if (h.status === "resumed") {
      const from = paused.get(h.nodeId)
      if (from !== undefined) {
        out.push({ id: "wait-" + h.nodeId + "-" + out.length, title: "Wait: " + titleOf(h.nodeId), state: "done", startAt: from, durationMs: at - from, wait: true })
        paused.delete(h.nodeId)
      }
    } else {
      out.push({ id: h.nodeId + "-" + out.length, title: titleOf(h.nodeId), state: runStepState(h.status), startAt: start, durationMs: h.durationMs ?? Math.max(0, at - start), ...(h.note ? { note: h.note } : {}) })
    }
    prevAt = at
  }
  for (const [nodeId, from] of paused) {
    out.push({ id: "wait-" + nodeId, title: "Wait: " + titleOf(nodeId), state: "waiting", startAt: from, durationMs: Math.max(0, (prevAt ?? from) - from), wait: true })
  }
  return out.sort((a, b) => a.startAt - b.startAt)
}

const WINDOW: Record<string, { words: string; ms: number }> = {
  five_hour: { words: "these 5 hours", ms: 5 * 3600_000 },
  seven_day: { words: "this week", ms: 7 * 86400_000 },
  seven_day_opus: { words: "this week, Opus", ms: 7 * 86400_000 },
  seven_day_sonnet: { words: "this week, Sonnet", ms: 7 * 86400_000 },
  seven_day_fable: { words: "this week, Fable", ms: 7 * 86400_000 },
}

/** The parts of a usage account (hub-usage-api HubAccountUsage) the meter reads. */
export interface UsageAccountLike {
  name: string
  active: boolean
  signedOut?: true
  rows: { window: string; utilization?: number; resetsAt?: number; burnPerHour?: number }[]
}

/** Every window with a percentage and a reset, one row each. A window the
 *  meter cannot place in time (unknown length, no reset) is left out; a
 *  signed-out account keeps one row that asks for a sign-in. */
export function usageParts(accounts: UsageAccountLike[]): UsageWindowPart[] {
  const out: UsageWindowPart[] = []
  for (const a of accounts) {
    if (a.signedOut) { out.push({ id: a.name, label: a.name, used: 0, startAt: 0, resetsAt: 0, active: a.active, signedOut: true }); continue }
    let first = true
    for (const r of a.rows) {
      const w = WINDOW[r.window]
      if (!w || r.utilization === undefined || !r.resetsAt) continue
      // "In use" once per account, on its first window.
      out.push({ id: a.name + ":" + r.window, label: a.name + ", " + w.words, used: Math.min(1, Math.max(0, r.utilization)), startAt: r.resetsAt - w.ms, resetsAt: r.resetsAt, active: a.active && first, ...(r.burnPerHour !== undefined && { burnPerHour: r.burnPerHour }) })
      first = false
    }
  }
  return out
}

/** The parts of a daily usage row (usage_daily, summed over agents and models) the bars read. */
export interface DayUsageLike { day: string; tasks: number; input: number; output: number; cacheRead: number; cacheCreate: number }

export function dayParts(rows: DayUsageLike[]): DayTokensPart[] {
  return [...rows].sort((a, b) => a.day.localeCompare(b.day))
    .map((r) => ({ day: r.day, tasks: r.tasks, fresh: r.input + r.cacheCreate, cacheRead: r.cacheRead, output: r.output }))
}

/** "1.2 B", "428 M", "12 k", "940": token counts at a glance. */
export function tokens(n: number): string {
  const a = Math.abs(n)
  if (a >= 1e9) return (n / 1e9).toFixed(a >= 1e10 ? 0 : 1) + " B"
  if (a >= 1e6) return (n / 1e6).toFixed(a >= 1e7 ? 0 : 1) + " M"
  if (a >= 1e3) return (n / 1e3).toFixed(a >= 1e4 ? 0 : 1) + " k"
  return String(Math.round(n))
}
