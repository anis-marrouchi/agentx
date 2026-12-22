import { readdir, readFile } from "fs/promises"
import { join } from "path"
import type { RunPriority } from "../agents/plan-priority"
import type { WaitReason } from "./queue"

// --- When a waiting run may start (#3288) ---
//
// A guess from how long the agent's last runs of the same class took, shown
// with "~". No guess is better than a made-up one: with fewer than five runs
// to go by, or while the machine holds the run, there is none.

/** Runs kept per agent and class. */
export const RUNS_KEPT = 20
/** Fewer runs than this give no estimate. */
export const MIN_RUNS = 5
/** Saved records read for one agent: enough for a rare class to show up. */
const RECORDS_READ = 80

export interface PastRun { id: string; runClass: RunPriority; ms: number }

/** How long each agent's last runs took, by class. Fed by the one writer of
 *  the task history; the runs from before this start are read once, in the
 *  background, the first time the agent has a run waiting. */
export class RunTimes {
  private runs = new Map<string, Array<{ id: string; ms: number }>>()
  private asked = new Set<string>()
  /** Reads an agent's saved runs, newest first. */
  history: ((agentId: string) => Promise<PastRun[]>) | null = null

  constructor(private readonly log: (msg: string) => void = () => {}) {}

  private key(agentId: string, runClass: RunPriority): string {
    return `${agentId}\u0000${runClass}`
  }

  /** A run ended. The same record saved again counts once. */
  record(agentId: string, run: PastRun): void {
    const key = this.key(agentId, run.runClass)
    const list = this.runs.get(key) ?? []
    if (!Number.isFinite(run.ms) || run.ms < 0 || list.some((r) => r.id === run.id)) return
    this.runs.set(key, [{ id: run.id, ms: run.ms }, ...list].slice(0, RUNS_KEPT))
  }

  /** Starts reading the agent's saved runs, once. Never blocks the caller. */
  want(agentId: string): Promise<void> {
    if (!this.history || this.asked.has(agentId)) return Promise.resolve()
    this.asked.add(agentId)
    return this.history(agentId).then((past) => {
      for (const p of past) {
        const key = this.key(agentId, p.runClass)
        const list = this.runs.get(key) ?? []
        // Older than what ended since the start, so it goes after it.
        if (list.length < RUNS_KEPT && Number.isFinite(p.ms) && p.ms >= 0 && !list.some((r) => r.id === p.id)) this.runs.set(key, [...list, { id: p.id, ms: p.ms }])
      }
    }).catch((err) => { this.log(`[admission] ${agentId}: could not read past run times: ${err instanceof Error ? err.message : String(err)}`) })
  }

  /** How much longer a run that has gone on for `elapsedMs` is likely to
   *  take: the median of the past runs that lasted longer. Null when there
   *  is too little to go by, or when no past run took this long. */
  left(agentId: string, runClass: RunPriority | undefined, elapsedMs = 0): number | null {
    const all = runClass ? this.runs.get(this.key(agentId, runClass)) ?? [] : []
    if (all.length < MIN_RUNS) return null
    const longer = all.map((r) => r.ms).filter((ms) => ms > elapsedMs || elapsedMs === 0).sort((a, b) => a - b)
    if (!longer.length) return null
    const mid = longer.length >> 1
    return (longer.length % 2 ? longer[mid] : (longer[mid - 1] + longer[mid]) / 2) - elapsedMs
  }
}

/** The agent's newest saved runs from its task-history folder
 *  (`<dir>/<yyyy-mm-dd>/<id>.json`), newest first. */
export async function readPastRuns(dir: string, classOf: (record: any) => RunPriority, limit = RECORDS_READ): Promise<PastRun[]> {
  const missing = (err: any): string[] => { if (err?.code === "ENOENT") return []; throw err }
  const days = (await readdir(dir).catch(missing)).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort().reverse()
  const out: PastRun[] = []
  for (const day of days) {
    const files = (await readdir(join(dir, day)).catch(missing)).filter((f) => f.endsWith(".json")).sort().reverse()
    for (const f of files) {
      if (out.length >= limit) return out
      let record: any
      // One unreadable record says nothing about the others.
      try { record = JSON.parse(await readFile(join(dir, day, f), "utf-8")) } catch { continue }
      if (typeof record?.id === "string" && typeof record.durationMs === "number") out.push({ id: record.id, runClass: classOf(record), ms: record.durationMs })
    }
  }
  return out
}

export interface EstimateRunning { agentId: string; channel: string; chatId?: string; runId?: string; runClass?: RunPriority; startedAt: number }
export interface EstimateWaiting { id: string; agentId: string; runClass?: RunPriority; waits: WaitReason[]; blockedBy: string[] }

/** When each waiting run may start, in queue order; runs with no estimate are
 *  left out. Plays the line forward: each run that starts takes the place of
 *  the one it waited behind, for as long as its own class usually takes. */
export function estimateStarts(waiting: EstimateWaiting[], running: EstimateRunning[], times: Pick<RunTimes, "left">, now: number): Map<string, number> {
  const out = new Map<string, number>()
  // Infinity: nobody can say.
  const slots = new Map<string, number[]>()
  const ends = new Map<string, number>()
  for (const r of running) {
    const left = times.left(r.agentId, r.runClass, Math.max(0, now - r.startedAt))
    const end = left === null ? Infinity : now + left
    slots.set(r.agentId, [...(slots.get(r.agentId) ?? []), end])
    if (r.runId) ends.set(r.runId, end)
    if (r.chatId) ends.set(`${r.channel}:${r.chatId}`, end)
  }
  for (const w of waiting) {
    const lanes = slots.get(w.agentId) ?? []
    const byMachine = !w.waits.length || w.blockedBy.some((b) => !w.waits.some((x) => x.text === b))
    const others = w.waits.filter((x) => x.kind !== "slot")
    const forSlot = others.length < w.waits.length
    let at = byMachine ? Infinity : now
    if (forSlot) at = Math.max(at, lanes.length ? Math.min(...lanes) : Infinity)
    for (const x of others) at = Math.max(at, ends.get(x.behind ?? "") ?? Infinity)
    if (Number.isFinite(at)) out.set(w.id, at)
    const end = at + (times.left(w.agentId, w.runClass) ?? Infinity)
    if (forSlot && lanes.length) lanes[lanes.indexOf(Math.min(...lanes))] = end
    else lanes.push(end)
    slots.set(w.agentId, lanes)
    for (const x of others) if (x.behind) ends.set(x.behind, end)
  }
  return out
}
