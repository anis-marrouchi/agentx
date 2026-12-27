import { accessSync, constants, existsSync, readFileSync, unlinkSync, writeFileSync } from "fs"
import { dirname, join, resolve } from "path"
import { placeholderHeaders } from "@/agent/mcp-policy"

// --- Agent MCP config: per-agent .mcp.json sync ---
//
// Centralizes which MCP servers each agent's Claude Code session loads.
// Without this, operators hand-write `<workspace>/.mcp.json` per agent —
// painful to keep in sync across 22 workspaces, easy to drift.
//
// Ownership model: agentx-managed files carry a top-level
// `"_agentxManaged": true` marker. The Claude Code MCP loader ignores
// unknown top-level fields, so the marker is invisible to the runtime
// but lets us safely round-trip without clobbering operator edits.
//
//   - file missing                       → write fresh (we own it)
//   - file present + marker is true      → overwrite (we own it)
//   - file present + marker missing/false→ skip (operator owns it)
//
// Operator can opt out by either deleting the marker line or removing
// the file entirely after editing — agentx will respect the choice on
// the next boot.

const MARKER = "_agentxManaged"

/** stdio MCP server — spawned as a child process by Claude Code (and
 *  by agentx for orchestrator-tier agents). */
export interface McpStdioServerConfig {
  type?: "stdio"
  command: string
  args?: string[]
  env?: Record<string, string>
  /** agentx-only: enforced by the guard hook, stripped from .mcp.json. */
  allowTools?: string[]
  /** agentx-only: reads that skip the write card (#1736), stripped too. */
  readTools?: string[]
}

/** HTTP MCP server (Streamable HTTP transport). Claude Code reads this
 *  natively when written into .mcp.json. agentx's orchestrator-tier
 *  uses src/agent/mcp-client.ts:HttpTransport for the same shape. */
export interface McpHttpServerConfig {
  type: "http"
  url: string
  headers?: Record<string, string>
  /** agentx-only: header name -> env var NAME. Written to .mcp.json as a
   *  `${NAME}` placeholder Claude Code expands; never as the value. */
  headersEnv?: Record<string, string>
  /** agentx-only: enforced by the guard hook, stripped from .mcp.json. */
  allowTools?: string[]
  /** agentx-only: reads that skip the write card (#1736), stripped too. */
  readTools?: string[]
}

export type McpServerConfig = McpStdioServerConfig | McpHttpServerConfig

export type McpServerMap = Record<string, McpServerConfig>

// The daemon address the light helper (#3811) posts to; null while it is off.
let lightHelperDaemon: string | null = null

/** Follow `node.lightHelper`, at boot and on each config reload. */
export function configureLightHelper(node: { lightHelper: boolean; bind: string }): void {
  const [host, port] = node.bind.split(":")
  const local = !host || host === "0.0.0.0" ? "127.0.0.1" : host
  lightHelperDaemon = node.lightHelper ? `${local}:${port || 18800}` : null
}

/** The light helper shipped for this machine, or null when there is none
 *  (Windows, or an install built from source without it). */
export function lightHelperBinary(cli: string): string | null {
  const file = join(dirname(cli), "..", "bin", "mcp-helper", `${process.platform}-${process.arch}`, "agentx-mcp-helper")
  try { accessSync(file, constants.X_OK); return file } catch { return null }
}

/** `node.lightHelper` is on and `cli`'s install has no light helper: runs
 *  use the Node one, so the daemon says it at boot and on reload (#3843). */
export function lightHelperMissing(cli = process.argv[1] ? resolve(process.argv[1]) : ""): boolean {
  return lightHelperDaemon !== null && !lightHelperBinary(cli)
}

/** The light helper as `/health` shows it: "missing" is on in the config with
 *  no file in this install, so runs use the heavier Node one (#3844). */
export function lightHelperHealth(): "off" | "on" | "missing" {
  if (lightHelperDaemon === null) return "off"
  return lightHelperMissing() ? "missing" : "on"
}

/** The command that starts an agent run's tool helper: the light one when it
 *  is on and installed, with the Node one behind it as its fallback. */
export function withLightHelper(node: { command: string; args: string[] }, cli: string, cwd: string): { command: string; args: string[] } {
  const light = lightHelperDaemon && lightHelperBinary(cli)
  return light
    ? { command: light, args: ["--daemon", lightHelperDaemon!, "--cwd", cwd, "--", node.command, ...node.args] }
    : node
}

/** This install's own MCP server (`agentx serve --stdio`), as a stanza an
 *  agent's session can load: the node binary and CLI file this daemon runs
 *  from, pointed at this install folder so the server finds the daemon. */
export function agentxToolServer(
  proc: { execPath: string; argv: string[]; cwd: () => string } = process,
): McpStdioServerConfig {
  const cli = proc.argv[1] ? resolve(proc.argv[1]) : ""
  const viaNode = /\.[cm]?js$/.test(cli)
  const args = ["serve", "--stdio", "--cwd", proc.cwd()]
  const node = viaNode ? { command: proc.execPath, args: [cli, ...args] } : { command: "agentx", args }
  return { type: "stdio", ...withLightHelper(node, cli, proc.cwd()) }
}

/** `mcp` with this install's tool server added as `agentx`, unless the
 *  operator declared their own `agentx` entry or `server` is null. */
export function withAgentXToolServer(mcp: McpServerMap, server: McpServerConfig | null): McpServerMap {
  if (!server || mcp.agentx) return mcp
  return { ...mcp, agentx: server }
}

export type SyncResult =
  | "installed"            // wrote a fresh .mcp.json (no prior file)
  | "updated"              // overwrote an agentx-managed file
  | "unchanged"            // our file already says this; not written
  | "removed"              // deleted an agentx-managed file (config now empty)
  | "skipped-operator-owned" // file exists without our marker — left alone
  | "noop"                 // no config + no file — nothing to do

export function syncMcpToWorkspace(workspacePath: string, mcp: McpServerMap): SyncResult {
  const mcpPath = resolve(workspacePath, ".mcp.json")
  const fileExists = existsSync(mcpPath)
  const parsed = fileExists ? tryParseJson(mcpPath) : null
  // Three states for an existing file:
  //   parsed === null && fileExists   → unparseable; treat as operator-
  //                                     owned so we don't clobber a
  //                                     half-saved edit.
  //   parsed && marker !== true        → operator-owned, skip.
  //   parsed && marker === true        → ours, safe to rewrite/remove.
  const isManaged = parsed !== null && parsed[MARKER] === true
  if (fileExists && !isManaged) return "skipped-operator-owned"

  const hasConfig = Object.keys(mcp).length > 0
  if (!hasConfig && !fileExists) return "noop"
  if (!hasConfig && isManaged) {
    unlinkSync(mcpPath)
    return "removed"
  }

  const next = JSON.stringify({ [MARKER]: true, mcpServers: toWorkspaceMcp(mcp) }, null, 2) + "\n"
  if (fileExists && readFileSync(mcpPath, "utf-8") === next) return "unchanged"
  writeFileSync(mcpPath, next)
  return fileExists ? "updated" : "installed"
}

/** The server map as Claude Code reads it: agentx-only keys removed, and
 *  each `headersEnv` entry turned into a `${NAME}` header placeholder, so
 *  a secret header never lands in the synced file (#1698). */
export function toWorkspaceMcp(mcp: McpServerMap): McpServerMap {
  const out: McpServerMap = {}
  for (const [name, server] of Object.entries(mcp)) {
    const { allowTools: _allow, readTools: _read, ...rest } = server as McpServerConfig
    if ((rest as McpHttpServerConfig).type === "http") {
      const { headersEnv: _env, headers: _headers, ...http } = rest as McpHttpServerConfig
      const headers = placeholderHeaders(server as McpHttpServerConfig)
      out[name] = headers ? { ...http, headers } : http
    } else {
      out[name] = rest
    }
  }
  return out
}

function tryParseJson(path: string): any | null {
  try { return JSON.parse(readFileSync(path, "utf-8")) } catch { return null }
}
