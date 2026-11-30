// --- The Hub's side pages on the fake backend (#2665) ---
//
// Tasks, Automations, Projects, Activity and the chat's Project / Workspace
// tabs read these. Each answer has the daemon's shape (the handler named on
// each line); the data is in seed-pages-data.ts. Two reads backend.ts
// already answers carry extra parts from here, which it merges in:
//   GET /api/live           + liveExtras(ctx) on its node (Automations)
//   GET /api/admin/wall     + pagesWall(ctx) (Projects' `projects` rows),
//                           and baseFeed(ctx) as its starting requests.
import type { ProjectRow, ProjectsReply } from "../../../../../src/hub/projects"
import type { RunRecord } from "../../../../../src/hub/task/runs"
import type { SessionPageReply } from "../../../../../src/hub/shell/session-files"
import type { WorkspaceEntry } from "../../../../../src/daemon/workspace-files-api"
import type { SeedCtx, SeedRead, SeedWrite } from "./seed-types"
import { BASE_PROJECTS, HOUR, NODE_URL, activityRuns, agentAt, forgeTasks, pastRuns, type PastRun } from "./seed-pages-data"

export { baseFeed, liveExtras, type LiveExtras, type SeedReq } from "./seed-pages-data"

// --- Files: the agent's workspace and the shop's Git repo ---

const WORKSPACE: Record<string, string> = {
  "README.md": "# Olive & Co\n\nNotes, reports and drafts for the shop.\n",
  "notes/suppliers.md": "# Suppliers\n\n- Grove in the hills: early harvest, 3 L tins.\n- Mill by the coast: 1 L tins from December.\n",
  "notes/stock.md": "# Stock\n\n| Product | Left |\n|---|---|\n| 3 L tin | 84 |\n| 1 L tin | 120 |\n| Gift box | 37 |\n",
  "reports/sales-week-47.md": "# Sales, week 47\n\n186 orders, 8,630 EUR.\n",
  "reports/sales-week-48.md": "# Sales, week 48\n\n212 orders, 9,840 EUR (up 14% on week 47).\n\n- Best seller: the 3 L tin (61 sold).\n- Returns: 2, both broken in transit.\n",
  "drafts/newsletter-november.md": "# The new harvest is here\n\nOur first oil of the season is in the shop.\n",
  "drafts/newsletter-december.md": "# Gifts that taste of the sun\n\nOur gift box is back, with the new 1 L tin.\nOrder by 18 December for delivery before the holidays.\n",
}

const PROJECT: Record<string, string> = {
  "README.md": "# shop\n\nThe Olive & Co web shop.\n",
  "package.json": "{\n  \"name\": \"olive-shop\",\n  \"private\": true,\n  \"scripts\": { \"dev\": \"vite\" }\n}\n",
  "site/index.html": "<!doctype html>\n<title>Olive & Co</title>\n<main id=\"shop\"></main>\n<script src=\"checkout.js\"></script>\n",
  "site/checkout.js": "// Checkout: the cart and the Pay button.\nconst bar = document.querySelector(\".cookie-bar\")\nconst pay = document.querySelector(\".pay\")\n// Keep Pay above the cookie bar on small phones.\npay.style.bottom = \"var(--bar-height)\"\n",
  "site/styles.css": ":root { --bar-height: 56px; }\n.pay { position: sticky; }\n",
  "site/products.json": "[\n  { \"id\": \"tin-3l\", \"name\": \"Early harvest, 3 L tin\", \"price\": 42 },\n  { \"id\": \"gift-box\", \"name\": \"Gift box\", \"price\": 35 },\n  { \"id\": \"tin-1l\", \"name\": \"Coast mill, 1 L tin\", \"price\": 16 }\n]\n",
  "site/img/tin-1l.txt": "photo: tin-1l.jpg\n",
}

/** The reply of the node's /agents/:id/workspace and /project (WorkspaceRead
 *  without `ok`; the project adds its repo's `name`, index.ts). */
export type TreeReply =
  | { kind: "dir"; root: string; path: string; entries: WorkspaceEntry[]; more: boolean; name?: string }
  | { kind: "file"; root: string; path: string; size: number; content: string; name?: string }
  | { kind: "none" }

/** One folder's list or one file of a set of files, as readWorkspace says it. */
export function readTree(files: Record<string, string>, root: string, path: string): TreeReply {
  const p = path.replace(/^\/+|\/+$/g, "")
  if (p in files) return { kind: "file", root, path: p, size: files[p].length, content: files[p] }
  const pre = p ? p + "/" : ""
  const seen = new Map<string, WorkspaceEntry>()
  for (const [f, text] of Object.entries(files)) {
    if (!f.startsWith(pre)) continue
    const rest = f.slice(pre.length).split("/")
    const name = rest[0]
    if (rest.length > 1) seen.set(name, { name, kind: "dir", size: 0 })
    else seen.set(name, { name, kind: "file", size: text.length })
  }
  const entries = [...seen.values()].sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === "dir" ? -1 : 1))
  return { kind: "dir", root, path: p, entries, more: false }
}

// --- Run records (GET /api/task/history: the node's /agents/:id/tasks/:taskId) ---

function runsById(ctx: SeedCtx): Map<string, PastRun> {
  const out = pastRuns(ctx)
  for (const r of activityRuns(ctx, 720)) {
    if (out.has(r.id)) continue
    const reply = r.status === "ok" ? "Done: " + (r.preview ?? "").toLowerCase() + "." : "The shop did not answer in 10 s. It answered on the next check."
    out.set(r.id, { taskId: r.id, agentId: r.agentId, ask: r.preview ?? "", startedAt: r.startedAt, durationMs: r.durationMs ?? 0, transcript: reply + "\n", reply })
  }
  return out
}

function record(r: PastRun): RunRecord {
  const failed = r.reply.startsWith("The shop did not answer")
  return {
    message: r.ask, sender: "you", startedAt: new Date(r.startedAt).toISOString(), endedAt: new Date(r.startedAt + r.durationMs).toISOString(),
    durationMs: r.durationMs, ok: !failed, transcript: r.transcript, responseText: r.reply, ...(failed ? { error: "timed out" } : {}),
  }
}

// --- Writes that change later reads ---

/** Projects added in the Add project dialog, this visit. */
const added: ProjectRow[] = []

/** The `projects` rows backend.ts adds to GET /api/admin/wall (wallProjectRows,
 *  src/daemon/wall-projects.ts). */
export function pagesWall(_ctx: SeedCtx): Required<Pick<ProjectsReply, "projects">> {
  return { projects: [...BASE_PROJECTS.filter((p) => p.project), ...added, ...BASE_PROJECTS.filter((p) => !p.project)] }
}

// --- The reads ---

export const pagesRead: SeedRead = (path, q, ctx) => {
  // Tasks › the forges' open issues and PRs (board-dashboard.ts, hub-forge-tasks.ts).
  if (path === "/api/admin/hub/tasks") return forgeTasks(ctx)
  // On this Mac (#2109, hub-local-sessions-api.ts): the simulator has no
  // terminals, so no Claude Code session is open and the group stays hidden.
  if (path === "/api/admin/hub/local-sessions") return { sessions: [] }
  // The chat's Workspace tab (board-dashboard.ts → workspace-files-api.ts readWorkspace).
  if (path === "/api/task/workspace") return readTree(WORKSPACE, "~/agents/" + (q.get("agent") || agentAt(ctx, 0).id), q.get("path") || "")
  // The chat's Project tab (board-dashboard.ts → project-files-api.ts readProject, + name).
  if (path === "/api/task/project") {
    const t = readTree(PROJECT, "~/code/shop", q.get("path") || "")
    return t.kind === "none" ? t : { ...t, name: "shop" }
  }
  // Activity › which machines answer (board-dashboard.ts /api/monitor?nodes=1).
  if (path === "/api/monitor") return { nodes: [{ name: ctx.node, url: NODE_URL, ok: true }] }
  // Activity › one machine's runs (index.ts /monitor/activity, session-monitor.ts activity()).
  if (path === "/api/monitor/activity") {
    const hours = Math.max(1, Math.min(720, Number(q.get("hours")) || 24))
    return { node: ctx.node, since: ctx.now - hours * HOUR, runs: activityRuns(ctx, hours), marks: [] }
  }
  // A past run's record, for the feed's requests and Activity's rows. A run
  // of the example itself is backend.ts's; an unknown id is not ours.
  if (path === "/api/task/history") {
    const r = runsById(ctx).get(q.get("task") || "")
    if (!r) return undefined
    if (q.get("session") === "1") {
      const page: SessionPageReply = { session: { channel: "wall", chatId: r.taskId, turns: 1 }, turns: [{ id: r.taskId, message: r.ask, n: 1 }], olderBefore: null }
      return page
    }
    return record(r)
  }
  return undefined
}

export const pagesWrite: SeedWrite = (method, path, body) => {
  if (method !== "POST") return undefined
  const b = (body ?? {}) as Record<string, unknown>
  // Projects › Add project (board-dashboard.ts WALL_PROJECT_PATH → { ok, reloaded }).
  if (path === "/api/admin/wall/project") {
    const name = String(b.name ?? "").trim()
    if (name && !added.some((p) => p.project === name) && !BASE_PROJECTS.some((p) => p.project === name)) {
      added.push({ project: name, open: 0, inProgress: 0, blocked: 0, stalled: 0 })
    }
    return { ok: true, reloaded: true }
  }
  // Tasks › move a request to a project (requests-panel.ts → { ok, project, message }).
  if (path === "/api/admin/approvals/requests/project") {
    const project = typeof b.project === "string" && b.project ? b.project : null
    return { ok: true, project, message: `${String(b.id ?? "")} is under ${project ?? "No project"}` }
  }
  return undefined
}

/** For tests: forget the projects added this visit. */
export function resetPages(): void { added.length = 0 }
