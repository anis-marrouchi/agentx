import { describe, expect, it } from "vitest"
import { matchWorkflow } from "../src/workflows/matcher"
import type { Workflow } from "../src/workflows/types"

const wf = (over: Partial<Workflow> = {}): Workflow => ({
  id: "wf-x", title: "x", tags: [], intentPath: [], matchCount: 0, state: "active", ...over,
}) as Workflow

describe("matchWorkflow (#2766)", () => {
  it("returns null for an empty list or no signal", () => {
    expect(matchWorkflow({ agentId: "a", message: "release notes" }, [])).toBeNull()
    expect(matchWorkflow({ agentId: "a", message: "zzz" }, [wf()])).toBeNull()
  })

  it("skips disabled, quarantined and non-active workflows", () => {
    const input = { agentId: "a", message: "m" }
    for (const over of [{ state: "disabled" }, { state: "quarantined" }, { status: "draft" }] as Partial<Workflow>[]) {
      expect(matchWorkflow(input, [wf({ ownerAgent: "a", ...over })])).toBeNull()
    }
  })

  it("scores the owner agent", () => {
    const m = matchWorkflow({ agentId: "a", message: "m" }, [wf({ ownerAgent: "a" })])
    expect(m?.reasons).toEqual(["owner-agent"])
    expect(m?.confidence).toBeCloseTo(0.25)
  })

  it("scores a channel tag", () => {
    const m = matchWorkflow({ agentId: "a", channel: "gitlab", message: "m" }, [wf({ tags: ["gitlab"] })])
    expect(m?.reasons).toContain("channel-tag")
  })

  it("scores intent path, word overlap and prior matches", () => {
    const m = matchWorkflow(
      { agentId: "a", message: "deploy release", intentPath: ["ops", "deploy"] },
      [wf({ title: "deploy release", intentPath: ["ops", "deploy"], matchCount: 5 })],
    )
    expect(m?.reasons).toEqual(["intent-path", "text-similarity", "prior-matches"])
  })

  it("picks the best score", () => {
    const low = wf({ id: "low", tags: ["gitlab"] })
    const high = wf({ id: "high", ownerAgent: "a", tags: ["gitlab"] })
    expect(matchWorkflow({ agentId: "a", channel: "gitlab", message: "m" }, [low, high])?.workflow.id).toBe("high")
  })

  it("never gives a confidence above 1", () => {
    const m = matchWorkflow(
      { agentId: "a", channel: "gitlab", message: "deploy release", intentPath: ["a", "b", "c", "d"] },
      [wf({ ownerAgent: "a", tags: ["gitlab"], title: "deploy release", intentPath: ["a", "b", "c", "d"], matchCount: 1000 })],
    )
    expect(m!.confidence).toBeLessThanOrEqual(1)
  })

  it("does not count words of 3 letters or fewer", () => {
    expect(matchWorkflow({ agentId: "a", message: "fix the bug" }, [wf({ title: "fix the bug" })])).toBeNull()
  })
})
