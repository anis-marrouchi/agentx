import { beforeEach, describe, expect, it } from "vitest"
import { baseFeed, liveExtras, pagesRead, pagesWall, pagesWrite, resetPages, type TreeReply } from "../docs/.vitepress/theme/sim/app/seed-pages"
import type { SeedCtx } from "../docs/.vitepress/theme/sim/app/seed-types"
import { forgePosts, mergeTasks, taskPosts, type TasksReply } from "../src/hub/tasks"
import type { ForgeTasksReply } from "../src/daemon/hub-forge-tasks"
import { automationGroups, automationStatus, type LiveNode } from "../src/hub/automations"
import type { ProjectsReply } from "../src/hub/projects"
import { loadActivity } from "../src/hub/activity"
import { recordOutput, requestRuns, type RunRecord } from "../src/hub/task/runs"
import type { TaskThreadReply } from "../src/hub/task/task-data"
import type { FeedReply } from "../src/hub/feed/model"
import type { SessionPageReply } from "../src/hub/shell/session-files"
import { treeView } from "../src/hub/shell/FilesPanel"
import { runFilesOf } from "../src/daemon/ui/pages/wall-files"

const ctx: SeedCtx = {
  agents: [{ id: "coder", name: "Coder" }, { id: "writer", name: "Writer" }, { id: "devops", name: "DevOps" }],
  now: Date.parse("2026-11-30T09:41:00Z"),
  node: "This computer",
}
const read = <T,>(path: string, c: SeedCtx = ctx): T => {
  const u = new URL(path, "http://x")
  return pagesRead(u.pathname, u.searchParams, c) as T
}
const BANNED = /demo|sample|fake|simulat/i

/** Every path the module answers, with a query the Hub sends. */
const PATHS = [
  "/api/admin/hub/tasks",
  "/api/task/workspace?node=sim&agent=coder&path=",
  "/api/task/workspace?node=sim&agent=coder&path=reports/sales-week-48.md",
  "/api/task/project?node=sim&agent=coder&task=&path=",
  "/api/task/project?node=sim&agent=coder&task=&path=site/checkout.js",
  "/api/monitor?nodes=1",
  "/api/monitor/activity?node=sim&hours=24",
  "/api/task/history?node=sim&agent=coder&task=run-checkout-phones",
  "/api/task/history?node=sim&agent=coder&task=run-checkout-phones&session=1&limit=50",
]

describe("docs sim seed: the Hub's side pages (#2665)", () => {
  beforeEach(() => resetPages())

  it("answers every covered path, and nothing else", () => {
    for (const p of PATHS) expect(read(p), p).toBeDefined()
    expect(read("/api/admin/state")).toBeUndefined()
    expect(read("/api/task/history?task=sim-task-1")).toBeUndefined()
  })

  it("Tasks: issues and PRs of olive-co/shop, merged with the feed's requests", () => {
    const forge = read<ForgeTasksReply>("/api/admin/hub/tasks")
    const posts = forgePosts(forge)
    expect(posts.length).toBeGreaterThanOrEqual(5)
    expect(posts.some((p) => p.forge?.kind === "pr") && posts.some((p) => p.forge?.kind === "issue")).toBe(true)
    const wall: TasksReply = { posts: baseFeed(ctx).map((r) => r.post) }
    expect(mergeTasks(taskPosts(wall), posts).length).toBe(posts.length + 5)
  })

  it("Automations: four rows on, with runs", () => {
    const node: LiveNode = { name: "This computer", url: "sim", ...liveExtras(ctx) }
    const [g] = automationGroups({ nodes: [node] })
    expect(g.rows.map((r) => r.name)).toEqual(["morning-sales-summary", "check-shop-is-up", "Weekly newsletter draft", "Check each new order"])
    for (const r of g.rows) {
      expect(automationStatus(r).label).toBe("On")
      expect(r.recent.length).toBeGreaterThan(0)
      expect(r.agent && ctx.agents.some((a) => a.id === r.agent)).toBe(true)
    }
  })

  it("Projects: Shop and Newsletter; Add project adds one", () => {
    const reply: ProjectsReply = pagesWall(ctx)
    expect(reply.projects!.map((p) => p.project)).toEqual(["Shop", "Newsletter", null])
    expect(pagesWrite("POST", "/api/admin/wall/project", { name: "Gift boxes", repos: [], agents: ["writer"] }, ctx)).toEqual({ ok: true, reloaded: true })
    expect(pagesWall(ctx).projects.map((p) => p.project)).toContain("Gift boxes")
    expect(pagesWrite("POST", "/api/admin/approvals/requests/project", { id: "req-new-tin", project: "Shop" }, ctx)).toMatchObject({ ok: true, project: "Shop" })
    expect(pagesWrite("GET", "/api/admin/wall/project", {}, ctx)).toBeUndefined()
  })

  it("the chat's Workspace and Project tabs list folders and open files", () => {
    const top = treeView("", { data: read<TreeReply>("/api/task/workspace?node=sim&agent=coder&path="), isFetching: false, error: null })
    expect(top.list!.entries.map((e) => e.name)).toEqual(["drafts", "notes", "reports", "README.md"])
    const file = read<TreeReply>("/api/task/workspace?node=sim&agent=coder&path=reports/sales-week-48.md")
    expect(file).toMatchObject({ kind: "file", content: expect.stringContaining("212 orders") })
    const proj = read<TreeReply & { name?: string }>("/api/task/project?node=sim&agent=coder&task=x&path=site")
    expect(proj).toMatchObject({ kind: "dir", name: "shop" })
    expect(treeView("site", { data: proj, isFetching: false, error: null }).list!.entries.map((e) => e.name)).toContain("checkout.js")
  })

  it("Activity: one machine, its runs newest first", async () => {
    const data = await loadActivity(24, async <T,>(p: string) => read<T>(p), ctx.now)
    expect(data.errors).toEqual([])
    expect(data.runs.length).toBeGreaterThanOrEqual(6)
    expect(data.runs[0].startedAt).toBeGreaterThanOrEqual(data.runs[data.runs.length - 1].startedAt)
  })

  it("baseFeed: five past requests owned by the given agents, with records that show files", () => {
    const feed = baseFeed(ctx)
    expect(feed.length).toBeGreaterThanOrEqual(4)
    const ids = new Set(ctx.agents.map((a) => a.id))
    for (const r of feed) {
      expect(ids.has(r.post.owner)).toBe(true)
      const thread: TaskThreadReply = { node: "sim", post: r.post, events: r.events, plan: r.plan }
      expect(thread.post!.headline).toBeTruthy()
    }
    const reply: FeedReply = { posts: feed.map((r) => r.post), owner: true }
    const states = reply.posts!.map((p) => p.state)
    expect(states.filter((s) => s === "done").length).toBe(2)
    expect(states.filter((s) => s === "waiting_owner").length).toBe(1)
    expect(states.filter((s) => s === "in_progress").length).toBe(2)
    expect(feed.filter((r) => r.post.result).length).toBe(2)
    // A done run's record: its files, as the Task page and Files tabs read them.
    const run = requestRuns(feed[1].events)[0]
    const rec = read<RunRecord>(`/api/task/history?node=sim&agent=${run.agentId}&task=${run.taskId}`)
    const files = runFilesOf(recordOutput(rec).raw, rec.responseText ?? "").files
    expect(files.find((f) => f.path === "site/checkout.js")?.op).toBe("edited")
    const week = read<RunRecord>("/api/task/history?task=run-sales-week-48")
    expect(runFilesOf(week.transcript!, "").files.find((f) => f.path === "reports/sales-week-48.md")?.op).toBe("wrote")
    expect(read<SessionPageReply>("/api/task/history?task=run-new-tin&session=1").turns).toHaveLength(1)
  })

  it("follows the example's agents, even just one", () => {
    const one: SeedCtx = { ...ctx, agents: [{ id: "solo", name: "Solo" }] }
    expect(new Set(baseFeed(one).map((r) => r.post.owner))).toEqual(new Set(["solo"]))
    expect(new Set(liveExtras(one).routines.map((r) => r.agent))).toEqual(new Set(["solo"]))
  })

  it("no shown text says demo, sample, fake or simulated", () => {
    const all = [...PATHS.map((p) => read(p)), baseFeed(ctx), liveExtras(ctx), pagesWall(ctx)]
    const text = JSON.stringify(all)
    expect(text).not.toMatch(BANNED)
  })
})
