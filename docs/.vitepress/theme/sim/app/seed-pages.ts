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
import type { FlowBox, RunFlow } from "../../../../../src/traces/flow/types"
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
  // Task › Flow (#3138) for a past run: an invented flow with the real
  // shape, so the tab shows its diagram on the example computer.
  if (path === "/api/task/flow") {
    const r = runsById(ctx).get(q.get("task") || "")
    return r ? exampleFlow(r) : undefined
  }
  return undefined
}

/** Four model calls, a tool after each of the first three, the prompt of
 *  call 1 in blocks, and checks that add up. All numbers are made up. */
function exampleFlow(r: PastRun): RunFlow {
  const t0 = r.startedAt
  const span = Math.max(r.durationMs, 40_000)
  const calls = [
    { input: 3, output: 310, cacheRead: 13_400, cacheWrite: 14_100, thinking: 90 },
    { input: 2, output: 280, cacheRead: 27_500, cacheWrite: 2_300, thinking: 60 },
    { input: 2, output: 190, cacheRead: 29_800, cacheWrite: 4_900, thinking: 40 },
    { input: 2, output: 420, cacheRead: 34_700, cacheWrite: 1_100, thinking: 0 },
  ]
  const tools = [["Read", "site/products.json", 2_100], ["Edit", "site/products.json", 180], ["Bash", "npm run check", 1_400]] as const
  const price = (c: typeof calls[number]) => (c.input * 3 + c.output * 15 + c.cacheRead * 0.3 + c.cacheWrite * 3.75) / 1e6
  const total = calls.reduce((s, c) => s + price(c), 0)
  const sum = (k: "input" | "output" | "cacheRead" | "cacheWrite") => calls.reduce((s, c) => s + c[k], 0)
  const slot = span / 8
  const boxes: FlowBox[] = [
    { kind: "trigger", title: "Started from the Hub", detail: r.ask, source: "the run row: channel and wake" },
    {
      kind: "prompt", title: "Prompt of call 1", source: "call 1 usage, split by size (estimate)",
      tokens: { prompt: 27_503, cacheRead: 13_400, cacheWrite: 14_100 },
      blocks: [
        { name: "Claude Code system prompt", chars: 20_400, estTokens: 10_100 },
        { name: "Tool schemas (9)", chars: 17_200, estTokens: 8_500 },
        { name: "Workspace memory index (MEMORY.md)", chars: 6_100, estTokens: 3_000 },
        { name: "CLAUDE.md, rules, git status", chars: 4_300, estTokens: 2_100 },
        { name: "AgentX rules", chars: 3_000, estTokens: 1_500 },
        { name: "Wiki", chars: 1_900, estTokens: 900 },
        { name: "Agent memory", chars: 1_500, estTokens: 750 },
        { name: "The ask", chars: 1_300, estTokens: 650 },
      ],
    },
  ]
  calls.forEach((c, i) => {
    const start = t0 + Math.round(slot * 2 * i)
    const end = start + Math.round(slot * (i === 3 ? 1.6 : 1.2))
    boxes.push({ kind: "call", title: "Model call " + (i + 1), start, end, ms: end - start, tokens: c, cost: price(c), costliest: i === 0, source: "the Claude Code log: usage of this message" })
    const t = tools[i]
    if (t) {
      const ts = end, te = ts + Math.round(slot * 0.6)
      boxes.push({ kind: "tool", title: t[0], detail: t[1], start: ts, end: te, ms: te - ts, resultChars: t[2], error: false, source: "the Claude Code log: tool_use to tool_result" })
    }
  })
  boxes.push({ kind: "reply", title: "Reply", detail: r.reply, tokens: { output: calls[3].output }, source: "the last call and the run's reply" })
  const tokens = { input: sum("input"), output: sum("output"), cacheRead: sum("cacheRead"), cacheWrite: sum("cacheWrite") }
  return {
    run: { taskId: r.taskId, agentId: r.agentId, channel: "wall", chatId: r.taskId, model: "claude-sonnet-5-5", status: "ok", startedAt: t0, finishedAt: t0 + span, durationMs: span, tokens, costUsd: Math.round(total * 1e6) / 1e6, numTurns: 4, resumed: false, wakeKind: null, startTokens: 27_503 },
    boxes,
    checks: [
      { name: "The calls add up to the run's tokens", ok: true, detail: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } },
      { name: "The tools match the run's steps", ok: true, detail: { steps: 3, log: 3 } },
    ],
    gaps: [],
    source: { log: "~/.claude/projects/example/session.jsonl", matchedBy: "session" },
  }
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
