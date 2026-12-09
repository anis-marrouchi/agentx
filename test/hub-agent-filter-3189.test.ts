// The agent filter of Tasks and Waiting on you (#3189): Anis could not
// find Rassam's (artist-3d) open jobs among 816 tasks. The pick is `by=` in
// the address, the filter lists display names with counts, each task row
// names its agent, and the agent's Settings page links to its work.
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { describe, expect, it } from "vitest"
import { LIVE_KEY } from "../src/hub/live"
import { parseHash } from "../src/hub/router"
import { countsBy, itemsBy, shellPane, taskOwner, type TaskPost } from "../src/hub/tasks"
import { AgentFilter, agentChoices } from "../src/hub/pages/AgentFilter"
import { TaskList, TasksBody, tasksHref } from "../src/hub/pages/ShellTasks"
import { WaitingBody } from "../src/hub/pages/ShellWaiting"
import { AgentWorkLinks } from "../src/hub/settings/AgentOverview"
import { TooltipProvider } from "../src/hub/ui"
import type { WaitingItem } from "../src/hub/waiting"

const now = Date.now()
const posts: TaskPost[] = [
  { id: "r1", state: "in_progress", headline: "Render the scene", owner: "artist-3d", project: null, updatedAt: now },
  { id: "r2", state: "waiting_owner", headline: "Pick a logo", owner: "pm-agent", project: "acme/site", updatedAt: now - 1000 },
  { id: "r3", state: "todo", headline: "Model the chair", owner: "artist-3d", project: "acme/site", updatedAt: now - 2000 },
  { id: "f1", state: "todo", headline: "Broken link", owner: "sam", project: "acme/site", updatedAt: now - 3000, forge: { kind: "issue", ref: "#4", url: "https://example.com/i/4" } },
]
const live = { nodes: [{ agents: [{ id: "artist-3d", name: "Rassam" }, { id: "pm-agent", name: "Hakim" }] }] }
const names: Record<string, string> = { "artist-3d": "Rassam", "pm-agent": "Hakim" }
const nameOf = (id: string) => names[id] || id

function html(el: ReturnType<typeof createElement>): string {
  const client = new QueryClient()
  client.setQueryData(LIVE_KEY, live)
  return renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(TooltipProvider, null, el)))
}

describe("the address", () => {
  it("Tasks and Waiting read `by=`; other panes ignore it", () => {
    expect(shellPane(parseHash("#page=home&pane=tasks&by=artist-3d")).by).toBe("artist-3d")
    expect(shellPane(parseHash("#page=home&pane=waiting&by=artist-3d")).by).toBe("artist-3d")
    expect(shellPane(parseHash("#page=home&pane=org&by=artist-3d")).by).toBeNull()
  })
  it("keeps the project with the agent", () => {
    expect(shellPane(parseHash(tasksHref("acme/site", "artist-3d")))).toMatchObject({ pane: "tasks", project: "acme/site", by: "artist-3d" })
  })
})

describe("the filter as data", () => {
  it("counts each agent's tasks", () => {
    expect([...countsBy(posts, taskOwner)]).toEqual([["artist-3d", 2], ["pm-agent", 1], ["sam", 1]])
  })
  it("one agent's tasks, or all with none picked", () => {
    expect(itemsBy(posts, "artist-3d", taskOwner).map((p) => p.id)).toEqual(["r1", "r3"])
    expect(itemsBy(posts, null, taskOwner)).toHaveLength(4)
  })
  it("lists agents by display name, a picked one with no tasks kept", () => {
    expect(agentChoices(countsBy(posts, taskOwner), null, nameOf)).toEqual(["pm-agent", "artist-3d", "sam"])
    expect(agentChoices(new Map(), "artist-3d", nameOf)).toEqual(["artist-3d"])
  })
  it("the trigger says the picked agent by name", () => {
    const out = html(createElement(AgentFilter, { counts: countsBy(posts, taskOwner), by: "artist-3d", nameOf, onPick: () => {} }))
    expect(out).toContain("Rassam")
    expect(out).toContain('aria-label="Agent"')
  })
})

describe("Tasks", () => {
  it("a row names its agent, with the id in the tooltip; a forge login stays as it is", () => {
    const out = html(createElement(TaskList, { posts }))
    expect(out).toContain('data-task-owner="artist-3d"')
    expect(out).toContain(">Rassam<")
    expect(out).not.toContain("@artist-3d<")
    expect(out).toContain("@sam")
  })
  it("shows the picked agent's tasks only, within the project", () => {
    const out = html(createElement(TasksBody, { view: "list", posts, by: "artist-3d" }))
    expect(out).toContain('data-task="r1"')
    expect(out).toContain('data-task="r3"')
    expect(out).not.toContain('data-task="r2"')
    const both = html(createElement(TasksBody, { view: "list", posts, by: "artist-3d", project: "acme/site" }))
    expect(both).toContain('data-task="r3"')
    expect(both).not.toContain('data-task="r1"')
  })
  it("an agent with no tasks says so, with a way back to everyone", () => {
    const out = html(createElement(TasksBody, { view: "list", posts, by: "nobody" }))
    expect(out).toContain("No tasks for this agent")
    expect(out).toContain('href="#page=home&amp;pane=tasks"')
  })
})

describe("Waiting on you", () => {
  it("an agent with nothing waiting says so, with a way back", () => {
    const out = html(createElement(WaitingBody, { list: { items: [] as WaitingItem[], errors: [], later: 0 }, by: "artist-3d" }))
    expect(out).toContain("Nothing waits on you from this agent")
    expect(out).toContain('href="#page=home&amp;pane=waiting"')
  })
})

describe("the agent's page", () => {
  it("links to its tasks and what waits on you, filtered to it", () => {
    const out = html(createElement(AgentWorkLinks, { id: "artist-3d" }))
    expect(out).toContain('href="#page=home&amp;pane=tasks&amp;by=artist-3d"')
    expect(out).toContain('href="#page=home&amp;pane=waiting&amp;by=artist-3d"')
  })
})
