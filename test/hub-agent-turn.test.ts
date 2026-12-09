// @vitest-environment node
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { cfParseLive } from "../src/daemon/ui/pages/wall-chat-fold"
import { AgentTurn, turnCalls, workHead } from "../src/hub/shell/AgentTurn"
import { ChatTurn, turnWork } from "../src/hub/pages/ShellPage"
import { TooltipProvider } from "../src/hub/ui"

// Hub review batch 7 (S6): one agent-turn part in the React Hub chat.

const draw = (el: ReturnType<typeof createElement>) => renderToStaticMarkup(createElement(TooltipProvider, null, el))
const READ = { tool: "Read", input: '{"file_path":"/repo/src/wall.ts"}', error: false }
const BASH = { tool: "Bash", input: '{"command":"npm test"}', error: true, result: "1 failed" }

describe("cfParseLive keeps the thinking", () => {
  it("gathers thought lines and says whether the agent is thinking now", () => {
    const out = cfParseLive(["💭 Read the log first", "💭 then the config", '→ Read({"file_path":"a.ts"})', "← ok", "💭 Looks fine"].join("\n"))
    expect(out.thoughts).toEqual(["Read the log first", "then the config", "Looks fine"])
    expect(out.thinking).toBe(true)
    expect(out.steps).toHaveLength(1)
    expect(out.answer).toBe("")
  })
  it("stops thinking once the agent writes or calls a tool", () => {
    expect(cfParseLive("💭 hm\nThe answer").thinking).toBe(false)
    expect(cfParseLive("💭 hm\n→ Read({})").thinking).toBe(false)
    expect(cfParseLive("💭 hm\n[task finished]\n").thinking).toBe(true)
  })
})

describe("turnCalls and workHead", () => {
  it("names each step as a written line; a failed one carries its error, the last one runs while live", () => {
    const done = turnCalls([READ, BASH])
    expect(done.map((c) => [c.name, c.state])).toEqual([["Read wall.ts", "done"], ["Ran npm test", "failed"]])
    expect(done[1].error).toBe("1 failed")
    expect(turnCalls([READ, { ...READ }], true).map((c) => c.state)).toEqual(["done", "running"])
  })
  it("says how long and how many steps", () => {
    expect(workHead(0, 4000, true)).toBe("Working…")
    expect(workHead(3, 42_000, true)).toBe("Working for 42s · 3 steps")
    expect(workHead(1, 72_000, false)).toBe("Worked for 1m 12s · 1 step")
    expect(workHead(2, null, false)).toBe("Worked · 2 steps")
  })
})

describe("turnWork: what a chat turn did", () => {
  const runs = { t1: { ms: 72_000, steps: [READ] }, t2: { ms: 1000, steps: [] } }
  it("a done answer reads its stored run; one with no steps shows nothing", () => {
    expect(turnWork({ seq: 2, role: "assistant", content: "x", status: "done", taskId: "t1" }, null, runs)).toEqual({ steps: [READ], ms: 72_000 })
    expect(turnWork({ seq: 2, role: "assistant", content: "x", status: "done", taskId: "t2" }, null, runs)).toBeUndefined()
    expect(turnWork({ seq: 1, role: "user", content: "hi", status: "done" }, null, runs)).toBeUndefined()
  })
  it("a pending answer reads the live run and starts its clock at the message", () => {
    const w = turnWork({ seq: 3, role: "assistant", content: "", status: "pending", createdAt: 5 }, cfParseLive('💭 hm\n→ Read({})'), runs)
    expect(w).toMatchObject({ live: true, since: 5, thoughts: ["hm"], thinking: false })
    expect(w?.steps).toHaveLength(1)
  })
})

describe("AgentTurn", () => {
  it("a done turn: one folded header with the time, steps and failures; nothing with no work", () => {
    const html = draw(createElement(AgentTurn, { work: { steps: [READ, BASH], ms: 72_000 } }))
    expect(html).toContain("Worked for 1m 12s · 2 steps")
    expect(html).toMatch(/data-shell="work-failed"[^>]*>· 1 failed/)
    expect(html).toMatch(/data-state="closed"[^>]*data-slot="agent-work"/)
    expect(draw(createElement(AgentTurn, { work: { steps: [] } }))).toBe("")
  })
  it("a live turn: the shimmering status line, the step in hand, and the thinking fold", () => {
    const html = draw(createElement(AgentTurn, { work: { steps: [READ], live: true, thoughts: ["Check the log"], thinking: true } }))
    expect(html).toMatch(/role="status"[^>]*>Working · 1 step/)
    expect(html).toMatch(/data-shell="work-now"[^>]*>· Read wall.ts/)
    expect(html).toContain('data-slot="reasoning"')
    expect(html).toContain("Thinking…")
  })
  it("in the chat: a done answer shows its work above the words, an error turn keeps Try again", () => {
    const done = draw(createElement(ChatTurn, { m: { seq: 2, role: "assistant", content: "All good", status: "done" }, work: { steps: [READ], ms: 3000 } }))
    expect(done.indexOf("Worked for 3s · 1 step")).toBeLessThan(done.indexOf("All good"))
    const err = draw(createElement(ChatTurn, { m: { seq: 2, role: "assistant", content: "Timed out.", status: "error" }, work: { steps: [BASH], ms: 3000 }, onRetry: () => {} }))
    expect(err).toMatch(/data-shell="turn-error"[\s\S]*Worked for 3s[\s\S]*Timed out\.[\s\S]*Try again/)
  })
})
