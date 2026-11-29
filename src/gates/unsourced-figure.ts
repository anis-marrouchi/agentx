/**
 * No source, no number (#2646, Harmony #2467 claim C7).
 *
 * Every figure an agent states (counts, dates, budgets, %, versions,
 * progress) comes from a tool call or DB read in the same turn, with the
 * source named in short, or is labelled a guess. Week 1 is warn only: a
 * reply to the owner or a talk line with a figure, no tool call in the
 * turn, no named source and no guess label writes one `warn` row to
 * `guardrail_decisions` (rule `no-source-no-number`). Nothing is blocked
 * or rewritten. `agentx guard figures` counts the rows per agent per day.
 */
import type Database from "better-sqlite3"
import { existsSync } from "fs"
import { createRequire } from "module"
import { resolve } from "path"
import { openDb } from "@/storage/sqlite"
import { insertDecision } from "@/guard/audit"

export const UNSOURCED_FIGURE_RULE = "no-source-no-number"

/** The line every agent prompt and talk carries. */
export const UNSOURCED_FIGURE_PROMPT =
  "No source, no number: every figure you state (counts, dates, budgets, %, versions, progress) comes from a tool call " +
  "or DB read in this turn, with the source named in short (\"from the requests table\", \"from gh #2467\"), or is " +
  "labelled a guess (\"~ estimate, not checked\"). A number another agent gave you counts as unsourced unless its source came with it."

// Taken out before looking for figures: they carry digits but are names,
// not figures. Code, links, issue and MR refs, ids such as HA-011, C7, R4,
// p0 or req-01M8…, commit shas, and list markers.
const NOT_FIGURES: RegExp[] = [
  /```[\s\S]*?```/g,
  /`[^`\n]*`/g,
  /\bhttps?:\/\/\S+/g,
  /(?:[\w.-]+\/[\w.-]+)?[#!]\d+\b/g,
  /\b(?:PR|MR|issue|pull)\s*[#!]?\d+\b/gi,
  /\b[0-9a-f]{7,40}\b/g,
  /\b[A-Za-z][A-Za-z-]*\d[\w-]*/g,
  /^\s*\d+[.)]\s/gm,
]

const FIGURE = /\d[\d,.:/%-]*/g

/** The figures a text states, after names and refs are taken out. */
export function figuresIn(text: string): string[] {
  let rest = text
  for (const re of NOT_FIGURES) rest = rest.replace(re, " ")
  return (rest.match(FIGURE) ?? []).map((f) => f.replace(/[.,:/-]+$/, "")).filter(Boolean)
}

const GUESS = /~|\b(?:estimate[sd]?|guess(?:ed)?|not checked|unchecked|unverified|approx(?:imately|\.)?|roughly)\b/i
const SOURCE = /\b(?:from|per|according to|source:?|checked (?:in|on))\s+(?:the\s+)?(?:gh|github|gitlab|glab|git|npm|db|database|sqlite|\w+ table|requests?|tool|api|agentx_\w+|ledger|trace|log|issue|pr|mr|dashboard|hub|wiki)\b/i

export interface FigureVerdict {
  flag: boolean
  figures: string[]
}

const REF = /(?:[#!]|\b(?:issues?|PRs?|MRs?|pull requests?|merge requests?|tickets?)\s+(?:number\s+)?#?)(\d+)\b/gi

/** Numbers named as an issue, PR or MR ("#2467", "issue 2467"). Speech
 *  drops the "#", so a talk passes these on: a later bare "2467" in the
 *  same talk is the same ref, not a figure. */
export function refsIn(text: string): string[] {
  return [...text.matchAll(REF)].map((m) => m[1])
}

/** Flag a text that states a figure with no tool call in the turn, no named
 *  source and no guess label. `refs`: numbers already named as an issue or
 *  PR earlier (in a talk), not counted as figures. */
export function judgeFigures(text: string, toolCalls: number, refs: ReadonlySet<string> = new Set()): FigureVerdict {
  const own = new Set(refsIn(text))
  const figures = figuresIn(text).filter((f) => !refs.has(f) && !own.has(f))
  if (!figures.length || toolCalls > 0 || GUESS.test(text) || SOURCE.test(text)) return { flag: false, figures }
  return { flag: true, figures }
}

export interface UnsourcedFlag {
  agentId: string
  /** "reply" for an answer to the owner, "talk" for a talk line. */
  surface: "reply" | "talk"
  taskId?: string | null
  /** Where it was said: the channel, or the talk id. */
  where?: string
  figures: string[]
}

/** One warn row. Never throws: the log must not change the reply. */
export function recordUnsourcedFigure(f: UnsourcedFlag, db: Database.Database | null = openDb({ quiet: true })): void {
  if (!db) return
  try {
    insertDecision(db, {
      ts: Date.now(),
      agent_id: f.agentId,
      task_id: f.taskId ?? null,
      tool: f.surface,
      command: `figures: ${f.figures.slice(0, 8).join(", ")}`.slice(0, 300),
      resolved_target: f.where ?? null,
      matched_rule: UNSOURCED_FIGURE_RULE,
      verdict: "warn",
      effective_action: "allow",
      mode: "warn",
      severity: "low",
      approver: null,
      ms: null,
    })
  } catch (e: any) {
    console.error(`[unsourced-figure] guardrail_decisions write failed: ${e?.message ?? e}`)
  }
}

export interface FigureCount {
  day: string
  agentId: string
  flags: number
}

/** The counts from a trace store file, opened read-only. Null when the file
 *  or its guard table is missing: the report then leaves the section out. */
export function readUnsourcedFigureCounts(dbPath: string, since: number, until?: number): FigureCount[] | null {
  const path = resolve(process.cwd(), dbPath)
  if (!existsSync(path)) return null
  let db: Database.Database | undefined
  try {
    const Ctor = createRequire(import.meta.url)("better-sqlite3")
    db = new Ctor(path, { readonly: true, fileMustExist: true }) as Database.Database
    return unsourcedFigureCounts(db, since, until)
  } catch {
    return null // no guardrail_decisions table on this node
  } finally {
    db?.close()
  }
}

/** Flags per agent per UTC day in [since, until], newest day first. */
export function unsourcedFigureCounts(db: Database.Database, since: number, until = Number.MAX_SAFE_INTEGER): FigureCount[] {
  return db.prepare(
    `SELECT date(ts / 1000, 'unixepoch') AS day, COALESCE(agent_id, '?') AS agentId, COUNT(*) AS flags
     FROM guardrail_decisions WHERE matched_rule = ? AND ts >= ? AND ts <= ?
     GROUP BY day, agentId ORDER BY day DESC, flags DESC, agentId`,
  ).all(UNSOURCED_FIGURE_RULE, since, until) as FigureCount[]
}
