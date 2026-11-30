// Agent workflow components (#2755 wave 1): adapt.ts turns daemon data into
// the components' input (the one place that changes with the input shape,
// with types.ts), and each component renders its states. Invented data.
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import type { TaskPlanStep } from "../src/hub/task/task-data"
import {
  AgentPlan, ApprovalCard, Reasoning, TooltipProvider, ToolCall, approvalPart, partText, planParts, planProgress, proofPart,
  reasoningLabel, stepPartState, stepsDone, took,
} from "../src/hub/ui"

const html = (el: ReturnType<typeof createElement>) => renderToStaticMarkup(createElement(TooltipProvider, null, el))
const step = (over: Partial<TaskPlanStep> = {}): TaskPlanStep =>
  ({ idx: 0, name: "Build the page", agentId: "dev", state: "pending", doneWhen: "", evidence: null, note: null, updatedAt: 0, ...over })

describe("adapt.ts: daemon data into the components' input", () => {
  it("maps every plan step state to the one state set", () => {
    expect(["pending", "active", "blocked", "done", "skipped", "odd"].map(stepPartState))
      .toEqual(["pending", "running", "waiting", "done", "skipped", "pending"])
  })
  it("opens a web proof and shows any other as text", () => {
    expect(proofPart("https://example.com/pr/1")).toEqual({ href: "https://example.com/pr/1", text: "Proof" })
    expect(proofPart("commit abc")).toEqual({ href: null, text: "commit abc" })
    expect(proofPart(null)).toBeNull()
  })
  it("turns a plan into steps with display names, leaving empty fields out", () => {
    const parts = planParts([
      step({ idx: 1, state: "done", evidence: "https://example.com/pr/9", doneWhen: "PR merged" }),
      step({ idx: 2, agentId: "", note: "" }),
    ], (id) => (id === "dev" ? "Dev Session" : id))
    expect(parts).toEqual([
      { id: "1", title: "Build the page", state: "done", owner: "Dev Session", doneWhen: "PR merged", note: undefined, proof: { href: "https://example.com/pr/9", text: "Proof" } },
      { id: "2", title: "Build the page", state: "pending", owner: undefined, doneWhen: undefined, note: undefined, proof: null },
    ])
  })
  it("turns an owner card into a question, the ask only when it says more than the title", () => {
    expect(approvalPart({ id: "c1", title: "Merge #12", ask: "Merge #12", recommend: "Yes", silence: "It waits" }))
      .toEqual({ id: "c1", title: "Merge #12", facts: [["Suggests", "Yes"], ["If no answer", "It waits"]] })
    expect(approvalPart({ id: "c2", title: "Pay the invoice", ask: "Pay 40 to Example Co?" }).facts).toEqual([["Asks", "Pay 40 to Example Co?"]])
  })
})

describe("AgentPlan", () => {
  const steps = planParts([step({ idx: 1, state: "done" }), step({ idx: 2, state: "skipped" }), step({ idx: 3, state: "active" })], (id) => id)
  it("counts skipped as done: 2 of 3", () => {
    expect(stepsDone(steps)).toEqual({ done: 2, total: 3 })
    expect(planProgress(steps)).toBe("2 of 3")
  })
  it("draws each step with its state word for screen readers", () => {
    const out = html(createElement(AgentPlan, { steps }))
    expect(out).toContain('data-slot="agent-plan"')
    expect(out).toContain('data-state="running"')
    expect(out).toContain(">Working<")
    expect(out).toContain("line-through")
  })
})

describe("ToolCall", () => {
  it("shows input and output as text, JSON for objects", () => {
    expect(partText({ q: "x" })).toBe('{\n  "q": "x"\n}')
    expect(partText("plain")).toBe("plain")
    expect(partText(undefined)).toBe("")
  })
  it("is one folded row: name, state, time; open shows Input and the Error", () => {
    const call = { id: "t1", name: "gitlab.issues.list", state: "failed" as const, input: { project: "example/app" }, error: "403 Forbidden", durationMs: 2400 }
    const folded = html(createElement(ToolCall, { call }))
    expect(folded).toContain("gitlab.issues.list")
    expect(folded).toContain(">Failed<")
    expect(folded).toContain(">2 s<")
    const open = html(createElement(ToolCall, { call, defaultOpen: true }))
    expect(open).toContain(">Input<")
    expect(open).toContain(">Error<")
    expect(open).not.toContain(">Output<")
  })
})

describe("Reasoning", () => {
  it("says Thinking… while it streams and how long it took after", () => {
    expect(reasoningLabel({ text: "", streaming: true })).toBe("Thinking…")
    expect(reasoningLabel({ text: "", durationMs: 80_000 })).toBe("Thought for 1 m 20 s")
    expect(took(400)).toBe("1 s")
    expect(html(createElement(Reasoning, { reasoning: { text: "Check the tests", durationMs: 4000 } }))).toContain("Thought for 4 s")
  })
})

describe("ApprovalCard", () => {
  const approval = approvalPart({ id: "c1", title: "Merge #12 to main", recommend: "Yes" })
  const choices = [{ id: "no", label: "Deny" }, { id: "yes", label: "Approve", primary: true }]
  it("draws the question, its facts and the choices; none for a guest", () => {
    const out = html(createElement(ApprovalCard, { approval, choices }))
    expect(out).toContain('data-slot="approval-card"')
    expect(out).toContain(">Suggests<")
    expect(out).toContain(">Deny<")
    expect(out).toContain(">Approve<")
    expect(html(createElement(ApprovalCard, { approval }))).not.toContain(">Approve<")
  })
  it("shrinks to one line once answered", () => {
    const out = html(createElement(ApprovalCard, { approval, choices, answer: "Approved" }))
    expect(out).toContain('data-state="answered"')
    expect(out).toContain("Merge #12 to main: Approved")
    expect(out).not.toContain(">Deny<")
  })
})
