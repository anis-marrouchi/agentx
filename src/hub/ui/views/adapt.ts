// What the daemon keeps, turned into the data views' input (#2755). With
// types.ts, the one place that knows the daemon's records. The views never
// fetch; a page reads its data and passes it through here (V8).
import type { PartState } from "../agent/types"
import { stepPartState } from "../agent/adapt"
import type { DayTokensPart, LaneStepPart, UsageWindowPart, WaterfallStepPart } from "./types"
import type { RunFlow } from "@/traces/flow/types"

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

/** A run's flow (#3138, src/traces/flow/types.ts) on one axis: each model
 *  call, then the tools it called nested under it, with their tokens, cost
 *  and result size. A call with no logged request time starts where the
 *  one before it ended. A tool with no result yet runs to `now` while the
 *  run goes. The costliest call is the marker. */
export function flowParts(flow: Pick<RunFlow, "boxes" | "run">, now = Date.now()): { steps: WaterfallStepPart[]; marker?: { id: string; word: string } } {
  const steps: WaterfallStepPart[] = []
  let marker: { id: string; word: string } | undefined
  let prevEnd = flow.run.startedAt
  const going = flow.run.status === "in-flight"
  flow.boxes.forEach((b, i) => {
    if (b.kind !== "call" && b.kind !== "tool") return
    const id = b.kind + "-" + i
    const start = b.start ?? prevEnd
    const end = b.end ?? (going ? now : start)
    const t = b.tokens ?? {}
    const figures = b.kind === "call"
      ? "in " + tokens((t.input ?? 0) + (t.cacheRead ?? 0) + (t.cacheWrite ?? 0)) + " · out " + tokens(t.output ?? 0) + (b.cost != null ? " · ~$" + b.cost.toFixed(b.cost < 0.01 ? 4 : 3) : "")
      : b.resultChars != null ? "result " + tokens(b.resultChars) + " chars" : undefined
    const state: PartState = b.error ? "failed" : b.end == null && going ? "running" : "done"
    steps.push({ id, title: b.title, state, startAt: start, durationMs: Math.max(0, end - start), depth: b.kind === "tool" ? 1 : 0, ...(figures ? { figures } : {}), ...(b.source ? { source: b.source } : {}), ...(b.error ? { note: "The tool returned an error." } : {}) })
    if (b.costliest) marker = { id, word: "Costliest" }
    if (b.kind === "call") prevEnd = end
  })
  return { steps, marker }
}
