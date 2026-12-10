// #2145 live check (pm-agent, 2026-11-30): the React Hub's side menu showed
// "2 running now" under a working agent but none of the workers its run set
// going. GET /api/admin/hub/agents now carries them on the row
// (hub-agents-api.ts hubAddWorkers), and the menu draws them under it.
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { describe, expect, it } from "vitest"
import { hubAddWorkers } from "../src/daemon/hub-agents-api"
import { hubAgentRows } from "../src/daemon/ui/pages/hub-agents"
import { liveWorkCount, ltPlain, ltTitle, type LtNode, type LtTask } from "../src/daemon/ui/pages/wall-tree"
import { resolveHubLayout } from "../src/hub/layout"
import { SideMenu } from "../src/hub/shell/SideMenu"
import { WORKER_CAP, moreRuns, workerHref, workerWho, type HaModel, type HaWorker } from "../src/hub/shell/menu"
import { TooltipProvider } from "../src/hub/ui"

const NOW = Date.parse("2026-11-30T21:40:00Z")
const DAY = Date.parse("2026-11-30T00:00:00Z")
const ago = (ms: number) => new Date(NOW - ms).toISOString()
const title = (t: LtTask) => ltTitle(t, null)

// pm hands off to dev; dev's run names pm's run as its parent. pm also has
// an older run that started a workflow, and ops runs on another machine.
const NODES: LtNode[] = [
  { id: "mac", name: "Mac", url: "http://mac", reachable: true, agents: [
    { id: "pm", name: "Planner", runningTasks: [
      { id: "run-pm", channel: "a2a", startedAt: ago(5 * 60_000), lastActivity: ago(30_000), messagePreview: "Check the side menu", workers: [
        { kind: "handoff", id: "dlg-1", title: "Add the worker rows", status: "working", startedAt: ago(4 * 60_000), agentId: "dev", taskId: "run-dev" },
      ] },
      { id: "run-old", channel: "cron", startedAt: ago(60 * 60_000), lastActivity: ago(50 * 60_000), messagePreview: "Morning sweep", workers: [
        { kind: "workflow", id: "wf-1", title: "Release notes", status: "completed", startedAt: ago(40 * 60_000), endedAt: ago(20 * 60_000), workflowId: "notes" },
      ] },
    ] },
    { id: "dev", name: "Builder", runningTasks: [
      { id: "run-dev", channel: "a2a", startedAt: ago(4 * 60_000), messagePreview: "Add the worker rows", parent: { taskId: "run-pm", agentId: "pm" } },
    ] },
    { id: "idle", name: "Idle" },
  ] },
]

const rows = (): HaModel => hubAddWorkers(hubAgentRows(NODES, [], NOW, DAY, title, ltPlain, liveWorkCount(NODES)), NODES, NOW, title)

describe("hubAddWorkers", () => {
  const m = rows()
  const pm = m.rows.find((r) => r.id === "pm")!

  it("puts every run's workers on the working row, the run it is on first, each once", () => {
    expect(pm.workers!.map((w) => w.key)).toEqual(["handoff:dlg-1", "workflow:wf-1"])
    expect(pm.workers![0]).toMatchObject({ agentId: "dev", agentName: "Builder", state: "working", taskId: "run-dev", nodeUrl: "http://mac", ageMs: 4 * 60_000 })
    expect(pm.workers![1]).toMatchObject({ kind: "workflow", state: "done", taskId: "", workflowId: "notes" })
  })
  it("sends plain data, not the worker's whole run", () => {
    expect(Object.keys(pm.workers![0]).sort()).toEqual(["ageMs", "agentId", "agentName", "key", "kind", "nodeUrl", "state", "taskId", "title", "where", "workflowId"])
  })
  it("leaves rows with no workers, and rows not working, without the field", () => {
    expect(m.rows.find((r) => r.id === "dev")!.workers).toBeUndefined()
    expect(m.rows.find((r) => r.id === "idle")!.workers).toBeUndefined()
  })
})

describe("a worker's link and words", () => {
  const w = (x: Partial<HaWorker>): HaWorker => ({ key: "k", kind: "handoff", title: "T", agentId: "", agentName: "", where: "", state: "working", ageMs: 0, taskId: "", nodeUrl: "", workflowId: "", ...x })
  it("opens its run's Task page, on its own machine or else its parent's", () => {
    expect(workerHref(w({ agentId: "dev", taskId: "run-dev" }), "http://mac")).toBe("#page=task&task=run-dev&agent=dev&node=http%3A%2F%2Fmac")
    expect(workerHref(w({ agentId: "atlas", taskId: "r", nodeUrl: "http://peer" }), "http://mac")).toContain("node=http%3A%2F%2Fpeer")
  })
  it("else its workflow, else its agent's chat", () => {
    expect(workerHref(w({ workflowId: "notes" }), "")).toBe("#page=workflows&w-open=notes")
    // The shell's chat, never #page=chat: from a React page that hash left the centre blank (#3118).
    expect(workerHref(w({ agentId: "dev" }), "")).toBe("#page=home&agent=dev")
  })
  it("names its agent and the other machine it runs on", () => {
    expect(workerWho(w({ agentName: "Atlas", where: "Clawd" }))).toBe("Atlas on Clawd")
    expect(workerWho(w({ kind: "workflow" }))).toBe("Workflow")
  })
})

describe("the side menu draws them under the working row", () => {
  const html = (m: HaModel) => renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() },
    createElement(TooltipProvider, null, createElement(SideMenu, { view: resolveHubLayout({ layout: "simple" }), owner: true, model: m, onAgent: () => {} }))))

  it("lists each worker with its state, who and what, linked to its run", () => {
    const out = html(rows())
    expect(out).toContain('data-slot="menu-workers"')
    expect(out).toContain('aria-label="Workers Planner started"')
    expect(out).toMatch(/data-slot="menu-worker" data-state="working"[^>]*><a href="#page=task&amp;task=run-dev&amp;agent=dev&amp;node=http%3A%2F%2Fmac"/)
    expect(out).toContain(">Builder</span>")
    expect(out).toContain("Add the worker rows")
    expect(out).toContain("(Working)")
    expect(out).toContain('data-state="done"')
  })
  it("shows the first three and counts the rest on a link to Sessions", () => {
    const m = rows()
    const pm = m.rows.find((r) => r.id === "pm")!
    pm.workers = Array.from({ length: WORKER_CAP + 2 }, (_, i) => ({ ...pm.workers![0], key: "k" + i }))
    const out = html(m)
    expect(out.match(/data-slot="menu-worker"/g)).toHaveLength(WORKER_CAP)
    expect(out).toContain(">2 more in Sessions</a>")
  })
  it("lists each other run of a working agent on its own line, opening that run (#3118)", () => {
    const m = rows()
    const pm = m.rows.find((r) => r.id === "pm")!
    pm.more = [{ taskId: "run-2", channel: "Agent to agent", line: "Review PR 12" }, { taskId: "run-3", channel: "Voice", line: "Call" }]
    const out = html(m)
    expect(out).toContain('aria-label="Other runs of Planner"')
    expect(out.match(/data-slot="menu-run"/g)).toHaveLength(2)
    expect(out).toMatch(/data-slot="menu-run"[^>]*><a href="#page=task&amp;task=run-2&amp;agent=pm&amp;node=http%3A%2F%2Fmac"/)
    expect(out).toContain("Review PR 12")
    expect(moreRuns({ id: "pm", nodeUrl: "", more: [{ taskId: "", channel: "", line: "" }] })).toEqual([])
    pm.more = Array.from({ length: WORKER_CAP + 2 }, (_, i) => ({ taskId: "run-x" + i, channel: "Voice", line: "Call " + i }))
    const capped = html(m)
    expect(capped.match(/data-slot="menu-run"/g)).toHaveLength(WORKER_CAP)
    expect(capped).toContain(">2 more runs in Sessions</a>")
  })
  it("draws nothing extra for a row without workers", () => {
    const m = rows()
    for (const r of m.rows) delete r.workers
    expect(html(m)).not.toContain("menu-workers")
  })
})
