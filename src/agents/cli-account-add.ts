// --- Add account: sign in first, keep the account only then (#2113 D1, D2) ---
//
// The Hub's Add account asks no name or folder. AgentX makes a fresh folder,
// runs the CLI's own sign-in in it (cli-account-login.ts startLogin), and
// writes the account to cli-accounts.json only once the CLI reports a
// sign-in, named after its login email (addSignedInAccount).

import { randomBytes } from "node:crypto"
import { mkdirSync, rmSync } from "node:fs"
import { addSignedInAccount, CLI_PROVIDERS, newAccountDir, type CliProvider } from "./cli-accounts"
import { accountStatus, forgetSignIn, loginView, pendingLogin, startLogin, stopLogin, type LoginDeps, type LoginView, type StatusDeps } from "./cli-account-login"
import { logger } from "@/utils/logger"

/**
 * Add account (#2113 D1, D2): sign in to a fresh folder first, and keep the
 * account only when that worked, named after its login email. A cancelled,
 * failed or timed-out sign-in leaves no account and no folder.
 */
export function startNewAccount(provider: CliProvider, deps: LoginDeps & { status?: StatusDeps; file?: string; home?: string } = {}): Promise<LoginView> {
  // One new account per vendor at a time: a second click starts afresh.
  const old = pendingLogin(provider)
  if (old) stopLogin(provider, old.name)
  const name = "new-" + randomBytes(3).toString("hex")
  const dir = newAccountDir(provider, name, deps.home)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  return startLogin(provider, name, dir, deps, {
    pending: true,
    onSignedIn: async () => {
      forgetSignIn(provider, dir)
      const st = await accountStatus(provider, name, dir, deps.status)
      if (st.state !== "signed-in") throw new Error(`${CLI_PROVIDERS[provider].label} did not report a sign-in`)
      // Cancelled while the status was read: its folder is gone, so nothing is kept.
      if (loginView(provider, name)?.state !== "running") throw new Error("cancelled")
      return { name: addSignedInAccount(provider, dir, st.email, deps.file), email: st.email }
    },
    onFailed: () => { try { rmSync(dir, { recursive: true, force: true }) } catch (e: any) { logger.warn({ provider, error: e?.message }, "cli sign-in: could not remove the new folder") } },
  })
}
