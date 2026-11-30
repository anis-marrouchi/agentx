// The answering agent's label and its one-step switch (#2721).
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { describe, expect, it } from "vitest"
import { AgentSwitch, agentPictures, answeringAgent, pickerRows, switchTarget, type AgentSwitchProps } from "../src/hub/shell/AgentSwitch"
import { ChatTurn, SimpleShell } from "../src/hub/pages/ShellPage"
import { resolveHubLayout } from "../src/hub/layout"
import { TooltipProvider } from "../src/hub/ui"

const ada = { id: "ada", name: "Ada" }
const bo = { id: "bo", name: "Bo Larsen" }
const wrap = (el: ReturnType<typeof createElement>) =>
  renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(TooltipProvider, null, el)))
const label = (p: Partial<AgentSwitchProps> = {}) => wrap(createElement(AgentSwitch, { agent: ada, ...p }))

describe("the answering agent's label", () => {
  it("names the agent, with its initials when it has no picture", () => {
    const html = label()
    expect(html).toContain('data-slot="agent-label"')
    expect(html).toContain(">Ada<")
    expect(html).toContain('data-slot="feed-avatar"')
    expect(html).not.toContain("<img")
  })
  it("shows the agent's picture when one is set", () => {
    const html = label({ pictures: { ada: "/api/pictures/agent/ada?v=abc" } })
    expect(html).toMatch(/<img[^>]*src="\/api\/pictures\/agent\/ada\?v=abc"[^>]*alt=""/)
  })
  it("is plain text without a switch or with one agent only", () => {
    expect(label({ agents: [ada, bo] })).not.toContain("<button")
    expect(label({ agents: [ada], onSwitch: () => {} })).not.toContain("<button")
  })
  it("with a switch: a ghost button that opens the agent list, with a tooltip name", () => {
    const html = label({ agents: [ada, bo], onSwitch: () => {} })
    const btn = html.match(/<button[^>]*data-slot="agent-label"[^>]*>/)?.[0] ?? ""
    for (const a of ['data-variant="ghost"', 'aria-haspopup="listbox"', 'aria-expanded="false"', 'data-size="turn"']) expect(btn).toContain(a)
    expect(html).toContain('aria-label="Ada, switch agent"')
    expect(html).toContain("lucide-chevron-down")
  })
  it("the title size is the chat header's", () => {
    expect(label({ agents: [ada, bo], onSwitch: () => {}, size: "title" })).toMatch(/data-size="title"[^>]*>[\s\S]*?text-sm font-medium/)
  })
})

describe("the pictures list", () => {
  it("keeps agent urls only", () => {
    expect(agentPictures({ agent: { ada: "/a", bo: 3, cy: "" } })).toEqual({ ada: "/a" })
    expect(agentPictures(null)).toEqual({})
  })
})

describe("every answer carries the label", () => {
  const who = createElement(AgentSwitch, { agent: ada })
  it("above a done, a pending and a failed answer", () => {
    for (const status of ["done", "pending", "error"] as const) {
      const html = wrap(createElement(ChatTurn, { m: { seq: 2, role: "assistant", content: "Hi", status }, who }))
      expect(html).toMatch(/data-shell="answered-by"[\s\S]*?>Ada</)
    }
  })
  it("not on the owner's own message", () => {
    expect(wrap(createElement(ChatTurn, { m: { seq: 1, role: "user", content: "Hello", status: "done" }, who }))).not.toContain("answered-by")
  })
})

describe("one click opens the picker, the next switches", () => {
  it("a pick of another agent switches; the agent in view picked again does nothing", () => {
    expect(switchTarget("ada", "bo")).toBe("bo")
    expect(switchTarget("ada", "ada")).toBeNull()
  })
  it("the picker lists every agent once, searchable by name", () => {
    expect(pickerRows([ada, bo, { id: "ada", name: "Ada again" }])).toEqual([
      { id: "ada", name: "Ada", keywords: ["Ada"] }, { id: "bo", name: "Bo Larsen", keywords: ["Bo Larsen"] },
    ])
  })
})

describe("who answers a thread", () => {
  it("is the thread's own agent, so a switch never renames older answers", () => {
    expect(answeringAgent("bo", ada, [ada, bo])).toEqual(bo)
    expect(answeringAgent("cy", ada, [ada, bo])).toEqual({ id: "cy", name: "cy" })
  })
  it("is the agent in view until the thread is read", () => {
    expect(answeringAgent(undefined, ada, [ada, bo])).toEqual(ada)
    expect(answeringAgent(undefined, undefined, [ada])).toBeUndefined()
  })
})

describe("the chat header is the same switch", () => {
  const draw = (agents: { id: string; name: string }[]) => wrap(createElement(SimpleShell, {
    view: resolveHubLayout({ layout: "simple" }), owner: true, agents, agent: "ada", onAgent: () => {}, onSwitch: () => {},
  }))
  it("with two agents or more, the title opens the picker", () => {
    const h1 = draw([ada, bo]).match(/<h1[^>]*>[\s\S]*?<\/h1>/)?.[0] ?? ""
    const btn = h1.match(/<button[^>]*data-slot="agent-label"[^>]*>/)?.[0] ?? ""
    for (const a of ['data-size="title"', 'aria-haspopup="listbox"', 'aria-label="Ada, switch agent"']) expect(btn).toContain(a)
  })
  it("with one agent, the title is just its name", () => {
    expect(draw([ada])).toMatch(/<h1[^>]*><span data-slot="agent-label" data-size="title"[\s\S]*?Ada<\/span>/)
  })
})

describe("the picker stays in the chat", () => {
  it("its rows carry no data-agent: the old Hub under the shell takes those clicks", async () => {
    const { readFileSync } = await import("fs")
    const src = readFileSync(new URL("../src/hub/shell/AgentSwitch.tsx", import.meta.url), "utf8")
    expect(src).not.toMatch(/\sdata-agent=/)
    expect(src).toContain("data-pick={a.id}")
  })
})
