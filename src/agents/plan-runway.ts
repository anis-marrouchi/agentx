// --- Plan runway: how fast an account burns a window, and whether it lasts to the reset (#3137) ---
//
// The plan readers (claude-plan-usage, codex-plan-usage, antigravity-plan-usage,
// plan-usage-accounts) only keep the last reading. To warn an agent before its
// account hits a limit we need a short history: this keeps timestamped
// readings per node, CLI, account and window, and works out from them
//
//   burn:    percentage points per hour, from readings in the same reset window
//   runway:  hours until the window reaches 100% at that burn
//   verdict: whether it reaches 100% before the window resets
//
// Bounded: a reading is stored only when it changed or the last one for that
// key is older than SAMPLE_MS, and rows older than KEEP_MS are dropped. Unknown
// stays unknown: a window with no reset time, too few readings, or a reading
// that is too old gives a named status, never a guessed number.
//
// Names, percentages and times only: never a folder or a token.

import type Database from "better-sqlite3"

export interface PlanSample {
  node: string
  /** The CLI engine tier: "claude-code", "codex-cli", "antigravity-cli". */
  cli: string
  account: string
  /** "five_hour", "seven_day", or a model's weekly window. */
  window: string
  /** 0..1 share of the window used. */
  utilization: number
  /** Wall-clock ms when the window resets; null when the provider did not say. */
  resetsAt: number | null
  readAt: number
  /** Only when attributable to this account and window; null otherwise. */
  tokens?: number | null
  sessions?: number | null
}

/** Store at most one unchanged reading per key in this time. */
export const SAMPLE_MS = 5 * 60_000
/** Keep readings for a little over a weekly window. */
export const KEEP_MS = 8 * 86_400_000
/** A latest reading older than this is stale: no forecast is made from it. */
export const STALE_MS = 30 * 60_000
/** Burn is measured over at most this much recent history in the window. */
export const BURN_LOOKBACK_MS = 3 * 3_600_000
/** Readings must span at least this long to give a burn. */
export const MIN_SPAN_MS = 15 * 60_000
/** Providers move a window's reset time by a few seconds between reads. */
export const RESET_JITTER_MS = 2 * 60_000

export function ensurePlanReadingsTable(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS plan_usage_readings (
      node TEXT NOT NULL,
      cli TEXT NOT NULL,
      account TEXT NOT NULL,
      window TEXT NOT NULL,
      read_at INTEGER NOT NULL,
      utilization REAL NOT NULL,
      resets_at INTEGER,
      tokens INTEGER,
      sessions INTEGER,
      PRIMARY KEY (node, cli, account, window, read_at)
    );
  `)
}

const sameReset = (a: number | null, b: number | null) =>
  a === null || b === null ? a === b : Math.abs(a - b) <= RESET_JITTER_MS

/**
 * Stores the readings that add something, drops old rows. Returns how many
 * rows were written. Never throws: a store that fails must not stop a reader.
 */
export function recordPlanSamples(db: Database.Database, samples: PlanSample[], now: number = Date.now(), log: (m: string) => void = console.error): number {
  let written = 0
  try {
    ensurePlanReadingsTable(db)
    const last = db.prepare(
      "SELECT read_at, utilization, resets_at FROM plan_usage_readings WHERE node=? AND cli=? AND account=? AND window=? ORDER BY read_at DESC LIMIT 1",
    )
    const ins = db.prepare(
      "INSERT OR IGNORE INTO plan_usage_readings (node, cli, account, window, read_at, utilization, resets_at, tokens, sessions) VALUES (?,?,?,?,?,?,?,?,?)",
    )
    db.transaction(() => {
      for (const s of samples) {
        if (!Number.isFinite(s.utilization) || !Number.isFinite(s.readAt)) continue
        const prev = last.get(s.node, s.cli, s.account, s.window) as { read_at: number; utilization: number; resets_at: number | null } | undefined
        if (prev) {
          if (s.readAt <= prev.read_at) continue
          const unchanged = prev.utilization === s.utilization && sameReset(prev.resets_at, s.resetsAt)
          if (unchanged && s.readAt - prev.read_at < SAMPLE_MS) continue
        }
        written += ins.run(s.node, s.cli, s.account, s.window, s.readAt, s.utilization, s.resetsAt, s.tokens ?? null, s.sessions ?? null).changes
      }
      db.prepare("DELETE FROM plan_usage_readings WHERE read_at < ?").run(now - KEEP_MS)
    })()
  } catch (err: any) {
    log(`[plan-runway] readings not stored: ${err?.message ?? err}`)
  }
  return written
}

export interface PlanKey { node: string; cli: string; account: string; window: string }

/** The readings for one key since `since`, oldest first. */
export function readPlanSamples(db: Database.Database, key: PlanKey, since: number): PlanSample[] {
  ensurePlanReadingsTable(db)
  const rows = db.prepare(
    "SELECT read_at, utilization, resets_at, tokens, sessions FROM plan_usage_readings WHERE node=? AND cli=? AND account=? AND window=? AND read_at >= ? ORDER BY read_at",
  ).all(key.node, key.cli, key.account, key.window, since) as { read_at: number; utilization: number; resets_at: number | null; tokens: number | null; sessions: number | null }[]
  return rows.map((r) => ({ ...key, readAt: r.read_at, utilization: r.utilization, resetsAt: r.resets_at, tokens: r.tokens, sessions: r.sessions }))
}

export type RunwayStatus =
  /** A burn and runway from readings in the current window. */
  | "ok"
  /** No reading at all. */
  | "none"
  /** The latest reading is older than STALE_MS. */
  | "stale"
  /** The window has reset since the latest reading: it is unused now. */
  | "reset"
  /** The provider gives no reset time for this window. */
  | "no-reset-time"
  /** Too few readings in this window, or they span too short a time. */
  | "insufficient"

export interface Runway {
  status: RunwayStatus
  /** 0..100 at the latest reading (0 when the window has reset). */
  usedPercent: number | null
  readAt: number | null
  resetsAt: number | null
  /** Percentage points per hour; null unless status is "ok". */
  burnPerHour: number | null
  /** Hours from now to 100% at that burn; null when not burning or unknown. */
  hoursToLimit: number | null
  /** Hours from now to the window's reset. */
  hoursToReset: number | null
  /** True: reaches 100% before the reset at this burn. */
  runsOutBeforeReset: boolean
}

const HOUR = 3_600_000

/**
 * The burn and runway of one window from its readings (any order). Only
 * readings in the latest reset window count; a drop in use inside it is a
 * provider reset and starts the measurement again.
 */
export function planRunway(samples: PlanSample[], now: number = Date.now()): Runway {
  const empty: Runway = { status: "none", usedPercent: null, readAt: null, resetsAt: null, burnPerHour: null, hoursToLimit: null, hoursToReset: null, runsOutBeforeReset: false }
  if (!samples.length) return empty
  const sorted = [...samples].sort((a, b) => a.readAt - b.readAt)
  const latest = sorted[sorted.length - 1]
  const base: Runway = {
    ...empty,
    usedPercent: latest.utilization * 100,
    readAt: latest.readAt,
    resetsAt: latest.resetsAt,
    hoursToReset: latest.resetsAt === null ? null : Math.max(0, (latest.resetsAt - now) / HOUR),
  }
  if (latest.resetsAt !== null && latest.resetsAt <= now) return { ...base, status: "reset", usedPercent: 0, hoursToReset: 0 }
  if (now - latest.readAt > STALE_MS) return { ...base, status: "stale" }
  if (latest.resetsAt === null) return { ...base, status: "no-reset-time" }

  // The run of readings in this window, after any drop (a provider reset).
  let window: PlanSample[] = []
  for (const s of sorted) {
    if (!sameReset(s.resetsAt, latest.resetsAt) || s.readAt < latest.readAt - BURN_LOOKBACK_MS) continue
    if (window.length && s.utilization < window[window.length - 1].utilization) window = []
    window.push(s)
  }
  const first = window[0]
  if (window.length < 2 || latest.readAt - first.readAt < MIN_SPAN_MS) return { ...base, status: "insufficient" }

  const burnPerHour = ((latest.utilization - first.utilization) * 100) / ((latest.readAt - first.readAt) / HOUR)
  // Projected from the latest reading, then counted from now.
  const sinceRead = (now - latest.readAt) / HOUR
  const hoursToLimit = burnPerHour > 0 ? Math.max(0, (100 - latest.utilization * 100) / burnPerHour - sinceRead) : null
  const runsOutBeforeReset = hoursToLimit !== null && base.hoursToReset !== null && hoursToLimit < base.hoursToReset
  return { ...base, status: "ok", burnPerHour, hoursToLimit, runsOutBeforeReset }
}
