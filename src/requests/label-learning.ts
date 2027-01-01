import { createHash } from "crypto"
import type Database from "better-sqlite3"
import { combinationInWords, learnDropOrder, minutesInWords, rangeOf, MIN_SAMPLE, type Range } from "./label-estimates"
import {
  durationsSince, ensureLabelTables, historyOf, labelWork, learnedOf, recordDurations, relabelDurations, saveDropOrder, saveRules, type DurationRecord,
} from "./label-store"
import { hasWord, type Facet, type LabelRules, type Labels, type MergeRule, type SplitRule } from "./labels"

// --- What the nightly learning and the weekly report read (#3342) ---
//
// Every night, in quiet hours, one run of one agent goes over all agents:
// work with no labels gets them, finished work gets its duration record,
// and the order labels are dropped in is measured again. All of that is
// counting. Merges and splits are only proposed here; the agent that runs
// the job accepts the ones that make sense, and each can be undone.
//
// Once a week the report says, per agent, which combinations were used, how
// long their work took, and how good the estimates were.

const DAY = 86_400_000
/** Two values are read as one when their typical times differ less than this. */
const MERGE_TYPICAL = 0.15
const MERGE_SLOW = 0.25
/** A value is worth splitting when slow work takes this many times the typical. */
const SPLIT_SPREAD = 8
const SPLIT_MIN_ROWS = 20
const MAX_PROPOSALS = 5
const MERGE_FACETS = ["project", "area", "requester", "channel"] as const
const SPLIT_FACETS = ["project", "area", "requester"] as const
/** Rows one night's backfill goes over at most. */
const BACKFILL_ROWS = 2000

export interface Proposal {
  /** Short, and the same every time this rule is proposed. */
  key: string
  agentId: string
  rule: ({ type: "merge" } & MergeRule) | ({ type: "split" } & SplitRule)
  why: string
}

const keyOf = (agentId: string, rule: object) => createHash("sha256").update(`${agentId} ${JSON.stringify(rule)}`).digest("hex").slice(0, 6)
const close = (a: number, b: number, within: number) => Math.abs(a - b) <= within * Math.max(a, b, 1)
const inWords = (r: Range) => `typically ${minutesInWords(r.p50)}, slow ${minutesInWords(r.p90)}`

/** Agents with work in the window, by id. */
export function activeAgents(db: Database.Database, since: number): string[] {
  return (db.prepare("SELECT DISTINCT agent_id AS id FROM requests WHERE created_at >= ? OR closed_at >= ? ORDER BY agent_id").all(since, since) as Array<{ id: string }>).map((r) => r.id)
}

/** Work that came in before labels, and finished work with no record yet. */
export function backfill(db: Database.Database, now: number): { labelled: number; recorded: number } {
  ensureLabelTables(db)
  let recorded = 0
  for (let n = 1; n > 0 && recorded < BACKFILL_ROWS;) recorded += n = recordDurations(db, now, 500)
  const open = db.prepare(
    "SELECT r.id FROM requests r LEFT JOIN job_labels l ON l.request_id = r.id WHERE l.request_id IS NULL AND r.closed_at IS NULL AND r.state != 'candidate' ORDER BY r.created_at DESC LIMIT ?",
  ).all(BACKFILL_ROWS) as Array<{ id: string }>
  let labelled = 0
  for (const r of open) if (labelWork(db, r.id, now)) labelled++
  return { labelled, recorded }
}

/** Values of one facet, with the minutes and the words of their work. */
function byValue(rows: Array<{ labels: Labels; active: number; text?: string }>, facet: Facet) {
  const out = new Map<string, typeof rows>()
  for (const r of rows) {
    const v = r.labels[facet]
    if (v !== undefined) out.set(v, [...(out.get(v) ?? []), r])
  }
  return out
}

/** Pairs of values whose work takes the same time: the smaller one is read
 *  as the larger one. `kind` and `size` are fixed and never merged. */
function merges(agentId: string, rows: Array<{ labels: Labels; active: number }>): Proposal[] {
  const out: Proposal[] = []
  for (const facet of MERGE_FACETS) {
    const values = [...byValue(rows, facet)].filter(([, r]) => r.length >= MIN_SAMPLE)
      .map(([value, r]) => ({ value, n: r.length, took: rangeOf(r.map((x) => x.active)) })).sort((a, b) => b.n - a.n || a.value.localeCompare(b.value))
    const gone = new Set<string>()
    for (const [i, into] of values.entries()) {
      for (const from of values.slice(i + 1)) {
        if (gone.has(into.value) || gone.has(from.value)) continue
        if (!close(into.took.p50, from.took.p50, MERGE_TYPICAL) || !close(into.took.p90, from.took.p90, MERGE_SLOW)) continue
        gone.add(from.value)
        const rule = { type: "merge" as const, facet, from: from.value, to: into.value }
        out.push({ key: keyOf(agentId, rule), agentId, rule, why: `${from.value}: ${from.n} jobs, ${inWords(from.took)}; ${into.value}: ${into.n} jobs, ${inWords(into.took)}` })
      }
    }
  }
  return out
}

/** A value whose work takes very different times, and a word in the ask
 *  that tells the two apart. */
function splits(agentId: string, rows: Array<{ labels: Labels; active: number; text?: string }>): Proposal[] {
  const out: Proposal[] = []
  for (const facet of SPLIT_FACETS) {
    for (const [value, all] of byValue(rows, facet)) {
      const withText = all.filter((r) => r.text)
      const took = rangeOf(all.map((r) => r.active))
      if (withText.length < SPLIT_MIN_ROWS || took.p90 <= SPLIT_SPREAD * Math.max(1, took.p50)) continue
      const words = new Map<string, number[]>()
      for (const r of withText) {
        for (const w of new Set(r.text!.toLowerCase().match(/\p{L}{4,20}/gu) ?? [])) words.set(w, [...(words.get(w) ?? []), r.active])
      }
      let best: { word: string; n: number; took: Range; apart: number } | null = null
      for (const [word, minutes] of words) {
        if (minutes.length < MIN_SAMPLE || withText.length - minutes.length < MIN_SAMPLE) continue
        const t = rangeOf(minutes)
        const apart = Math.abs(Math.log(Math.max(0.1, t.p50) / Math.max(0.1, took.p50)))
        if (apart >= Math.log(2) && (!best || apart > best.apart || (apart === best.apart && word < best.word))) best = { word, n: minutes.length, took: t, apart }
      }
      if (!best) continue
      const rule = { type: "split" as const, facet, from: value, word: best.word, to: `${value}/${best.word}` }
      out.push({ key: keyOf(agentId, rule), agentId, rule, why: `${value}: ${all.length} jobs, ${inWords(took)}; the ${best.n} that say "${best.word}": ${inWords(best.took)}` })
    }
  }
  return out
}

/** The merges and splits an agent's finished work speaks for. */
export function proposalsFor(db: Database.Database, agentId: string, now: number): Proposal[] {
  const history = historyOf(db, agentId, now)
  const texts = new Map((db.prepare(
    "SELECT d.request_id AS id, COALESCE(r.headline, '') || char(10) || substr(r.text, 1, 600) AS text FROM job_durations d JOIN requests r ON r.id = d.request_id WHERE d.agent_id = ?",
  ).all(agentId) as Array<{ id: string; text: string }>).map((r) => [r.id, r.text]))
  const rows = history.map((h) => ({ labels: h.labels, active: h.active, text: h.id ? texts.get(h.id) : undefined }))
  const has = new Set(learnedOf(db, agentId).rules.splits.map((s) => `${s.facet} ${s.to}`))
  return [...merges(agentId, rows), ...splits(agentId, rows).filter((p) => p.rule.type === "split" && !has.has(`${p.rule.facet} ${p.rule.to}`))].slice(0, MAX_PROPOSALS)
}

export interface Learnt { agentId: string; finished: number; dropOrder: Facet[]; proposals: Proposal[] }

/** The counting part of the nightly learning, for every active agent. */
export function learn(db: Database.Database, now: number): { labelled: number; recorded: number; agents: Learnt[] } {
  const filled = backfill(db, now)
  const agents = activeAgents(db, now - 30 * DAY).map((agentId): Learnt => {
    const history = historyOf(db, agentId, now)
    const dropOrder = learnDropOrder(history).map((x) => x.facet)
    if (dropOrder.length) saveDropOrder(db, agentId, dropOrder, now)
    return { agentId, finished: history.length, dropOrder, proposals: proposalsFor(db, agentId, now) }
  })
  return { ...filled, agents }
}

/** Applies proposals by key; each agent's are one change, undone together. */
export function acceptProposals(db: Database.Database, keys: readonly string[], now: number): { accepted: Proposal[]; unknown: string[] } {
  const all = activeAgents(db, now - 30 * DAY).flatMap((a) => proposalsFor(db, a, now))
  const accepted = all.filter((p) => keys.includes(p.key))
  for (const agentId of new Set(accepted.map((p) => p.agentId))) {
    const had = learnedOf(db, agentId).rules
    const mine = accepted.filter((p) => p.agentId === agentId).map((p) => p.rule)
    const rules: LabelRules = {
      merges: [...had.merges, ...mine.flatMap(({ type, ...r }) => (type === "merge" ? [r as MergeRule] : []))],
      splits: [...had.splits, ...mine.flatMap(({ type, ...r }) => (type === "split" ? [r as SplitRule] : []))],
    }
    saveRules(db, agentId, rules, now)
    // Finished work that says the word moves with it, or the new value
    // would start with no history.
    for (const r of mine) if (r.type === "split") relabelDurations(db, agentId, r.facet, r.from, r.to, (text) => hasWord(text, r.word))
  }
  return { accepted, unknown: keys.filter((k) => !all.some((p) => p.key === k)) }
}

export const ruleInWords = (r: Proposal["rule"]): string =>
  r.type === "merge" ? `read ${r.facet} "${r.from}" as "${r.to}"` : `split ${r.facet} "${r.from}": work that says "${r.word}" becomes "${r.to}"`

/** The number the learning is judged by: of the work that came in since,
 *  how much has an estimate from something narrower than its agent alone. */
export function narrowShare(db: Database.Database, since: number): { narrow: number; all: number } {
  ensureLabelTables(db)
  const rows = db.prepare(
    "SELECT COUNT(*) AS n, SUM(CASE WHEN estimate IS NOT NULL AND json_extract(estimate, '$.on') != '{}' THEN 1 ELSE 0 END) AS narrow FROM job_labels l JOIN requests r ON r.id = l.request_id WHERE r.created_at >= ?",
  ).get(since) as { n: number; narrow: number | null }
  return { narrow: rows.narrow ?? 0, all: rows.n }
}

// ── The weekly report ─────────────────────────────────────────────────────

export interface CombinationLine {
  /** In words; "no estimate yet" work is counted apart. */
  on: string
  jobs: number
  active: Range
  elapsed: Range
  onTime: { kept: number; dated: number }
  /** Median distance of the estimate from the real minutes, 0.3 is 30%. */
  error: number | null
}

export interface AgentEstimates {
  agentId: string
  jobs: number
  noEstimate: number
  onTime: { kept: number; dated: number }
  error: number | null
  /** The same in the window before. */
  errorBefore: number | null
  combinations: CombinationLine[]
  rules: LabelRules
}

const median = (xs: number[]): number | null => (xs.length ? rangeOf(xs.map((x) => x * 1000)).p50 / 1000 : null)
const errorOf = (rows: DurationRecord[]) =>
  median(rows.filter((d) => d.estimate && d.runs > 0).map((d) => Math.abs(d.activeMinutes - d.estimate!.active.p50) / Math.max(1, d.estimate!.active.p50)))
/** Against the due time it had when it closed. */
const onTimeOf = (rows: DurationRecord[]) => {
  const dated = rows.filter((d) => d.dueAt !== null)
  return { kept: dated.filter((d) => d.closedAt <= d.dueAt!).length, dated: dated.length }
}

export function estimateReport(db: Database.Database, now: number, days: number, agentId?: string): AgentEstimates[] {
  const since = now - days * DAY
  const all = durationsSince(db, since - days * DAY, agentId)
  const out: AgentEstimates[] = []
  for (const id of [...new Set(all.map((d) => d.agentId))].sort()) {
    const mine = all.filter((d) => d.agentId === id && d.closedAt >= since)
    if (!mine.length) continue
    const groups = new Map<string, DurationRecord[]>()
    for (const d of mine) {
      if (!d.estimate) continue
      const on = combinationInWords(d.estimate.on)
      groups.set(on, [...(groups.get(on) ?? []), d])
    }
    out.push({
      agentId: id, jobs: mine.length, noEstimate: mine.filter((d) => !d.estimate).length,
      onTime: onTimeOf(mine), error: errorOf(mine), errorBefore: errorOf(all.filter((d) => d.agentId === id && d.closedAt < since)),
      combinations: [...groups].map(([on, rows]) => ({
        on, jobs: rows.length, active: rangeOf(rows.map((d) => d.activeMinutes)), elapsed: rangeOf(rows.map((d) => d.elapsedMinutes)),
        onTime: onTimeOf(rows), error: errorOf(rows),
      })).sort((a, b) => b.jobs - a.jobs || a.on.localeCompare(b.on)),
      rules: learnedOf(db, id).rules,
    })
  }
  return out
}

export const percent = (x: number | null): string => (x === null ? "not known yet" : `${Math.round(x * 100)}%`)
export const keptInWords = (o: { kept: number; dated: number }): string => (o.dated ? `${o.kept} of ${o.dated} on time` : "none had a due time")
