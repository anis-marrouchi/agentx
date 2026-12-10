// --- GET /api/admin/hub/agents (#2101 P4a) ---
//
// The rows of the Hub's left column (ui/pages/hub-agents.ts), built on the
// server for the phone's Agents tab (C1a): the live snapshot (/api/live's
// quick read) and what waits on the owner (the Needs you list: inbox items
// and the Desk's requests, as wall-decide.client.ts decAll reads them).

import type { IncomingMessage, ServerResponse } from "http"
import { listInbox } from "@/approvals/inbox"
import { readOwnerList, type OwnerList } from "@/desk/owner-list"
import { haChannelLabel, haRunAt, hubAgentRows, type HaLiveRun, type HaModel, type HaNeed, type HaWorker } from "./ui/pages/hub-agents"
import { liveWorkCount, ltNodeCounts, ltPlain, ltTitle, type LtNode, type LtTask } from "./ui/pages/wall-tree"
import { ltRunIndex, ltWorkersOf } from "./ui/pages/wall-tree-workers"

/** What waits on the owner, one entry per item, with the agent that asks.
 *  `owner` is the owner's one list when the caller already read it. */
export function hubNeeds(root: string, node: { url: string; name: string }, owner?: OwnerList): HaNeed[] {
  const out: HaNeed[] = []
  const seen = new Set<string>()
  for (const i of listInbox({ root }, { includeSnoozed: true }).items) {
    seen.add(i.key)
    out.push({ key: i.key, title: i.title, agent: i.raised_by, at: Date.parse(i.created_at) || 0, snoozed: i.snoozed_until ? Date.parse(i.snoozed_until) || 1 : 0 })
  }
  for (const c of (owner ?? readOwnerList({ root }, node)).items || []) {
    if (seen.has(c.key) || !c.key.startsWith("request:")) continue
    out.push({ key: c.key, title: c.title, agent: c.agent, at: Date.parse(c.askedAt || "") || 0 })
  }
  return out
}

/** Waiting on you's number: the items of the owner's one list, counted as
 *  the desktop's menu counts them (src/hub/waiting.ts waitingCount: every
 *  item with a key), so the phone and the desktop show one number (#2651). */
export function hubWaitingCount(owner: OwnerList): number {
  return (owner.items || []).filter((i) => i && i.key).length
}

/** The rows, from a live snapshot's nodes (board-dashboard's buildLiveSnapshot, quick).
 *  `waiting` is Waiting on you's number, the one the desktop shows. */
export function hubAgentsFor(nodes: LtNode[], node: { url: string; name: string }, now: number, dayStart: number, root = process.cwd()): HaModel & { runs: HaLiveRun[]; at: string; waiting: number } {
  const title = (t: LtTask) => ltTitle(t, null)
  const owner = readOwnerList({ root }, node)
  const model = hubAddWorkers(hubAgentRows(nodes || [], hubNeeds(root, node, owner), now, dayStart, title, ltPlain, liveWorkCount(nodes || [])), nodes || [], now, title)
  return { ...model, runs: hubRunsFor(nodes || [], node.url, now, title), waiting: hubWaitingCount(owner), at: new Date(now).toISOString() }
}

/** Every run going on every machine whose runs count (ltNodeCounts, as the
 *  Working count), newest first. Unlike hubAgentRows, an agent id two
 *  machines share keeps the runs of both: the phone listed only this
 *  computer's (#3119). `here` is this computer's URL. */
export function hubRunsFor(nodes: LtNode[], here: string, now: number, title: (t: LtTask) => string): HaLiveRun[] {
  const self = here.replace(/\/+$/, "")
  const out: HaLiveRun[] = []
  for (const n of nodes) {
    if (!n || !ltNodeCounts(n)) continue
    const url = String(n.url || "").replace(/\/+$/, "")
    for (const a of n.agents || []) {
      for (const t of (a?.runningTasks || []).filter(Boolean)) {
        const chatId = String(t.chatId || "")
        const at = haRunAt(t)
        out.push({
          taskId: String(t.id || ""), agentId: a.id, agentName: String(a.name || a.id), node: String(n.name || n.url || ""), nodeUrl: url,
          from: chatId.startsWith("app:") ? "phone" : url === self ? "desktop" : "mesh",
          channel: haChannelLabel(t.channel), chatId, line: title(t).slice(0, 140), ageMs: at ? Math.max(0, now - at) : -1, at,
        })
      }
    }
  }
  return out.sort((x, y) => y.at - x.at)
}

/** Each working row's workers (#2145), as the old Hub's live tree finds
 *  them (wall-tree-workers.ts ltWorkersOf): for every run of the agent
 *  going on its row's machine, the run it is on first. Done here, not in
 *  hubAgentRows, which the old Hub also runs in the browser without these
 *  functions. Returns the same model. */
export function hubAddWorkers(model: HaModel, nodes: LtNode[], now: number, title: (t: LtTask) => string): HaModel {
  const index = ltRunIndex(nodes)
  for (const row of model.rows) {
    if (row.state !== "working") continue
    const runs = index
      .filter((r) => r.agentId === row.id && (row.nodeUrl ? r.nodeUrl === row.nodeUrl : r.nodeName === row.node))
      .sort((a, b) => Number(b.task.id === row.taskId) - Number(a.task.id === row.taskId))
    const workers: HaWorker[] = runs.flatMap((r) => ltWorkersOf(r.task, r.nodeKey, index, now, title)).map((w) => ({
      key: w.key, kind: w.kind, title: w.title, agentId: w.agentId, agentName: w.agentName, where: w.where,
      state: w.state, ageMs: w.ageMs, taskId: w.task ? String(w.task.id || "") : "", nodeUrl: w.nodeUrl, workflowId: w.workflowId,
    }))
    if (workers.length) row.workers = workers
  }
  return model
}

/** The viewer's local midnight (ms) when it is sent and within two days, else UTC midnight. */
export function hubDayStart(sent: string | null, now: number): number {
  const ds = Number(sent)
  return sent && Number.isFinite(ds) && ds > now - 2 * 86_400_000 && ds <= now ? ds : new Date(new Date(now).toISOString().slice(0, 10)).getTime()
}

// --- GET /api/app/hub/agents (#2101 C1a) ---
//
// The same rows for the phone's Agents tab, behind the device-token check
// in app-routes.ts, so a paired phone reads them without the dashboard
// token. `rows` is board-dashboard's GET /api/admin/hub/agents body.

export const APP_AGENTS_PATH = "/api/app/hub/agents"

export interface AppAgentsDeps {
  rows(dayStart: number, now: number): Promise<unknown>
}

/** Handles GET /api/app/hub/agents (not /api/app/agents, the chat picker). Returns false for any other path. */
export async function handleAppAgents(req: IncomingMessage, res: ServerResponse, path: string, method: string, deps: AppAgentsDeps): Promise<boolean> {
  if (path !== APP_AGENTS_PATH) return false
  if (method !== "GET") return reply(res, 405, { error: "GET" })
  const now = Date.now()
  const sent = new URL(req.url ?? "", "http://x").searchParams.get("dayStart")
  try {
    return reply(res, 200, await deps.rows(hubDayStart(sent, now), now))
  } catch (e) {
    return reply(res, 502, { error: e instanceof Error ? e.message : String(e) })
  }
}

function reply(res: ServerResponse, status: number, body: unknown): true {
  res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" })
  res.end(JSON.stringify(body))
  return true
}
