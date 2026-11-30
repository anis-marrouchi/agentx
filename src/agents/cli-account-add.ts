// --- Add account: sign in first, keep the account only then (#2113 D1, D2) ---
//
// The Hub's Add account asks no name or folder. AgentX makes a fresh folder,
// runs the CLI's own sign-in in it (cli-account-login.ts startLogin), and
// writes the account to cli-accounts.json only once the CLI reports a
// sign-in, named `<provider>-<n>` (addSignedInAccount). A login some row
// already has is not added again (#2113 D8): that row is put in use and
// the new folder is removed.

import { randomBytes } from "node:crypto"
import { mkdirSync, rmSync } from "node:fs"
import { addSignedInAccount, changeCliAccounts, CLI_PROVIDERS, cliAccountsView, newAccountDir, readCliAccounts, removeAccountDir, type CliAccountEmail, type CliProvider } from "./cli-accounts"
import { accountStatus, forgetSignIn, loginView, pendingLogin, startLogin, stopLogin, withSignIn, type LoginDeps, type LoginView, type StatusDeps } from "./cli-account-login"
import { logger } from "@/utils/logger"

/**
 * Add account (#2113 D1, D2): sign in to a fresh folder first, and keep the
 * account only when that worked, named `<provider>-<n>`. A cancelled,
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
      const known = st.email ? await signedInEmails(provider, deps) : []
      const kept = addSignedInAccount(provider, dir, st.email, deps.file, known)
      if (!kept.already) return { name: kept.name, email: st.email }
      // Same login as a row already listed (#2113 D8): no new row, that one is put in use.
      try { removeAccountDir(dir, deps.home) } catch (e: any) { logger.warn({ provider, error: e?.message }, "cli sign-in: could not remove the extra folder") }
      changeCliAccounts({ provider, action: "use", name: kept.name }, deps.file, deps.home)
      return { name: kept.name, email: st.email, already: true }
    },
    onFailed: () => { try { rmSync(dir, { recursive: true, force: true }) } catch (e: any) { logger.warn({ provider, error: e?.message }, "cli sign-in: could not remove the new folder") } },
  })
}

/**
 * The login email of each signed-in row of `provider`, as its CLI reports it
 * now (#2113 D8, D9). Rows added before D2 have no email kept, and the
 * default row never has one: the CLI is asked (cached 5 minutes).
 */
export async function signedInEmails(provider: CliProvider, deps: { status?: StatusDeps; file?: string; home?: string } = {}): Promise<CliAccountEmail[]> {
  const view = cliAccountsView(readCliAccounts(deps.file), deps.home).filter((p) => p.provider === provider)
  return accountEmailRows(await withSignIn(view, deps.status))
}

/** The signed-in rows' emails from the picker's view (withSignIn). */
export function accountEmailRows(view: Array<{ provider: CliProvider; profiles: Array<{ name: string; signIn: string; email?: string }> }>): CliAccountEmail[] {
  return view.flatMap((p) => p.profiles.filter((x) => x.signIn === "signed-in" && x.email).map((x) => ({ provider: p.provider, name: x.name, email: x.email })))
}
