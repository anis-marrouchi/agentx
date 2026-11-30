// --- Signing in to an added CLI account from the Hub (#2113 A2, A3) ---
//
// A2: each account row says whether its folder is signed in. Claude Code
// answers `claude auth status` (catalog signInStatus) with the folder set on
// CLAUDE_CONFIG_DIR; Codex has no such command, so codex-login.ts looks at
// its folder. Run on demand only (the Hub opening the picker), kept 5
// minutes, no timer.
//
// A3: Add account runs the CLI's own sign-in (catalog loginArgs) with the
// new folder set, so the login lands in that folder and nowhere else. The
// CLI opens the owner's browser and prints the link; the Hub shows the link
// too and, for a CLI that asks for it, a box for the code the page gives.
// The code goes to the CLI's stdin and is never kept or logged. AgentX
// never reads the token the CLI writes.
//
// The default account is the CLI's own folder: its variable is left unset,
// because Claude Code keys its keychain entry on CLAUDE_CONFIG_DIR being set.

import { spawn, execFile, type ChildProcess } from "node:child_process"
import { existsSync } from "node:fs"
import { homedir } from "node:os"
import { resolve } from "node:path"
import { CLI_PROVIDERS, DEFAULT_PROFILE, type CliProvider } from "./cli-accounts"
import { agyKeychainSignedIn, claudeWho, endChild, KILL_GRACE_MS, readCodexAccount, type AccountWho, type CodexReadDeps } from "./cli-account-who"
import { agyAccountEnv } from "./antigravity-cli"
import { readCodexLoginState } from "./codex-login"
import { findBinary } from "@/voice/transcribe"
import { ptyCommand } from "@/native/pty"
import { withToolPath } from "@/utils/workspace-env"
import { logger } from "@/utils/logger"

export type SignInState = "signed-in" | "signed-out" | "unknown"

const STATUS_TTL_MS = 5 * 60_000
const LOGIN_LIMIT_MS = 10 * 60_000
const URL_WAIT_MS = 20_000
const OUT_CAP = 64 * 1024
export { KILL_GRACE_MS }

/** The env a CLI runs with for one account folder. */
export function accountEnv(provider: CliProvider, name: string, dir: string, base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env = withToolPath({ ...base })
  const v = CLI_PROVIDERS[provider].envVar
  if (name === DEFAULT_PROFILE) delete env[v]
  else env[v] = dir
  // A login from inside an agent session must not look nested, nor take an API key.
  delete env.CLAUDECODE
  delete env.ANTHROPIC_API_KEY
  // A token in the env signs in every folder: `auth status` would say so for all (#2629 review S2).
  delete env.CLAUDE_CODE_OAUTH_TOKEN
  return env
}

// ---- A2: signed in or not ----

/** A folder's sign-in state and, when the CLI tells it, who it is signed in as (#2113 D2). */
export interface AccountStatus extends AccountWho { state: SignInState }

const statusCache = new Map<string, { at: number } & AccountStatus>()

function key(provider: CliProvider, dir: string): string {
  return provider + ":" + resolve(dir.replace(/^~(?=$|\/)/, homedir()))
}

export interface StatusDeps {
  now?: () => number
  /** Runs the status command; resolves its stdout (also on a non-zero exit), or null. */
  run?: (bin: string, args: string[], env: NodeJS.ProcessEnv) => Promise<string | null>
  codexLogin?: (dir: string) => Promise<SignInState>
  /** Who a Codex folder is signed in as (`codex app-server`, account/read). */
  codexWho?: (bin: string, env: NodeJS.ProcessEnv, deps?: CodexReadDeps) => Promise<AccountWho | null>
  /** Whether the default HOME's agy sign-in is in the keychain. */
  agyKeychain?: () => Promise<boolean>
  bin?: (command: string) => string | null
}

function runStatus(bin: string, args: string[], env: NodeJS.ProcessEnv): Promise<string | null> {
  return new Promise((done) => {
    execFile(bin, args, { env, timeout: 10_000, encoding: "utf8" }, (_e, stdout) => done(typeof stdout === "string" ? stdout : null))
  })
}

/** Whether the account folder `dir` is signed in, from the cache when fresh. */
export async function accountSignIn(provider: CliProvider, name: string, dir: string, deps: StatusDeps = {}): Promise<SignInState> {
  return (await accountStatus(provider, name, dir, deps)).state
}

/** Signed in or not, and as whom when the CLI says (#2113 D2). Cached 5 minutes. */
export async function accountStatus(provider: CliProvider, name: string, dir: string, deps: StatusDeps = {}): Promise<AccountStatus> {
  const now = (deps.now ?? Date.now)()
  const k = key(provider, dir)
  const hit = statusCache.get(k)
  if (hit && now - hit.at < STATUS_TTL_MS) return { state: hit.state, email: hit.email, plan: hit.plan }
  let st: AccountStatus = { state: "unknown" }
  if (provider === "codex") {
    const state = await (deps.codexLogin ?? readCodexLoginState)(dir)
    st = { state }
    // A folder with no login file needs no app-server; one with a login (or a keyring) is asked who.
    const bin = state !== "signed-out" ? (deps.bin ?? findBinary)(CLI_PROVIDERS.codex.command) : null
    const who = bin ? await (deps.codexWho ?? readCodexAccount)(bin, accountEnv(provider, name, dir)) : null
    if (who) st = { state: "signed-in", ...who }
  } else if (CLI_PROVIDERS[provider].signedInFile) {
    // Only whether the file is there; it is never opened (#2348 box 1).
    if (existsSync(CLI_PROVIDERS[provider].signedInFile!(dir))) st = { state: "signed-in" }
    else if (name !== DEFAULT_PROFILE) st = { state: "signed-out" }
    // The default HOME keeps agy's sign-in in the keychain: there, or unknown (#2113 D5).
    else if (provider === "antigravity" && await (deps.agyKeychain ?? agyKeychainSignedIn)()) st = { state: "signed-in" }
  } else {
    const check = CLI_PROVIDERS[provider].signInStatus
    const bin = check && (deps.bin ?? findBinary)(CLI_PROVIDERS[provider].command)
    if (check && bin) {
      const out = await (deps.run ?? runStatus)(bin, check.args, accountEnv(provider, name, dir))
      const v = out === null ? null : check.parse(out)
      st = { state: v === null ? "unknown" : v ? "signed-in" : "signed-out" }
      if (v && out && provider === "claude") st = { ...st, ...claudeWho(out) }
    }
  }
  statusCache.set(k, { at: now, ...st })
  return st
}

/** Forget the cached state of a folder (after a sign-in ends). */
export function forgetSignIn(provider: CliProvider, dir: string): void {
  statusCache.delete(key(provider, dir))
}

// ---- A3: the CLI's own sign-in ----

export interface LoginView {
  provider: CliProvider
  name: string
  /** running: the CLI waits for the browser (or the code); done: it exited 0; failed: it did not. */
  state: "running" | "done" | "failed"
  /** The sign-in link the CLI printed, when it printed one. */
  url?: string
  /** The CLI asks for a code from the sign-in page. */
  wantsCode: boolean
  /** Why it failed, in a few words. Never the CLI's output. */
  error?: string
  /** A new account from Add account (#2113 D1): not in cli-accounts.json until it signs in. */
  pending?: boolean
  /** The name it was kept under once signed in, and its login email (owner only). */
  added?: string
  email?: string
  /** The login was already listed under `added` (#2113 D8): no new row was made. */
  already?: boolean
  /** No link came: the command to run in a terminal instead (#2113 D5 fallback). */
  terminal?: string
}

interface Session { view: LoginView; child: ChildProcess; timer: NodeJS.Timeout; out: string; onFailed?: () => void }
const sessions = new Map<string, Session>()

export interface LoginDeps {
  spawn?: (bin: string, args: string[], env: NodeJS.ProcessEnv) => ChildProcess
  bin?: (command: string) => string | null
  urlWaitMs?: number
  /** How often a pseudo-terminal sign-in looks for signedInFile. */
  pollMs?: number
  /** Whether a file is there (signedInFile); never opened. */
  exists?: (path: string) => boolean
  /** The command that runs a CLI on a pseudo-terminal (src/native/pty.ts). */
  ptyCommand?: (bin: string) => [string, string[]] | null
}

export interface LoginOpts {
  /** A new account: kept by onSignedIn once the CLI signed in; onFailed undoes it. */
  pending?: boolean
  onSignedIn?: () => Promise<{ name: string; email?: string; already?: boolean }>
  onFailed?: () => void
}

/** The first https link in the CLI's output. In a pseudo-terminal (`wrapped`)
 *  the link breaks over lines at the terminal's width: those lines are joined. */
export function loginUrl(out: string, wrapped = false): string | undefined {
  if (!wrapped) return /https:\/\/[^\s"'<>]+/.exec(out)?.[0]
  const lines = stripAnsi(out).split(/\r?\n/)
  const i = lines.findIndex((l) => /https:\/\//.test(l))
  if (i < 0) return undefined
  let url = /https:\/\/[^\s"'<>]+/.exec(lines[i])![0]
  for (let j = i + 1; j < lines.length; j++) {
    const t = lines[j].trim()
    if (!t || !/^[A-Za-z0-9\-._~:/?#[\]@!$&'()*+,;=%]+$/.test(t)) break
    url += t
  }
  return url
}

function stripAnsi(s: string): string {
  return s.replace(/\x1b\[[0-9;?<>=$]*[A-Za-z~]|\x1b\][^\x07\x1b]*(\x07|\x1b\\)|\x1b[()][A-Za-z0-9]|\x1b[=>]/g, "").replace(/\r(?!\n)/g, "\n")
}

/** The CLI asks for a code to be pasted (Claude Code: "Paste code here"). */
export function loginWantsCode(out: string): boolean {
  return /paste (the )?code/i.test(out)
}

/** The sign-in under way (or just ended) for an account, if any. */
export function loginView(provider: CliProvider, name: string): LoginView | null {
  return sessions.get(provider + ":" + name)?.view ?? null
}

/** The new account being added for a provider (#2113 D1), if any. */
export function pendingLogin(provider: CliProvider): LoginView | null {
  for (const s of sessions.values()) if (s.view.provider === provider && s.view.pending) return s.view
  return null
}

/**
 * Start the CLI's sign-in for the account `name` in `dir`. Resolves once the
 * CLI printed its link, ended, or `urlWaitMs` went by. A sign-in already
 * running for the account is stopped first, so a second click starts afresh.
 */
export function startLogin(provider: CliProvider, name: string, dir: string, deps: LoginDeps = {}, opts: LoginOpts = {}): Promise<LoginView> {
  const k = provider + ":" + name
  stopLogin(provider, name)
  const cli = CLI_PROVIDERS[provider]
  const bin = (deps.bin ?? findBinary)(cli.command)
  const view: LoginView = { provider, name, state: "running", wantsCode: false, ...(opts.pending && { pending: true }) }
  const refuse = (error: string) => { opts.onFailed?.(); return Promise.resolve({ ...view, state: "failed" as const, error }) }
  // Codex signs in through a fixed local port: two at once cannot both work (#2629 review S6).
  const other = provider === "codex" ? [...sessions.values()].find((x) => x.view.provider === "codex" && x.view.state === "running") : undefined
  if (other) return refuse(`a Codex sign-in for ${other.view.name} is already running; finish or cancel it first`)
  const pty = !cli.loginArgs && cli.loginPty && cli.signedInFile ? cli.loginPty : undefined
  if (!cli.loginArgs && !pty) return refuse(`${cli.label} signs in only in a terminal: ${cli.signIn.replace("<dir>", dir)}`)
  if (!bin) return refuse(`${cli.command} is not installed on this computer`)
  let env = accountEnv(provider, name, dir)
  if (provider === "antigravity") env = agyAccountEnv(env)
  // A CLI that signs in only in a terminal gets a real one from python3's pty (#2113 D5, #2749 review B1).
  const run = pty ? (deps.ptyCommand ?? ptyCommand)(bin) : [bin, cli.loginArgs!] as [string, string[]]
  if (!run) return refuse(`${cli.label} needs python3 to sign in from the Hub; sign in from a terminal instead: ${cli.signIn.replace("<dir>", dir)}`)
  const [cmd, args] = run
  const child = (deps.spawn ?? ((b, a, e) => spawn(b, a, { env: e, stdio: ["pipe", "pipe", "pipe"] })))(cmd, args, env)
  const s: Session = { view, child, out: "", onFailed: opts.onFailed, timer: setTimeout(() => { failSession(s, "sign-in took over 10 minutes") }, LOGIN_LIMIT_MS) }
  s.timer.unref?.()
  sessions.set(k, s)
  // A code written after the CLI ended gives EPIPE; unhandled it would stop the daemon (#2629 review S1).
  child.stdin?.on("error", (e) => logger.warn({ provider, account: name, error: e.message }, "cli sign-in: stdin write failed"))
  let finishing = false, selected = false, poll: NodeJS.Timeout | undefined
  const finish = (ok: boolean, why: string) => {
    if (view.state !== "running" || finishing) return
    finishing = true
    clearTimeout(s.timer)
    if (poll) clearInterval(poll)
    view.wantsCode = false
    forgetSignIn(provider, dir)
    if (!ok) { view.state = "failed"; view.error ??= why; s.onFailed?.(); s.onFailed = undefined; return }
    if (!opts.onSignedIn) { view.state = "done"; return }
    opts.onSignedIn().then(
      (r) => { if (view.state !== "running") return; view.state = "done"; view.added = r.name; if (r.email) view.email = r.email; if (r.already) view.already = true; s.onFailed = undefined },
      (e) => { view.state = "failed"; view.error = e?.message || "the sign-in did not finish"; s.onFailed?.(); s.onFailed = undefined },
    )
  }
  if (pty) {
    // agy stays open after it signs in: the file appearing is the success, then agy is stopped.
    poll = setInterval(() => { if ((deps.exists ?? existsSync)(cli.signedInFile!(dir))) { finish(true, ""); endChild(child) } }, deps.pollMs ?? 2_000)
    poll.unref?.()
  }
  return new Promise((done) => {
    let settled = false
    const settle = () => {
      if (settled) return
      settled = true
      if (pty && !view.url && view.state === "running") view.terminal = cli.signIn.replace("<dir>", dir)
      done({ ...view })
    }
    const wait = setTimeout(settle, deps.urlWaitMs ?? URL_WAIT_MS)
    wait.unref?.()
    const take = (chunk: Buffer | string) => {
      if (s.out.length < OUT_CAP) s.out += chunk.toString()
      if (pty && !selected && pty.menu.test(stripAnsi(s.out))) { selected = true; child.stdin?.write(pty.select) }
      view.url ??= loginUrl(s.out, !!pty)
      view.wantsCode ||= loginWantsCode(s.out)
      if (view.url) { delete view.terminal; clearTimeout(wait); settle() }
    }
    child.stdout?.on("data", take)
    child.stderr?.on("data", take)
    child.on("error", () => { finish(false, "the sign-in command did not start"); clearTimeout(wait); settle() })
    child.on("exit", (code) => {
      if (pty) finish(!!(deps.exists ?? existsSync)(cli.signedInFile!(dir)), "the sign-in ended before it finished")
      else finish(code === 0, `the sign-in command ended with code ${code}`)
      clearTimeout(wait)
      settle()
    })
  })
}

/** Mark a running sign-in failed, stop its CLI and undo a new account's folder. */
function failSession(s: Session, why: string): void {
  if (s.view.state === "running") { s.view.state = "failed"; s.view.error = why }
  s.onFailed?.()
  s.onFailed = undefined
  endChild(s.child)
}

/** Give the running sign-in the code from the sign-in page. */
export function sendLoginCode(provider: CliProvider, name: string, code: string): LoginView {
  const s = sessions.get(provider + ":" + name)
  if (!s || s.view.state !== "running") throw Object.assign(new Error(`no sign-in is running for ${name}`), { status: 409 })
  const c = code.trim()
  if (!c || /[\r\n]/.test(c) || c.length > 2000) throw Object.assign(new Error("code: one line, from the sign-in page"), { status: 400 })
  s.child.stdin?.write(c + "\n")
  return { ...s.view }
}

/** Stop a sign-in that is running for the account (Cancel, or a new start). */
export function stopLogin(provider: CliProvider, name: string): void {
  const s = sessions.get(provider + ":" + name)
  if (!s) return
  clearTimeout(s.timer)
  failSession(s, "cancelled")
  sessions.delete(provider + ":" + name)
}

/** Stop every sign-in under way; the daemon calls it as it stops (#2629 review S3). */
export function stopAllLogins(): void {
  for (const s of [...sessions.values()]) stopLogin(s.view.provider, s.view.name)
}

// ---- What the Hub's picker reads ----

type View = ReturnType<typeof import("./cli-accounts").cliAccountsView>

/** The picker's view with each row's sign-in state and any sign-in under way. */
export async function withSignIn(view: View, deps: StatusDeps = {}) {
  return Promise.all(view.map(async (p) => ({
    ...p,
    // The new account being signed in from Add account, for the pop-up (#2113 D1).
    adding: pendingLogin(p.provider),
    profiles: await Promise.all(p.profiles.map(async (x) => {
      const st: AccountStatus = x.exists ? await accountStatus(p.provider, x.name, x.dir, deps) : { state: "signed-out" }
      // The CLI's own answer first; the email the account was added with when the CLI gives none.
      const email = st.email ?? (x as { email?: string }).email
      return { ...x, signIn: st.state, ...(email && { email }), ...(st.plan && { plan: st.plan }), login: loginView(p.provider, x.name) }
    })),
  })))
}
