import { existsSync, mkdirSync, readFileSync, writeFileSync } from "fs"
import { homedir } from "os"
import { dirname, resolve } from "path"
import { toolHookEvents } from "./local-sessions"

// --- Status hooks for Codex and Gemini CLI (#2109 S2) ---
//
// So the Hub's "On this Mac" list shows Codex and Gemini CLI sessions next to
// Claude Code ones. Opt-in: `agentx attach install --codex --gemini` writes
// them, `agentx attach uninstall --codex --gemini` takes them out again.
//
// Status only (research note C2): each hook posts the event to the daemon's
// /attach/local-event and prints nothing back, so it can never steer the
// session, block a turn or ask anything. It starts no Codex or Gemini process
// and touches no login. Hooks that belong to anything else (Orca's, the
// person's own) stay as they are: we only add or replace our own entries.
//
// Codex keeps its hooks in ~/.codex/hooks.json and asks the person to trust a
// new hook before it runs; Gemini CLI keeps them under "hooks" in
// ~/.gemini/settings.json and wants a JSON answer on stdout, so its command
// prints {} first. Gemini's timeout is in milliseconds, Codex's in seconds.

export type OtherTool = "codex" | "gemini"
export const OTHER_TOOLS: readonly OtherTool[] = ["codex", "gemini"]
export const LOCAL_EVENT_MARKER = "/attach/local-event"

type HookEntry = { hooks: Array<{ type: string; command: string; timeout: number }> }

export function otherSettingsPath(tool: OtherTool): string {
  return tool === "codex" ? resolve(homedir(), ".codex/hooks.json") : resolve(homedir(), ".gemini/settings.json")
}

/** One status hook: the payload goes to the daemon, nothing comes back.
 *  `run` is not empty inside an AgentX run, as for the Claude Code hooks. */
export function otherHookCommand(tool: OtherTool, event: string, port: string): string {
  const url = `http://127.0.0.1:${port}${LOCAL_EVENT_MARKER}?tool=${tool}&event=${event}&run=`
  const post = `curl -s --max-time 3 -H 'Content-Type: application/json' --data-binary @- '${url}'"\${AGENTX_AGENT_ID:+1}\${AGENTX_TASK_ID:+1}" >/dev/null 2>&1 || true`
  return tool === "gemini" ? `printf '{}\\n'; ${post}` : post
}

export function otherHookBlock(tool: OtherTool, port: string): Record<string, HookEntry[]> {
  const timeout = tool === "gemini" ? 10_000 : 10
  const out: Record<string, HookEntry[]> = {}
  for (const event of toolHookEvents(tool)) {
    out[event] = [{ hooks: [{ type: "command", command: otherHookCommand(tool, event, port), timeout }] }]
  }
  return out
}

function isOurs(e: any): boolean {
  return Array.isArray(e?.hooks) && e.hooks.some((h: any) => typeof h?.command === "string" && h.command.includes(LOCAL_EVENT_MARKER))
}

function readSettings(path: string): Record<string, any> {
  if (!existsSync(path)) return {}
  try {
    const s = JSON.parse(readFileSync(path, "utf-8"))
    return s && typeof s === "object" && !Array.isArray(s) ? s : {}
  } catch (e: any) {
    // Gemini CLI allows comments in its settings file; JSON.parse does not,
    // and rewriting would drop them. Refuse, and say what to do.
    throw new Error(
      `${path} is not valid JSON (${e?.message}) — refusing to rewrite it. ` +
        `If it has comments, remove them or add the hooks by hand.`,
    )
  }
}

export interface OtherInstallResult { tool: OtherTool; path: string; changed: boolean; events: string[] }

/** Add or refresh our status hooks for one tool. Idempotent. */
export function installOtherHooks(tool: OtherTool, port: string, opts: { path?: string } = {}): OtherInstallResult {
  const path = opts.path ?? otherSettingsPath(tool)
  const settings = readSettings(path)
  const before = JSON.stringify(settings)
  const hooks = (settings.hooks && typeof settings.hooks === "object" ? settings.hooks : (settings.hooks = {})) as Record<string, any>
  const events: string[] = []
  for (const [event, desired] of Object.entries(otherHookBlock(tool, port))) {
    const others = Array.isArray(hooks[event]) ? hooks[event].filter((e: any) => !isOurs(e)) : []
    hooks[event] = [...others, ...desired]
    events.push(event)
  }
  const changed = JSON.stringify(settings) !== before
  if (changed) {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, `${JSON.stringify(settings, null, 2)}\n`)
  }
  return { tool, path, changed, events }
}

/** Take our status hooks out for one tool; the rest of the file stays. */
export function uninstallOtherHooks(tool: OtherTool, opts: { path?: string } = {}): OtherInstallResult {
  const path = opts.path ?? otherSettingsPath(tool)
  if (!existsSync(path)) return { tool, path, changed: false, events: [] }
  const settings = readSettings(path)
  const before = JSON.stringify(settings)
  const hooks = settings.hooks
  const events: string[] = []
  if (hooks && typeof hooks === "object") {
    for (const event of Object.keys(hooks)) {
      if (!Array.isArray(hooks[event])) continue
      const kept = hooks[event].filter((e: any) => !isOurs(e))
      if (kept.length !== hooks[event].length) events.push(event)
      if (kept.length === 0) delete hooks[event]
      else hooks[event] = kept
    }
    if (Object.keys(hooks).length === 0) delete settings.hooks
  }
  const changed = JSON.stringify(settings) !== before
  if (changed) writeFileSync(path, `${JSON.stringify(settings, null, 2)}\n`)
  return { tool, path, changed, events }
}

/** Are our status hooks in this tool's settings? For `agentx attach status`. */
export function otherHooksInstalled(tool: OtherTool, path = otherSettingsPath(tool)): boolean {
  try {
    const hooks = readSettings(path).hooks
    return Boolean(hooks && Object.values(hooks).some((list: any) => Array.isArray(list) && list.some(isOurs)))
  } catch {
    return false
  }
}
