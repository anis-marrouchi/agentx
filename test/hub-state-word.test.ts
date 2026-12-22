// One request, one state word (#2557): the feed's row and the Task page's
// status line, both drawn from the same post and the same live snapshot,
// for every state a request can have.
import { createElement, type ReactElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import { feedState, type FeedLive, type FeedPost } from "../src/hub/feed/model"
import { FeedActionsContext, FeedRow, type FeedActions } from "../src/hub/feed/parts"
import { LIVE_KEY, type LiveStream } from "../src/hub/live"
import { LiveProvider } from "../src/hub/live-react"
import TaskPage from "../src/hub/task/TaskPage"
import { taskStages, taskThreadPath, taskThreadQuery, type TaskPost } from "../src/hub/task/task-data"
import { TooltipProvider } from "../src/hub/ui"
import { CLOSED_STATES, OPEN_STATES } from "../src/requests/store"

const now = Date.now()
const min = 60_000
type Post = FeedPost & TaskPost
// Made-up agents, projects and tasks only.
const post = (state: string, extra: Partial<Post> = {}): Post => ({
  id: "req-1", state, headline: "Relaunch the demo shop", need: "Relaunch it", owner: "coder", project: "atlas",
  createdAt: now - 60 * min, lastMoveAt: now - 5 * min, runs: 1, runMs: 4 * min, lastFailure: null, lastRun: null,
  result: null, blocked: null, ownerCards: [], ...extra,
} as Post)
const card = {
  id: "c1", title: "Pick a name", ask: "Pick one", recommend: "Yes", silence: "It waits", expiresAt: now + 60 * min,
  raisedBy: "coder", createdAt: now, source: null, choices: [], draft: null,
}
const failure = { taskId: "t9", agentId: "coder", error: "exit 1", at: now - min }
const idle: FeedLive = { nodes: [{ url: "", name: "here", agents: [{ id: "coder", name: "Coder" }] }] }
const running: FeedLive = {
  nodes: [{ url: "", name: "here", agents: [{ id: "coder", name: "Coder", runningTasks: [{ id: "t1", channel: "requests", chatId: "req-1" }] }] }],
}

const actions: FeedActions = {
  nameOf: (id) => (id === "coder" ? "Coder" : id), owner: true,
  open: () => {}, copy: () => {}, stop: () => {}, retry: () => {}, call: () => {}, decide: () => {},
  busy: {}, copied: "", said: {},
}
const stream = { acquire: () => () => {}, subscribe: () => () => {}, getStatus: () => "open" } as unknown as LiveStream

function draw(el: ReactElement, p: Post, live: FeedLive): string {
  const client = new QueryClient()
  client.setQueryData(LIVE_KEY, live)
  client.setQueryData(taskThreadQuery(taskThreadPath({ id: p.id, task: null }), null).queryKey, { node: "here", post: p, events: [], plan: [] } as never)
  return renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(TooltipProvider, null,
    createElement(LiveProvider, { stream, children: el }))))
}

/** The one state label in some markup: its state and its word. */
function label(html: string): string {
  const found = [...html.matchAll(/data-slot="feed-state" data-state="(\w+)".*?<span>([^<]+)<\/span>/gs)].map((m) => m[1] + ": " + m[2])
  expect(found).toHaveLength(1)
  return found[0]
}
const onFeed = (p: Post, live: FeedLive) =>
  label(draw(createElement(FeedActionsContext.Provider, { value: actions }, createElement(FeedRow, { post: p, state: feedState(p, live), running: false, now })), p, live))
const taskPage = (p: Post, live: FeedLive) => draw(createElement(TaskPage, { params: new URLSearchParams("page=task&id=" + p.id) }), p, live)
const status = (html: string) => {
  const line = html.match(/<p data-slot="task-status".*?<\/p>/s)
  expect(line).not.toBeNull()
  return line![0]
}

const CASES: [string, Post, FeedLive, string][] = [
  ["in progress, never run", post("in_progress", { runs: 0 }), idle, "notstarted: Not started"],
  ["in progress, between runs", post("in_progress"), idle, "working: Working"],
  ["in progress, first run going", post("in_progress", { runs: 0 }), running, "working: Working"],
  ["in progress, last run failed", post("in_progress", { lastFailure: failure }), idle, "failed: Failed"],
  ["in progress, running again after a failure", post("in_progress", { lastFailure: failure }), running, "working: Working"],
  ["in progress, with a card for the owner", post("in_progress", { ownerCards: [card] as never }), idle, "needs: Waiting on you"],
  ["waiting on the owner", post("waiting_owner"), idle, "needs: Waiting on you"],
  ["waiting on another agent", post("waiting_other"), idle, "waiting: Waiting"],
  ["needs attention", post("needs_attention"), idle, "failed: Failed"],
  ["done", post("done", { closedAt: now }), idle, "done: Done"],
  ["declined", post("declined", { closedAt: now, closeReason: "out of scope" }), idle, "cancelled: Cancelled"],
  ["dropped", post("dropped", { closedAt: now, closeReason: "the shop is closed" }), idle, "cancelled: Cancelled"],
]

describe("one request has one state word on the feed and on its Task page (#2557)", () => {
  // The page's comment box reads the boot data the /hub document sets.
  beforeAll(() => { vi.stubGlobal("window", { AX_HUB: { pages: ["task"] } }) })
  afterAll(() => { vi.unstubAllGlobals() })
  it("covers every state a request can have", () => {
    expect([...new Set(CASES.map(([, p]) => p.state))].sort()).toEqual([...OPEN_STATES, ...CLOSED_STATES].sort())
  })
  it.each(CASES)("%s", (_name, p, live, want) => {
    expect(onFeed(p, live)).toBe(want)
    expect(label(status(taskPage(p, live)))).toBe(want)
  })
  it.each(CASES.filter(([, p]) => p.closedAt))("%s: the last stage says the same", (_name, p, _live, want) => {
    expect("x: " + taskStages(p, [], now).at(-1)!.name).toBe(want.replace(/^\w+/, "x"))
  })
  it("puts the reason beside Cancelled, and nothing when nobody gave one", () => {
    const words = (p: Post) => status(taskPage(p, idle)).replace(/<svg.*?<\/svg>/gs, "").replace(/<[^>]+>/g, "").trim()
    expect(words(post("dropped", { closeReason: "the shop is closed" }))).toMatch(/^Cancelled·the shop is closed·Coder·/)
    expect(words(post("declined"))).toMatch(/^Cancelled·Coder·/)
  })
  it("says which version the work resumes from, and nothing when none is on record (#3727)", () => {
    const resumedFrom = { text: "version 1a2b3c4d5e, approved 12 Dec", versions: [{ text: "Version 1a2b3c4d5e, approved 12 Dec", link: "https://acme.example/draft" }] }
    const html = taskPage(post("in_progress", { resumedFrom }), idle)
    expect(html).toContain("Resumed from: version 1a2b3c4d5e, approved 12 Dec</summary>")
    expect(html).toContain('href="https://acme.example/draft"')
    expect(taskPage(post("in_progress"), idle)).not.toContain("Resumed from")
  })
})
