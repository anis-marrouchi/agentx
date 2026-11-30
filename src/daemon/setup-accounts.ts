import { resolve } from "path"
import { readDotenv } from "@/utils/dotenv"

// --- Step 1's list of accounts found on this computer (#2143, #2743) ---
//
// CX first-run test (#2640): setup named one account and the main button
// moved the agent to another (Codex) that was not signed in either. Step 1
// now lists every account it found, by name, with what is known of it: a
// CLI that says it is signed out is shown as "not signed in" and is never
// offered; the others are only "found" until a real test request answers.

export type AccountEngine = "claude-code" | "codex-cli" | "api-key"

export type AccountState = "answered" | "failed" | "not-signed-in" | "found"

export interface AccountRow {
  engine: AccountEngine
  /** The account in words: "Claude Code", "Codex CLI", "Anthropic API key". */
  name: string
  state: AccountState
  /** Who answered, when the CLI said ("you@example.com, Max plan"). */
  account?: string
}

export interface AccountEnv {
  dir: string
  env: Record<string, string | undefined>
  hasBinary: (bin: string) => boolean
  cliLoggedIn: (bin: string) => boolean | null
}

export const ACCOUNT_NAME: Record<AccountEngine, string> = {
  "claude-code": "Claude Code", "codex-cli": "Codex CLI", "api-key": "Anthropic API key",
}

const CLI: Array<[AccountEngine, string]> = [["claude-code", "claude"], ["codex-cli", "codex"]]

/** Every account found, in detectAccount's order (Claude Code, key, Codex).
 *  An installed CLI that reports signed out is listed as not signed in; a
 *  CLI that is not installed is not an account and is left out. */
export function listAccounts(e: AccountEnv, tested: Partial<Record<AccountEngine, { ok: boolean; account?: string }>> = {}): AccountRow[] {
  const rows: AccountRow[] = []
  const row = (engine: AccountEngine, signedOut: boolean): AccountRow => {
    const t = tested[engine]
    const state: AccountState = signedOut ? "not-signed-in" : t ? (t.ok ? "answered" : "failed") : "found"
    return { engine, name: ACCOUNT_NAME[engine], state, ...(t?.ok && t.account ? { account: t.account } : {}) }
  }
  const [claude, codex] = CLI.map(([engine, bin]) => e.hasBinary(bin) ? row(engine, e.cliLoggedIn(bin) === false) : null)
  if (claude) rows.push(claude)
  const key = e.env.ANTHROPIC_API_KEY || readDotenv(resolve(e.dir, ".env")).ANTHROPIC_API_KEY
  if (key) rows.push(row("api-key", false))
  if (codex) rows.push(codex)
  return rows
}
