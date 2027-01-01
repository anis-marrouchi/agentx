import type Database from "better-sqlite3"
import { slotOptions, type DueTimesCtx } from "./due-times"
import { estimateInWords, minutesInWords, NO_ESTIMATE_YET } from "./label-estimates"
import { labelRecordOf } from "./label-store"
import { FACETS } from "./labels"
import { ordered, schedule, utc, type QueueItem } from "./slots"

// --- An agent's calendar (#3342) ---
//
// Its open work in the order it will run, each with its slot. Nothing is
// kept here: the slots are read off the same queue and the same due times
// the daemon promises with (slots.ts, due-record.ts). The agent reads it at
// the head of a turn, before it promises a time; the Queue page shows it.

export interface CalendarLine {
  id: string
  agentId: string
  words: string
  running: boolean
  /** When the queue expects it to start and end. Null: no slot yet. */
  startAt: number | null
  endAt: number | null
  dueAt: number | null
  /** The due time is the doer's own, or the requester's: not the daemon's. */
  own: boolean
  /** Waits for a slot: its agent is at the cap on open promises. */
  queued: boolean
  /** In words, with the labels it was read from and how many jobs. */
  estimate: string
  /** False: no estimate yet, its slot counts the default minutes. */
  estimated: boolean
  /** "kind coding, size medium"; empty when none matched. */
  labels: string
}

export interface Calendar {
  lines: CalendarLine[]
  /** All of them, when `lines` is cut at the limit. */
  total: number
}

/** The calendar of one agent, or of every agent. */
export function calendarOf(ctx: DueTimesCtx, db: Database.Database, now: number, opts: { agentId?: string; limit?: number } = {}): Calendar {
  // Every agent shares the node's runs, so the whole queue is placed.
  const queue = ctx.slots.queue({ now, staleAfterMs: ctx.staleAfterMs })
  const plan = schedule(queue, slotOptions(ctx, now))
  const mine = ordered(queue, now).filter((q) => !opts.agentId || q.agentId === opts.agentId)
  const capped = ctx.slots.capped(opts.agentId)
  const limit = opts.limit ?? 200
  const said = (id: string, q?: QueueItem) => {
    const rec = labelRecordOf(db, id)
    const given = q && !q.measured ? q.estimateMinutes : null
    const estimate = given ? `${minutesInWords(given)} of work, as its agent said` : rec?.estimate ? estimateInWords(rec.estimate) : NO_ESTIMATE_YET
    return { estimate, estimated: estimate !== NO_ESTIMATE_YET, labels: FACETS.filter((f) => rec?.labels[f]).map((f) => `${f} ${rec!.labels[f]}`).join(", ") }
  }
  const lines: CalendarLine[] = mine.slice(0, limit).map((q) => {
    const p = plan.get(q.id)!
    return {
      id: q.id, agentId: q.agentId, words: q.words ?? q.id, running: q.runningSince != null,
      startAt: q.runningSince ?? p.startAt, endAt: p.endAt, dueAt: q.dueAt, own: q.dueAt !== null && q.source !== "daemon", queued: false,
      ...said(q.id, q),
    }
  })
  for (const c of capped.slice(0, Math.max(0, limit - lines.length))) {
    lines.push({ id: c.requestId, agentId: c.agentId, words: c.words, running: false, startAt: null, endAt: null, dueAt: null, own: false, queued: true, ...said(c.requestId) })
  }
  return { lines, total: mine.length + capped.length }
}

const TURN_LINES = 5

/** What an agent reads before it promises a time: the time now, and its
 *  next slots. */
export function calendarText(c: Calendar, now: number): string {
  const head = `[Your calendar] It is ${utc(now)}.`
  if (!c.total) return `${head} Nothing is queued for you.\n\n`
  const lines = c.lines.slice(0, TURN_LINES).map((l) =>
    `- ${l.queued ? "queued, no slot yet" : `${l.running ? "running" : utc(l.startAt!)} to ${utc(l.endAt!)}`}${l.dueAt !== null ? `, due ${utc(l.dueAt)}` : ""}: "${l.words}" (${l.id})`)
  const more = c.total - lines.length
  return [`${head} Your open work, in the order it runs. A new promise goes behind it:`, ...lines, ...(more > 0 ? [`- and ${more} more`] : []), "", ""].join("\n")
}
