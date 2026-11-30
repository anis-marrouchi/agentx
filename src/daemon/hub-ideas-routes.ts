import type { IncomingMessage, ServerResponse } from "http"
import { randomUUID } from "crypto"
import { requestStoreFor, type InboxContext } from "@/approvals/inbox"
import { readRequestSettings } from "@/requests/settings"
import { TEXT_MAX } from "@/requests/store"
import { readJson } from "./app-fleet"
import { agentsOf } from "./requests-panel"
import type { TokenRecord } from "./token-store"
import { IDEA_GONE, IDEA_TEXT_MAX, IDEAS_OPEN_MAX, IdeaStore, ideasFile, isIdeaId, type StartWork } from "./hub-ideas"

// --- The Ideas inbox, over HTTP (#2156) ---
//
// The same routes twice, owner only both ways:
//
//   Hub:   /api/admin/wall/ideas…  Under the Wall's prefix, so the Wall's
//          owner guard (#1454, isWallWrite) stops a write without the
//          owner's token. isWallWrite does not cover a GET, so the caller
//          checks every read with isDashboardOwner (C1), as for the menu.
//   Phone: /api/app/ideas…         With a paired phone's device token that
//          also carries the exact scope `app:ideas` (C2), turned on with
//          `agentx app pair --ideas` or `agentx app ideas <device> on`.
//          A phone without it gets 403 on every verb.
//
//   GET  <prefix>                { ideas, revision, damaged, limits }  newest first
//   POST <prefix>                { text }                       adds one
//   GET  <prefix>/<id>           { idea }, or 404 "no longer in the inbox" (C3)
//   POST <prefix>/<id>           { text, revision } | { state }  edit, done, drop, open again
//   POST <prefix>/<id>/start     { agent, project?, doneWhen? }  the idea becomes a
//                                request owed to the owner, its home the idea;
//                                a second Start returns that request (C4)

export const HUB_IDEAS_PATH = "/api/admin/wall/ideas"
export const APP_IDEAS_PATH = "/api/app/ideas"
export const APP_IDEAS_SCOPE = "app:ideas"
export const DONE_WHEN_MAX = 300

const AGENT_RE = /^[A-Za-z0-9_.:-]{1,64}$/
const PROJECT_RE = /^[a-zA-Z0-9._-]+(\/[a-zA-Z0-9._-]+)*$/

export function isHubIdeasPath(path: string): boolean {
  return path === HUB_IDEAS_PATH || path.startsWith(`${HUB_IDEAS_PATH}/`)
}

export function isAppIdeasPath(path: string): boolean {
  return path === APP_IDEAS_PATH || path.startsWith(`${APP_IDEAS_PATH}/`)
}

export interface IdeasDeps {
  store: IdeaStore
  start: (body: Record<string, unknown>) => StartWork | { error: string }
}

/** The link a request made from an idea carries back to it. */
export function ideaHomeLink(id: string): string {
  return `/hub#idea=${id}`
}

/** The request's words: the idea, and the owner's "Done when" line last
 *  when they wrote one. */
export function ideaRequestText(text: string, doneWhen: string): string {
  return doneWhen ? `${text}\n\nDone when: ${doneWhen}` : text
}

/** Start as the Wall's new post makes a request (wall-actions.ts
 *  WALL_POST_PATH): in progress at once, owed to the owner, picked up by
 *  the agent within a minute; then its project and its home, the idea. */
export function ideaStartWork(inbox: InboxContext, now: () => number = Date.now): IdeasDeps["start"] {
  return (body) => {
    const agentId = typeof body.agent === "string" ? body.agent.trim() : ""
    const project = typeof body.project === "string" ? body.project.trim() : ""
    const doneWhen = typeof body.doneWhen === "string" ? body.doneWhen.trim() : ""
    if (!AGENT_RE.test(agentId)) return { error: "Choose the agent that does it." }
    if (project && !PROJECT_RE.test(project)) return { error: "Not a project key." }
    if (doneWhen.length > DONE_WHEN_MAX) return { error: `"Done when" is at most ${DONE_WHEN_MAX} characters.` }
    return (idea) => {
      const agent = agentsOf(inbox.configPath).find((a) => a.id === agentId)
      if (!agent) return { ok: false, status: 404, error: `"${agentId}" is not an agent on this computer` }
      if (!readRequestSettings(inbox.configPath).enabled) {
        return { ok: false, status: 409, error: "Requests are off on this computer, so nothing would give the agent the idea." }
      }
      const store = requestStoreFor(inbox)
      if (!store) return { ok: false, status: 503, error: "the requests store is not available" }
      const at = now()
      const id = `wp-${at}-${randomUUID().slice(0, 8)}`
      store.addWallPost({ id, agentId, text: ideaRequestText(idea.text, doneWhen).slice(0, TEXT_MAX), now: at })
      if (project) store.setProject(id, project)
      store.setHome(id, { kind: "idea", link: ideaHomeLink(idea.id) }, at, { touch: false })
      return { ok: true, request: id, agent: agentId, ...(project ? { project } : {}) }
    }
  }
}

/** Built per request, so a config reload is picked up. */
export function ideasDeps(root: string): IdeasDeps {
  return { store: new IdeaStore(ideasFile(root)), start: ideaStartWork({ root }) }
}

/** What a phone without the scope hears, on every verb. */
export function noIdeasScope(device: string, id: string): { error: string; hint: string } {
  return { error: `${device} may not use the Ideas inbox.`, hint: `On the computer, run: agentx app ideas ${id} on` }
}

/** The phone's routes: the scope first, then the same handler. */
export async function handleAppIdeas(req: IncomingMessage, res: ServerResponse, path: string, method: string, rec: TokenRecord, deps: IdeasDeps): Promise<boolean> {
  if (!isAppIdeasPath(path)) return false
  if (!rec.scopes.includes(APP_IDEAS_SCOPE)) return json(res, 403, noIdeasScope(rec.name, rec.id))
  return handleIdeas(req, res, path.slice(APP_IDEAS_PATH.length), method, deps)
}

/** The Hub's routes. The caller has checked the owner (C1). */
export async function handleHubIdeas(req: IncomingMessage, res: ServerResponse, path: string, method: string, deps: IdeasDeps): Promise<boolean> {
  if (!isHubIdeasPath(path)) return false
  return handleIdeas(req, res, path.slice(HUB_IDEAS_PATH.length), method, deps)
}

async function handleIdeas(req: IncomingMessage, res: ServerResponse, rest: string, method: string, deps: IdeasDeps): Promise<true> {
  const parts = rest.split("/").filter(Boolean)
  if (parts.length > 2 || (parts.length === 2 && parts[1] !== "start")) return json(res, 404, { error: "not found" })
  const id = parts[0]
  if (id !== undefined && !isIdeaId(id)) return json(res, 404, { error: IDEA_GONE })
  if (method === "GET") {
    if (parts.length === 2) return json(res, 405, { error: "method not allowed" })
    if (id) {
      const idea = deps.store.get(id)
      return idea ? json(res, 200, { idea }) : json(res, 404, { error: IDEA_GONE })
    }
    const r = deps.store.read()
    return json(res, 200, { ...r, limits: { text: IDEA_TEXT_MAX, open: IDEAS_OPEN_MAX, doneWhen: DONE_WHEN_MAX } })
  }
  if (method !== "POST") return json(res, 405, { error: "method not allowed" })
  if (!String(req.headers["content-type"] || "").toLowerCase().startsWith("application/json")) {
    return json(res, 415, { error: "Send the body as application/json." })
  }
  let body: Record<string, unknown>
  try { body = await readJson(req, 16 * 1024) } catch (e: any) { return json(res, 400, { error: e.message }) }
  if (!id) return done(res, deps.store.add(body))
  if (parts.length === 1) return done(res, deps.store.update(id, body))
  const work = deps.start(body)
  if ("error" in work) return json(res, 400, { error: work.error })
  const r = deps.store.start(id, work)
  if (!r.ok) return json(res, r.status, { error: r.error })
  return json(res, 200, { ok: true, revision: r.revision, idea: r.idea, request: r.idea.request, existing: r.existing })
}

function done(res: ServerResponse, r: ReturnType<IdeaStore["add"]>): true {
  return r.ok ? json(res, 200, { ok: true, revision: r.revision, idea: r.idea }) : json(res, r.status, { error: r.error })
}

function json(res: ServerResponse, status: number, body: unknown): true {
  res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" })
  res.end(JSON.stringify(body))
  return true
}
