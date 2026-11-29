// --- Phone app: manage agents (/api/app/agents/manage, #2144 PR 2) ---
//
// The phone's Agents tab creates, edits, pauses, test drives and removes an
// agent with the Hub's own form (wall-agents.ts). Its writes go to the same
// handlers as the Hub's (admin-panel.ts handleAdminApi, as owner), by the
// same paths: the Hub writes /api/admin/wall/settings<rest>, the phone
// writes /api/app/agents/manage<rest>, and <rest> must be one of the agent
// writes below. So the phone gets the Hub's checks and refusals word for
// word (C3).
//
// Only a phone the owner allowed may: the exact scope `app:agents`, next to
// `app` (token-store.ts), turned on with `agentx app pair --agents` or
// `agentx app agents <device> on`. Without it every verb here is 403 with
// that command. Writes take a JSON body only: with the cookie SameSite=Lax,
// a cross-site form cannot send one.
//
//   GET    /api/app/agents/manage/agents       the form's saved agents, bots, roles
//   POST   /api/app/agents/manage/agents       create          (Hub: same rest)
//   PATCH  /api/app/agents/manage/agents       edit
//   DELETE /api/app/agents/manage/agents       remove (409 while busy, `force`)
//   POST   /api/app/agents/manage/org/hold     pause / resume
//   POST   /api/app/agents/manage/org/chart    its role on the chart
//   POST   /api/app/agents/manage/agents/test  test drive
//   POST   /api/app/agents/manage/channels/{telegram,slack,discord}  its bots
//   POST   /api/app/agents/manage/restart      restart this daemon when idle

import type { IncomingMessage, ServerResponse } from "http"
import type { TokenRecord } from "./token-store"
import { wallSettingsTarget, WALL_SETTINGS_PREFIX } from "./wall-actions"

export const APP_AGENTS_MANAGE_PATH = "/api/app/agents/manage"
export const APP_AGENTS_SCOPE = "app:agents"

/** The Hub's agent writes the phone may make: a subset of the Wall's
 *  settings writes (wall-actions.ts WALL_SETTINGS_WRITES). */
export const APP_AGENT_WRITES = new Set([
  "POST /agents", "PATCH /agents", "DELETE /agents",
  "POST /agents/access", "POST /org/hold", "POST /org/chart", "POST /agents/test",
  "POST /channels/telegram", "POST /channels/slack", "POST /channels/discord",
])

export interface AppAgentsManageDeps {
  /** The Hub's /api/admin handler for `target`, as the owner. */
  admin(req: IncomingMessage, res: ServerResponse, target: string): Promise<void>
  /** The agent form's read (admin-panel.ts agentFormState). */
  state(): unknown
  /** This daemon restarts once no task runs (the Hub's Restart when idle). */
  restart(): Promise<{ status: number; body: unknown }>
}

/** The /api/admin target of a phone agent write, or null when it is not one. */
export function appAgentTarget(method: string, path: string): string | null {
  if (!path.startsWith(APP_AGENTS_MANAGE_PATH + "/")) return null
  const rest = path.slice(APP_AGENTS_MANAGE_PATH.length)
  if (!APP_AGENT_WRITES.has(`${method} ${rest}`)) return null
  return wallSettingsTarget(method, WALL_SETTINGS_PREFIX + rest)
}

/** What a phone without the scope hears, on every verb. */
export function noAgentsScope(device: string, id: string): { error: string; hint: string } {
  return {
    error: `${device} may not manage agents.`,
    hint: `On the computer, run: agentx app agents ${id} on`,
  }
}

export async function handleAppAgentsManage(req: IncomingMessage, res: ServerResponse, path: string, method: string, rec: TokenRecord, deps: AppAgentsManageDeps): Promise<boolean> {
  if (path !== APP_AGENTS_MANAGE_PATH && !path.startsWith(APP_AGENTS_MANAGE_PATH + "/")) return false
  if (!rec.scopes.includes(APP_AGENTS_SCOPE)) return reply(res, 403, noAgentsScope(rec.name, rec.id))
  const rest = path.slice(APP_AGENTS_MANAGE_PATH.length)
  if (method === "GET" && rest === "/agents") return reply(res, 200, deps.state())
  if (method !== "GET" && !String(req.headers["content-type"] || "").toLowerCase().startsWith("application/json")) {
    return reply(res, 415, { error: "Send the body as application/json." })
  }
  if (method === "POST" && rest === "/restart") {
    const r = await deps.restart()
    return reply(res, r.status, r.body)
  }
  const target = appAgentTarget(method, path)
  if (!target) return reply(res, 404, { error: "not found" })
  await deps.admin(req, res, target)
  return true
}

function reply(res: ServerResponse, status: number, body: unknown): true {
  res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" })
  res.end(JSON.stringify(body))
  return true
}
