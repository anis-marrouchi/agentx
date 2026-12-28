import { AsyncLocalStorage } from "async_hooks"
import type { McpToolSet } from "./tool-names"

// --- Whose call a tool is answering (#3811) ---
//
// The Node helper (`agentx serve --stdio`) is started once per agent run, so
// its own environment says who is calling. The daemon answers the light
// helper's calls for many runs at once, so there each call carries its
// caller's environment, and the tools read it from here instead of
// process.env. Outside such a call this is process.env, as before.

export interface McpCaller {
  env: NodeJS.ProcessEnv
  toolSet: McpToolSet
  /** Where this call's answer, and any question to its user, is written. */
  send: (message: unknown) => void
}

const calls = new AsyncLocalStorage<McpCaller>()

export const currentCaller = (): McpCaller | undefined => calls.getStore()
export const callerEnv = (): NodeJS.ProcessEnv => calls.getStore()?.env ?? process.env
export const runAsCaller = <T>(caller: McpCaller, fn: () => T): T => calls.run(caller, fn)

/** What a run's environment says about the caller. Only these are taken from
 *  the helper; anything else it sends is dropped. */
export const CALLER_ENV_KEYS = [
  "AGENTX_AGENT_ID", "AGENTX_TASK_ID", "AGENTX_CHANNEL", "AGENTX_CHAT_ID", "CLAUDE_CODE_SESSION_ID",
  "AGENTX_MCP_TOOLS", "AGENTX_MCP_START_TOOLS", "AGENTX_SITUATION_TOOL", "AGENTX_SOURCES_TOOL",
] as const

/** The daemon's environment with the caller's own values in it. A value the
 *  caller does not have is removed, never inherited from the daemon. */
export function envForCaller(sent: unknown, base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env = { ...base }
  const from = (sent && typeof sent === "object" ? sent : {}) as Record<string, unknown>
  for (const key of CALLER_ENV_KEYS) {
    if (typeof from[key] === "string" && from[key]) env[key] = from[key] as string
    else delete env[key]
  }
  return env
}
