// CLI account profiles (#2101 P9b): more than one Claude Code or Codex
// account on one machine, and a switch for which one new runs use.
//
// Each CLI keeps its sign-in in its own config directory: Claude Code in
// CLAUDE_CONFIG_DIR (default ~/.claude), Codex in CODEX_HOME (default
// ~/.codex). A profile is a name and such a directory. The owner signs in
// once per directory with the CLI itself (`CLAUDE_CONFIG_DIR=… claude`,
// `CODEX_HOME=… codex login`); AgentX never reads, copies or stores a token.
//
// The active profile is set on the environment of each CLI process AgentX
// starts from then on (buildAgentEnv, the persistent Claude factory). A
// process already running keeps the account it started with. An agent whose
// workspace .env sets the variable itself keeps its own value.
//
// State: ~/.agentx/cli-accounts.json. The Hub's owner API writes it; the
// daemon writes it for an automatic account switch and for the limit switch
// records (changeLimitSwitch). Every writer reads the whole state first.

import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, isAbsolute, join, resolve, sep } from "node:path"
import { accountClis, type CliProvider } from "./conventions"
import { emptyLimitSwitch, readLimitSwitch, type LimitSwitch } from "./limit-switch-store"
import { cleanEmail } from "./cli-account-who"
import { logger } from "@/utils/logger"

export type { CliProvider }

/** Each provider's config-directory variable and its default directory,
 *  read from the CLI catalog's entries that have an account (#2349). */
export const CLI_PROVIDERS = Object.fromEntries(
  accountClis().map((c) => [c.account.provider, {
    label: c.label, command: c.command, envVar: c.account.envVar, defaultDir: c.account.defaultDir, signIn: c.account.signIn,
    loginArgs: c.account.loginArgs, loginPty: c.account.loginPty, signedInFile: c.account.signedInFile, signInStatus: c.signInStatus,
  }]),
) as Record<CliProvider, {
  label: string; command: string; envVar: string; defaultDir: (home: string) => string; signIn: string
  loginArgs?: string[]; loginPty?: { menu: RegExp; select: string }; signedInFile?: (dir: string) => string
  signInStatus?: { args: string[]; parse(out: string): boolean | null }
}>

/** `email`: the login the account was added with (#2113 D2). Owner only:
 *  it leaves the daemon on the Hub's accounts API and nowhere else. */
export interface CliProfile { name: string; dir: string; email?: string }
/** The last time AgentX picked the active account itself (#2351). Names only. */
export interface CliAutoSwitch { from: string; to: string; why: string; at: number }
export interface CliProviderState {
  profiles: CliProfile[]
  active: string
  /** Switch new runs to another account with room when the active one is held (#2351). Off by default. */
  auto?: boolean
  lastSwitch?: CliAutoSwitch
}
/** Vendor keys, plus the "switch CLI on low limit" settings (#2351 PR 3). */
export type CliAccounts = Partial<Record<CliProvider, CliProviderState>> & { limitSwitch?: LimitSwitch }

export const CLI_ACCOUNTS_FILE = join(homedir(), ".agentx", "cli-accounts.json")

/** Where Add account keeps a new account's folder when none is given
 *  (#2113 A3): one folder per account, apart from the CLI's own. */
export function newAccountDir(provider: CliProvider, name: string, home = homedir()): string {
  return join(home, ".agentx", "accounts", `${provider}-${name}`)
}

const NAME_RE = /^[a-z0-9][a-z0-9_-]{0,39}$/i
/** The vendors whose accounts AgentX switches by itself (#2351): Claude at its plan gate
 *  (account-auto-switch.ts), Codex on its limit (codex-account-switch.ts). */
export const AUTO_SWITCH_PROVIDERS: readonly CliProvider[] = ["claude", "codex"]

/** "default" is the CLI's own directory: always there, never stored. */
export const DEFAULT_PROFILE = "default"

function isProvider(p: unknown): p is CliProvider {
  return typeof p === "string" && Object.prototype.hasOwnProperty.call(CLI_PROVIDERS, p)
}

/** The file's state, cleaned: unknown providers, bad names and relative dirs dropped. */
export function readCliAccounts(file = CLI_ACCOUNTS_FILE): CliAccounts {
  let raw: any
  try { raw = JSON.parse(readFileSync(file, "utf-8")) } catch { return {} }
  const out: CliAccounts = {}
  for (const [p, v] of Object.entries(raw && typeof raw === "object" ? raw : {})) {
    if (!isProvider(p) || !v || typeof v !== "object") continue
    const profiles = (Array.isArray((v as any).profiles) ? (v as any).profiles : [])
      .filter((x: any) => x && typeof x.name === "string" && NAME_RE.test(x.name) && x.name !== DEFAULT_PROFILE && typeof x.dir === "string" && isAbsolute(x.dir))
      .map((x: any) => { const email = cleanEmail(x.email); return { name: x.name, dir: x.dir, ...(email && { email }) } })
    const active = typeof (v as any).active === "string" && profiles.some((x: CliProfile) => x.name === (v as any).active) ? (v as any).active : DEFAULT_PROFILE
    const auto = (v as any).auto === true
    const ls = (v as any).lastSwitch
    const lastSwitch = ls && typeof ls.from === "string" && typeof ls.to === "string" && typeof ls.why === "string" && typeof ls.at === "number"
      ? { from: ls.from, to: ls.to, why: ls.why, at: ls.at } : undefined
    out[p] = { profiles, active, ...(auto && { auto }), ...(lastSwitch && { lastSwitch }) }
  }
  // Returned so every writer below keeps it (#2351 review 7258031528, blocker 1).
  const limitSwitch = readLimitSwitch(raw?.limitSwitch, isProvider)
  if (limitSwitch) out.limitSwitch = limitSwitch
  return out
}

/**
 * The daemon's and the Hub's one way to change `limitSwitch`: read the file,
 * change only that key, write it back. The vendor keys stay as they were.
 */
export function changeLimitSwitch(fn: (ls: LimitSwitch) => void, file = CLI_ACCOUNTS_FILE): LimitSwitch {
  const state = readCliAccounts(file)
  const ls = state.limitSwitch ?? emptyLimitSwitch()
  fn(ls)
  state.limitSwitch = readLimitSwitch(ls, isProvider) ?? emptyLimitSwitch()
  writeCliAccounts(state, file)
  return state.limitSwitch
}

function writeCliAccounts(state: CliAccounts, file: string): void {
  mkdirSync(dirname(file), { recursive: true })
  const tmp = file + ".tmp"
  writeFileSync(tmp, JSON.stringify(state, null, 2) + "\n", { mode: 0o600 })
  renameSync(tmp, file)
}

/**
 * Set the active profile's directory on a CLI process's environment, for
 * each provider with a profile other than default. `own` lists the keys the
 * agent's workspace .env set: those win.
 */
export function withCliAccountEnv(env: NodeJS.ProcessEnv, own: Iterable<string> = [], state: CliAccounts = readCliAccounts()): NodeJS.ProcessEnv {
  const mine = new Set(own)
  for (const p of Object.keys(CLI_PROVIDERS) as CliProvider[]) {
    const s = state[p]
    if (!s || s.active === DEFAULT_PROFILE) continue
    const prof = s.profiles.find((x) => x.name === s.active)
    const v = CLI_PROVIDERS[p].envVar
    if (prof && !mine.has(v)) env[v] = prof.dir
  }
  return env
}

/**
 * The config directory new runs of `provider` use: the active profile's, else
 * the variable as this process has it, else the CLI's own default. The plan
 * readers use it so they read the account the runs use (#2101 R28g).
 */
export function activeCliDir(provider: CliProvider, state: CliAccounts = readCliAccounts(), env: NodeJS.ProcessEnv = process.env, home = homedir()): string {
  const s = state[provider]
  const prof = s && s.active !== DEFAULT_PROFILE ? s.profiles.find((x) => x.name === s.active) : undefined
  return prof?.dir || env[CLI_PROVIDERS[provider].envVar]?.trim() || CLI_PROVIDERS[provider].defaultDir(home)
}

/** The active profile's name for `provider` (default when none is picked). */
export function activeCliAccountName(provider: CliProvider, state: CliAccounts = readCliAccounts()): string {
  return state[provider]?.active ?? DEFAULT_PROFILE
}

function realDir(dir: string, home: string): string {
  return resolvedCliDir(dir, process.cwd(), home)
}

/** A config folder as one path to compare: `~` expanded, a relative one
 *  taken from `base` (the folder the CLI starts in), links followed. */
export function resolvedCliDir(dir: string, base: string, home = homedir()): string {
  const r = resolve(base, dir.replace(/^~(?=$|\/)/, home))
  try { return realpathSync(r) } catch { return r }
}

/**
 * The account a config folder belongs to (#2113 C1): the profile whose folder
 * is the same, compared by resolved path, so two agents pinned to one folder
 * share one account. A folder no profile has is `fallback`.
 */
export function cliAccountForDir(provider: CliProvider, dir: string, fallback: string, state: CliAccounts = readCliAccounts(), home = homedir()): string {
  const want = realDir(dir, home)
  const all = [{ name: DEFAULT_PROFILE, dir: CLI_PROVIDERS[provider].defaultDir(home) }, ...(state[provider]?.profiles ?? [])]
  return all.find((x) => realDir(x.dir, home) === want)?.name ?? fallback
}

/** What the Hub shows: per provider, its profiles (default first), the active one and whether each dir exists. */
export function cliAccountsView(state: CliAccounts = readCliAccounts(), home = homedir()) {
  return (Object.keys(CLI_PROVIDERS) as CliProvider[]).map((p) => {
    const s = state[p] ?? { profiles: [], active: DEFAULT_PROFILE }
    const all = [{ name: DEFAULT_PROFILE, dir: CLI_PROVIDERS[p].defaultDir(home) }, ...s.profiles]
    return {
      provider: p, label: CLI_PROVIDERS[p].label, envVar: CLI_PROVIDERS[p].envVar, signIn: CLI_PROVIDERS[p].signIn,
      active: s.active,
      auto: s.auto === true, autoAvailable: AUTO_SWITCH_PROVIDERS.includes(p),
      ...(s.lastSwitch && { lastSwitch: s.lastSwitch }),
      // False: the CLI cannot sign in from the Hub; the row shows signIn instead of a button.
      inAppSignIn: !!(CLI_PROVIDERS[p].loginArgs || CLI_PROVIDERS[p].loginPty),
      profiles: all.map((x: CliProfile) => ({ name: x.name, dir: x.dir, exists: existsSync(x.dir), ...(x.email && { email: x.email }) })),
    }
  })
}

/**
 * Let a Claude Code profile folder use the default folder's `projects/`
 * (#2113 C5). Claude Code keeps each chat's session and the agent's memory
 * there, per config folder; without the link a chat that moves to the other
 * account cannot `--resume` and the agent starts without its memory. Only
 * a missing `projects/` is linked: one the folder already has is left as
 * it is. Returns what it did: linked now, kept (already shared, or the
 * default folder), or own (the folder has its own projects/: open chats
 * cannot resume on it and start a new session, #2630 review).
 */
export function shareClaudeProjects(dir: string, home = homedir()): "linked" | "kept" | "own" {
  const shared = join(CLI_PROVIDERS.claude.defaultDir(home), "projects")
  const own = join(dir, "projects")
  if (resolvedCliDir(dir, home, home) === resolvedCliDir(CLI_PROVIDERS.claude.defaultDir(home), home, home)) return "kept"
  if (isLink(own)) return "kept"
  if (existsSync(own)) return "own"
  mkdirSync(shared, { recursive: true })
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  symlinkSync(shared, own, "dir")
  return "linked"
}

/**
 * Whether the Claude Code folder `dir` has the session `id` (projects/<cwd>/<id>.jsonl).
 * Null when its projects/ cannot be read: the caller keeps the resume then.
 */
export function claudeSessionInDir(dir: string, id: string): boolean | null {
  const root = join(dir, "projects")
  let subs: string[]
  try { subs = readdirSync(root) } catch { return null }
  return subs.some((sub) => existsSync(join(root, sub, id + ".jsonl")))
}

function isLink(path: string): boolean {
  try { return lstatSync(path).isSymbolicLink() } catch { return false }
}

/** A folder (or a link to one) that holds anything: a Codex sessions/ with chats. */
function hasEntries(path: string): boolean {
  try { return readdirSync(path).length > 0 } catch { return false }
}

/**
 * AgentX itself makes `to` the active account (#2351): same as the owner's
 * pick, plus a record of the switch the Hub's bar shows. Returns false when
 * auto switch is off or the active account is no longer `from` (another run
 * switched first).
 */
export function autoUseCliAccount(provider: CliProvider, from: string, to: string, why: string, now: number = Date.now(), file = CLI_ACCOUNTS_FILE): boolean {
  const state = readCliAccounts(file)
  const s = state[provider]
  if (!s || !s.auto || s.active !== from || from === to) return false
  if (to !== DEFAULT_PROFILE && !s.profiles.some((x) => x.name === to)) return false
  s.active = to
  s.lastSwitch = { from, to, why, at: now }
  writeCliAccounts(state, file)
  return true
}

/**
 * The name AgentX gives an account signed in from Add account (#2113 D1):
 * `<provider>-<n>`, the first n from 2 not taken. Never the email: names
 * go into run records, /usage/plan, the node report and mesh usage (C4);
 * the email stays in cli-accounts.json and the Hub API only. The owner's
 * Hub shows the email in the name's place (#2113 D7).
 */
export function accountNameFor(provider: CliProvider, taken: string[]): string {
  const used = new Set([DEFAULT_PROFILE, ...taken])
  for (let n = 2; ; n++) if (!used.has(`${provider}-${n}`)) return `${provider}-${n}`
}

/** One login email for an account row (#2113 D8, D9), as the CLI reports it now. */
export interface CliAccountEmail { provider: CliProvider; name: string; email?: string }

/** Two emails name the same login: compared without case. */
export function sameLogin(a: string | undefined, b: string | undefined): boolean {
  return !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase()
}

/**
 * Keep an account whose sign-in just succeeded (#2113 D2): written only
 * now, never before. A folder some account already has is not added twice.
 * A login some row already has (`known`, same email, #2113 D8) is not added
 * either: `already` names that row, and the caller removes the new folder.
 */
export function addSignedInAccount(provider: CliProvider, dir: string, email: string | undefined, file = CLI_ACCOUNTS_FILE, known: CliAccountEmail[] = []): { name: string; already?: true } {
  const state = readCliAccounts(file)
  const s: CliProviderState = state[provider] ?? { profiles: [], active: DEFAULT_PROFILE }
  const had = s.profiles.find((x) => x.dir === dir)
  if (had) return { name: had.name }
  const clean = cleanEmail(email)
  const same = clean && [{ name: DEFAULT_PROFILE }, ...s.profiles].find((x) =>
    sameLogin(clean, (x as CliProfile).email) || known.some((k) => k.provider === provider && k.name === x.name && sameLogin(clean, k.email)))
  if (same) return { name: same.name, already: true }
  const name = accountNameFor(provider, s.profiles.map((x) => x.name))
  s.profiles.push({ name, dir, ...(clean && { email: clean }) })
  state[provider] = s
  writeCliAccounts(state, file)
  return { name }
}

/**
 * Remove a folder AgentX made for an account (under ~/.agentx/accounts/),
 * and only such a folder: the CLI's own and one the owner gave stay. A
 * Claude Code folder with its own projects/ (chats) stays too, and so does
 * a Codex folder with chats in its sessions/. A linked projects/ is removed
 * as a link; the shared chats are not touched.
 * Returns whether it was removed.
 */
export function removeAccountDir(dir: string, home = homedir()): boolean {
  const root = resolvedCliDir(join(home, ".agentx", "accounts"), home, home)
  const real = resolvedCliDir(dir, home, home)
  if (!real.startsWith(root + sep)) return false
  const projects = join(real, "projects")
  if (existsSync(projects) && !isLink(projects)) return false
  if (hasEntries(join(real, "sessions"))) return false
  rmSync(real, { recursive: true, force: true })
  return true
}

/**
 * Merge accounts that are the same login (#2113 D9): per vendor, rows whose
 * CLI reports one email become one row. The default stays (it is the
 * CLI's own folder, and takes "in use" from a merged row), else the row
 * in use, else the first added; the others leave cli-accounts.json and
 * their folders are removed (removeAccountDir). Returns what was merged,
 * as "<removed> into <kept>", for the owner's note.
 */
export function mergeDuplicateAccounts(rows: CliAccountEmail[], file = CLI_ACCOUNTS_FILE, home = homedir()): string[] {
  const state = readCliAccounts(file)
  const merged: string[] = []
  for (const p of Object.keys(CLI_PROVIDERS) as CliProvider[]) {
    const s = state[p]
    if (!s) continue
    const order = [DEFAULT_PROFILE, ...s.profiles.map((x) => x.name)]
    const mine = rows.filter((r) => r.provider === p && cleanEmail(r.email) && order.includes(r.name))
      .sort((a, b) => order.indexOf(a.name) - order.indexOf(b.name))
    const seen = new Set<string>()
    for (const r of mine) {
      const key = r.email!.trim().toLowerCase()
      if (seen.has(key)) continue
      seen.add(key)
      const group = mine.filter((x) => sameLogin(x.email, r.email))
      if (group.length < 2) continue
      // The default row is the CLI's own folder and never goes: it is kept, and takes "in use" when a merged row had it.
      const keep = group.find((x) => x.name === DEFAULT_PROFILE) ?? group.find((x) => x.name === s.active) ?? group[0]
      for (const x of group) {
        if (x.name === keep.name) continue
        const prof = s.profiles.find((y) => y.name === x.name)
        if (!prof) continue
        s.profiles = s.profiles.filter((y) => y.name !== x.name)
        let removed = false
        try { removed = removeAccountDir(prof.dir, home) } catch (e: any) { logger.warn({ provider: p, account: x.name, error: e?.message }, "cli accounts: could not remove a merged account's folder") }
        if (!removed) logger.info({ provider: p, account: x.name, dir: prof.dir }, "cli accounts: merged account's folder kept")
        if (s.active === x.name) s.active = keep.name
        merged.push(`${x.name} into ${keep.name}`)
      }
    }
  }
  if (merged.length) writeCliAccounts(state, file)
  return merged
}

/** One change from the owner: add a profile (its folder is made under
 *  ~/.agentx/accounts/ when none is given), remove one, pick the active one,
 *  or turn auto switch on or off.
 *  `notes` gets what the owner should know about it (the Hub shows it). */
export function changeCliAccounts(
  body: { provider?: unknown; action?: unknown; name?: unknown; dir?: unknown; on?: unknown },
  file = CLI_ACCOUNTS_FILE,
  home = homedir(),
  notes: string[] = [],
): CliAccounts {
  const p = body.provider
  if (!isProvider(p)) throw Object.assign(new Error(`provider must be ${Object.keys(CLI_PROVIDERS).join(" or ")}`), { status: 400 })
  const name = typeof body.name === "string" ? body.name.trim() : ""
  const state = readCliAccounts(file)
  const s: CliProviderState = state[p] ?? { profiles: [], active: DEFAULT_PROFILE }
  if (body.action === "use") {
    const prof = s.profiles.find((x) => x.name === name)
    if (name !== DEFAULT_PROFILE && !prof) throw Object.assign(new Error(`no ${p} profile named ${name}`), { status: 404 })
    if (prof && p === "claude") {
      // The switch happens even when the link cannot be made (#2630 review).
      try {
        if (shareClaudeProjects(prof.dir, home) === "own") {
          logger.warn({ account: name, dir: prof.dir }, "cli accounts: profile has its own projects/, open chats start new sessions")
          notes.push(`${name} has its own projects folder: open chats start a new session there, without their earlier turns.`)
        }
      } catch (e: any) {
        logger.warn({ account: name, dir: prof.dir, error: e?.message }, "cli accounts: could not share projects/")
        notes.push(`Could not share the chats with ${name}: open chats start a new session there.`)
      }
    }
    s.active = name
    // The owner's pick replaces the record of an automatic one.
    delete s.lastSwitch
  } else if (body.action === "auto") {
    if (!AUTO_SWITCH_PROVIDERS.includes(p)) throw Object.assign(new Error("auto switch is for Claude Code and Codex accounts"), { status: 400 })
    if (typeof body.on !== "boolean") throw Object.assign(new Error("on must be true or false"), { status: 400 })
    if (body.on) s.auto = true
    else delete s.auto
  } else if (body.action === "add") {
    if (!NAME_RE.test(name) || name === DEFAULT_PROFILE) throw Object.assign(new Error("name: letters, digits, - and _, up to 40, not default"), { status: 400 })
    if (s.profiles.some((x) => x.name === name)) throw Object.assign(new Error(`a ${p} profile named ${name} exists`), { status: 409 })
    // No folder given: AgentX makes one for the account (#2113 A3).
    const raw = typeof body.dir === "string" ? body.dir.trim() : ""
    const dir = raw ? resolve(raw.replace(/^~(?=$|\/)/, home)) : newAccountDir(p, name, home)
    if (!raw) mkdirSync(dir, { recursive: true, mode: 0o700 })
    s.profiles.push({ name, dir })
  } else if (body.action === "remove") {
    if (!s.profiles.some((x) => x.name === name)) throw Object.assign(new Error(`no ${p} profile named ${name}`), { status: 404 })
    s.profiles = s.profiles.filter((x) => x.name !== name)
    if (s.active === name) s.active = DEFAULT_PROFILE
  } else {
    throw Object.assign(new Error("action must be use, add, remove or auto"), { status: 400 })
  }
  state[p] = s
  writeCliAccounts(state, file)
  return state
}
