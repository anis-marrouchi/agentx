import { readFileSync, existsSync } from "fs"
import { CLI_PROVIDERS, activeCliAccountName, activeCliDir, cliAccountForDir, readCliAccounts, withCliAccountEnv, type CliAccounts, type CliProvider } from "@/agents/cli-accounts"
import { resolve } from "path"

// Loads per-agent secrets from the agent's workspace and tells the runtime
// which keys the daemon's own .env injected, so we can strip those before
// spawning the agent's claude process. Without this, every agent inherits
// the daemon's GITLAB_TOKEN regardless of whether their workspace has its
// own .env.gitlab — defeating per-agent identity boundaries (each agent
// should commit/push as itself, not as the daemon's account).

/**
 * Parse a dotenv-style file. Tolerates the `export KEY=VALUE` form used by
 * shell-sourced files like .env.gitlab on peer-server.
 */
export function parseDotEnv(content: string): Array<[string, string]> {
  const out: Array<[string, string]> = []
  for (const raw of content.split("\n")) {
    const trimmed = raw.trim()
    if (!trimmed || trimmed.startsWith("#")) continue
    const stripped = trimmed.startsWith("export ") ? trimmed.slice(7).trim() : trimmed
    const eq = stripped.indexOf("=")
    if (eq === -1) continue
    const key = stripped.slice(0, eq).trim()
    let value = stripped.slice(eq + 1).trim()
    if (value.length >= 2 && ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))) {
      value = value.slice(1, -1)
    }
    if (key) out.push([key, value])
  }
  return out
}

/**
 * Read .env then .env.gitlab from a workspace and return their merged keys.
 * .env.gitlab wins on collision — it's the more specific per-channel file.
 */
export function loadWorkspaceEnv(workspace: string): Record<string, string> {
  const merged: Record<string, string> = {}
  for (const fname of [".env", ".env.gitlab"]) {
    const path = resolve(workspace, fname)
    if (!existsSync(path)) continue
    try {
      for (const [k, v] of parseDotEnv(readFileSync(path, "utf-8"))) {
        merged[k] = v
      }
    } catch { /* best-effort */ }
  }
  return merged
}

/**
 * Keys defined in the daemon's own .env file, cached per daemonCwd. The
 * runtime uses this to strip those keys from the child env before adding
 * the workspace overrides — so a daemon-level GITLAB_TOKEN never leaks to
 * an agent that hasn't put one in its own workspace.
 */
const daemonEnvKeysCache = new Map<string, Set<string>>()

export function getDaemonEnvKeys(daemonCwd: string = process.cwd()): Set<string> {
  const cached = daemonEnvKeysCache.get(daemonCwd)
  if (cached) return cached
  const path = resolve(daemonCwd, ".env")
  let keys: Set<string>
  if (!existsSync(path)) {
    keys = new Set()
  } else {
    try {
      keys = new Set(parseDotEnv(readFileSync(path, "utf-8")).map(([k]) => k))
    } catch {
      keys = new Set()
    }
  }
  daemonEnvKeysCache.set(daemonCwd, keys)
  return keys
}

/** Test-only: clear the cache so a different daemonCwd is re-read. */
export function _resetDaemonEnvKeysCache(): void {
  daemonEnvKeysCache.clear()
}

/**
 * Build the env object passed to a spawned agent process. Starts from
 * parentEnv (default process.env), removes any keys that came from the
 * daemon's own .env (so daemon-level secrets don't leak), then layers in
 * workspace .env / .env.gitlab.
 *
 * - System env (PATH, HOME, USER, …) survives untouched.
 * - Daemon-level secrets (e.g. GITLAB_TOKEN in /home/peer/agentx/.env) are
 *   stripped UNLESS the workspace provides its own value for that key.
 * - Workspace env (per-agent .env / .env.gitlab) wins on the final merge.
 */
export function buildAgentEnv(
  workspace: string,
  parentEnv: NodeJS.ProcessEnv = process.env,
  daemonCwd: string = process.cwd(),
): NodeJS.ProcessEnv {
  const workspaceEnv = loadWorkspaceEnv(workspace)
  const daemonOwnedKeys = getDaemonEnvKeys(daemonCwd)
  const child: NodeJS.ProcessEnv = { ...parentEnv }
  for (const k of daemonOwnedKeys) {
    if (!(k in workspaceEnv)) delete child[k]
  }
  for (const [k, v] of Object.entries(workspaceEnv)) {
    child[k] = v
  }
  // The active CLI account profile (#2101 P9b), unless this workspace sets its own.
  return withCliAccountEnv(child, Object.keys(workspaceEnv))
}

/**
 * The CLI account for a spawn that does not go through buildAgentEnv, such as
 * a persistent Claude Code chat (#2101 P9b review): a config folder set in
 * the workspace .env wins, else the active profile, else the parent's value.
 */
export function withWorkspaceCliAccountEnv(env: NodeJS.ProcessEnv, workspace: string): NodeJS.ProcessEnv {
  const ws = loadWorkspaceEnv(workspace)
  const own: string[] = []
  for (const { envVar } of Object.values(CLI_PROVIDERS)) {
    if (ws[envVar] === undefined) continue
    env[envVar] = ws[envVar]
    own.push(envVar)
  }
  return withCliAccountEnv(env, own)
}

/**
 * The account an agent's runs use (#2113 C1): a config folder set in its
 * workspace .env maps to the profile with that folder (by resolved path),
 * else `env:<agentId>`; with none set, the active profile. `dir` is the
 * folder the run uses, for the dispatch trace line (C3).
 */
export function cliAccountOfWorkspace(provider: CliProvider, workspace: string, agentId: string, state: CliAccounts = readCliAccounts()): { account: string; dir: string } {
  const raw = loadWorkspaceEnv(workspace)[CLI_PROVIDERS[provider].envVar]?.trim()
  // A relative folder is the workspace's, as the CLI started there reads it (#2113 PR 1 review).
  const own = raw && !raw.startsWith("~") ? resolve(workspace, raw) : raw
  return own
    ? { account: cliAccountForDir(provider, own, `env:${agentId}`, state), dir: own }
    : { account: activeCliAccountName(provider, state), dir: activeCliDir(provider, state) }
}

// Force the `claude` CLI to use OAuth/subscription billing. When
// ANTHROPIC_API_KEY is present (env, systemd EnvironmentFile, daemon .env not
// stripped because the workspace also defines it), the CLI silently switches
// to the API-key path and any usage caps on that key surface as
// "You have reached your specified API usage limits...". This caused
// claude-code-tier agents to bypass the user's subscription. The same
// stripping pattern lives in src/agent/providers/claude-code.ts for the
// in-process provider — keep them in sync.
export function stripAnthropicApiKey(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  delete env.ANTHROPIC_API_KEY
  delete env.ANTHROPIC_API_KEY_OLD
  return env
}

/** `env` with the folders the fleet's CLIs install to added to PATH. A
 *  process started by launchd, or the MCP server Claude Code starts, does
 *  not get a login shell's PATH, and `claude` usually lives in
 *  ~/.local/bin. */
export function withToolPath(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const home = env.HOME || process.env.HOME
  const parts = [
    env.PATH || "",
    home ? `${home}/.local/bin` : "",
    "/opt/homebrew/bin",
    "/usr/local/bin",
  ]
  env.PATH = Array.from(new Set(parts.flatMap((p) => p.split(":")).filter(Boolean))).join(":")
  return env
}

/** The env for a one-shot `claude -p` call: subscription billing, a
 *  PATH that can find the CLI, and no CLAUDECODE marker. Inside an
 *  agent's session (the MCP server, an agent's own shell) the marker is
 *  inherited and the CLI refuses to start a nested session, which is how
 *  `agentx_wiki_patch` and `agentx_wiki_interview` failed at `claude -p`
 *  (#824). session-monitor and talk-model drop it for the same reason. */
export function claudeCliEnv(): NodeJS.ProcessEnv {
  const env = withToolPath(stripAnthropicApiKey({ ...process.env }))
  delete env.CLAUDECODE
  return env
}

/** How an agent's `claude` CLI is billed. "subscription" (the default) is
 *  the OAuth login shared by the fleet. "api" bills ANTHROPIC_API_KEY
 *  instead, for agents that must not draw on that shared quota, such as
 *  benchmark runs. */
export type ClaudeBilling = "subscription" | "api"

/** Shape a `claude` spawn env for the agent's billing. Each mode removes the
 *  other's credential, because the CLI silently uses whichever it finds. An
 *  "api" agent with no key throws rather than falling back to the
 *  subscription. */
export function claudeBillingEnv(
  env: NodeJS.ProcessEnv,
  billing: ClaudeBilling = "subscription",
): NodeJS.ProcessEnv {
  if (billing !== "api") return stripAnthropicApiKey(env)
  if (!env.ANTHROPIC_API_KEY) {
    throw new Error('billing "api" needs ANTHROPIC_API_KEY in the agent\'s environment')
  }
  delete env.ANTHROPIC_API_KEY_OLD
  delete env.CLAUDE_CODE_OAUTH_TOKEN
  return env
}

/**
 * Load a dotenv file into process.env for the CURRENT process. Variables
 * already present win, so a systemd/launchd override always beats the file.
 *
 * `agentx daemon start` has always done this; `agentx board serve` did not,
 * so `${MESH_TOKEN}` in agentx.json expanded to "" inside the dashboard and
 * every proxied mesh call went out with an empty Bearer (401 from peers).
 */
export function loadEnvFileIntoProcess(path: string): void {
  if (!existsSync(path)) return
  for (const [key, value] of parseDotEnv(readFileSync(path, "utf-8"))) {
    if (process.env[key] === undefined) process.env[key] = value
  }
}
