// --- The plan forecast's timer: read, store, forecast, warn (#3137) ---
//
// Every SAMPLE_EVERY_MS the daemon calls planForecastTick. It takes the plan
// readings the readers already hold (no new reader, no new call to a vendor
// beyond their own caches): Claude's main reader, Codex's and agy's cached
// readers for the account in use, and plan-usage-accounts for the others.
// It stores them (plan-runway.ts), works out each account's runway, marks
// the accounts the plan gate or the agy guard hold, and runs forecastSweep
// (plan-forecast.ts) for the agents with a run going.
//
// The last forecast stays in memory for agentx_node and /usage/plan.
//
// Limits: an agent whose .env names its own account folder is counted on
// the vendor's active account; a CLI with no plan reader has no forecast.

import { hostname } from "node:os"
import type Database from "better-sqlite3"
import { activeCliAccountName, activeCliDir, readCliAccounts, type CliAccounts, type CliProvider } from "./cli-accounts"
import { planUsageReader, type PlanWindowReading } from "./claude-plan-usage"
import { readCodexPlanUsageCached } from "./codex-plan-usage"
import { readAgyPlanUsageCached, type AgyPlanUsage } from "./antigravity-plan-usage"
import { agyHold } from "./antigravity-guard"
import { preflightQuotaGate } from "./claude-code-quota"
import { readAccountsPlanUsage, type AccountsPlanUsage } from "./plan-usage-accounts"
import { BURN_LOOKBACK_MS, STALE_MS, planRunway, readPlanSamples, recordPlanSamples, type PlanSample, type Runway } from "./plan-runway"
import { forecastSweep, type AccountForecast, type ForecastNotice, type RunningAgent } from "./plan-forecast"

export const SAMPLE_EVERY_MS = 5 * 60_000

/** The CLI engine tier of each vendor with accounts. */
export const TIER_OF: Record<string, string> = { claude: "claude-code", codex: "codex-cli", antigravity: "antigravity-cli" }
const PROVIDER_OF: Record<string, CliProvider> = Object.fromEntries(Object.entries(TIER_OF).map(([p, t]) => [t, p as CliProvider]))

export interface Reading { cli: string; account: string; windows: PlanWindowReading[]; readAt: number }

export interface TickDeps {
  db: Database.Database
  node?: string
  now?: number
  /** Agents with a run going: their id and the CLI tier the run uses. */
  running: () => { id: string; tier: string }[]
  notify: (agentId: string, text: string) => void
  /** Also told of each risk (requests.promises.prLead). Empty: nobody else. */
  lead?: string
  /** session.planUsage.enabled: off, added Claude accounts are not read (plan-usage-accounts.ts). */
  planEnabled?: boolean
  /** Ask agy for the account in use only while an agent runs on Antigravity (#3071). */
  readAgy?: boolean
  state?: () => CliAccounts
  /** Every account's latest reading (tests pass a fake). */
  readings?: (state: CliAccounts, now: number) => Promise<Reading[]>
  /** Why an account is held, or null (tests pass a fake). */
  held?: (r: Reading, now: number) => string | null
  log?: (m: string) => void
}

export interface PlanForecast { checkedAt: number; node: string; accounts: AccountForecast[]; sent: ForecastNotice[] }

let last: PlanForecast | null = null

/** The latest forecast, for agentx_node and /usage/plan; null before the first tick. */
export function lastPlanForecast(): PlanForecast | null { return last }

export interface ForecastView {
  cli: string
  account: string
  /** New runs on this CLI use it. */
  active: boolean
  held?: string
  windows: Record<string, { status: Runway["status"]; burnPerHour: number | null; hoursToLimit: number | null; runsOutBeforeReset: boolean }>
}

/** The latest forecast for /usage/plan and the Hub: numbers and names only. */
export function planForecastView(state: CliAccounts = readCliAccounts()): { checkedAt: number; accounts: ForecastView[] } | null {
  if (!last) return null
  return {
    checkedAt: last.checkedAt,
    accounts: last.accounts.map((a) => ({
      cli: a.cli, account: a.account,
      active: PROVIDER_OF[a.cli] ? activeCliAccountName(PROVIDER_OF[a.cli], state) === a.account : false,
      ...(a.held && { held: a.held }),
      windows: Object.fromEntries(Object.entries(a.windows).map(([w, r]) => [w, { status: r.status, burnPerHour: r.burnPerHour, hoursToLimit: r.hoursToLimit, runsOutBeforeReset: r.runsOutBeforeReset }])),
    })),
  }
}

/** For tests. */
export function clearPlanForecast(): void { last = null }

/** The runway of one window of one account in the latest forecast. */
export function runwayOf(cli: string, account: string | null, window: string): Runway | null {
  if (!last || !account) return null
  return last.accounts.find((a) => a.cli === cli && a.account === account)?.windows[window] ?? null
}

/** The readings the readers hold now, for the account in use and the others. */
export async function currentReadings(state: CliAccounts, now: number, enabled = true, readAgy = true, others: () => Promise<AccountsPlanUsage> = () => readAccountsPlanUsage({ state, now, enabled })): Promise<Reading[]> {
  const out: Reading[] = []
  const claude = planUsageReader.getState().reading
  const claudeName = activeCliAccountName("claude", state)
  // A reading still of the account switched from is not this account's.
  if (claude && (!claude.account || claude.account === claudeName)) out.push({ cli: "claude-code", account: claudeName, windows: claude.windows, readAt: claude.readAt })
  const codex = await readCodexPlanUsageCached(activeCliDir("codex", state), now).catch(() => null)
  if (codex) out.push({ cli: "codex-cli", account: activeCliAccountName("codex", state), windows: codex.windows, readAt: codex.readAt })
  const agy = readAgy ? await readAgyPlanUsageCached(activeCliDir("antigravity", state), now).catch(() => null) : null
  if (agy) out.push({ cli: "antigravity-cli", account: activeCliAccountName("antigravity", state), windows: agy.windows, readAt: agy.readAt })
  const rest = await others().catch(() => ({} as AccountsPlanUsage))
  for (const [p, list] of Object.entries(rest)) {
    for (const a of list ?? []) {
      if (a.active || !a.windows || a.readAt === undefined || !TIER_OF[p]) continue
      out.push({ cli: TIER_OF[p], account: a.name, windows: a.windows, readAt: a.readAt })
    }
  }
  return out
}

/** The plan gate for Claude, the agy guard for Antigravity (Gemini only, #3128); Codex has no hold. */
export function heldBy(r: Reading, now: number): string | null {
  if (r.cli === "claude-code") {
    const g = preflightQuotaGate(false, now, undefined, undefined, r.account)
    return g ? `plan gate: ${g.reason}` : null
  }
  if (r.cli === "antigravity-cli") {
    const h = agyHold({ windows: r.windows, readAt: r.readAt } as AgyPlanUsage, "gemini-", now)
    return h ? `agy guard: ${h.why}` : null
  }
  return null
}

/** Antigravity agents here run Gemini only: the other group's windows do not bind them. */
const binds = (cli: string, window: string) => cli !== "antigravity-cli" || window.startsWith("gemini_")

export async function planForecastTick(deps: TickDeps): Promise<PlanForecast> {
  const now = deps.now ?? Date.now()
  const node = deps.node ?? hostname()
  const state = (deps.state ?? readCliAccounts)()
  const readings = deps.readings ? await deps.readings(state, now) : await currentReadings(state, now, deps.planEnabled ?? true, deps.readAgy ?? true)
  const held = deps.held ?? heldBy

  const samples: PlanSample[] = readings.flatMap((r) => r.windows.map((w) => ({
    node, cli: r.cli, account: r.account, window: w.window, utilization: w.utilization, resetsAt: w.resetsAt ?? null, readAt: r.readAt,
  })))
  recordPlanSamples(deps.db, samples, now, deps.log)

  const since = now - BURN_LOOKBACK_MS - STALE_MS
  const accounts: AccountForecast[] = readings.map((r) => {
    const windows: Record<string, Runway> = {}
    for (const w of r.windows) {
      if (!binds(r.cli, w.window)) continue
      windows[w.window] = planRunway(readPlanSamples(deps.db, { node, cli: r.cli, account: r.account, window: w.window }, since), now)
    }
    const h = held(r, now)
    return { cli: r.cli, account: r.account, windows, ...(h && { held: h }) }
  })

  const running: RunningAgent[] = []
  for (const a of deps.running()) {
    const p = PROVIDER_OF[a.tier]
    if (p) running.push({ agent: a.id, cli: a.tier, account: activeCliAccountName(p, state) })
  }
  const sent = forecastSweep(running, accounts, { db: deps.db, notify: deps.notify, lead: deps.lead, now })
  for (const s of sent) deps.log?.(`[plan-forecast] ${s.agent} told: ${s.cli}/${s.account} ${s.window} runs out before reset; fallback ${s.fallback ? `${s.fallback.cli}/${s.fallback.account}` : "none"}`)
  last = { checkedAt: now, node, accounts, sent }
  return last
}
