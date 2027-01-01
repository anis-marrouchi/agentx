import type Database from "better-sqlite3"
import { logger } from "@/utils/logger"
import { earlierMinutes, estimateFrom, estimateInWords, minutesInWords, sizeCutsOf, type HistoryRow, type LabelEstimate } from "./label-estimates"
import { applyRules, FACETS, labelsOf, NO_RULES, projectOfLink, sizeAtArrival, type Facet, type LabelRules, type Labels } from "./labels"

// --- Labels, estimates and durations of work, kept (#3342) ---
//
// job_labels      the labels a job, request or promise got when it came in,
//                 and the estimate read from them (one row each)
// job_durations   what finished work really took: its runs, active and
//                 elapsed minutes, minutes per day (one row each). Kept
//                 after the request is pruned: it is the history estimates
//                 are read from.
// label_learning  per agent, what the nightly learning found: the order to
//                 drop labels in, and the values merged or split
// issue_labels    the labels an issue had when its event last came in

const MIN = 60_000
const DAY = 24 * 60 * MIN

/** The latest finished jobs of an agent an estimate is read from. */
export const HISTORY_ROWS = 1000
const HISTORY_TTL_MS = 60_000
/** A run with no end after this long is lost: it is not waited for. */
const LOST_RUN_MS = DAY

const ready = new WeakSet<Database.Database>()

export function ensureLabelTables(db: Database.Database): void {
  if (ready.has(db)) return
  db.exec(`
    CREATE TABLE IF NOT EXISTS job_labels (
      request_id TEXT PRIMARY KEY REFERENCES requests(id) ON DELETE CASCADE,
      agent_id TEXT NOT NULL,
      labels TEXT NOT NULL,
      estimate TEXT,
      labelled_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS job_durations (
      request_id TEXT PRIMARY KEY,
      agent_id TEXT NOT NULL,
      labels TEXT NOT NULL,
      home TEXT,
      runs INTEGER NOT NULL,
      active_minutes REAL NOT NULL,
      elapsed_minutes REAL NOT NULL,
      waiting_minutes REAL NOT NULL,
      by_day TEXT NOT NULL,
      days INTEGER NOT NULL,
      asked_at INTEGER NOT NULL,
      closed_at INTEGER NOT NULL,
      due_at INTEGER,
      given_minutes INTEGER,
      estimate TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_job_durations_agent ON job_durations(agent_id, closed_at);
    CREATE TABLE IF NOT EXISTS label_learning (
      agent_id TEXT PRIMARY KEY,
      drop_order TEXT,
      rules TEXT,
      earlier_rules TEXT,
      learned_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS issue_labels (
      home TEXT PRIMARY KEY,
      labels TEXT NOT NULL,
      at INTEGER NOT NULL
    );
  `)
  ready.add(db)
}

const hasTable = (db: Database.Database, name: string) =>
  !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name)

function readJson<T>(s: unknown, otherwise: T): T {
  if (typeof s !== "string" || !s) return otherwise
  try {
    return JSON.parse(s) as T
  } catch {
    // A row another version wrote: read as if it said nothing.
    return otherwise
  }
}

// ── Issue labels ──────────────────────────────────────────────────────────

/** One spelling per issue: its address as `owner/repo#12` (`!12` for a
 *  merge request), in lower case, whether it was given as that or a URL. */
function issueKey(home: string): string {
  const project = projectOfLink(home)
  const url = /\/(issues|pull|merge_requests)\/(\d+)/.exec(home)
  return project && url ? `${project}${url[1] === "merge_requests" ? "!" : "#"}${url[2]}` : home.trim().toLowerCase()
}

/** Keep the labels an issue's event carried, for work that names it. */
export function rememberIssueLabels(db: Database.Database, home: string, labels: readonly string[], now: number): void {
  ensureLabelTables(db)
  db.prepare("INSERT INTO issue_labels (home, labels, at) VALUES (?, ?, ?) ON CONFLICT(home) DO UPDATE SET labels = excluded.labels, at = excluded.at")
    .run(issueKey(home), JSON.stringify(labels.slice(0, 50)), now)
}

const issueLabelsOf = (db: Database.Database, home: string | null): string[] =>
  home ? readJson<string[]>((db.prepare("SELECT labels FROM issue_labels WHERE home = ?").get(issueKey(home)) as any)?.labels, []) : []

// ── What was learned ──────────────────────────────────────────────────────

export interface Learned { dropOrder: Facet[] | undefined; rules: LabelRules; learnedAt: number | null }

export function learnedOf(db: Database.Database, agentId: string): Learned {
  const r = hasTable(db, "label_learning") ? db.prepare("SELECT * FROM label_learning WHERE agent_id = ?").get(agentId) as any : undefined
  const order = readJson<Facet[]>(r?.drop_order, []).filter((f) => (FACETS as readonly string[]).includes(f))
  return { dropOrder: order.length ? order : undefined, rules: readJson<LabelRules>(r?.rules, NO_RULES), learnedAt: r?.learned_at ?? null }
}

export function saveDropOrder(db: Database.Database, agentId: string, order: Facet[], now: number): void {
  ensureLabelTables(db)
  db.prepare("INSERT INTO label_learning (agent_id, drop_order, learned_at) VALUES (?, ?, ?) ON CONFLICT(agent_id) DO UPDATE SET drop_order = excluded.drop_order, learned_at = excluded.learned_at")
    .run(agentId, JSON.stringify(order), now)
}

/** New merges and splits; the ones before are kept for one undo. */
export function saveRules(db: Database.Database, agentId: string, rules: LabelRules, now: number): void {
  ensureLabelTables(db)
  db.prepare(
    `INSERT INTO label_learning (agent_id, rules, learned_at) VALUES (?, ?, ?)
     ON CONFLICT(agent_id) DO UPDATE SET earlier_rules = rules, rules = excluded.rules, learned_at = excluded.learned_at`,
  ).run(agentId, JSON.stringify(rules), now)
  forgetHistory(db, agentId)
}

/** Back to the merges and splits before the last change; finished work a
 *  split had moved goes back too. False: none kept. */
export function undoRules(db: Database.Database, agentId: string): boolean {
  ensureLabelTables(db)
  const r = db.prepare("SELECT rules, earlier_rules FROM label_learning WHERE agent_id = ?").get(agentId) as { rules: string | null; earlier_rules: string | null } | undefined
  if (!r?.rules) return false
  const before = readJson<LabelRules>(r.earlier_rules, NO_RULES)
  db.transaction(() => {
    db.prepare("UPDATE label_learning SET rules = earlier_rules, earlier_rules = NULL WHERE agent_id = ?").run(agentId)
    for (const s of readJson<LabelRules>(r.rules, NO_RULES).splits) {
      if (!before.splits.some((b) => b.facet === s.facet && b.to === s.to)) relabelDurations(db, agentId, s.facet, s.to, s.from)
    }
  })()
  forgetHistory(db, agentId)
  return true
}

/** Finished work of an agent with one value of a label gets another, all
 *  of it or only where the words of the ask say so. */
export function relabelDurations(db: Database.Database, agentId: string, facet: Facet, from: string, to: string, when?: (text: string) => boolean): number {
  const rows = db.prepare(
    `SELECT d.request_id AS id, d.labels, COALESCE(r.headline, '') || char(10) || COALESCE(r.text, '') AS text
       FROM job_durations d LEFT JOIN requests r ON r.id = d.request_id WHERE d.agent_id = ? AND json_extract(d.labels, '$.' || ?) = ?`,
  ).all(agentId, facet, from) as Array<{ id: string; labels: string; text: string }>
  const write = db.prepare("UPDATE job_durations SET labels = ? WHERE request_id = ?")
  let n = 0
  for (const r of rows) {
    if (when && !when(r.text)) continue
    write.run(JSON.stringify({ ...readJson<Labels>(r.labels, {}), [facet]: to }), r.id)
    n++
  }
  forgetHistory(db, agentId)
  return n
}

// ── History ───────────────────────────────────────────────────────────────

const kept = new WeakMap<Database.Database, Map<string, { at: number; rows: HistoryRow[] }>>()

function forgetHistory(db: Database.Database, agentId: string): void {
  kept.get(db)?.delete(agentId)
}

/** An agent's latest finished jobs that had run time, newest first, with
 *  the learned merges applied. Kept for a minute. */
export function historyOf(db: Database.Database, agentId: string, now: number): HistoryRow[] {
  let agents = kept.get(db)
  if (!agents) kept.set(db, (agents = new Map()))
  const k = agents.get(agentId)
  if (k && now - k.at >= 0 && now - k.at < HISTORY_TTL_MS) return k.rows
  if (!hasTable(db, "job_durations")) return []
  const rules = learnedOf(db, agentId).rules
  const rows = (db.prepare(
    "SELECT request_id, labels, active_minutes, elapsed_minutes, home, closed_at FROM job_durations WHERE agent_id = ? AND runs > 0 ORDER BY closed_at DESC LIMIT ?",
  ).all(agentId, HISTORY_ROWS) as any[]).map((r): HistoryRow => ({
    id: r.request_id,
    labels: applyRules(readJson<Labels>(r.labels, {}), { merges: rules.merges, splits: [] }),
    active: r.active_minutes, elapsed: r.elapsed_minutes, home: r.home ?? null, closedAt: r.closed_at,
  }))
  agents.set(agentId, { at: now, rows })
  return rows
}

// ── Labels at arrival ─────────────────────────────────────────────────────

export interface LabelRecord { requestId: string; agentId: string; labels: Labels; estimate: LabelEstimate | null }

function labelsOfRow(db: Database.Database, r: any, history: HistoryRow[], rules: LabelRules, workflowId?: string | null): Labels {
  const home: string | null = r.home_link ?? null
  const issueLabels = issueLabelsOf(db, home)
  const labels = applyRules(labelsOf({
    text: r.text ?? "", headline: r.headline, channel: r.channel ?? "", chatId: r.chat_id ?? "", project: r.project, homeLink: home,
    requester: r.requester ?? r.person ?? r.sender ?? r.owed_to, workflowId, work: r.work, issueLabels,
  }), rules, `${r.headline ?? ""}\n${r.text ?? ""}`)
  const size = sizeAtArrival(
    { issueLabels, estimateMinutes: r.first_estimate_minutes ?? r.estimate_minutes, earlierMinutes: earlierMinutes(history, labels, home) },
    sizeCutsOf(history, labels.kind),
  )
  return size ? { ...labels, size } : labels
}

/** Labels a row and reads its estimate, in the same call that writes it.
 *  Again when the doer says what the work is (accept). Never fails the
 *  caller: work is recorded with or without its labels. */
export function labelWork(db: Database.Database, id: string, now: number, opts: { workflowId?: string | null } = {}): LabelRecord | null {
  try {
    ensureLabelTables(db)
    const r = db.prepare("SELECT * FROM requests WHERE id = ?").get(id) as any
    if (!r) return null
    const learned = learnedOf(db, r.agent_id)
    const history = historyOf(db, r.agent_id, now)
    const before = opts.workflowId === undefined ? labelRecordOf(db, id)?.labels : undefined
    const labels = labelsOfRow(db, r, history, learned.rules, opts.workflowId)
    // The workflow's name is known only when its run opens the job.
    if (before?.requester?.startsWith("workflow:") && !labels.requester) labels.requester = before.requester
    const estimate = estimateFrom(history, labels, learned.dropOrder)
    db.prepare(
      `INSERT INTO job_labels (request_id, agent_id, labels, estimate, labelled_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(request_id) DO UPDATE SET agent_id = excluded.agent_id, labels = excluded.labels, estimate = excluded.estimate, labelled_at = excluded.labelled_at`,
    ).run(id, r.agent_id, JSON.stringify(labels), estimate ? JSON.stringify(estimate) : null, now)
    return { requestId: id, agentId: r.agent_id, labels, estimate }
  } catch (e: any) {
    logger.warn(`[labels] ${id} not labelled: ${e?.message ?? e}`)
    return null
  }
}

/** The estimate for work not written down yet (a promise being made). */
export function estimateForAsk(db: Database.Database, ask: { agentId: string; text: string; work?: string | null; requester?: string | null; channel: string; chatId: string; homeLink?: string | null; estimateMinutes?: number | null }, now: number): LabelEstimate | null {
  ensureLabelTables(db)
  const learned = learnedOf(db, ask.agentId)
  const history = historyOf(db, ask.agentId, now)
  const row = { text: ask.text, channel: ask.channel, chat_id: ask.chatId, home_link: ask.homeLink, requester: ask.requester, work: ask.work, estimate_minutes: ask.estimateMinutes }
  return estimateFrom(history, labelsOfRow(db, row, history, learned.rules), learned.dropOrder)
}

export function labelRecordOf(db: Database.Database, id: string): LabelRecord | null {
  if (!hasTable(db, "job_labels")) return null
  const r = db.prepare("SELECT * FROM job_labels WHERE request_id = ?").get(id) as any
  return r ? { requestId: id, agentId: r.agent_id, labels: readJson<Labels>(r.labels, {}), estimate: readJson<LabelEstimate | null>(r.estimate, null) } : null
}

// ── What finished work took ───────────────────────────────────────────────

export interface RunSpan { runId: string; startedAt: number; finishedAt: number }

export interface DurationRecord {
  requestId: string
  agentId: string
  labels: Labels
  runs: number
  activeMinutes: number
  elapsedMinutes: number
  /** Between one run's end and the next one's start, in total. */
  waitingMinutes: number
  /** Active minutes per calendar day of this node, `2026-12-31`. */
  byDay: Record<string, number>
  /** Calendar days from the ask to done, both counted. */
  days: number
  askedAt: number
  closedAt: number
  dueAt: number | null
  /** The minutes the doer said at first. */
  givenMinutes: number | null
  estimate: LabelEstimate | null
}

const dayKey = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`
const nextDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1)
const round1 = (n: number) => Math.round(n * 10) / 10

/** Active, waiting and per-day minutes of a job's runs. */
export function durationsOf(spans: RunSpan[], askedAt: number, closedAt: number): Pick<DurationRecord, "runs" | "activeMinutes" | "elapsedMinutes" | "waitingMinutes" | "byDay" | "days"> {
  const runs = [...spans].sort((a, b) => a.startedAt - b.startedAt)
  const perDay = new Map<string, number>()
  let active = 0
  let waiting = 0
  let end: number | null = null
  for (const r of runs) {
    active += r.finishedAt - r.startedAt
    if (end !== null && r.startedAt > end) waiting += r.startedAt - end
    end = Math.max(end ?? r.finishedAt, r.finishedAt)
    for (let at = r.startedAt; at < r.finishedAt;) {
      const d = new Date(at)
      const stop = Math.min(r.finishedAt, nextDay(d).getTime())
      perDay.set(dayKey(d), (perDay.get(dayKey(d)) ?? 0) + stop - at)
      at = stop
    }
  }
  let days = 1
  for (let d = nextDay(new Date(askedAt)); d.getTime() <= closedAt; d = nextDay(d)) days++
  return {
    runs: runs.length, activeMinutes: round1(active / MIN), elapsedMinutes: round1(Math.max(0, closedAt - askedAt) / MIN), waitingMinutes: round1(waiting / MIN),
    byDay: Object.fromEntries([...perDay].map(([k, ms]) => [k, round1(ms / MIN)])), days,
  }
}

/** A job's runs, with their start and end, from the run log. */
export function runsOf(db: Database.Database, requestId: string): Array<{ runId: string; startedAt: number; finishedAt: number | null }> {
  if (!hasTable(db, "task_traces")) return []
  return db.prepare(
    `SELECT t.task_id AS runId, t.started_at AS startedAt, t.finished_at AS finishedAt FROM request_links l JOIN task_traces t ON t.task_id = l.ref
      WHERE l.request_id = ? AND l.kind IN ('run', 'step_run') AND t.started_at IS NOT NULL GROUP BY t.task_id ORDER BY t.started_at`,
  ).all(requestId) as any[]
}

/** Writes the duration record of finished work that has none yet (or that
 *  was opened again and finished later), oldest first. Work with a run
 *  still going waits for the next check. Returns how many were written. */
export function recordDurations(db: Database.Database, now: number, limit = 100): number {
  ensureLabelTables(db)
  if (!hasTable(db, "task_traces")) return 0
  const rows = db.prepare(
    `SELECT r.* FROM requests r LEFT JOIN job_durations d ON d.request_id = r.id
      WHERE r.closed_at IS NOT NULL AND (r.state = 'done' OR (r.state = 'job' AND r.job_state = 'done'))
        AND (d.request_id IS NULL OR d.closed_at != r.closed_at)
        AND NOT EXISTS (SELECT 1 FROM request_links l JOIN task_traces t ON t.task_id = l.ref
              WHERE l.request_id = r.id AND l.kind IN ('run', 'step_run') AND t.finished_at IS NULL AND t.started_at > ?)
      ORDER BY r.closed_at LIMIT ?`,
  ).all(now - LOST_RUN_MS, limit) as any[]
  const write = db.prepare(
    `INSERT OR REPLACE INTO job_durations (request_id, agent_id, labels, home, runs, active_minutes, elapsed_minutes, waiting_minutes, by_day, days, asked_at, closed_at, due_at, given_minutes, estimate)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
  const workflowOf = db.prepare(
    "SELECT t.workflow_id AS id FROM request_links l JOIN task_traces t ON t.task_id = l.ref WHERE l.request_id = ? AND l.kind = 'run' AND t.workflow_id IS NOT NULL LIMIT 1",
  )
  db.transaction(() => {
    for (const r of rows) {
      const spans = runsOf(db, r.id).filter((s): s is RunSpan => s.finishedAt !== null && s.finishedAt > s.startedAt)
      const d = durationsOf(spans, r.created_at, r.closed_at)
      const history = historyOf(db, r.agent_id, now)
      // The labels it had at arrival; older work, from before labels, gets
      // them now, and no estimate: there was none.
      const had = labelRecordOf(db, r.id)
      const labels = had?.labels ?? labelsOfRow(db, r, history, learnedOf(db, r.agent_id).rules, (workflowOf.get(r.id) as any)?.id)
      write.run(r.id, r.agent_id, JSON.stringify(labels), r.home_link ?? null, d.runs, d.activeMinutes, d.elapsedMinutes, d.waitingMinutes,
        JSON.stringify(d.byDay), d.days, r.created_at, r.closed_at, r.due_at ?? null, r.first_estimate_minutes ?? r.estimate_minutes ?? null,
        had?.estimate ? JSON.stringify(had.estimate) : null)
      // Counted at once, without reading the whole history again.
      if (d.runs) {
        history.unshift({ id: r.id, labels, active: d.activeMinutes, elapsed: d.elapsedMinutes, home: r.home_link ?? null, closedAt: r.closed_at })
        if (history.length > HISTORY_ROWS) history.length = HISTORY_ROWS
      }
    }
  })()
  return rows.length
}

export function toDuration(r: any): DurationRecord {
  return {
    requestId: r.request_id, agentId: r.agent_id, labels: readJson<Labels>(r.labels, {}), runs: r.runs,
    activeMinutes: r.active_minutes, elapsedMinutes: r.elapsed_minutes, waitingMinutes: r.waiting_minutes,
    byDay: readJson<Record<string, number>>(r.by_day, {}), days: r.days, askedAt: r.asked_at, closedAt: r.closed_at,
    dueAt: r.due_at ?? null, givenMinutes: r.given_minutes ?? null, estimate: readJson<LabelEstimate | null>(r.estimate, null),
  }
}

export function durationOf(db: Database.Database, id: string): DurationRecord | null {
  if (!hasTable(db, "job_durations")) return null
  const r = db.prepare("SELECT * FROM job_durations WHERE request_id = ?").get(id)
  return r ? toDuration(r) : null
}

/** Finished work closed since `since`, newest first. */
export function durationsSince(db: Database.Database, since: number, agentId?: string): DurationRecord[] {
  if (!hasTable(db, "job_durations")) return []
  return (db.prepare(`SELECT * FROM job_durations WHERE closed_at >= ? ${agentId ? "AND agent_id = ?" : ""} ORDER BY closed_at DESC`)
    .all(...(agentId ? [since, agentId] : [since])) as any[]).map(toDuration)
}

// ── In words ──────────────────────────────────────────────────────────────

/** What `requests show` says about one piece of work: its labels, its
 *  estimate and what that was read from, and what it took once done. */
export function labelLines(db: Database.Database, id: string): string[] {
  const rec = labelRecordOf(db, id)
  const took = durationOf(db, id)
  const labels = rec?.labels ?? took?.labels
  if (!labels) return []
  const perDay = took ? Object.entries(took.byDay).map(([d, m]) => `${d} ${minutesInWords(m)}`) : []
  return [
    `Labels: ${FACETS.filter((f) => labels[f]).map((f) => `${f} ${labels[f]}`).join(", ") || "none matched"}`,
    `Estimate: ${estimateInWords(rec?.estimate ?? took?.estimate ?? null)}`,
    ...(took ? [
      `Took: ${took.runs} run${took.runs === 1 ? "" : "s"}, ${minutesInWords(took.activeMinutes)} of work, ` +
        `${minutesInWords(took.waitingMinutes)} between runs, ${minutesInWords(took.elapsedMinutes)} from the ask to done (${took.days} day${took.days === 1 ? "" : "s"})`,
      ...(perDay.length > 1 ? [`Work per day: ${perDay.join(", ")}`] : []),
    ] : []),
  ]
}
