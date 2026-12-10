// --- Is each job model row still worth it? (#2891, PR 5) ---
//
// A row in decisions.routing.jobModels moves the new sessions of one job
// to a cheaper model (#2012). Nothing read the row's `since` afterwards, so
// nobody could tell whether it held. This reads task_traces per row and
// answers four things:
//
//   applied   of the row's fresh runs since `since`, the share that ran on
//             the row's model (warm follow-ups keep their model, so this is
//             over fresh runs only)
//   cost      dollars and median tokens per run, after against the same
//             span before `since`
//   failures  the share of runs that did not end ok
//   redos     a run on the row's model whose chat got another run of the
//             same agent on a different model within an hour: the cheap
//             answer was not enough
//   hand-overs  a lean wake that handed its work over to a full run
//             (wake kind job-full or <kind>-full, jobs/lean-wake.ts, #2891
//             cut 2 and 2b): planned, so not a redo; counted apart
//
// Redos above REDO_LIMIT flag the row to turn off. Read only; it never
// changes config.

import type Database from "better-sqlite3"

export const REDO_WINDOW_MS = 60 * 60_000
export const REDO_LIMIT = 0.1
export const APPLIED_MIN = 0.8
/** Fewer routed runs than this: too few to judge. */
export const MIN_RUNS = 10
const DAY_MS = 86_400_000

export interface CheckRow {
  agent?: string
  channel: string
  job: string
  model: string
  since?: string
  off?: string
}

export interface SpanNumbers {
  runs: number
  medianTokens: number
  usdPerRun: number | null
}

export interface RowCheck {
  row: string
  from: number
  to: number
  before: SpanNumbers | null
  after: SpanNumbers
  fresh: number
  routed: number
  appliedShare: number | null
  failRate: number | null
  redos: number
  /** What the redos were, "<wake kind> on <model>" → count, so a person can
   *  tell a real redo from a normal follow-up (owner-words, a [1m] model)
   *  before setting `off`. */
  redoKinds: Record<string, number>
  redoRate: number | null
  /** Runs on the row's model whose work a full run took over (`*-full`). */
  handOvers: number
  handOverRate: number | null
  verdict: "keep" | "turn off" | "not applied" | "too few runs" | "off"
  why: string
}

/** The SQL that picks one row's runs, after the same rules as jobTypeOf in
 *  src/improve/cost.ts: a workflow id, a `cron:<id>` chat, or a wake kind. */
export function rowWhere(row: CheckRow, t = ""): { sql: string; args: unknown[] } {
  const parts = [`${t}channel = ?`]
  const args: unknown[] = [row.channel]
  if (row.agent) { parts.push(`${t}agent_id = ?`); args.push(row.agent) }
  if (row.job === "*") {
    // Every run on the channel but the wake:owner-words reopen (tableModelFor);
    // runs an exact row names are counted under that row as well.
    parts.push(`(${t}wake_kind IS NULL OR ${t}wake_kind <> 'owner-words')`)
  } else if (row.job.startsWith("wake:")) {
    parts.push(`${t}workflow_id IS NULL AND (${t}chat_id IS NULL OR ${t}chat_id NOT LIKE 'cron:%') AND ${t}wake_kind = ?`)
    args.push(row.job.slice(5))
  } else {
    parts.push(`(${t}workflow_id = ? OR (${t}workflow_id IS NULL AND ${t}chat_id = ?))`)
    args.push(row.job, `cron:${row.job}`)
  }
  return { sql: parts.join(" AND "), args }
}

/** Base + tier2 tokens of a trace row, as in src/improve/cost.ts. */
const totalSql = (t: string) => ["input", "output", "cache_read", "cache_create"]
  .flatMap((c) => [`COALESCE(${t}${c}_tokens, 0)`, `COALESCE(${t}tier2_${c}_tokens, 0)`]).join(" + ")

/** `redo`: the first redo run as "<wake kind> on <model>", or null. */
interface RunLine { model: string | null; status: string; resumed: number | null; t: number; usd: number | null; redo: string | null; handover: number }

function spanNumbers(runs: RunLine[]): SpanNumbers {
  const ok = runs.filter((r) => r.status === "ok" && r.t > 0).map((r) => r.t).sort((a, b) => a - b)
  const mid = ok.length ? (ok.length % 2 ? ok[(ok.length - 1) / 2] : (ok[ok.length / 2 - 1] + ok[ok.length / 2]) / 2) : 0
  const priced = runs.filter((r) => typeof r.usd === "number")
  const usd = priced.length ? priced.reduce((s, r) => s + (r.usd as number), 0) / priced.length : null
  return { runs: runs.length, medianTokens: Math.round(mid), usdPerRun: usd === null ? null : Math.round(usd * 1000) / 1000 }
}

/** A trace's model is the row's model (a dated suffix still counts). */
export function onModel(traceModel: string | null, rowModel: string): boolean {
  return !!traceModel && (traceModel === rowModel || traceModel.startsWith(`${rowModel}-`) || traceModel.startsWith(`${rowModel}[`))
}

function readRuns(db: Database.Database, row: CheckRow, from: number, to: number): RunLine[] {
  const w = rowWhere(row, "r.")
  return db.prepare(`
    SELECT r.model, r.status, r.resumed, (${totalSql("r.")}) AS t, r.cost_usd AS usd,
      (SELECT COALESCE(n.wake_kind, '-') || ' on ' || n.model FROM task_traces n WHERE n.agent_id = r.agent_id AND n.chat_id = r.chat_id
        AND n.started_at > r.started_at AND n.started_at <= r.started_at + ? AND n.model IS NOT NULL AND n.model <> r.model
        AND COALESCE(n.wake_kind, '') NOT LIKE '%-full'
        ORDER BY n.started_at LIMIT 1) AS redo,
      EXISTS (SELECT 1 FROM task_traces h WHERE h.agent_id = r.agent_id AND h.chat_id = r.chat_id
        AND h.started_at > r.started_at AND h.started_at <= r.started_at + ? AND h.wake_kind LIKE '%-full') AS handover
    FROM task_traces r WHERE ${w.sql} AND r.started_at >= ? AND r.started_at < ?
  `).all(REDO_WINDOW_MS, REDO_WINDOW_MS, ...w.args, from, to) as RunLine[]
}

/** One row's check. `days` sets the span when the row has no `since`. */
export function checkRow(db: Database.Database, row: CheckRow, now: number, days = 7): RowCheck {
  const label = `${row.agent ?? "*"} ${row.channel} ${row.job} → ${row.model}`
  const sinceMs = row.since ? Date.parse(row.since) : NaN
  const from = Number.isFinite(sinceMs) ? sinceMs : now - days * DAY_MS
  const after = readRuns(db, row, from, now)
  const before = Number.isFinite(sinceMs) ? spanNumbers(readRuns(db, row, from - (now - from), from)) : null
  // A run with no model recorded (it never started a model) says nothing
  // about whether the row applied.
  const fresh = after.filter((r) => r.resumed !== 1 && r.model)
  const routedRuns = after.filter((r) => onModel(r.model, row.model))
  const routed = fresh.filter((r) => onModel(r.model, row.model)).length
  const redoKinds: Record<string, number> = {}
  for (const r of routedRuns) if (r.redo) redoKinds[r.redo] = (redoKinds[r.redo] ?? 0) + 1
  const redos = routedRuns.filter((r) => r.redo).length
  const share = (n: number, d: number) => (d ? Math.round((n / d) * 1000) / 1000 : null)
  const appliedShare = share(routed, fresh.length)
  const redoRate = share(redos, routedRuns.length)
  const handOvers = routedRuns.filter((r) => r.handover).length
  const handOverRate = share(handOvers, routedRuns.length)
  const failRate = share(after.filter((r) => r.status !== "ok").length, after.length)
  const pct = (x: number | null) => (x === null ? "-" : `${Math.round(x * 100)}%`)
  let verdict: RowCheck["verdict"]
  let why: string
  if (row.off) { verdict = "off"; why = `row is off: ${row.off}` }
  else if (routedRuns.length < MIN_RUNS) { verdict = "too few runs"; why = `${routedRuns.length} runs on ${row.model}, need ${MIN_RUNS}` }
  else if (redoRate !== null && redoRate > REDO_LIMIT) { verdict = "turn off"; why = `redos ${pct(redoRate)} > ${pct(REDO_LIMIT)}` }
  else if (appliedShare !== null && appliedShare < APPLIED_MIN) { verdict = "not applied"; why = `${pct(appliedShare)} of fresh runs on ${row.model}, expected ≥ ${pct(APPLIED_MIN)}` }
  else { verdict = "keep"; why = `redos ${pct(redoRate)}, applied ${pct(appliedShare)}` }
  return { row: label, from, to: now, before, after: spanNumbers(after), fresh: fresh.length, routed, appliedShare, failRate, redos, redoKinds, redoRate, handOvers, handOverRate, verdict, why }
}
