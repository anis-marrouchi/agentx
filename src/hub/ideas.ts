// --- The shell's Ideas, as data (#2156) ---
//
// The owner's Ideas inbox (src/daemon/hub-ideas.ts), read and written
// through the Hub's routes (hub-ideas-routes.ts, owner only). The pane is
// ShellIdeas.tsx; this file holds its addresses and the pure parts, so the
// tests check them without a browser.
import { buildHash } from "./router"
import { taskHash } from "./task/old-links"

/** The Hub's routes; the phone has the same ones under /api/app/ideas. */
export const IDEAS_URL = "/api/admin/wall/ideas"
export const IDEAS_CHOICES_URL = IDEAS_URL + "/choices"
/** One read for the pane and the menu's count. */
export const IDEAS_QUERY_KEY = ["hub-ideas"] as const
/** The longest "Done when" line (DONE_WHEN_MAX on the server). */
export const DONE_WHEN_MAX = 300

export type IdeaState = "open" | "done" | "dropped"

export interface Idea {
  id: string
  text: string
  createdAt: string
  updatedAt: string
  state: IdeaState
  project?: string
  /** The request Start made. Set on an open idea when a Start did not
   *  finish: Start again finishes it with the same request (N2). */
  request?: string
  agent?: string
}

export interface IdeasReply {
  ideas: Idea[]
  revision: number
  damaged?: boolean
  limits?: { text: number; open: number; doneWhen: number }
}

export interface IdeaChoices {
  agents: Array<{ id: string; name: string }>
  projects: string[]
}

export interface StartReply { idea: Idea; request: string; existing: boolean }

/** What the server says for an id it does not have (IDEA_GONE). */
export const IDEA_GONE = "This idea is no longer in the inbox."

/** The pane's address, with an idea to show when one is named. */
export function ideasHref(open?: string | null): string {
  return buildHash({ page: "home", pane: "ideas", ...(open ? { open } : {}) })
}

/** A request's link back to its idea is `/hub#idea=<id>` (ideaHomeLink):
 *  it opens the pane on that idea, for a viewer the shell is drawn for.
 *  null: not such a link, or no shell for this viewer. */
export function ideaLinkHash(hash: string, pages: readonly string[]): string | null {
  const m = /^#?idea=([^&]+)$/.exec(hash)
  if (!m || !pages.includes("home")) return null
  return ideasHref(decodeURIComponent(m[1]))
}

/** The Task page of the request an idea became. */
export const ideaTaskHref = (request: string) => taskHash({ id: request })

/** Open ideas first (newest first, as the server sends them), then the
 *  ones that are done or dropped. */
export function ideaGroups(ideas: readonly Idea[]): { open: Idea[]; closed: Idea[] } {
  return { open: ideas.filter((i) => i.state === "open"), closed: ideas.filter((i) => i.state !== "open") }
}

/** The menu's count: the open ideas. */
export function openIdeas(reply: IdeasReply | undefined): number {
  return reply ? reply.ideas.filter((i) => i.state === "open").length : 0
}

/** The Start dialog's fields as the route's body, or what is missing. */
export function startBody(f: { agent: string; project: string; doneWhen: string }): { problem: string; field: string } | { body: { agent: string; project?: string; doneWhen?: string } } {
  const agent = f.agent.trim(), project = f.project.trim(), doneWhen = f.doneWhen.trim()
  if (!agent) return { field: "agent", problem: "Choose the agent that does it." }
  if (doneWhen.length > DONE_WHEN_MAX) return { field: "doneWhen", problem: `"Done when" is at most ${DONE_WHEN_MAX} characters.` }
  return { body: { agent, ...(project ? { project } : {}), ...(doneWhen ? { doneWhen } : {}) } }
}

/** One line under an idea: what became of it, in words. */
export function ideaLine(i: Idea, agentName: (id: string) => string = (id) => id): string {
  if (i.state === "open") return i.request ? "Start did not finish. Press Start again: it opens the same task." : ""
  if (i.request) return `Started with ${agentName(i.agent ?? "")}${i.project ? " in " + i.project : ""}`
  return i.state === "done" ? "Done" : "Dropped"
}
