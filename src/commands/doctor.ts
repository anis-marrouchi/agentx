import { Command } from "commander"
import chalk from "chalk"
import { execFileSync } from "child_process"
import { accessSync, constants, existsSync, readFileSync, readdirSync, statSync } from "fs"
import { join, resolve } from "path"
import { homedir } from "os"
import { createRequire } from "module"
import { INTEGRATION_KINDS, loadDaemonConfig } from "@/daemon/config"
import { BUILTIN_PROVIDERS, providerFor } from "@/integrations/providers"
import { integrationStatus } from "@/integrations/status"
import { headerEnvNames } from "@/agent/mcp-policy"
import { findOnPath, plistPathEnv } from "@/desktop/install"
import { macVoiceWarnings, readPlist } from "@/desktop/voice-checks"
import { getPackageInfo } from "@/utils/get-package-info"
import { localSettings } from "@/notify/local"
import { helperStatus } from "@/notify/helper-status"
import { loadNativeAdapter, type NativeAdapter } from "@/native"
import { readMirror } from "@/approvals/mirror"
import { nodeVersionSupported } from "@/utils/node-version"
import { slackSetupProblems } from "@/channels/slack-allow"

// --- agentx doctor ---
//
// Pre-flight health check. Catches the common "why isn't it working" reasons
// before the operator hits them at runtime:
//   - wrong Node version
//   - invalid / missing agentx.json
//   - agents with claude-code tier but no claude CLI installed
//   - ${FOO} references in agentx.json that have no matching env var
//   - agent workspace dirs that don't exist
//   - daemon reachable? (when --check-running, default true)
//
// Exit code: 0 if clean, 1 if any error, 0 if only warnings (so CI won't block
// on advisory checks).

export type Severity = "ok" | "warn" | "fail"

export interface Check {
  severity: Severity
  group: string
  title: string
  detail?: string
  fix?: string
}

/** Run every preflight check and return the result as data. Exposed so
 *  the dashboard's /admin/doctor route can render the same checks the
 *  `agentx doctor` CLI prints — without spawning a child process. */
export async function runDoctorChecks(
  opts: { running?: boolean } = {},
): Promise<{ checks: Check[]; summary: { errors: number; warnings: number; ok: number } }> {
  const checks: Check[] = []
  await runEnvChecks(checks)
  runDesktopChecks(checks)
  const cfg = runConfigChecks(checks)
  if (cfg) runReferenceChecks(checks, cfg)
  if (cfg) runWorkspaceChecks(checks, cfg)
  if (cfg) runWorkspaceSettingsChecks(checks, cfg)
  if (cfg) runRoutingChecks(checks, cfg)
  if (cfg) runMeshTokenChecks(checks, cfg)
  if (cfg) checks.push(...mcpHeaderEnvChecks(cfg))
  if (cfg) runCodegraphChecks(checks, cfg)
  if (cfg) await runNotificationChecks(checks, cfg)
  if (cfg) runReminderChecks(checks, cfg)
  if (cfg) await runNativeChecks(checks, cfg)
  if (cfg) runMirrorChecks(checks, cfg)
  if (opts.running !== false && cfg) await runRuntimeChecks(checks, cfg)
  return { checks, summary: summarize(checks) }
}

export const doctor = new Command()
  .name("doctor")
  .description("pre-flight health check: Node, config, credentials, daemon")
  .option("--no-running", "skip the live daemon probe")
  .option("--json", "emit machine-readable JSON (stable shape for CI)")
  .action(async (opts) => {
    const { checks, summary } = await runDoctorChecks({ running: opts.running !== false })
    if (opts.json) {
      process.stdout.write(JSON.stringify({ checks, summary }, null, 2) + "\n")
    } else {
      printHumanReport(checks)
    }
    process.exit(summary.errors > 0 ? 1 : 0)
  })

// ---------------------------------------------------------------------------
// Checks
// ---------------------------------------------------------------------------

/** On a Mac with banners on: can AgentX Helper post them with its icon? */
export async function runNotificationChecks(checks: Check[], cfg: any, status = helperStatus): Promise<void> {
  if (!localSettings(cfg.notifications?.local).banner) return
  const helper = await status()
  if (helper.state === "unsupported") return
  checks.push({
    severity: helper.state === "ready" ? "ok" : "warn",
    group: "Notifications",
    title: helper.message,
    detail: helper.path,
    fix: helper.fix,
  })
}

/** Which native apps AgentX can use on this machine (#1062). Shown on every
 *  OS. A missing capability is information, not a fault: the features that
 *  need one say so in their own checks. */
export async function runNativeChecks(checks: Check[], cfg: any, adapter?: NativeAdapter): Promise<void> {
  let d: Awaited<ReturnType<NativeAdapter["describe"]>>
  try {
    d = await (adapter ?? loadNativeAdapter(cfg)).describe()
  } catch (e: any) {
    checks.push({ severity: "warn", group: "Native", title: "Native apps: could not be read", detail: e?.message ?? String(e) })
    return
  }
  const can = (["tasks", "notes", "banner", "sound", "focus"] as const).filter((c) => d[c])
  checks.push({
    severity: "ok",
    group: "Native",
    title: d.os === "none" ? "Native apps: none on this machine" : `Native apps (${d.os}): ${can.join(", ") || "nothing available"}`,
    detail: d.problems.join(" ") || undefined,
  })
}

/** native.mirror.enabled: is there a task app, and how did the last passes go? */
export function runMirrorChecks(checks: Check[], cfg: any, root = process.cwd(), adapter: NativeAdapter = loadNativeAdapter(cfg)): void {
  const m = cfg.native?.mirror
  if (!m?.enabled) return
  if (!adapter.tasks) {
    checks.push({
      severity: "warn",
      group: "Native",
      title: "Reminders mirror is on, but this machine has no task app",
      detail: "native.mirror.enabled is set; nothing is mirrored here.",
      fix: "Turn it on on the machine that holds the owner's cards (the Mac), or set native.mirror.enabled to false here.",
    })
    return
  }
  const file = readMirror(root)
  const entries = Object.values(file.items)
  const open = entries.filter((e) => e.state === "open").length
  const failed = entries.filter((e) => e.state === "failed").length
  checks.push({
    severity: file.lastError || failed ? "warn" : "ok",
    group: "Native",
    title: `Reminders mirror: ${open} open in "${m.list}"${failed ? `, ${failed} could not be added` : ""}`,
    detail: file.lastError ? `Last error ${file.lastError.at}: ${file.lastError.message}` : undefined,
    fix: file.lastError ? "Run remindctl status, and allow Reminders for the app that runs the daemon in System Settings › Privacy & Security › Reminders." : undefined,
  })
}

/** reminders.enabled: macOS only, and the daemon needs remindctl. */
export function runReminderChecks(
  checks: Check[],
  cfg: any,
  platform: NodeJS.Platform = process.platform,
  isExecutable: (file: string) => boolean = (file) => { try { accessSync(file, constants.X_OK); return true } catch { return false } },
): void {
  const r = cfg.reminders
  if (!r?.enabled) return
  if (platform !== "darwin") {
    checks.push({
      severity: "warn",
      group: "Reminders",
      title: "Reminders hand-back unavailable on this machine",
      detail: "reminders.enabled is set, but Apple Reminders exists only on macOS. The daemon starts without it.",
      fix: "Set reminders.enabled to false here, or enable it on the Mac node instead.",
    })
    return
  }
  const command = r.command || "remindctl"
  const found = command.includes("/") ? (isExecutable(command) ? command : null) : findOnPath(command, process.env.PATH || "", isExecutable)
  checks.push(found
    ? { severity: "ok", group: "Reminders", title: `Watching ${(r.lists || []).join(", ")} for due reminders`, detail: found }
    : {
        severity: "fail",
        group: "Reminders",
        title: `${command} not found`,
        detail: "The daemon reads Apple Reminders through remindctl.",
        fix: "brew install steipete/tap/remindctl, or set reminders.command to its full path.",
      })
}

async function runEnvChecks(checks: Check[]): Promise<void> {
  const supported = nodeVersionSupported(process.versions.node)
  checks.push({
    severity: supported ? "ok" : "fail",
    group: "Environment",
    title: `Node.js ${process.versions.node}`,
    detail: supported ? undefined : "AgentX requires Node 22.19 or newer, up to Node 26.",
    fix: supported ? undefined : "Install Node 22 (nvm install 22 && nvm use 22)",
  })

  const which = (bin: string): string | null => {
    try { return execFileSync(process.platform === "win32" ? "where" : "which", [bin], { encoding: "utf-8" }).trim().split("\n")[0] }
    catch { return null }
  }
  const npmPath = which("npm")
  checks.push({
    severity: npmPath ? "ok" : "fail",
    group: "Environment",
    title: npmPath ? "npm on PATH" : "npm not found",
    detail: npmPath || undefined,
  })

  // Claude CLI is only required if the config references claude-code agents;
  // we report it advisory here and promote to fail in the config step below.
  const claudePath = which("claude")
  if (claudePath) {
    let ver: string | undefined
    try { ver = execFileSync("claude", ["--version"], { encoding: "utf-8", timeout: 3000 }).trim() } catch { /* */ }
    checks.push({ severity: "ok", group: "Environment", title: `claude CLI ${ver || "installed"}`, detail: claudePath })
  } else {
    checks.push({
      severity: "warn",
      group: "Environment",
      title: "claude CLI not on PATH",
      detail: "Only required for agents on the claude-code tier.",
      fix: "See https://docs.anthropic.com/en/docs/claude-code",
    })
  }

  const codexPath = which("codex")
  if (codexPath) {
    let ver: string | undefined
    try { ver = execFileSync("codex", ["--version"], { encoding: "utf-8", timeout: 3000 }).trim() } catch { /* */ }
    checks.push({ severity: "ok", group: "Environment", title: `codex CLI ${ver || "installed"}`, detail: codexPath })
  } else {
    checks.push({
      severity: "warn",
      group: "Environment",
      title: "codex CLI not on PATH",
      detail: "Only required for agents on the codex-cli tier.",
      fix: "Install with `npm i -g @openai/codex`.",
    })
  }

  const openCodePath = which("opencode")
  if (openCodePath) {
    let ver: string | undefined
    try { ver = execFileSync("opencode", ["--version"], { encoding: "utf-8", timeout: 3000 }).trim() } catch { /* */ }
    checks.push({ severity: "ok", group: "Environment", title: `opencode CLI ${ver || "installed"}`, detail: openCodePath })
  } else {
    checks.push({
      severity: "warn",
      group: "Environment",
      title: "opencode CLI not on PATH",
      detail: "Only required for agents on the opencode tier.",
      fix: "Install from https://opencode.ai/docs/.",
    })
  }

  try {
    createRequire(import.meta.url)("better-sqlite3")
    checks.push({
      severity: "ok",
      group: "Environment",
      title: `better-sqlite3 loads for Node ${process.version}`,
      detail: `NODE_MODULE_VERSION ${process.versions.modules}`,
    })
  } catch (e: any) {
    checks.push({
      severity: "fail",
      group: "Environment",
      title: "better-sqlite3 native binding does not load",
      detail: e?.message ?? String(e),
      fix: `Run "pnpm rebuild better-sqlite3" with the same Node used by the daemon (${process.version}, modules ${process.versions.modules}).`,
    })
  }
}

/** The desktop app's login item runs with only the PATH its plist sets, so
 *  check that local Whisper's ffmpeg is reachable there, not in this shell. */
function runDesktopChecks(checks: Check[]): void {
  if (process.platform !== "darwin") return
  // Older installs used another label; apps/mac-voice/install.sh keeps it.
  const agents = join(homedir(), "Library/LaunchAgents")
  let names: string[] = []
  try { names = readdirSync(agents).filter(n => /agentx\.voice.*\.plist$/.test(n)) } catch { return }
  const isExecutable = (file: string) => { try { accessSync(file, constants.X_OK); return true } catch { return false } }
  // Quit that doesn't quit, two copies, an app older than the CLI (#2091, #2094).
  // readPlist goes through plutil, so binary plists are read too.
  const items = names.flatMap(name => {
    const plist = readPlist(join(agents, name))
    return plist === null ? [] : [{ name, file: join(agents, name), plist }]
  })
  for (const w of macVoiceWarnings(items, homedir(), getPackageInfo().version ?? "0.0.0"))
    checks.push({ severity: "warn", group: "Desktop", title: w.title, detail: w.detail, fix: w.fix })
  for (const { name, plist } of items) {
    const path = plistPathEnv(plist)
    const ffmpeg = findOnPath("ffmpeg", path, isExecutable)
    checks.push(ffmpeg
      ? { severity: "ok", group: "Desktop", title: "ffmpeg reachable by the desktop app", detail: `${ffmpeg} (${name})` }
      : {
          severity: "warn",
          group: "Desktop",
          title: "ffmpeg not reachable by the desktop app",
          detail: `Local Whisper transcription fails without it. ${name} sets PATH to ${path}.`,
          fix: "Install ffmpeg (brew install ffmpeg), then rerun agentx desktop install.",
        })
  }
}

function runConfigChecks(checks: Check[]): any {
  const cfgPath = resolve(process.cwd(), "agentx.json")
  if (!existsSync(cfgPath)) {
    checks.push({
      severity: "fail",
      group: "Config",
      title: "agentx.json not found",
      detail: `Looked in ${cfgPath}`,
      fix: "Run `agentx setup` to create one via the web wizard.",
    })
    return null
  }
  let cfg: any
  try { cfg = JSON.parse(readFileSync(cfgPath, "utf-8")) }
  catch (e: any) {
    checks.push({ severity: "fail", group: "Config", title: "agentx.json is not valid JSON", detail: e.message })
    return null
  }
  try {
    // Full schema validation — catches missing required fields.
    loadDaemonConfig(cfgPath)
    checks.push({ severity: "ok", group: "Config", title: `agentx.json valid (${Object.keys(cfg.agents || {}).length} agents, ${Object.keys(cfg.crons || {}).length} schedules)` })
  } catch (e: any) {
    checks.push({
      severity: "fail",
      group: "Config",
      title: "agentx.json failed schema validation",
      detail: e.message,
      fix: "Open /admin → Advanced tab to edit and re-save.",
    })
  }
  const claudeCodeAgents = Object.entries(cfg.agents || {}).filter(([, a]: [string, any]) => a.tier === "claude-code")
  if (claudeCodeAgents.length > 0) {
    const hasClaude = (() => {
      try { execFileSync(process.platform === "win32" ? "where" : "which", ["claude"], { stdio: "ignore" }); return true } catch { return false }
    })()
    if (!hasClaude) {
      checks.push({
        severity: "fail",
        group: "Config",
        title: `${claudeCodeAgents.length} agent(s) use claude-code tier but claude CLI is missing`,
        detail: claudeCodeAgents.map(([id]) => id).join(", "),
        fix: "Install Claude Code (https://docs.anthropic.com/en/docs/claude-code) or switch these agents to tier=sdk.",
      })
    }
  }
  const codexCliAgents = Object.entries(cfg.agents || {}).filter(([, a]: [string, any]) => a.tier === "codex-cli")
  if (codexCliAgents.length > 0) {
    const hasCodex = (() => {
      try { execFileSync(process.platform === "win32" ? "where" : "which", ["codex"], { stdio: "ignore" }); return true } catch { return false }
    })()
    if (!hasCodex) {
      checks.push({
        severity: "fail",
        group: "Config",
        title: `${codexCliAgents.length} agent(s) use codex-cli tier but codex CLI is missing`,
        detail: codexCliAgents.map(([id]) => id).join(", "),
        fix: "Install Codex CLI with `npm i -g @openai/codex` or switch these agents to tier=claude-code.",
      })
    }
  }
  const openCodeAgents = Object.entries(cfg.agents || {}).filter(([, a]: [string, any]) => a.tier === "opencode")
  if (openCodeAgents.length > 0) {
    const hasOpenCode = (() => {
      try { execFileSync(process.platform === "win32" ? "where" : "which", ["opencode"], { stdio: "ignore" }); return true } catch { return false }
    })()
    if (!hasOpenCode) {
      checks.push({
        severity: "fail",
        group: "Config",
        title: `${openCodeAgents.length} agent(s) use opencode tier but OpenCode CLI is missing`,
        detail: openCodeAgents.map(([id]) => id).join(", "),
        fix: "Install OpenCode from https://opencode.ai/docs/ or switch these agents to another tier.",
      })
    }
  }
  return cfg
}

function runReferenceChecks(checks: Check[], cfg: any): void {
  // Parse ${VAR} references out of the config (recursively) and verify each
  // one has a matching value in .env or process.env.
  const refs = new Set<string>()
  collectEnvRefs(cfg, refs)
  if (refs.size === 0) {
    checks.push({ severity: "ok", group: "Secrets", title: "No ${VAR} references in agentx.json" })
    return
  }
  const envFromFile = readEnvFile()
  const missing: string[] = []
  const empty: string[] = []
  for (const name of refs) {
    const raw = process.env[name] ?? envFromFile[name]
    if (raw === undefined) missing.push(name)
    else if (!raw.trim() || /^["']?\s*["']?$/.test(raw)) empty.push(name)
  }
  if (missing.length === 0 && empty.length === 0) {
    checks.push({ severity: "ok", group: "Secrets", title: `${refs.size} env reference(s) resolved` })
  } else {
    if (missing.length > 0) {
      checks.push({
        severity: "fail",
        group: "Secrets",
        title: `${missing.length} env var(s) referenced in agentx.json but missing`,
        detail: missing.join(", "),
        fix: `Add to .env — e.g. ${missing[0]}=<value>`,
      })
    }
    if (empty.length > 0) {
      checks.push({
        severity: "warn",
        group: "Secrets",
        title: `${empty.length} env var(s) set but empty`,
        detail: empty.join(", "),
      })
    }
  }
}

/** The install's .env as name -> raw value; empty when there is none. */
function readEnvFile(): Record<string, string> {
  const envFile = resolve(process.cwd(), ".env")
  const out: Record<string, string> = {}
  if (existsSync(envFile)) {
    for (const line of readFileSync(envFile, "utf-8").split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*)$/i)
      if (m) out[m[1]] = m[2]
    }
  }
  return out
}

/** A mesh peer with no token of its own, or with this node's MESH_TOKEN,
 *  can't be told apart from any other caller holding that token. The
 *  daemon then treats its calls as the owner's, not that peer's. Warn,
 *  never fail: a small mesh may run on one shared token on purpose. */
export function meshPeerTokenChecks(
  peers: ReadonlyArray<{ name: string; token?: string }>,
  meshToken: string | undefined,
): Check[] {
  const why = "With a shared token this node cannot tell which peer is calling. " +
    "For example, closing an approval card forwarded from that peer is refused, and its stop/resume signals are judged as the owner's."
  const fix = "Give this pair a token of its own: set the same new value as mesh.peers[].token here and on the peer."
  const out: Check[] = []
  for (const p of peers) {
    const token = (p.token ?? "").trim()
    if (!token) {
      out.push({ severity: "warn", group: "Mesh", title: `mesh peer "${p.name}" has no token; calls to it use the shared MESH_TOKEN`, detail: why, fix })
    } else if (meshToken && token === meshToken) {
      out.push({ severity: "warn", group: "Mesh", title: `mesh peer "${p.name}" uses this node's own MESH_TOKEN`, detail: why, fix })
    }
  }
  if (peers.length > 0 && out.length === 0) {
    out.push({ severity: "ok", group: "Mesh", title: `${peers.length} mesh peer(s), each with a token of its own` })
  }
  return out
}

function runMeshTokenChecks(checks: Check[], cfg: any): void {
  checks.push(...meshTokenChecksFromConfig(cfg))
}

/** meshPeerTokenChecks on agentx.json, with tokens and MESH_TOKEN read
 *  from the environment and the install's .env. */
export function meshTokenChecksFromConfig(
  cfg: any,
  procEnv: Record<string, string | undefined> = process.env,
  fileEnv: Record<string, string> = readEnvFile(),
): Check[] {
  // As the daemon reads it (loadDotEnv): an empty variable falls through
  // to .env, and quotes are kept as part of the value.
  const value = (name: string) => (procEnv[name] || fileEnv[name] || "").trim()
  // agentx.json may name a token as ${VAR}; the daemon expands it from the environment.
  const expand = (raw: unknown) => typeof raw === "string" ? raw.replace(/\$\{([A-Z_][A-Z0-9_]*)\}/gi, (_, n) => value(n)) : undefined
  const peers = ((cfg.mesh?.peers ?? []) as Array<{ name?: unknown; token?: unknown }>)
    .filter((p) => typeof p?.name === "string")
    .map((p) => ({ name: p.name as string, token: expand(p.token) }))
  return meshPeerTokenChecks(peers, value("MESH_TOKEN") || undefined)
}

/** Each MCP server's `headersEnv` variables (#1698): set, or the server
 *  gets no key and answers 401. Names only; a value is never printed. */
export function mcpHeaderEnvChecks(
  cfg: any,
  procEnv: Record<string, string | undefined> = process.env,
  fileEnv: Record<string, string> = readEnvFile(),
): Check[] {
  const out: Check[] = []
  let servers = 0
  for (const [agentId, a] of Object.entries(cfg.agents || {}) as [string, any][]) {
    for (const [name, server] of Object.entries(a?.mcp || {}) as [string, any][]) {
      const names = headerEnvNames(server ?? {})
      if (names.length === 0) continue
      servers++
      const missing = names.filter((n) => !(procEnv[n] || fileEnv[n] || "").trim())
      if (missing.length > 0) {
        out.push({
          severity: "fail",
          group: "Secrets",
          title: `MCP server "${name}" of ${agentId}: header variable(s) not set`,
          detail: missing.join(", "),
          fix: `Add to .env — e.g. ${missing[0]}=<value>, then restart the daemon`,
        })
      }
    }
  }
  if (servers > 0 && out.length === 0) {
    out.push({ severity: "ok", group: "Secrets", title: `${servers} MCP server(s) with header variables, all set` })
  }
  return out
}

function collectEnvRefs(node: unknown, into: Set<string>): void {
  if (typeof node === "string") {
    for (const m of node.matchAll(/\$\{([A-Z_][A-Z0-9_]*)\}/g)) into.add(m[1])
  } else if (Array.isArray(node)) {
    for (const item of node) collectEnvRefs(item, into)
  } else if (node && typeof node === "object") {
    for (const v of Object.values(node)) collectEnvRefs(v, into)
  }
}

function runWorkspaceChecks(checks: Check[], cfg: any): void {
  const missing: string[] = []
  for (const [id, a] of Object.entries(cfg.agents || {}) as [string, any][]) {
    if (!a.workspace) continue
    const abs = a.workspace.startsWith("/") ? a.workspace : resolve(process.cwd(), a.workspace)
    try {
      const st = statSync(abs)
      if (!st.isDirectory()) missing.push(`${id}: ${abs} (exists but not a directory)`)
    } catch { missing.push(`${id}: ${abs}`) }
  }
  if (missing.length === 0) {
    checks.push({ severity: "ok", group: "Workspaces", title: "All agent workspace folders exist" })
  } else {
    checks.push({
      severity: "warn",
      group: "Workspaces",
      title: `${missing.length} agent workspace(s) missing`,
      detail: missing.join("\n    "),
      fix: "The daemon will create missing folders on first task, but you won't see CLAUDE.md / skills until you populate them.",
    })
  }
}

// Audit each agent's .claude/settings.json for known traps:
//   - unexpanded ${VAR} literals in env values (Claude Code does NOT expand them)
//   - env.PATH missing /usr/bin or /bin (basic utils unreachable)
//   - JSON syntax errors
//   - permissions.allow: [] explicitly empty alongside non-empty deny
// Each finding is FAIL severity for the ${VAR} / PATH cases (these break the
// agent's Bash tool entirely), WARN for the lockdown case.
function runWorkspaceSettingsChecks(checks: Check[], cfg: any): void {
  const VAR_RE = /\$\{[A-Za-z_][A-Za-z0-9_]*\}/g
  const findings: Array<{ severity: Severity; agent: string; msg: string }> = []

  for (const [agentId, a] of Object.entries(cfg.agents || {}) as [string, any][]) {
    if (!a.workspace) continue
    const wsAbs = a.workspace.startsWith("/") ? a.workspace : resolve(process.cwd(), a.workspace)
    for (const fname of ["settings.json", "settings.local.json"]) {
      const p = resolve(wsAbs, ".claude", fname)
      if (!existsSync(p)) continue
      let data: any
      try {
        data = JSON.parse(readFileSync(p, "utf-8"))
      } catch (e: any) {
        findings.push({ severity: "fail", agent: agentId, msg: `${fname}: JSON parse error — ${e.message}` })
        continue
      }
      const env = (data.env || {}) as Record<string, unknown>
      for (const [k, v] of Object.entries(env)) {
        if (typeof v !== "string") continue
        const unexpanded = v.match(VAR_RE)
        if (unexpanded) {
          findings.push({
            severity: "fail",
            agent: agentId,
            msg: `${fname} env.${k} contains unexpanded ${[...new Set(unexpanded)].join(",")} — Claude Code does NOT expand \${VAR} in settings.json (use a fully-literal value)`,
          })
        }
      }
      const pathVal = env.PATH
      if (typeof pathVal === "string") {
        const parts = pathVal.split(":").filter(Boolean)
        if (!parts.includes("/usr/bin")) {
          findings.push({ severity: "fail", agent: agentId, msg: `${fname} env.PATH missing /usr/bin — cat/head/sh/which will fail` })
        }
        if (!parts.includes("/bin")) {
          findings.push({ severity: "fail", agent: agentId, msg: `${fname} env.PATH missing /bin — ls/cp/mv will fail` })
        }
      }
      const perms = data.permissions
      if (perms && typeof perms === "object" && "allow" in perms) {
        const allow = perms.allow
        const deny = perms.deny
        if (Array.isArray(allow) && allow.length === 0 && Array.isArray(deny) && deny.length > 0) {
          findings.push({
            severity: "warn",
            agent: agentId,
            msg: `${fname} permissions.allow is explicitly [] with ${deny.length} deny rules — agent may be locked out (omit the key to use defaults instead)`,
          })
        }
      }
    }
  }

  if (findings.length === 0) {
    checks.push({ severity: "ok", group: "Workspace settings", title: `All ${Object.keys(cfg.agents || {}).length} agent .claude/settings.json files clean` })
    return
  }
  for (const f of findings) {
    checks.push({
      severity: f.severity,
      group: "Workspace settings",
      title: `${f.agent}: ${f.msg}`,
      fix: f.severity === "fail" ? "Edit .claude/settings.json — replace ${VAR} with the literal value or omit the key to inherit." : "Either remove the empty allow list or populate it.",
    })
  }
}

// Surface routing / dispatch fragilities the recurring-patches plan
// cataloged: webhook entries that route many event-types to a single
// handler (github, gitlab), trigger maps pointing at workflow ids that
// don't exist, mesh `node` fields naming peers that aren't configured,
// gitlab agentMappings referencing unknown agents, and the very common
// "I edited agentx.json but didn't reload" pitfall.
function runRoutingChecks(checks: Check[], cfg: any): void {
  const webhooks = (cfg.webhooks ?? []) as Array<{
    id: string
    source: string
    agentId: string
    enabled: boolean
    node?: string
    secretEnv?: string
    triggers?: Record<string, string>
    defaultWorkflow?: string
  }>
  const findings: Array<{ severity: Severity; title: string; fix?: string }> = []

  // Build the set of known workflow ids. Workflows live as JSON files under
  // `workflows.dir` (default .agentx/workflows/). The id is the filename
  // sans extension; we don't need to parse the contents for this check.
  const workflowDir = resolve(process.cwd(), cfg.workflows?.dir || ".agentx/workflows")
  const knownWorkflows = new Set<string>()
  try {
    if (existsSync(workflowDir)) {
      for (const f of readdirSync(workflowDir)) {
        if (f.endsWith(".json") && !f.startsWith("_") && !f.endsWith(".disabled.json")) {
          knownWorkflows.add(f.replace(/\.json$/, ""))
        }
      }
    }
  } catch { /* directory not yet populated; checks below tolerate empty set */ }

  // 1. Multi-event-type sources (github, gitlab) without a triggers map.
  //    Without it, every inbound event hits the same agent and the
  //    duplicate-firing class of bug returns. Surface as REVIEW (warn) —
  //    operators may genuinely want a single-handler setup, but they
  //    should opt in by setting `defaultWorkflow` explicitly.
  const multiEventSources = new Set(["github", "gitlab"])
  for (const w of webhooks) {
    if (!w.enabled) continue
    if (!multiEventSources.has(w.source)) continue
    const hasTriggers = w.triggers && Object.keys(w.triggers).length > 0
    if (!hasTriggers && !w.defaultWorkflow) {
      findings.push({
        severity: "warn",
        title: `webhook "${w.id}" (${w.source} -> ${w.agentId}) has no triggers map; every event-type collapses to the bound agent`,
        fix: `Add a triggers map: { "issues.opened": "wf-id", "pull_request.synchronize": "wf-id" } — or set defaultWorkflow.`,
      })
    }
  }

  // 2. Trigger map references workflow ids that don't exist on disk.
  //    Hard-fails the dispatch at runtime (and silently — dispatcher just
  //    logs "workflow not found" and bails). Surface here as FAIL.
  for (const w of webhooks) {
    if (!w.enabled || !w.triggers) continue
    for (const [eventType, workflowId] of Object.entries(w.triggers)) {
      if (knownWorkflows.size > 0 && !knownWorkflows.has(workflowId)) {
        findings.push({
          severity: "fail",
          title: `webhook "${w.id}".triggers["${eventType}"] -> "${workflowId}" — no such workflow under ${cfg.workflows?.dir || ".agentx/workflows"}`,
          fix: `Create the workflow file or fix the id in agentx.json`,
        })
      }
    }
    if (w.defaultWorkflow && knownWorkflows.size > 0 && !knownWorkflows.has(w.defaultWorkflow)) {
      findings.push({
        severity: "fail",
        title: `webhook "${w.id}".defaultWorkflow -> "${w.defaultWorkflow}" — no such workflow`,
        fix: `Create the workflow file or fix the id in agentx.json`,
      })
    }
  }

  // 2b. Incoherent workflow lifecycle: status=active says "reviewed, ship
  //     it" while state=quarantined means the runtime refuses to dispatch
  //     it (conflict detector parked it). The two axes are independent
  //     (state is the only dispatch gate — see workflowSchema), so this
  //     combo silently looks live while never firing.
  try {
    if (existsSync(workflowDir)) {
      for (const f of readdirSync(workflowDir)) {
        if (!f.endsWith(".json") || f.startsWith("_") || f.endsWith(".disabled.json")) continue
        try {
          const wf = JSON.parse(readFileSync(resolve(workflowDir, f), "utf-8"))
          if (wf?.status === "active" && wf?.state === "quarantined") {
            findings.push({
              severity: "warn",
              title: `workflow "${wf.id ?? f}" is status=active but state=quarantined — it looks live but will never dispatch`,
              fix: `Resolve the conflict the detector flagged, then set state back to "active" (or set status to "review" while parked).`,
            })
          }
        } catch { /* unparseable file is caught by workflow validate */ }
      }
    }
  } catch { /* directory races are non-fatal for doctor */ }

  // 3. Mesh-routed webhooks naming peers that don't exist.
  const peers = new Set<string>(((cfg.mesh?.peers ?? []) as Array<{ name: string }>).map(p => p.name))
  for (const w of webhooks) {
    if (!w.enabled || !w.node) continue
    if (!peers.has(w.node)) {
      findings.push({
        severity: "fail",
        title: `webhook "${w.id}" routes to mesh peer "${w.node}" which is not in mesh.peers`,
        fix: `Add the peer to mesh.peers or remove the node field on the webhook.`,
      })
    }
  }

  // 4. Two enabled webhook entries collide on (source, agentId): the
  //    Phase 3 dispatcher takes the first match, the second is silently
  //    ignored — operators rarely realize.
  const seen = new Map<string, string>()
  for (const w of webhooks) {
    if (!w.enabled) continue
    const key = `${w.source}:${w.agentId}`
    const prior = seen.get(key)
    if (prior) {
      findings.push({
        severity: "warn",
        title: `webhook entries "${prior}" and "${w.id}" both enabled for ${w.source} -> ${w.agentId}; only the first is dispatched`,
        fix: `Disable one entry, or merge their triggers maps into a single entry.`,
      })
    } else {
      seen.set(key, w.id)
    }
  }

  // 5. GitLab agentMappings referencing agent ids that aren't in agents.
  //    A mapping with `node:` set is a cross-mesh route — the agent lives
  //    on a remote peer, not locally — so missing-from-agents is correct
  //    and not a finding. We still warn when `node` names a peer that
  //    isn't configured (caught by check #3 above for webhooks; same
  //    invariant should hold for agentMappings).
  const agentIds = new Set(Object.keys(cfg.agents ?? {}))
  for (const m of (cfg.channels?.gitlab?.agentMappings ?? [])) {
    if (!m?.agentId) continue
    if (m.node) {
      // Cross-mesh route — verify the named peer exists.
      if (!peers.has(m.node)) {
        findings.push({
          severity: "fail",
          title: `gitlab.agentMappings entry agentId="${m.agentId}" routes to mesh peer "${m.node}" which is not in mesh.peers`,
          fix: `Add the peer to mesh.peers or drop the node field on the mapping.`,
        })
      }
      continue
    }
    if (!agentIds.has(m.agentId)) {
      findings.push({
        severity: "warn",
        title: `gitlab.agentMappings entry agentId="${m.agentId}" — no such agent in agents.* (and no node field, so it's not a cross-mesh route)`,
        fix: `Add the agent to agents.*, set node:"<peer>" if the agent lives remotely, or remove the mapping.`,
      })
    }
  }

  // 6. Telegram accounts without an agentBinding silently drop every DM.
  for (const [acctId, acct] of Object.entries((cfg.channels?.telegram?.accounts ?? {}) as Record<string, { agentBinding?: string }>)) {
    if (!acct.agentBinding) {
      findings.push({
        severity: "fail",
        title: `telegram account "${acctId}" has no agentBinding; every DM to this bot will drop`,
        fix: `Set agentBinding to a valid agent id.`,
      })
    } else if (!agentIds.has(acct.agentBinding)) {
      findings.push({
        severity: "fail",
        title: `telegram account "${acctId}".agentBinding -> "${acct.agentBinding}" — no such agent in agents.*`,
        fix: `Fix the agentBinding or define the agent in agents.*.`,
      })
    }
  }

  // 6b. Slack (#2118): on but closed to everyone, a token missing or of the
  //     wrong kind, or answering as an agent that does not exist.
  findings.push(...slackSetupProblems(cfg.channels?.slack, agentIds, { ...readEnvFile(), ...process.env }))

  // 7. Per-agent integrations: missing env vars + unknown kinds + duplicates.
  //    The new agents[].integrations[] block declares third-party credentials
  //    (telegram-bot, hubspot, gitlab-user, gmail, ...). Doctor scans for:
  //      - duplicate (kind, label) on the same agent (config integrity)
  //      - tokenEnv refs that don't exist in process.env (latent failure)
  //      - kinds outside the canonical INTEGRATION_KINDS set (typos)
  //    Failures are warnings, not blocking — credentials may be set on the
  //    daemon process and absent from the doctor's local shell.
  const KNOWN_KINDS = new Set([
    "telegram-bot", "whatsapp", "slack-bot", "discord-bot",
    "gitlab-user", "github-user",
    "gmail", "hotmail", "smtp",
    "hubspot", "salesforce", "pipedrive", "odoo",
    "trello", "linear", "asana", "jira", "notion",
    "stripe", "sentry", "vercel", "twilio", "custom",
    ...INTEGRATION_KINDS, ...Object.keys(BUILTIN_PROVIDERS),
  ])
  for (const [agentId, a] of Object.entries((cfg.agents ?? {}) as Record<string, any>)) {
    const list = (a.integrations as any[] | undefined) ?? []
    if (!list.length) continue
    const seen = new Set<string>()
    for (const i of list) {
      const key = `${i.kind}::${i.label}`
      if (seen.has(key)) {
        findings.push({
          severity: "warn",
          title: `agents.${agentId}.integrations: duplicate (${i.kind}, ${i.label})`,
          fix: `Remove the duplicate or rename one. (kind, label) must be unique per agent.`,
        })
      }
      seen.add(key)
      if (!KNOWN_KINDS.has(i.kind)) {
        findings.push({
          severity: "warn",
          title: `agents.${agentId}.integrations: unknown kind "${i.kind}" on integration "${i.label}"`,
          fix: `Use a canonical kind from INTEGRATION_KINDS, or "custom" for ad-hoc services.`,
        })
      }
      const creds = (i.credentials || {}) as Record<string, unknown>
      for (const [k, v] of Object.entries(creds)) {
        if (typeof v === "string" && /^[A-Z][A-Z0-9_]*$/.test(v) && !process.env[v]) {
          findings.push({
            severity: "warn",
            title: `agents.${agentId}.integrations[${i.kind}/${i.label}].${k} -> $${v} but env var is unset (in this shell)`,
            fix: `Set ${v} on the daemon environment. The daemon's process.env is what matters; this warning fires from your local shell.`,
          })
        }
      }
      // Outside-API sign-ins (#1696): connected, expiry, missing scopes.
      const spec = i.enabled === false ? null : providerFor(i.kind)
      if (spec) {
        const st = integrationStatus(agentId, i, spec)
        for (const problem of st.problems) {
          if (/env var .* is unset/.test(problem)) continue // reported just above
          findings.push({
            severity: "warn",
            title: `agents.${agentId}.integrations[${i.kind}/${i.label}]: ${problem}`,
            fix: st.connected ? `Run agentx agent integrations status ${agentId} for details.` : `Run agentx agent integrations connect ${agentId} ${i.kind}${i.label !== i.kind ? ` --label "${i.label}"` : ""}.`,
          })
        }
      }
    }
  }

  // (Removed: the "agentx.json newer than daemon pid" check produced
  //  false positives because the pid file is only rewritten on start,
  //  not on hot-reload. The signal-to-noise was too low. A future check
  //  can query /reload's `lastReload` timestamp via the daemon API
  //  instead of using filesystem mtimes.)

  if (findings.length === 0) {
    checks.push({
      severity: "ok",
      group: "Routing",
      title: `${webhooks.length} webhook(s), ${Object.keys(cfg.channels?.telegram?.accounts ?? {}).length} telegram account(s) — all routing references resolve`,
    })
    return
  }
  for (const f of findings) {
    checks.push({ severity: f.severity, group: "Routing", title: f.title, fix: f.fix })
  }
}

/** Whether the running daemon can measure phone recordings, from its own
 *  /health: the service's PATH, not this shell's (#233). Null for a daemon
 *  too old to say. */
export function daemonVoiceCheck(voice: { canMeasure?: boolean; allowUnmeasured?: boolean } | undefined): Check | null {
  if (typeof voice?.canMeasure !== "boolean") return null
  if (voice.canMeasure) return { severity: "ok", group: "Runtime", title: "Daemon finds ffmpeg to measure phone recordings" }
  return {
    severity: "warn",
    group: "Runtime",
    title: voice.allowUnmeasured
      ? "Daemon can't find ffmpeg: phone recordings go unmeasured (voice.allowUnmeasured)"
      : "Daemon can't find ffmpeg: phone voice input is refused",
    fix: "Install ffmpeg (brew install ffmpeg / sudo apt install ffmpeg), or set AGENTX_FFMPEG in the service's environment. The daemon's PATH is shorter than your shell's.",
  }
}

async function runRuntimeChecks(checks: Check[], cfg: any): Promise<void> {
  const url = cfg.dashboard?.daemonUrl?.replace(/\/+$/, "") || "http://127.0.0.1:18800"
  const headers: Record<string, string> = {}
  if (cfg.dashboard?.token) headers["Authorization"] = `Bearer ${cfg.dashboard.token}`
  try {
    const ac = new AbortController()
    const timer = setTimeout(() => ac.abort(), 2000)
    const r = await fetch(url + "/health", { headers, signal: ac.signal })
    clearTimeout(timer)
    if (!r.ok) {
      checks.push({ severity: "warn", group: "Runtime", title: `Daemon responded ${r.status}`, detail: url })
      return
    }
    const body: any = await r.json()
    checks.push({
      severity: "ok",
      group: "Runtime",
      title: `Daemon healthy — ${body.agents?.length ?? 0} agents live, uptime ${Math.round((body.uptime ?? 0) / 60)}m`,
      detail: url,
    })
    const voice = daemonVoiceCheck(body.voice)
    if (voice) checks.push(voice)
  } catch {
    checks.push({
      severity: "warn",
      group: "Runtime",
      title: "Daemon not reachable (not running?)",
      detail: url,
      fix: "Run `agentx daemon start`. Skip this check with `agentx doctor --no-running`.",
    })
  }
}

function runCodegraphChecks(checks: Check[], cfg: any): void {
  const optedIn = Object.entries(cfg.agents || {})
    .filter(([, a]: [string, any]) =>
      a?.codegraph === true && (a.tier === "claude-code" || a.tier === "codex-cli"),
    ) as Array<[string, any]>

  if (optedIn.length === 0) return // No agent uses codegraph — skip silently.

  // Binary on PATH.
  let cgPath: string | null = null
  try {
    cgPath = execFileSync(process.platform === "win32" ? "where" : "which", ["codegraph"], { encoding: "utf-8" })
      .trim().split("\n")[0] || null
  } catch { cgPath = null }

  if (cgPath) {
    let ver: string | undefined
    try { ver = execFileSync("codegraph", ["--version"], { encoding: "utf-8", timeout: 3000 }).trim() } catch { /* */ }
    checks.push({
      severity: "ok",
      group: "CodeGraph",
      title: `codegraph CLI ${ver || "installed"}`,
      detail: cgPath,
    })
  } else {
    checks.push({
      severity: "fail",
      group: "CodeGraph",
      title: "codegraph CLI not on PATH",
      detail: `${optedIn.length} agent(s) have codegraph:true but the binary isn't available.`,
      fix: "Install with `npm i -g @colbymchenry/codegraph`.",
    })
  }

  // Per-workspace index presence.
  for (const [agentId, def] of optedIn) {
    if (!def.workspace || !existsSync(def.workspace)) {
      checks.push({
        severity: "warn",
        group: "CodeGraph",
        title: `${agentId}: workspace missing`,
        detail: `Workspace path ${def.workspace} does not exist — codegraph will skip this agent.`,
      })
      continue
    }
    const dbPath = resolve(def.workspace, ".codegraph", "codegraph.db")
    if (existsSync(dbPath)) {
      checks.push({
        severity: "ok",
        group: "CodeGraph",
        title: `${agentId}: index present`,
        detail: dbPath,
      })
    } else {
      checks.push({
        severity: "warn",
        group: "CodeGraph",
        title: `${agentId}: index not built yet`,
        detail: ".codegraph/ missing — daemon will background-index this workspace on next boot.",
        fix: `Run \`codegraph init --index ${def.workspace}\` to build it now.`,
      })
    }
  }
}

// ---------------------------------------------------------------------------
// Output
// ---------------------------------------------------------------------------

function summarize(checks: Check[]): { errors: number; warnings: number; ok: number } {
  return {
    errors: checks.filter((c) => c.severity === "fail").length,
    warnings: checks.filter((c) => c.severity === "warn").length,
    ok: checks.filter((c) => c.severity === "ok").length,
  }
}

function printHumanReport(checks: Check[]): void {
  console.log()
  console.log(chalk.bold("  agentx doctor"))
  console.log()

  const groups = new Map<string, Check[]>()
  for (const c of checks) {
    if (!groups.has(c.group)) groups.set(c.group, [])
    groups.get(c.group)!.push(c)
  }
  for (const [group, items] of groups) {
    console.log(chalk.bold("  " + group))
    for (const c of items) {
      const marker = c.severity === "ok" ? chalk.green("✓")
        : c.severity === "warn" ? chalk.yellow("!")
        : chalk.red("✗")
      console.log(`    ${marker} ${c.title}`)
      if (c.detail) console.log(chalk.dim("      " + c.detail.replace(/\n/g, "\n      ")))
      if (c.fix) console.log(chalk.dim("      → " + c.fix))
    }
    console.log()
  }

  const s = summarize(checks)
  if (s.errors > 0) {
    console.log(chalk.red.bold(`  ${s.errors} error${s.errors === 1 ? "" : "s"}`) +
      (s.warnings ? chalk.yellow(`, ${s.warnings} warning${s.warnings === 1 ? "" : "s"}`) : "") +
      `. Fix the error${s.errors === 1 ? "" : "s"} and rerun.`)
  } else if (s.warnings > 0) {
    console.log(chalk.yellow.bold(`  ${s.warnings} warning${s.warnings === 1 ? "" : "s"}.`) + chalk.dim(" Review but not blocking."))
  } else {
    console.log(chalk.green.bold(`  All checks passed (${s.ok}).`))
  }
  console.log()
}
