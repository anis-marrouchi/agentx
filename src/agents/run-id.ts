// --- A run's own id from its trace id (#2101 R18) ---
//
// A run has two ids. The registry keys it by its run id
// (RunningTask.id, `<epoch ms>-<random>`): the task history file, the
// live output, stop and follow-up all use it. Its trace is kept under a
// ULID (task_traces.task_id, RunningTask.traceId), and that is what a
// request's run link holds, so the Hub's Task page names runs by it.
// The node's task routes take either: this finds the run id a trace id
// stands for among the agent's saved records.
//
// Pure: the caller lists the record ids and reads one, so
// test/run-id.test.ts runs it on plain data.
import { decodeTime } from "@/intent/ulid"

/** A ULID, as task_traces keeps a run's trace. */
export function isTraceId(id: string): boolean {
  return /^[0-9A-HJKMNP-TV-Z]{26}$/.test(id)
}

/** The epoch ms a run id starts with, or null when it is not one. */
export function runIdTime(id: string): number | null {
  const m = /^(\d{13})-/.exec(id)
  return m ? Number(m[1]) : null
}

/** How far before its trace a run's id may have been made. The trace is
 *  allocated a few steps after the run starts (registry execute). */
export const TRACE_AFTER_RUN_MS = 60_000

/** The UTC days a run with this trace was saved under: the record is
 *  filed by the day it ended, the trace's own day or a later one. */
export function traceDays(traceId: string, days = 2): string[] {
  const t = decodeTime(traceId)
  return Array.from({ length: days }, (_, i) => new Date(t + i * 86_400_000).toISOString().slice(0, 10))
}

/**
 * The saved record a trace id stands for, among `ids` (record ids of one
 * agent). A record that keeps its trace id must match it exactly. One
 * saved before records kept it matches by time: the nearest run that
 * started at most TRACE_AFTER_RUN_MS before the trace. Null when none fits.
 */
export function recordIdForTrace(
  traceId: string,
  ids: readonly string[],
  read: (id: string) => { traceId?: string } | null,
): string | null {
  if (!isTraceId(traceId)) return null
  const at = decodeTime(traceId)
  const near = ids
    .map((id) => ({ id, t: runIdTime(id) }))
    .filter((c): c is { id: string; t: number } => c.t !== null && c.t <= at && at - c.t <= TRACE_AFTER_RUN_MS)
    .sort((a, b) => b.t - a.t)
  let older: string | null = null
  for (const c of near) {
    const rec = read(c.id)
    if (!rec) continue
    if (rec.traceId === traceId) return c.id
    if (!rec.traceId && older === null) older = c.id
  }
  return older
}
