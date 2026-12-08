// The fit check before a CLI move (#2351 PR 3, design blocker 3, C3).
//
// What the target CLI would not load for this agent:
//   mcp:<name>     a server in .mcp.json, other than AgentX's own `agentx`
//                  (a Codex run gets only that one, runtime.ts)
//   skill:<name>   a skill in .claude/skills the target's skill folders lack
//   hook:<Event>   a hook in .claude/settings.json, other than the ones
//                  AgentX writes itself (workspace-setup.ts: the guard on
//                  /guard/check, which Codex runs too, its log lines, and
//                  the mid-turn /runs/inbox call: without it a message
//                  waits for the turn's end, it is not lost, #3131)
//   plugin:<name>  an enabled Claude Code plugin
// The owner ticks these per agent ("may move, losing: …"). The list is read
// live, so a new skill or hook refuses the move again until ticked again.

import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { installedSkills } from "./conventions"

/** Hook commands AgentX writes into every agent's settings (workspace-setup.ts generateSettings, midTurnHookCommand). */
const AGENTX_HOOK_RE = /\/guard\/check|agentx guard|\/tmp\/agentx-|^echo "Reminder: You are |\/runs\/inbox/

function readJson(path: string): any {
  try { return existsSync(path) ? JSON.parse(readFileSync(path, "utf-8")) : null } catch { return null }
}

/** The losses of moving an agent from claude-code to `targetTier`, sorted. */
export function fitLosses(workspace: string, targetTier: string): string[] {
  if (targetTier === "claude-code") return []
  const out = new Set<string>()
  const mcp = readJson(join(workspace, ".mcp.json"))?.mcpServers
  for (const name of Object.keys(mcp && typeof mcp === "object" ? mcp : {})) if (name !== "agentx") out.add(`mcp:${name}`)

  const there = new Set(installedSkills(targetTier, workspace).map((s) => s.name))
  for (const s of installedSkills("claude-code", workspace)) if (!there.has(s.name)) out.add(`skill:${s.name}`)

  const settings = readJson(join(workspace, ".claude", "settings.json")) ?? {}
  for (const [event, entries] of Object.entries(settings.hooks && typeof settings.hooks === "object" ? settings.hooks : {})) {
    const commands = (Array.isArray(entries) ? entries : []).flatMap((e: any) => (Array.isArray(e?.hooks) ? e.hooks : []).map((h: any) => String(h?.command ?? "")))
    if (commands.some((c) => !AGENTX_HOOK_RE.test(c))) out.add(`hook:${event}`)
  }
  const plugins = settings.enabledPlugins
  for (const [name, on] of Object.entries(plugins && typeof plugins === "object" ? plugins : {})) if (on === true) out.add(`plugin:${name}`)
  return [...out].sort()
}
