// --- Plan forecast: warn before an account runs out, and name a safe fallback (#3137) ---
//
// From the runway of each window (plan-runway.ts): when the account a running
// agent uses is forecast to reach 100% before its window resets, the agent
// and lead-agent each get one notice for that risk episode, naming the eligible
// CLI/account with the most room across its binding windows, or saying
// plainly that there is none.
//
//   Eligible: not held by the plan gate or a guard (#3128 Gemini floor,
//             #3132 fallback fixes, the Coder guard), passed in by the caller.
//   Room:     the least room left over its windows, after what earlier
//             recommendations in the same sweep reserved there, and after a
//             reserve each account keeps for its own agents.
//   Safe:     no window of it runs out before its own reset, and its room
//             covers what the agent is forecast to need until its reset.
//
// One episode = agent + CLI + account + window + that window's reset time: a
// new window is a new episode, the same one never warns twice (also across a
// daemon restart: the episode is a row). The switch itself stays on the
// existing path (account-auto-switch, #3077/#3080): this only recommends.

import type Database from "better-sqlite3"
import type { Runway } from "./plan-runway"

/** Room each fallback account keeps for its own agents, in percentage points. */
export const RESERVE_POINTS = 15

export interface AccountForecast {
  cli: string
  account: string
  /** The runway of each window this account is bound by, by window name. */
  windows: Record<string, Runway>
  /** Held by the plan gate or a guard: never recommended. */
  held?: string
}

export interface RiskWindow { window: string; runway: Runway }

/** The windows of `a` forecast to run out before they reset. */
export function riskWindows(a: AccountForecast): RiskWindow[] {
  return Object.entries(a.windows).filter(([, r]) => r.status === "ok" && r.runsOutBeforeReset).map(([window, runway]) => ({ window, runway }))
}

/** Percentage points the agent is forecast to use until its risk window resets. */
export function forecastNeed(r: Runway): number {
  return r.burnPerHour !== null && r.hoursToReset !== null ? r.burnPerHour * r.hoursToReset : 0
}

const keyOf = (a: { cli: string; account: string }) => `${a.cli}/${a.account}`

/**
 * Room left on `a`, in points: the least over its windows of 100 - used -
 * reserved by earlier picks - the reserve. Null when a window cannot be
 * trusted (not read, stale, insufficient is fine: it is read and not
 * burning) or runs out before its reset.
 */
export function roomOf(a: AccountForecast, reserved: number = 0): number | null {
  const ws = Object.values(a.windows)
  if (!ws.length) return null
  let room = Infinity
  for (const r of ws) {
    if (r.status === "none" || r.status === "stale" || r.usedPercent === null) return null
    if (r.status === "ok" && r.runsOutBeforeReset) return null
    room = Math.min(room, 100 - r.usedPercent)
  }
  return room - reserved - RESERVE_POINTS
}

export interface FallbackPick { cli: string; account: string; room: number }

/**
 * The eligible fallback with the most room that covers `need` points, or
 * null. `reserved` (cli/account → points) is what earlier recommendations
 * in this sweep took; the pick adds `need` to it.
 */
export function pickFallback(current: { cli: string; account: string }, candidates: AccountForecast[], need: number, reserved: Map<string, number>): FallbackPick | null {
  let best: FallbackPick | null = null
  for (const c of candidates) {
    if (c.held || keyOf(c) === keyOf(current)) continue
    const room = roomOf(c, reserved.get(keyOf(c)) ?? 0)
    if (room === null || room < need) continue
    if (!best || room > best.room) best = { cli: c.cli, account: c.account, room }
  }
  if (best) reserved.set(keyOf(best), (reserved.get(keyOf(best)) ?? 0) + need)
  return best
}

export function ensureRiskEpisodesTable(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS plan_risk_episodes (
      agent TEXT NOT NULL,
      cli TEXT NOT NULL,
      account TEXT NOT NULL,
      window TEXT NOT NULL,
      resets_at INTEGER NOT NULL,
      told_at INTEGER NOT NULL,
      fallback TEXT,
      PRIMARY KEY (agent, cli, account, window, resets_at)
    );
  `)
}

/** True the first time this episode is seen; false after. Old episodes are dropped. */
function firstOfEpisode(db: Database.Database, e: { agent: string; cli: string; account: string; window: string; resetsAt: number; fallback: string | null }, now: number): boolean {
  ensureRiskEpisodesTable(db)
  // Providers move a reset time by seconds between reads: a minute is one episode.
  const resetMinute = Math.round(e.resetsAt / 60_000) * 60_000
  db.prepare("DELETE FROM plan_risk_episodes WHERE resets_at < ?").run(now - 86_400_000)
  return db.prepare("INSERT OR IGNORE INTO plan_risk_episodes (agent, cli, account, window, resets_at, told_at, fallback) VALUES (?,?,?,?,?,?,?)")
    .run(e.agent, e.cli, e.account, e.window, resetMinute, now, e.fallback).changes === 1
}

export interface RunningAgent { agent: string; cli: string; account: string }

export interface ForecastNotice { agent: string; cli: string; account: string; window: string; fallback: FallbackPick | null; text: string }

const hours = (h: number) => (h < 1 ? `${Math.max(1, Math.round(h * 60))} min` : `${h.toFixed(1)} h`)

export function noticeText(a: RunningAgent, w: RiskWindow, fallback: FallbackPick | null): string {
  const r = w.runway
  const head = `${a.agent}: ${a.cli} account "${a.account}" is forecast to reach its ${w.window} limit in ${hours(r.hoursToLimit ?? 0)}, ` +
    `before the reset in ${hours(r.hoursToReset ?? 0)} (${Math.round(r.usedPercent ?? 0)}% used, burning ${Math.round(r.burnPerHour ?? 0)} points/h).`
  return fallback
    ? `${head} Recommended fallback: ${fallback.cli} account "${fallback.account}" (${Math.round(fallback.room)} points of room after its reserve).`
    : `${head} No safe fallback: every other eligible account is held, unread, at risk itself, or short of room after its reserve.`
}

export interface ForecastDeps {
  db: Database.Database
  /** Sends one notice to an agent (AgentNotices.add in the daemon). */
  notify: (agentId: string, text: string) => void
  /** Also told, once per episode (requests.promises.prLead). Empty: nobody else. */
  lead?: string
  now?: number
}

/**
 * One sweep: for each running agent whose account has a window at risk,
 * pick a fallback and tell the agent and the lead once per episode.
 * Returns the notices sent in this sweep.
 */
export function forecastSweep(running: RunningAgent[], accounts: AccountForecast[], deps: ForecastDeps): ForecastNotice[] {
  const now = deps.now ?? Date.now()
  const byKey = new Map(accounts.map((a) => [keyOf(a), a]))
  const reserved = new Map<string, number>()
  const sent: ForecastNotice[] = []
  for (const a of running) {
    const own = byKey.get(keyOf(a))
    if (!own) continue
    for (const w of riskWindows(own)) {
      const fallback = pickFallback(a, accounts, forecastNeed(w.runway), reserved)
      const resetsAt = w.runway.resetsAt ?? 0
      // Told already: its need stays reserved, as it may still move there.
      if (!firstOfEpisode(deps.db, { ...a, window: w.window, resetsAt, fallback: fallback && keyOf(fallback) }, now)) continue
      const text = noticeText(a, w, fallback)
      deps.notify(a.agent, text)
      if (deps.lead && a.agent !== deps.lead) deps.notify(deps.lead, text)
      sent.push({ ...a, window: w.window, fallback, text })
    }
  }
  return sent
}
