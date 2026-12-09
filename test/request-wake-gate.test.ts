import { describe, it, expect, beforeEach } from "vitest"
import { AgentNotices } from "../src/agents/notices"
import { BATCHED_KINDS, heldKey, parseHeldKey, RequestWakeGate } from "../src/requests/wake-gate"

const MIN = 60_000

describe("request wake gate (#2891)", () => {
  let clock: number
  let busy: Set<string>
  let notices: AgentNotices
  let window: number
  let gate: RequestWakeGate

  beforeEach(() => {
    clock = 1_000_000
    busy = new Set()
    window = 60
    notices = new AgentNotices({ now: () => clock })
    gate = new RequestWakeGate({
      batchMinutes: () => window,
      busyOn: (agentId, requestId) => busy.has(`${agentId}/${requestId}`),
      hold: (agentId, key, text, first) => {
        const had = notices.has(agentId, key)
        notices.add(agentId, "the requests check", text, { key, act: true, max: 2500, ...(first ? { first: true } : {}) })
        return had ? "replaced" : "new"
      },
      log: () => {},
      now: () => clock,
    })
  })

  it("lets the first wake of an agent run, and holds the next ones in its window", () => {
    expect(gate.decide("pm", "plan-dispatch", "req-1", "step 1", 1)).toEqual({ run: true })
    clock += 10 * MIN
    expect(gate.decide("pm", "no-due", "req-2", "give a due time")).toEqual({ run: false, why: "window", merged: false })
    // Another agent has its own window.
    expect(gate.decide("devops", "plan-dispatch", "req-1", "step 2", 2)).toEqual({ run: true })
    const text = notices.take("pm")
    expect(text).toContain("Work held for this run (1)")
    expect(text).toContain("[no-due on request req-2] give a due time")
  })

  it("runs again once the window has passed", () => {
    gate.decide("pm", "overdue", "req-1", "a")
    clock += 60 * MIN
    expect(gate.decide("pm", "overdue", "req-2", "b").run).toBe(true)
  })

  it("holds a wake for a request the agent already has a run on, even first in the window", () => {
    busy.add("pm/req-1")
    expect(gate.decide("pm", "plan-nudge", "req-1", "nudge", 2)).toEqual({ run: false, why: "busy", merged: false })
    // The busy hold does not spend the window.
    expect(gate.decide("pm", "plan-nudge", "req-2", "nudge", 1).run).toBe(true)
  })

  it("replaces a line still waiting for the same step instead of stacking it", () => {
    gate.decide("pm", "plan-dispatch", "req-9", "other")
    expect(gate.decide("pm", "plan-dispatch", "req-1", "hand-over", 2)).toMatchObject({ run: false, merged: false })
    clock += 30 * MIN
    expect(gate.decide("pm", "plan-nudge", "req-1", "nudge 1", 2)).toMatchObject({ run: false, merged: true })
    expect(notices.count("pm")).toBe(1)
    const text = notices.take("pm")
    expect(text).toContain("nudge 1")
    expect(text).not.toContain("hand-over")
    // It keeps the first line's time: the hold is not reset.
    expect(text).toContain("30 min ago")
  })

  it("never holds the owner's words, a pick-up or a close check", () => {
    gate.decide("pm", "plan-dispatch", "req-1", "x", 1)
    for (const kind of ["owner-words", "pickup", "no-proof", "proof-block", "job"] as const) {
      expect(BATCHED_KINDS.has(kind)).toBe(false)
      expect(gate.decide("pm", kind, "req-1", "y").run).toBe(true)
    }
  })

  it("is off at batchMinutes 0", () => {
    window = 0
    busy.add("pm/req-1")
    expect(gate.decide("pm", "plan-nudge", "req-1", "a", 1).run).toBe(true)
    expect(gate.decide("pm", "plan-nudge", "req-1", "b", 1).run).toBe(true)
    expect(gate.holdResult("pm", "dlg:x", "answer")).toBe(false)
  })

  it("counts a job wake or a notices run as the agent's wake", () => {
    gate.noteWake("pm")
    clock += 5 * MIN
    expect(gate.decide("pm", "pr-due", "req-1", "a").run).toBe(false)
  })

  it("passes the first answer to a send on, and holds later ones, failed ones first", () => {
    expect(gate.holdResult("pm", "dlg:a", "answer a")).toBe(false)
    clock += MIN
    expect(gate.holdResult("pm", "dlg:b", "answer b")).toBe(true)
    expect(gate.holdResult("pm", "dlg:c", "answer c failed", true)).toBe(true)
    const text = notices.take("pm")
    expect(text.indexOf("answer c failed")).toBeLessThan(text.indexOf("answer b"))
  })

  it("keys a held line by step, else by request and kind, and reads it back", () => {
    expect(heldKey("req-1", 2, "plan-nudge")).toBe("req:req-1:step:2")
    expect(heldKey("req-1", null, "overdue")).toBe("req:req-1:kind:overdue")
    expect(parseHeldKey("req:req-1:step:2")).toEqual({ requestId: "req-1", step: 2 })
    expect(parseHeldKey("req:req-1:kind:pr-due")).toEqual({ requestId: "req-1", step: null })
    expect(parseHeldKey("dlg:dlg-1")).toBeNull()
    expect(parseHeldKey(undefined)).toBeNull()
  })
})
