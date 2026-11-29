// --- Switch to another Claude account when the one in use is held (#2351) ---
//
// The owner can add more than one Claude Code account (cli-accounts.ts) and
// turn on "switch automatically" for Claude (off by default). Then, when the
// plan gate would hold a cold run on the active account (the plan window is
// rejected, or the run's class is past its priority threshold), AgentX looks
// for another Claude account with room and makes it the active one, so this
// run and the next ones start there.
//
// "Has room" for an account:
//   - its usage was read lately (plan-usage-accounts.ts): a fresh reading
//     shows the account is signed in and how full it is, and
//   - the same gate passes for this run on that account (no hold, and the
//     run's class is under its threshold there).
// Among those, the least used account wins. None: the run is held as today.
//
// Only the active account moves: an agent whose .env names its own folder
// keeps it. A run already going keeps its account; only cold runs reach the
// gate. There is no switch back by itself: the account switched to stays
// active until it is held in turn or the owner picks another, and for
// MIN_STAY_MS after a switch the account left is not picked again, so holds
// on different models do not bounce runs between two accounts.
//
// Each switch is written to cli-accounts.json (lastSwitch, names only) for
// the Hub's bar, and the registry logs it.

import { autoUseCliAccount, DEFAULT_PROFILE, readCliAccounts, type CliAccounts } from "./cli-accounts"
import { planWindowUse, preflightQuotaGate, type QuotaGateAbort } from "./claude-code-quota"
import { claudeAccountHasRoomReading, readAccountsPlanUsage } from "./plan-usage-accounts"
import { planUsageReader } from "./claude-plan-usage"
import type { RunPriority } from "./plan-priority"

/** Gate reasons that belong to one account. The local count caps and the overage gate do not: another account does not help. */
const ACCOUNT_REASONS = new Set<QuotaGateAbort["reason"]>(["provider_rate_limit", "plan_priority"])

/** After a switch, the account left is not picked again for this long (#2634 review S2). */
export const MIN_STAY_MS = 15 * 60_000

export interface AutoSwitchResult { from: string; to: string; why: string }

export interface AutoSwitchDeps {
  now?: number
  file?: string
  state?: CliAccounts
  /** Whether an account was read lately (tests pass a fake). */
  hasReading?: (account: string, now: number) => boolean
  /** The plan gate for this run on an account (tests pass a fake). */
  gate?: (account: string, now: number) => QuotaGateAbort | null
  /** How full an account's fullest window is, 0-1 (tests pass a fake). */
  fullest?: (account: string, now: number) => number
  /** Read the other accounts' usage in the background, for the next try. */
  refresh?: () => void
  /** After a switch: read the new active account's usage now (tests pass a fake). */
  afterSwitch?: () => void
  log?: (msg: string) => void
}

/**
 * Called when the gate holds a cold Claude run on `account`. Returns the
 * switch made, or null (auto switch off, not the active account, the hold
 * is not about the account, or no account with room).
 */
export function autoSwitchClaudeAccount(
  account: string,
  hold: QuotaGateAbort,
  run: { model?: string; priority?: RunPriority },
  deps: AutoSwitchDeps = {},
): AutoSwitchResult | null {
  if (!ACCOUNT_REASONS.has(hold.reason)) return null
  const now = deps.now ?? Date.now()
  const s = (deps.state ?? readCliAccounts(deps.file)).claude
  if (!s?.auto || !s.profiles.length || s.active !== account) return null
  const hasReading = deps.hasReading ?? claudeAccountHasRoomReading
  const gate = deps.gate ?? ((a, t) => preflightQuotaGate(false, t, run.model, run.priority, a))
  const fullest = deps.fullest ?? ((a, t) => Math.max(0, ...planWindowUse(t, a).map((w) => w.utilization)))
  const last = s.lastSwitch
  const justLeft = last && last.to === account && now - last.at < MIN_STAY_MS ? last.from : undefined
  const others = [DEFAULT_PROFILE, ...s.profiles.map((x) => x.name)].filter((n) => n !== account && n !== justLeft)
  const unread = others.filter((n) => !hasReading(n, now))
  const roomy = others
    .filter((n) => !unread.includes(n) && !gate(n, now))
    .sort((a, b) => fullest(a, now) - fullest(b, now))
  if (!roomy.length) {
    // An account not read lately may have room: read it now, so the
    // run's next try (retryAt) can switch to it.
    if (unread.length) (deps.refresh ?? (() => refreshAccountReadings(deps.log)))()
    return null
  }
  const to = roomy[0]
  const why = hold.reason === "provider_rate_limit" ? "plan window used up" : "plan past the hold line for " + (run.priority ?? "this") + " runs"
  if (!autoUseCliAccount("claude", account, to, why, now, deps.file)) return null
  // The main reading is still the old account's: read the new one now (#2634 review B1).
  ;(deps.afterSwitch ?? readActiveNow)()
  return { from: account, to, why }
}

function readActiveNow(): void {
  if (planUsageReader.getState().enabled) void planUsageReader.readNow()
}

function refreshAccountReadings(log: (msg: string) => void = () => {}): void {
  // Same switch as the Hub's reads: nothing is read while plan usage is off.
  void readAccountsPlanUsage({ enabled: planUsageReader.getState().enabled, log })
    .catch((e) => log(`[plan-usage] accounts not read for auto switch: ${e?.message ?? e}`))
}
