import type Database from "better-sqlite3"

// --- Busy hours and the owner's part of the day (#3342) ---
//
// An agent does not have the whole hour for queued work: the owner's asks
// come in between and go first. `requests.dueTimes.ownerBuffer` is the part
// of an hour kept free for them. In the hours and on the weekdays when more
// work arrives than usual, more is kept; in quiet ones, less. Both are read
// from when the agent's work really came in, in this node's own time. With
// little history every hour counts the same.

const DAYS_READ = 56
/** Fewer arrivals than this say nothing about hours. */
export const MIN_ARRIVALS = 50
/** Whatever the history says, this much is left for queued work. */
const MIN_SHARE = 0.2
const KEEP_MS = 60 * 60_000

export interface BusyHours {
  /** Work that came in, by hour of the day (0 to 23). */
  hours: number[]
  /** The same by weekday, Sunday first. */
  weekdays: number[]
  total: number
}

const cache = new WeakMap<Database.Database, Map<string, { at: number; busy: BusyHours }>>()

/** When this agent's work came in, the last eight weeks. Its own promises
 *  are left out: nobody sent those. Kept for an hour. */
export function busyHoursOf(db: Database.Database, agentId: string, now: number): BusyHours {
  let kept = cache.get(db)
  if (!kept) cache.set(db, (kept = new Map()))
  const had = kept.get(agentId)
  if (had && now >= had.at && now - had.at < KEEP_MS) return had.busy
  const busy: BusyHours = { hours: Array(24).fill(0), weekdays: Array(7).fill(0), total: 0 }
  const rows = db.prepare(
    `SELECT CAST(strftime('%w', created_at / 1000, 'unixepoch', 'localtime') AS INTEGER) AS d,
            CAST(strftime('%H', created_at / 1000, 'unixepoch', 'localtime') AS INTEGER) AS h, COUNT(*) AS n
       FROM requests WHERE agent_id = ? AND COALESCE(promise, 0) = 0 AND created_at >= ? AND created_at <= ? GROUP BY d, h`,
  ).all(agentId, now - DAYS_READ * 86_400_000, now) as Array<{ d: number; h: number; n: number }>
  for (const r of rows) {
    busy.hours[r.h] += r.n
    busy.weekdays[r.d] += r.n
    busy.total += r.n
  }
  kept.set(agentId, { at: now, busy })
  return busy
}

/** The part of the hour at `at` left for queued work, over 0 to 1. */
export function shareAt(busy: BusyHours, ownerBuffer: number, at: number): number {
  if (!(ownerBuffer > 0)) return 1
  let kept = ownerBuffer
  if (busy.total >= MIN_ARRIVALS) {
    const d = new Date(at)
    kept *= (busy.hours[d.getHours()] * 24 / busy.total) * (busy.weekdays[d.getDay()] * 7 / busy.total)
  }
  return Math.min(1, Math.max(MIN_SHARE, 1 - kept))
}

/** "busiest 09:00, 14:00, 10:00; Monday", or null with little history. */
export function busyInWords(busy: BusyHours): string | null {
  if (busy.total < MIN_ARRIVALS) return null
  const top = busy.hours.map((n, h) => ({ n, h })).sort((a, b) => b.n - a.n || a.h - b.h).slice(0, 3).filter((x) => x.n > 0)
  const day = busy.weekdays.indexOf(Math.max(...busy.weekdays))
  const names = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]
  return `busiest ${top.map((x) => `${String(x.h).padStart(2, "0")}:00`).join(", ")}; ${names[day]}`
}
