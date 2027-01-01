// --- The tuning call: what a job asks the mesh when it wakes (#2490) ---
//
// A job that wakes sends one call: who it is, what it is about to touch,
// when it last ran and what it means to do. Whoever knows of a change on
// that subject since then answers with a reply; no reply means nothing
// changed. Both names are the daemon's own (events/reserved.ts).
//
// The event on the bus is a short line whose `ref` is the call id. The
// whole call goes to each healthy peer by POST /mesh/tuning/call, and the
// peer's reply is the answer to that request: a reply never causes
// another call.

import { normalizeHome } from "@/a2a/home"

export const TUNING_CALL = "agentx.tuning.call.v1"
export const TUNING_REPLY = "agentx.tuning.reply.v1"
export const TUNING_PREFIX = "agentx.tuning."
export const TUNING_PATH = "/mesh/tuning/call"

/** The longest a reply may be waited for, whatever the settings or a peer say. */
export const MAX_REPLY_WINDOW_MS = 10 * 60_000
/** Facts only (no agent is asked): how long peers get. */
export const FACTS_WINDOW_MS = 10_000

export const MAX_HOMES = 3
export const MAX_TOPICS = 5
export const MAX_CHANGES = 8

export type TuningTrigger = "schedule" | "wake" | "handoff"
export type TuningConcern = "none" | "hold" | "stop"

export interface TuningSubject {
  /** Issues and merge requests, in comparable form (a2a/home.ts). */
  homes: string[]
  /** Goal ids and kinds of work, e.g. "goal:launch". */
  topics: string[]
  /** Other links the job names. */
  artifacts: string[]
}

export interface TuningCall {
  id: string
  /** The agent about to act, and its job (a schedule id, an event name). */
  agent: string
  job: string
  trigger: TuningTrigger
  subject: TuningSubject
  /** ISO. Absent: no earlier run is on record. */
  lastRunAt?: string
  /** One line: what it means to do. */
  plan: string
  needs: string[]
  replyBy: string
}

export interface TuningChange { what: string; since?: string; link?: string }

export interface TuningReply {
  callId: string
  /** `<node>` for facts a daemon keeps, `<agent>@<node>` for an agent. */
  from: string
  changes: TuningChange[]
  concern: TuningConcern
  note?: string
}

/** One line of text from outside, bounded: no line breaks, so it cannot
 *  pass for a part of the briefing it is quoted in. */
export function oneLine(v: unknown, max: number): string {
  if (typeof v !== "string") return ""
  const s = v.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, " ").replace(/\s+/g, " ").trim()
  return s.length > max ? `${s.slice(0, max - 1)}…` : s
}

function lines(v: unknown, count: number, max: number): string[] {
  return Array.isArray(v) ? [...new Set(v.map((x) => oneLine(x, max)).filter(Boolean))].slice(0, count) : []
}

function isoOf(v: unknown): string | undefined {
  const t = typeof v === "string" ? Date.parse(v) : NaN
  return Number.isFinite(t) ? new Date(t).toISOString() : undefined
}

const link = (v: unknown): string | undefined => {
  const s = oneLine(v, 300)
  return /^https?:\/\/\S+$/i.test(s) ? s : undefined
}

const rec = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : null

/** A call as received from a peer, or why it is refused. */
export function parseCall(raw: unknown): TuningCall | string {
  const b = rec(raw)
  if (!b) return "the call must be an object"
  const id = oneLine(b.id, 80)
  const agent = oneLine(b.agent, 120)
  const job = oneLine(b.job, 200)
  if (!id || !agent || !job) return "id, agent and job are required"
  if (b.trigger !== "schedule" && b.trigger !== "wake" && b.trigger !== "handoff") return "trigger must be schedule, wake or handoff"
  const replyBy = isoOf(b.replyBy)
  if (!replyBy) return "replyBy must be an ISO time"
  const lastRunAt = isoOf(b.lastRunAt)
  const s = rec(b.subject) ?? {}
  return {
    id, agent, job, trigger: b.trigger,
    subject: {
      homes: [...new Set(lines(s.homes, MAX_HOMES, 300).map((h) => normalizeHome(h)).filter((h): h is string => !!h))],
      topics: lines(s.topics, MAX_TOPICS, 120),
      artifacts: lines(s.artifacts, MAX_TOPICS, 300),
    },
    ...(lastRunAt ? { lastRunAt } : {}),
    plan: oneLine(b.plan, 200),
    needs: lines(b.needs, 6, 80),
    replyBy,
  }
}

/** A reply as received from a peer; null when it says nothing. */
export function parseReply(raw: unknown, callId: string): TuningReply | null {
  const b = rec(raw)
  if (!b || b.callId !== callId) return null
  const from = oneLine(b.from, 200)
  const changes: TuningChange[] = []
  for (const c of Array.isArray(b.changes) ? b.changes.slice(0, MAX_CHANGES) : []) {
    const r = rec(c)
    const what = oneLine(r?.what, 300)
    if (!r || !what) continue
    const since = isoOf(r.since)
    const l = link(r.link)
    changes.push({ what, ...(since ? { since } : {}), ...(l ? { link: l } : {}) })
  }
  const concern: TuningConcern = b.concern === "hold" || b.concern === "stop" ? b.concern : "none"
  const note = oneLine(b.note, 300)
  if (!from || (!changes.length && concern === "none")) return null
  return { callId, from, changes, concern, ...(note ? { note } : {}) }
}

/** The bus line of a call. Names the job and its subject, never its prompt. */
export function callSummary(c: TuningCall): string {
  const about = [...c.subject.homes, ...c.subject.topics].join(", ")
  return `${c.agent} is about to run ${c.job}${about ? ` (${about})` : ""}${c.lastRunAt ? `; last run ${c.lastRunAt}` : ""}`
}

export function replySummary(r: TuningReply): string {
  const first = r.changes[0]?.what ?? r.note ?? ""
  return `${r.from}: ${r.changes.length} change(s)${r.concern === "none" ? "" : `, concern ${r.concern}`}${first ? `: ${first}` : ""}`
}
