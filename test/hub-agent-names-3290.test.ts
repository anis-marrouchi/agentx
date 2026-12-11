// Agent display names where no page has filled the live cache (#3290):
// Tasks or Waiting on you opened directly in a fresh tab, and the chat's
// questions block (no LiveProvider). The cache starts empty; the names come
// from the hook's own read of /api/live?quick=1, not from data put in by hand.
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { afterEach, describe, expect, it, vi } from "vitest"
import { LIVE_KEY, LIVE_QUICK_URL } from "../src/hub/live"
import { TasksPane } from "../src/hub/pages/ShellTasks"
import { WaitingRows } from "../src/hub/pages/ShellWaiting"
import { TooltipProvider } from "../src/hub/ui"

const live = { nodes: [{ name: "local", agents: [{ id: "artist-3d", name: "Rassam" }] }] }

function stubLive() {
  const calls: string[] = []
  vi.stubGlobal("fetch", vi.fn(async (url: string) => {
    calls.push(String(url))
    return new Response(JSON.stringify(live), { status: 200, headers: { "Content-Type": "application/json" } })
  }))
  return calls
}

/** Draws the element, runs the live read the element set up (a server
 *  render runs no effects, so it is started here with the element's own
 *  query options; a query with no read of its own fails and stays empty),
 *  then draws it again. */
async function drawTwice(qc: QueryClient, el: ReturnType<typeof createElement>) {
  const draw = () => renderToStaticMarkup(createElement(QueryClientProvider, { client: qc }, createElement(TooltipProvider, null, el)))
  draw()
  const query = qc.getQueryCache().find({ queryKey: LIVE_KEY })
  expect(query).toBeDefined()
  await query!.fetch().catch(() => undefined)
  return draw()
}

afterEach(() => { vi.unstubAllGlobals() })

describe("agent names with an empty live cache (#3290)", () => {
  it("Tasks opened directly: the Agent box reads Rassam for by=artist-3d", async () => {
    const calls = stubLive()
    const qc = new QueryClient()
    expect(qc.getQueryData(LIVE_KEY)).toBeUndefined()
    // The tasks themselves are the pane's other reads, not the live cache.
    qc.setQueryData(["shell-tasks"], { posts: [{ id: "r1", state: "in_progress", headline: "Draw the logo", owner: "artist-3d", project: null, updatedAt: Date.now() }] })
    qc.setQueryData(["shell-tasks-forge"], { items: [] })
    const html = await drawTwice(qc, createElement(TasksPane, { view: "list", onView: () => {}, open: null, by: "artist-3d" }))
    expect(calls).toContain(LIVE_QUICK_URL)
    const box = html.slice(html.indexOf('data-shell="agent-filter"'))
    expect(box).toMatch(/^[^]*?Rassam/)
    expect(html).not.toMatch(/data-shell="agent-filter"[^]*?>artist-3d</)
  })

  it("Waiting on you rows, with no LiveProvider: who asked reads Rassam", async () => {
    stubLive()
    const qc = new QueryClient()
    const html = await drawTwice(qc, createElement(WaitingRows, { items: [{ key: "w1", kind: "request", title: "Pick a logo", agent: "artist-3d" }] }))
    expect(html).toContain("Rassam")
    expect(html).not.toContain(">artist-3d<")
  })

  it("an unknown agent still reads as its id", async () => {
    stubLive()
    const qc = new QueryClient()
    const html = await drawTwice(qc, createElement(WaitingRows, { items: [{ key: "w2", kind: "request", title: "Ship it", agent: "ghost" }] }))
    expect(html).toContain(">ghost<")
  })
})
