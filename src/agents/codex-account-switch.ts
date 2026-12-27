// --- Switch to another Codex account when the one in use is full (#2351) ---
//
// The same switch as Claude's (account-auto-switch.ts), for Codex accounts.
// Codex has no gate before a run: its limit shows when a run fails with
// "You've hit your usage limit" (errorKind rate_limit, error-map.ts). So:
//
//   - after a Codex run fails on its limit, its account is marked full
//     until the reset Codex gave (or FULL_MARK_MS), and AgentX makes another
//     Codex account with room the active one, so the next run starts there;
//   - before a Codex run, an account marked full, or whose own reading shows
//     a window used up, is switched away from the same way.
//
// "Has room" for an account: not marked full, and its plan reading
// (codex-plan-usage.ts: its session files, or Codex asked directly) shows
// every window under 100 %, or past its reset. No reading: no switch to it.
// Among those, the least used wins. None: nothing changes (the run fails or
// the limit switch moves it to another CLI, as today).
//
// Only cli-accounts.json changes (active + lastSwitch). A Codex account's
// folder, and its sessions/ (its chats), are only read, never written,
// linked or removed (#2790 review). A chat whose session file is not in the
// new account's folder starts a new session (codexSessionInDir, registry).
// Auto switch is off unless the owner turns it on for Codex.

import { existsSync, readdirSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { MIN_STAY_MS } from "./account-auto-switch"
import { autoUseCliAccount, DEFAULT_PROFILE, readCliAccounts, type CliAccounts, CLI_PROVIDERS } from "./cli-accounts"
import { readCodexPlanUsageCached, type CodexPlanUsage } from "./codex-plan-usage"
import { FULL_MARK_MS } from "./limit-switch"

export interface CodexSwitchResult { from: string; to: string; why: string }

const fullUntil = new Map<string, number>()

/** A run on `account` failed on its limit: no run starts there until `resetAt` (or FULL_MARK_MS). */
export function markCodexAccountFull(account: string, now: number, resetAt?: number): void {
  fullUntil.set(account, resetAt && resetAt > now ? resetAt : now + FULL_MARK_MS)
}

export function codexAccountMarkedFull(account: string, now: number): boolean {
  const until = fullUntil.get(account)
  if (until === undefined) return false
  if (until <= now) { fullUntil.delete(account); return false }
  return true
}

/** Tests only. */
export function resetCodexFullMarks(): void { fullUntil.clear() }

/** How full a reading's fullest window is (0-1); a window past its reset counts as 0. */
export function codexFullest(r: CodexPlanUsage, now: number): number {
  return Math.max(0, ...r.windows.map((w) => (w.resetsAt && w.resetsAt <= now ? 0 : w.utilization)))
}

export interface CodexSwitchDeps {
  now?: number
  file?: string
  state?: CliAccounts
  /** An account folder's plan reading (tests pass a fake). */
  read?: (dir: string, now: number) => Promise<CodexPlanUsage | null>
}

function accountDirs(state: CliAccounts): { name: string; dir: string }[] {
  const s = state.codex
  return [{ name: DEFAULT_PROFILE, dir: CLI_PROVIDERS.codex.defaultDir(homedir()) }, ...(s?.profiles ?? [])]
}

/** Whether a Codex account is known full now: marked by a run, or its reading says so. */
export async function codexAccountFull(account: string, deps: CodexSwitchDeps = {}): Promise<boolean> {
  const now = deps.now ?? Date.now()
  if (codexAccountMarkedFull(account, now)) return true
  const state = deps.state ?? readCliAccounts(deps.file)
  const dir = accountDirs(state).find((a) => a.name === account)?.dir
  if (!dir) return false
  const r = await (deps.read ?? readCodexPlanUsageCached)(dir, now).catch(() => null)
  return !!r && codexFullest(r, now) >= 1
}

/**
 * Make another Codex account with room the active one, when auto switch is
 * on for Codex and `account` is still the active one. Returns the switch
 * made, or null.
 */
export async function autoSwitchCodexAccount(account: string, why: string, deps: CodexSwitchDeps = {}): Promise<CodexSwitchResult | null> {
  const now = deps.now ?? Date.now()
  const state = deps.state ?? readCliAccounts(deps.file)
  const s = state.codex
  if (!s?.auto || !s.profiles.length || s.active !== account) return null
  const last = s.lastSwitch
  const justLeft = last && last.to === account && now - last.at < MIN_STAY_MS ? last.from : undefined
  const others = accountDirs(state).filter((a) => a.name !== account && a.name !== justLeft && !codexAccountMarkedFull(a.name, now))
  const read = deps.read ?? readCodexPlanUsageCached
  const roomy = (await Promise.all(others.map(async (a) => ({ name: a.name, r: await read(a.dir, now).catch(() => null) }))))
    .filter((x): x is { name: string; r: CodexPlanUsage } => !!x.r && codexFullest(x.r, now) < 1)
    .sort((a, b) => codexFullest(a.r, now) - codexFullest(b.r, now))
  if (!roomy.length) return null
  const to = roomy[0].name
  if (!autoUseCliAccount("codex", account, to, why, now, deps.file)) return null
  return { from: account, to, why }
}

/**
 * Whether the Codex folder `dir` has the session `id`
 * (sessions/YYYY/MM/DD/rollout-…-<id>.jsonl). Only reads. Null when its
 * sessions/ cannot be read: the caller keeps the resume then.
 */
export function codexSessionInDir(dir: string, id: string): boolean | null {
  const root = join(dir, "sessions")
  if (!existsSync(root)) return false
  const tail = `${id}.jsonl`
  const walk = (p: string, depth: number): boolean => {
    let names: string[]
    try { names = readdirSync(p) } catch { return false }
    if (depth === 3) return names.some((n) => n.endsWith(tail))
    return names.some((n) => /^\d+$/.test(n) && walk(join(p, n), depth + 1))
  }
  try { readdirSync(root) } catch { return null }
  return walk(root, 0)
}

/** An account must be this much less used than the active one before spread makes it active (keeps chats on their account). */
export const SPREAD_ACCOUNT_MARGIN = 0.1

/**
 * The Codex accounts a new run could use, least used first (spread, the owner
 * 2026-12-07): not marked full, read, every window under 100%. The active
 * account keeps first place unless another is SPREAD_ACCOUNT_MARGIN less
 * used, so chats are not moved between accounts for a point or two. With
 * auto switch off for Codex only the active account counts.
 */
export async function codexAccountsWithRoom(deps: CodexSwitchDeps = {}): Promise<{ name: string; fullest: number }[]> {
  const now = deps.now ?? Date.now()
  const state = deps.state ?? readCliAccounts(deps.file)
  const active = state.codex?.active ?? DEFAULT_PROFILE
  const pool = accountDirs(state).filter((a) => (state.codex?.auto || a.name === active) && !codexAccountMarkedFull(a.name, now))
  const read = deps.read ?? readCodexPlanUsageCached
  const rows = (await Promise.all(pool.map(async (a) => ({ name: a.name, r: await read(a.dir, now).catch(() => null) }))))
    .filter((x): x is { name: string; r: CodexPlanUsage } => !!x.r)
    .map((x) => ({ name: x.name, fullest: codexFullest(x.r, now) }))
    .filter((x) => x.fullest < 1)
  const rank = (x: { name: string; fullest: number }) => x.fullest - (x.name === active ? SPREAD_ACCOUNT_MARGIN : 0)
  return rows.sort((a, b) => rank(a) - rank(b))
}
