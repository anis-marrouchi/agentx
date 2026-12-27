// --- The shell's Tasks, as data (#2226 S4) ---
//
// Tasks in the simple shell are two lists in one:
// - the open issues and open pull/merge requests of the GitHub repos and
//   GitLab projects this node works on (`GET /api/admin/hub/tasks`, see
//   src/daemon/hub-forge-tasks.ts);
// - the requests given to the agents, as the old Hub's feed lists them
//   (`GET /api/admin/wall?peer=fleet`, see src/daemon/wall-api.ts).
// A request whose home is one of those issues or PRs stands for it (it has
// the timeline). The columns are the request states the store keeps
// (src/requests/store.ts), with To do first for issues nobody has picked up.
//
// Plain data and pure functions, so the tests check them without a browser.
import type { ForgeTask, ForgeTasksReply } from "../daemon/hub-forge-tasks"

/** Where the list is read: every node's posts, quick (what is cached now). */
export const TASKS_URL = "/api/admin/wall?peer=fleet&days=7&quick=1"
/** The forges' open issues and PRs (cached a minute on the server). */
export const FORGE_TASKS_URL = "/api/admin/hub/tasks"
/** One post and its timeline; a peer's post is asked of that peer. */
export const taskThreadUrl = (id: string) => "/api/admin/wall/thread?id=" + encodeURIComponent(id)

/** The part of a Wall post the shell draws (WallPost in wall-api.ts). */
export interface TaskPost {
  id: string
  state: string
  headline: string
  owner: string
  /** A request's own project (#2587), else the Wall's mapped one; an
   *  issue's or PR's repository. Null: "No project". */
  project: string | null
  /** Sent by nodes that file requests under a project (#2587). */
  requestProject?: string | null
  updatedAt: number
  home?: { kind: string; link: string } | null
  /** Set on posts read across the mesh: the node that keeps it. */
  node?: { name?: string; peer?: string } | null
  /** Set on a forge issue or PR: it opens on the forge, not in the shell. */
  forge?: { kind: "issue" | "pr"; ref: string; url: string } | null
  /** An open request's current plan step (#3466). Null or absent: no
   *  plan, closed, or a node too old to send it. */
  step?: TaskStep | null
}

// --- The stage an open request is in (#3466) ---
//
// "If there's an intermediate stage, that should be also visible on the
// page" (the owner, 2026-12-17). The stage is the request's current plan step:
// the first one not done or skipped. The feed sends it with each open
// request; the Task page works it out from the plan it reads. Both say it
// in the same words (stepStage).

/** A request's current plan step: its place (1-based) among `of` steps. */
export interface TaskStep { n: number; of: number; name: string; state: string; agentId: string }

/** The current step of a plan, in its order; every step finished: n is
 *  past the last (`of + 1`). Null: no plan. */
export function currentStep(plan: readonly { name: string; state: string; agentId: string }[]): TaskStep | null {
  if (!plan.length) return null
  const i = plan.findIndex((s) => s.state !== "done" && s.state !== "skipped")
  if (i < 0) return { n: plan.length + 1, of: plan.length, name: "", state: "done", agentId: "" }
  const s = plan[i]!
  return { n: i + 1, of: plan.length, name: s.name, state: s.state, agentId: s.agentId }
}

/** The stage in words: "Step 2 of 4 · Release", "Step 2 of 4 blocked ·
 *  Release", "All 4 steps done". Empty: no step. */
export function stepStage(step: TaskStep | null | undefined): string {
  if (!step || !step.of) return ""
  if (step.n > step.of) return step.of === 1 ? "The one step is done" : `All ${step.of} steps done`
  return `Step ${step.n} of ${step.of}${step.state === "blocked" ? " blocked" : ""}${step.name ? " · " + step.name : ""}`
}

export interface TasksReply { posts?: TaskPost[]; pending?: boolean }

export interface TaskEvent { at: number; kind: string; who: string | null; text: string; status?: string | null }
export interface TaskThreadReply { post?: TaskPost; events?: TaskEvent[] }

export type TaskLaneId = "todo" | "in_progress" | "waiting_owner" | "waiting_other" | "needs_attention" | "closed"
export type TaskTone = "work" | "warn" | "idle" | "err" | "ok"

export interface TaskLane { id: TaskLaneId; label: string; tone: TaskTone }

/** The columns: To do (forge issues nobody has picked up), the store's
 *  open states in its order, closed last. `waiting_owner` reads "In review":
 *  the work waits for your answer, approval or review ("Waiting on you" is
 *  the side menu's own page). */
export const TASK_LANES: readonly TaskLane[] = [
  { id: "todo", label: "To do", tone: "idle" },
  { id: "in_progress", label: "In progress", tone: "work" },
  { id: "waiting_owner", label: "In review", tone: "warn" },
  { id: "waiting_other", label: "Waiting on others", tone: "idle" },
  { id: "needs_attention", label: "Needs attention", tone: "err" },
  { id: "closed", label: "Closed", tone: "ok" },
]

/** The column a state goes in: done, declined and dropped are Closed. */
export function taskLane(state: string): TaskLaneId {
  return TASK_LANES.some((l) => l.id === state && l.id !== "closed") ? state as TaskLaneId : "closed"
}

/** The dot's tone for a state: its column's, but grey for a closed task
 *  that was not done (declined, dropped). */
export function taskTone(state: string): TaskTone {
  const id = taskLane(state)
  return id === "closed" && state !== "done" ? "idle" : TASK_LANES.find((l) => l.id === id)!.tone
}

/** The state in words, as the old Hub writes it ("waiting owner" → lane label). */
export function taskStateLabel(state: string): string {
  const lane = TASK_LANES.find((l) => l.id === state)
  return lane ? lane.label : state.charAt(0).toUpperCase() + state.slice(1).replace(/_/g, " ")
}

/** The posts of a reply, newest move first; rows without an id are dropped.
 *  A request is under the project it is filed under (#2587); a node too old
 *  to send one keeps the Wall's mapped project. */
export function taskPosts(reply: TasksReply | null | undefined): TaskPost[] {
  const list = Array.isArray(reply?.posts) ? reply!.posts : []
  return list.filter((p) => p && p.id)
    .map((p) => (p.requestProject !== undefined ? { ...p, project: p.requestProject } : p))
    .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
}

/** The column of a forge issue or PR. A GitLab board's `Status::` label
 *  says it first; else a draft PR, or one sent back with changes asked,
 *  is in progress, any other open PR is in review, an issue someone is
 *  assigned to is in progress, and one nobody has is to do. */
export function forgeLane(t: Pick<ForgeTask, "kind" | "assignees" | "labels" | "draft" | "review">): TaskLaneId {
  const status = t.labels.map((l) => /^status::\s*(.+)$/i.exec(l)?.[1]?.toLowerCase()).find(Boolean)
  if (status === "doing" || status === "in progress") return "in_progress"
  if (status === "review") return "waiting_owner"
  if (status === "on hold") return "waiting_other"
  if (t.kind === "pr") return t.draft || t.review === "changes_requested" ? "in_progress" : "waiting_owner"
  return t.assignees.length ? "in_progress" : "todo"
}

/** The forge reply as posts: who has it (else who opened it), its
 *  repository as the project, its link. */
export function forgePosts(reply: ForgeTasksReply | null | undefined): TaskPost[] {
  const list = Array.isArray(reply?.items) ? reply!.items : []
  return list.filter((t) => t && t.id && t.url).map((t) => ({
    id: t.id, state: forgeLane(t), headline: t.title, owner: t.assignees[0] ?? t.author ?? "",
    project: t.project, updatedAt: t.updatedAt,
    forge: { kind: t.kind, ref: (t.forge === "gitlab" && t.kind === "pr" ? "!" : "#") + t.number, url: t.url },
  }))
}

/** Requests and forge items in one list, newest move first. A forge item a
 *  request points at (its home) is left out: the request stands for it. */
export function mergeTasks(requests: TaskPost[], forge: TaskPost[]): TaskPost[] {
  const homes = new Set(requests.map((p) => p.home?.link).filter(Boolean))
  return [...requests, ...forge.filter((p) => !homes.has(p.forge?.url))].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
}

/** The projects the forges could not be read for, in words (one still
 *  being read is not a failure: the pane asks again in a moment). */
export function forgeUnread(reply: ForgeTasksReply | null | undefined): string | null {
  const list = (Array.isArray(reply?.unread) ? reply!.unread : []).filter((u) => !u.late)
  return list.length ? "Not read: " + list.map((u) => `${u.project} (${u.why})`).join(", ") : null
}

/** Each column with its posts, every column kept (an empty one says so). */
export function tasksByLane(posts: TaskPost[]): { lane: TaskLane; posts: TaskPost[] }[] {
  return TASK_LANES.map((lane) => ({ lane, posts: posts.filter((p) => taskLane(p.state) === lane.id) }))
}

// --- List or Kanban, remembered in this browser ---

export type TasksView = "list" | "kanban"
export const TASKS_VIEW_KEY = "agentx.hub.tasksView"

type Store = Pick<Storage, "getItem" | "setItem">
const browserStore = (): Store | null => {
  try { return typeof localStorage === "undefined" ? null : localStorage } catch { return null }
}

export function readTasksView(store: Store | null = browserStore()): TasksView {
  try { return store?.getItem(TASKS_VIEW_KEY) === "kanban" ? "kanban" : "list" } catch { return "list" }
}

export function saveTasksView(view: TasksView, store: Store | null = browserStore()): void {
  try { store?.setItem(TASKS_VIEW_KEY, view) } catch { /* private mode: the choice lasts this visit */ }
}

// --- The shell's centre ---

export type ShellPane = "chat" | "tasks" | "automations" | "waiting" | "projects" | "activity" | "mobile" | "workflows" | "org" | "mac" | "wiki" | "sessions" | "usage" | "ideas" | "queue" | "talks"
const PANES: readonly ShellPane[] = ["tasks", "automations", "waiting", "projects", "activity", "mobile", "workflows", "org", "mac", "wiki", "sessions", "usage", "ideas", "queue", "talks"]

/** What the centre shows for this hash: `#page=home&pane=tasks&open=<id>`,
 *  `&pane=tasks&project=<name>`, `&pane=automations`, `&pane=waiting&open=<key>`,
 *  `&pane=projects` (#2454), `&pane=mac&open=<session id>` (#2109),
 *  `&pane=ideas&open=<idea id>` (#2156), `&pane=talks&open=<talk id>` (#2979).
 *  Tasks and Waiting take `&by=<agent id>`, the agent filter (#3189). */
export function shellPane(params: URLSearchParams): { pane: ShellPane; open: string | null; project: string | null; by: string | null } {
  const want = params.get("pane") as ShellPane | null
  const pane: ShellPane = want && PANES.includes(want) ? want : "chat"
  const opens = pane === "tasks" || pane === "waiting" || pane === "workflows" || pane === "mac" || pane === "wiki" || pane === "ideas" || pane === "talks"
  return {
    pane, open: opens ? params.get("open") || null : null, project: pane === "tasks" ? params.get("project") || null : null,
    by: pane === "tasks" || pane === "waiting" ? params.get("by") || null : null,
  }
}

// --- The agent filter (#3189: "I don't see any of Lina's jobs") ---
//
// `by=` in the address, not `agent=`: that one already picks the chat's
// agent (#2593). A task's agent is its owner; a waiting item's, its agent.

/** How many items each agent has, by id: the filter's counts. */
export function countsBy<T>(items: T[], who: (i: T) => string | null | undefined): Map<string, number> {
  const counts = new Map<string, number>()
  for (const i of items) { const w = who(i); if (w) counts.set(w, (counts.get(w) ?? 0) + 1) }
  return counts
}

/** The items of one agent, or all of them when none is picked. */
export function itemsBy<T>(items: T[], by: string | null, who: (i: T) => string | null | undefined): T[] {
  return by ? items.filter((i) => who(i) === by) : items
}

/** A task's agent. */
export const taskOwner = (p: TaskPost) => p.owner || null

// --- The project filter (#2226: "for the selected project") ---

/** The filter's value for the tasks with no project (#2587), as the
 *  requests API writes it; no project key can be "none". */
export const NO_PROJECT = "none"
export const NO_PROJECT_LABEL = "No project"

/** The projects the tasks name, by name; tasks without one are left out. */
export function taskProjects(posts: TaskPost[]): string[] {
  return [...new Set(posts.map((p) => p.project).filter((p): p is string => !!p))].sort((a, b) => a.localeCompare(b))
}

/** How many tasks each project has, by name, and how many have none
 *  (#2587): the filter's counts. */
export function taskProjectCounts(posts: TaskPost[]): { counts: Map<string, number>; none: number } {
  const counts = new Map<string, number>()
  let none = 0
  for (const p of posts) {
    if (p.project) counts.set(p.project, (counts.get(p.project) ?? 0) + 1)
    else none++
  }
  return { counts, none }
}

/** The tasks of one project, those with none (NO_PROJECT), or all of them
 *  when none is picked. */
export function tasksOfProject(posts: TaskPost[], project: string | null): TaskPost[] {
  if (project === NO_PROJECT) return posts.filter((p) => !p.project)
  return project ? posts.filter((p) => p.project === project) : posts
}

/** A project in words: its key, or "No project". */
export const projectLabel = (project: string | null | undefined) => (!project || project === NO_PROJECT ? NO_PROJECT_LABEL : project)

/** Moves a request to a project, or to No project with null (#2587). */
export const REQUEST_PROJECT_URL = "/api/admin/approvals/requests/project"

/** A project key someone typed in the move picker: trimmed, no spaces,
 *  "none" is No project. Null: not a key. */
export function typedProjectKey(text: string): string | null {
  const v = text.trim()
  if (!v || v.length > 200 || /\s/.test(v) || v.toLowerCase() === NO_PROJECT) return null
  return v
}

/** "5m", "3h", "2d": how long ago, short. */
export function shortAgo(at: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - at) / 1000))
  if (s < 60) return "now"
  if (s < 3600) return Math.floor(s / 60) + "m"
  if (s < 86400) return Math.floor(s / 3600) + "h"
  return Math.floor(s / 86400) + "d"
}
