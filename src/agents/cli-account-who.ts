// --- Who an account folder is signed in as (#2113 D2) ---
//
// The rows show each account's login email, and the plan when the CLI says
// it. Each CLI reads its own login; AgentX keeps only these fields from what
// the CLI prints, never a token:
//
//   Claude Code  `claude auth status` prints JSON: `email`, `subscriptionType`.
//   Codex        `codex login status` names no account, so `codex app-server`
//                answers `account/read` (refreshToken false): `account.email`,
//                `account.planType`. Never `getAuthStatus`, which can carry
//                the token; auth.json is never opened.
//   Antigravity  agy has no status command and writes no email file, so its
//                rows say Signed in without an email. On the default HOME
//                its sign-in is a keychain entry: whether it is there is read
//                from its attributes only (`security` without -w).

import { spawn, type ChildProcess } from "node:child_process"
import { keychainHasEntry } from "../native/keyring"

export interface AccountWho { email?: string; plan?: string }

/** After SIGTERM, a CLI that has not ended gets SIGKILL this much later. */
export const KILL_GRACE_MS = 5_000

/** SIGTERM now, SIGKILL after KILL_GRACE_MS if the CLI has not ended (#2629 review S4). */
export function endChild(child: ChildProcess): void {
  if (child.exitCode != null || child.signalCode != null) return
  const t = setTimeout(() => { if (child.exitCode == null && child.signalCode == null) child.kill("SIGKILL") }, KILL_GRACE_MS)
  t.unref?.()
  child.once("exit", () => clearTimeout(t))
  child.kill("SIGTERM")
}

const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,190}$/

/** A login email as the CLI printed it, or undefined. */
export function cleanEmail(v: unknown): string | undefined {
  return typeof v === "string" && EMAIL_RE.test(v.trim()) ? v.trim() : undefined
}

function cleanPlan(v: unknown): string | undefined {
  return typeof v === "string" && /^[a-z0-9 _-]{1,30}$/i.test(v) ? v : undefined
}

/** The email and plan in `claude auth status` JSON; nothing else is kept. */
export function claudeWho(out: string): AccountWho {
  try {
    const v = JSON.parse(out)
    if (v?.loggedIn !== true) return {}
    return { email: cleanEmail(v.email), plan: cleanPlan(v.subscriptionType) }
  } catch { return {} }
}

/** The email and plan in a Codex `account/read` result; nothing else is kept. */
export function codexWho(result: unknown): AccountWho | null {
  const a = (result as any)?.account
  if (!a || typeof a !== "object") return null
  return { email: cleanEmail(a.email), plan: cleanPlan(a.planType) }
}

export interface CodexReadDeps {
  spawn?: (bin: string, args: string[], env: NodeJS.ProcessEnv) => ChildProcess
  timeoutMs?: number
}

const CODEX_READ_MS = 10_000

/**
 * Ask `codex app-server` (run with the account's CODEX_HOME in `env`) who is
 * signed in. Null when it is signed out, does not answer in time, or fails.
 */
export async function readCodexAccount(bin: string, env: NodeJS.ProcessEnv, deps: CodexReadDeps = {}): Promise<AccountWho | null> {
  const result = await codexAppServerCall(bin, env, "account/read", { refreshToken: false }, deps)
  return result ? codexWho(result) : null
}

/**
 * One read-only request to `codex app-server`: its result, or null when it
 * answers with an error, does not answer in time, or fails. The app-server
 * is ended in every case: answer, timeout, error or exit.
 */
export function codexAppServerCall(bin: string, env: NodeJS.ProcessEnv, method: string, params: object, deps: CodexReadDeps = {}): Promise<unknown | null> {
  return new Promise((done) => {
    let child: ChildProcess
    try {
      child = (deps.spawn ?? ((b, a, e) => spawn(b, a, { env: e, stdio: ["pipe", "pipe", "ignore"] })))(bin, ["app-server"], env)
    } catch { done(null); return }
    let out = "", settled = false
    const finish = (v: unknown | null) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      endChild(child)
      done(v)
    }
    const timer = setTimeout(() => finish(null), deps.timeoutMs ?? CODEX_READ_MS)
    timer.unref?.()
    child.on("error", () => finish(null))
    child.on("exit", () => finish(null))
    child.stdin?.on("error", () => finish(null))
    child.stdout?.on("data", (chunk: Buffer | string) => {
      out += chunk.toString()
      if (out.length > 256 * 1024) { finish(null); return }
      let nl: number
      while ((nl = out.indexOf("\n")) >= 0) {
        const line = out.slice(0, nl)
        out = out.slice(nl + 1)
        let msg: any
        try { msg = JSON.parse(line) } catch { continue }
        if (msg?.id === 2) { finish(msg.result ?? null); return }
      }
    })
    const send = (o: object) => child.stdin?.write(JSON.stringify(o) + "\n")
    send({ id: 1, method: "initialize", params: { clientInfo: { name: "agentx", version: "0" } } })
    send({ method: "initialized" })
    send({ id: 2, method, params })
  })
}

/** Whether the default HOME's agy sign-in is in the macOS keychain. Attributes only, never the secret. */
export function agyKeychainSignedIn(has: (service: string, account: string) => Promise<boolean> = keychainHasEntry): Promise<boolean> {
  return has("gemini", "antigravity")
}
