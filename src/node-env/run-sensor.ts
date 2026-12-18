// --- "This run": the usage of the CLI an agent runs on, and of the others (#2351) ---
//
// The usage sensor the owner asked for: an agent asks agentx_node (or
// GET /api/node?agent=<id>) and sees the CLI, account and model it runs on,
// how much of that plan's windows is used and when they reset, and for each
// other CLI: whether it is installed and signed in, its use and the age of
// that reading, and the model this agent would use there (model-match.ts).
//
// Read only. It reuses the readers the Hub's /usage/plan already uses (no
// second reader): Claude's plan reader for the account in use, Codex's own
// session files. A CLI with no reader says so and why. Names, percentages and
// times only: never a folder or a token.

import { planUsageReader, type PlanUsageState, type PlanWindowReading } from "@/agents/claude-plan-usage"
import { activeCliAccountName, activeCliDir, AUTO_SWITCH_PROVIDERS, readCliAccounts, type CliAccounts, type CliProvider } from "@/agents/cli-accounts"
import { readCodexLoginState, type CodexLoginState } from "@/agents/codex-login"
import { readCodexPlanUsageCached, type CodexPlanUsage } from "@/agents/codex-plan-usage"
import { readAgyPlanUsageCached, type AgyPlanUsage } from "@/agents/antigravity-plan-usage"
import { cliEngines } from "@/agents/conventions"
import { matchModel, normalModel } from "@/agents/conventions/model-match"
import type { DaemonConfig } from "@/daemon/config"
import { runwayOf } from "@/agents/plan-forecast-sampler"
import type { Runway } from "@/agents/plan-runway"

export interface SensorWindow {
  window: string
  /** 0..100, rounded. 0 when the window's reset time has passed since the reading. */
  usedPercent: number
  resetsAt: string | null
  /** The reading was taken before this window reset, so it now counts as unused. */
  resetSinceReading?: true
  /** Burn and runway from the stored readings (#3137); absent before the first forecast. */
  forecast?: SensorForecast
}

export interface SensorForecast {
  /** "ok", or why there is no burn: none, stale, reset, no-reset-time, insufficient. */
  status: Runway["status"]
  /** Percentage points per hour. */
  burnPerHour: number | null
  /** Hours from the check to 100% at that burn. */
  hoursToLimit: number | null
  /** Reaches 100% before the window resets. */
  runsOutBeforeReset: boolean
}

export interface EngineUse {
  engine: string
  label: string
  /** The account new runs on this CLI use (cli-accounts.json); null for a CLI without accounts. */
  account: string | null
  /** From the node's program check; null when that CLI is not in environment.tools. */
  installed: boolean | null
  /** null: not known. */
  signedIn: boolean | null
  /** "ok": a plan reading; "none": a reader, but nothing read yet; "unread": no reader for this CLI. */
  reading: "ok" | "none" | "unread"
  windows: SensorWindow[]
  readAt: string | null
  /** Why there is no reading, when there is none. */
  why?: string
  /** The model this agent runs (current) or would run (others) on this CLI. */
  model: string | null
  /** For other CLIs: the same model (true) or the closest of its class (false). */
  exactModel?: boolean
}

export interface RunSensor {
  agent: string
  checkedAt: string
  current: EngineUse
  others: EngineUse[]
  /** The owner's switch settings: per vendor account switch (#2634); CLI switch is not built yet. */
  switch: { accounts: Partial<Record<CliProvider, boolean>>; cli: "off" }
}

export interface RunSensorDeps {
  now?: number
  accounts?: () => CliAccounts
  claude?: () => PlanUsageState
  codex?: (dir: string) => Promise<CodexPlanUsage | null>
  codexLogin?: (dir: string) => Promise<CodexLoginState>
  agy?: (dir: string) => Promise<AgyPlanUsage | null>
  /** Whether a binary is installed, from the node's program check; null when not checked. */
  installed?: (command: string) => boolean | null
  /** The latest forecast of a window (plan-forecast-sampler.ts; tests pass a fake). */
  runway?: (cli: string, account: string | null, window: string) => Runway | null
}

const round1 = (n: number | null) => (n === null ? null : Math.round(n * 10) / 10)

/** Adds each window's forecast, when there is one. */
function withForecast(windows: SensorWindow[], cli: string, account: string | null, runway: NonNullable<RunSensorDeps["runway"]>): SensorWindow[] {
  return windows.map((w) => {
    const r = runway(cli, account, w.window)
    return r ? { ...w, forecast: { status: r.status, burnPerHour: round1(r.burnPerHour), hoursToLimit: round1(r.hoursToLimit), runsOutBeforeReset: r.runsOutBeforeReset } } : w
  })
}

const iso = (ms: number) => new Date(ms).toISOString()

export function sensorWindows(windows: PlanWindowReading[], now: number): SensorWindow[] {
  return windows.map((w) => {
    const passed = w.resetsAt !== undefined && w.resetsAt <= now
    return {
      window: w.window,
      usedPercent: passed ? 0 : Math.round(w.utilization * 100),
      resetsAt: w.resetsAt === undefined ? null : iso(w.resetsAt),
      ...(passed && { resetSinceReading: true as const }),
    }
  })
}

/** The "This run" section for `agentId`, or null when no such agent is configured. */
export async function runSensor(agentId: string, agents: DaemonConfig["agents"], deps: RunSensorDeps = {}): Promise<RunSensor | null> {
  const agent = (agents ?? {})[agentId]
  if (!agent) return null
  const now = deps.now ?? Date.now()
  const state = (deps.accounts ?? readCliAccounts)()
  const installed = deps.installed ?? (() => null)
  const runway = deps.runway ?? runwayOf
  const tier = agent.tier ?? "claude-code"

  const use = async (e: ReturnType<typeof cliEngines>[number]): Promise<Omit<EngineUse, "model" | "exactModel">> => {
    const provider = e.cli.account?.provider as CliProvider | undefined
    const base = {
      engine: e.tier, label: e.cli.label,
      account: provider ? activeCliAccountName(provider, state) : null,
      installed: installed(e.cli.command),
    }
    if (e.tier === "claude-code") {
      const s = (deps.claude ?? (() => planUsageReader.getState()))()
      const out = s.lastError && (s.lastError.kind === "signed-out" || s.lastError.kind === "no-login")
      const signedIn = out ? false : s.reading ? true : null
      if (!s.reading) return { ...base, signedIn, reading: "none", windows: [], readAt: null, why: s.lastError?.message ?? (s.enabled ? "not read yet" : "plan reading is off (session.planUsage)") }
      // Right after an account switch the reading is still the old account's
      // (the reader refreshes on its own timer): never show it under the new name.
      if (s.reading.account && base.account && s.reading.account !== base.account) {
        return { ...base, signedIn: null, reading: "none", windows: [], readAt: null, why: `the reading is for account ${s.reading.account}; ${base.account} is not read yet` }
      }
      return { ...base, signedIn, reading: "ok", windows: sensorWindows(s.reading.windows, now), readAt: iso(s.reading.readAt) }
    }
    if (e.tier === "codex-cli") {
      const dir = activeCliDir("codex", state)
      const [r, login] = await Promise.all([
        (deps.codex ?? ((d: string) => readCodexPlanUsageCached(d, now)))(dir).catch(() => null),
        (deps.codexLogin ?? readCodexLoginState)(dir).catch((): CodexLoginState => "unknown"),
      ])
      const signedIn = login === "signed-in" ? true : login === "signed-out" ? false : null
      if (!r) return { ...base, signedIn, reading: "none", windows: [], readAt: null, why: "Codex has written no limits on this machine yet: it does on each run" }
      return { ...base, signedIn, reading: "ok", windows: sensorWindows(r.windows, now), readAt: iso(r.readAt) }
    }
    if (e.tier === "antigravity-cli") {
      const r = await (deps.agy ?? ((d: string) => readAgyPlanUsageCached(d, now)))(activeCliDir("antigravity", state)).catch(() => null)
      if (!r) return { ...base, signedIn: null, reading: "none", windows: [], readAt: null, why: "agy gave no /usage reading (not signed in, or it did not answer)" }
      return { ...base, signedIn: true, reading: "ok", windows: sensorWindows(r.windows, now), readAt: iso(r.readAt) }
    }
    const why = e.usage.unread ?? (e.usage.limit === "api" ? "billed per token, no plan limit" : "AgentX has no usage reader for this CLI")
    return { ...base, signedIn: null, reading: "unread", windows: [], readAt: null, why }
  }

  const usage = async (e: ReturnType<typeof cliEngines>[number]) => {
    const u = await use(e)
    return u.reading === "ok" ? { ...u, windows: withForecast(u.windows, e.tier, u.account, runway) } : u
  }

  const engines = cliEngines()
  const own = engines.find((e) => e.tier === tier)
  const others = engines.filter((e) => e.tier !== tier)
  const current: EngineUse = own
    ? { ...(await usage(own)), model: normalModel(tier, agent.model) }
    : { engine: tier, label: tier, account: null, installed: null, signedIn: null, reading: "unread", windows: [], readAt: null, why: "this engine runs inside AgentX, not as a CLI", model: agent.model ?? null }
  const rest = await Promise.all(others.map(async (e) => {
    const m = matchModel(agent.model, tier, e.tier)
    return { ...(await usage(e)), model: m?.model ?? null, ...(m && { exactModel: m.exact }) }
  }))
  const accounts: Partial<Record<CliProvider, boolean>> = {}
  for (const e of engines) {
    const p = e.cli.account?.provider as CliProvider | undefined
    // "on" only when a switch can happen: auto on for a vendor AgentX
    // switches, with a second account to move to (#2351).
    if (p && state[p]) accounts[p] = state[p]?.auto === true && AUTO_SWITCH_PROVIDERS.includes(p) && (state[p]?.profiles.length ?? 0) > 0
  }
  return { agent: agentId, checkedAt: iso(now), current, others: rest, switch: { accounts, cli: "off" } }
}
