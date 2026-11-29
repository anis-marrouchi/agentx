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
import { readCodexLoginState } from "./codex-login"
import { findBinary } from "@/voice/transcribe"
import { withToolPath } from "@/utils/workspace-env"
import { logger } from "@/utils/logger"

export type SignInState = "signed-in" | "signed-out" | "unknown"

const STATUS_TTL_MS = 5 * 60_000
const LOGIN_LIMIT_MS = 10 * 60_000
const URL_WAIT_MS = 20_000
const OUT_CAP = 64 * 1024
/** After SIGTERM, a sign-in that has not ended gets SIGKILL this much later. */
export const KILL_GRACE_MS = 5_000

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

const statusCache = new Map<string, { at: number; state: SignInState }>()

function key(provider: CliProvider, dir: string): string {
  return provider + ":" + resolve(dir.replace(/^~(?=$|\/)/, homedir()))
}

export interface StatusDeps {
  now?: () => number
  /** Runs the status command; resolves its stdout (also on a non-zero exit), or null. */
  run?: (bin: string, args: string[], env: NodeJS.ProcessEnv) => Promise<string | null>
  codexLogin?: (dir: string) => Promise<SignInState>
  bin?: (command: string) => string | null
}

function runStatus(bin: string, args: string[], env: NodeJS.ProcessEnv): Promise<string | null> {
  return new Promise((done) => {
    execFile(bin, args, { env, timeout: 10_000, encoding: "utf8" }, (_e, stdout) => done(typeof stdout === "string" ? stdout : null))
  })
}

/** Whether the account folder `dir` is signed in, from the cache when fresh. */
export async function accountSignIn(provider: CliProvider, name: string, dir: string, deps: StatusDeps = {}): Promise<SignInState> {
  const now = (deps.now ?? Date.now)()
  const k = key(provider, dir)
  const hit = statusCache.get(k)
  if (hit && now - hit.at < STATUS_TTL_MS) return hit.state
  let state: SignInState = "unknown"
  if (provider === "codex") {
    state = await (deps.codexLogin ?? readCodexLoginState)(dir)
  } else if (CLI_PROVIDERS[provider].signedInFile) {
    // Only whether the file is there; it is never opened (#2348 box 1).
    if (existsSync(CLI_PROVIDERS[provider].signedInFile!(dir))) state = "signed-in"
    else if (name !== DEFAULT_PROFILE) state = "signed-out"
  } else {
    const check = CLI_PROVIDERS[provider].signInStatus
    const bin = check && (deps.bin ?? findBinary)(CLI_PROVIDERS[provider].command)
    if (check && bin) {
      const out = await (deps.run ?? runStatus)(bin, check.args, accountEnv(provider, name, dir))
      const v = out === null ? null : check.parse(out)
      state = v === null ? "unknown" : v ? "signed-in" : "signed-out"
    }
  }
  statusCache.set(k, { at: now, state })
  return state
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
}

interface Session { view: LoginView; child: ChildProcess; timer: NodeJS.Timeout; out: string }
const sessions = new Map<string, Session>()

export interface LoginDeps {
  spawn?: (bin: string, args: string[], env: NodeJS.ProcessEnv) => ChildProcess
  bin?: (command: string) => string | null
  urlWaitMs?: number
}

/** The first https link in the CLI's output. */
export function loginUrl(out: string): string | undefined {
  return /https:\/\/[^\s"'<>]+/.exec(out)?.[0]
}

/** The CLI asks for a code to be pasted (Claude Code: "Paste code here"). */
export function loginWantsCode(out: string): boolean {
  return /paste (the )?code/i.test(out)
}

/** The sign-in under way (or just ended) for an account, if any. */
export function loginView(provider: CliProvider, name: string): LoginView | null {
  return sessions.get(provider + ":" + name)?.view ?? null
}

/**
 * Start the CLI's sign-in for the account `name` in `dir`. Resolves once the
 * CLI printed its link, ended, or `urlWaitMs` went by. A sign-in already
 * running for the account is stopped first, so a second click starts afresh.
 */
export function startLogin(provider: CliProvider, name: string, dir: string, deps: LoginDeps = {}): Promise<LoginView> {
  const k = provider + ":" + name
  stopLogin(provider, name)
  const bin = (deps.bin ?? findBinary)(CLI_PROVIDERS[provider].command)
  const view: LoginView = { provider, name, state: "running", wantsCode: false }
  // Codex signs in through a fixed local port: two at once cannot both work (#2629 review S6).
  const other = provider === "codex" ? [...sessions.values()].find((x) => x.view.provider === "codex" && x.view.state === "running") : undefined
  if (other) return Promise.resolve({ ...view, state: "failed", error: `a Codex sign-in for ${other.view.name} is already running; finish or cancel it first` })
  const args = CLI_PROVIDERS[provider].loginArgs
  if (!args) return Promise.resolve({ ...view, state: "failed", error: `${CLI_PROVIDERS[provider].label} signs in only in a terminal: ${CLI_PROVIDERS[provider].signIn.replace("<dir>", dir)}` })
  if (!bin) return Promise.resolve({ ...view, state: "failed", error: `${CLI_PROVIDERS[provider].command} is not installed on this computer` })
  const child = (deps.spawn ?? ((b, a, env) => spawn(b, a, { env, stdio: ["pipe", "pipe", "pipe"] })))(bin, args, accountEnv(provider, name, dir))
  const s: Session = { view, child, out: "", timer: setTimeout(() => { if (view.state === "running") { view.state = "failed"; view.error = "sign-in took over 10 minutes" } endChild(child) }, LOGIN_LIMIT_MS) }
  s.timer.unref?.()
  sessions.set(k, s)
  // A code written after the CLI ended gives EPIPE; unhandled it would stop the daemon (#2629 review S1).
  child.stdin?.on("error", (e) => logger.warn({ provider, account: name, error: e.message }, "cli sign-in: stdin write failed"))
  return new Promise((done) => {
    let settled = false
    const settle = () => { if (!settled) { settled = true; done({ ...view }) } }
    const wait = setTimeout(settle, deps.urlWaitMs ?? URL_WAIT_MS)
    wait.unref?.()
    const take = (chunk: Buffer | string) => {
      if (s.out.length < OUT_CAP) s.out += chunk.toString()
      view.url ??= loginUrl(s.out)
      view.wantsCode ||= loginWantsCode(s.out)
      if (view.url) { clearTimeout(wait); settle() }
    }
    child.stdout?.on("data", take)
    child.stderr?.on("data", take)
    child.on("error", () => { view.state = "failed"; view.error = "the sign-in command did not start"; clearTimeout(wait); settle() })
    child.on("exit", (code) => {
      clearTimeout(s.timer)
      if (view.state === "running") {
        view.state = code === 0 ? "done" : "failed"
        if (code !== 0) view.error ??= `the sign-in command ended with code ${code}`
      }
      view.wantsCode = false
      forgetSignIn(provider, dir)
      clearTimeout(wait)
      settle()
    })
  })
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
  if (s.view.state === "running") { s.view.state = "failed"; s.view.error = "cancelled" }
  endChild(s.child)
  sessions.delete(provider + ":" + name)
}

/** SIGTERM now, SIGKILL after KILL_GRACE_MS if the CLI has not ended (#2629 review S4). */
function endChild(child: ChildProcess): void {
  if (child.exitCode != null || child.signalCode != null) return
  const t = setTimeout(() => { if (child.exitCode == null && child.signalCode == null) child.kill("SIGKILL") }, KILL_GRACE_MS)
  t.unref?.()
  child.once("exit", () => clearTimeout(t))
  child.kill("SIGTERM")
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
    profiles: await Promise.all(p.profiles.map(async (x) => ({
      ...x,
      signIn: x.exists ? await accountSignIn(p.provider, x.name, x.dir, deps) : ("signed-out" as SignInState),
      login: loginView(p.provider, x.name),
    }))),
  })))
}
