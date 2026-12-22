import { describe, expect, it } from "vitest"
import { AgentNotices, MAX_NOTICES, formatNotices } from "../src/agents/notices"
import { keepDroppedNotices, keepDroppedTurn } from "../src/agents/unheard"

// #3288 — a run the queue drops is never lost in silence. Approval results
// and the batched notices run have no caller that reads the answer.

const turn = { agentId: "dev", from: "approvals", text: "Card 12: approved. Go on.", key: "approval:12" }

describe("a dropped run nobody waits on", () => {
  it.each([
    ["its slot stayed taken", { errorKind: "agent_busy", error: "busy" }],
    ["the machine had no room", { errorKind: "no_room", error: "no room" }],
    ["the daemon restarted", { errorKind: "interrupted", queueClosed: true }],
  ])("keeps the text once as work for the next run: %s", (_why, res) => {
    const n = new AgentNotices()
    expect(keepDroppedTurn(n, turn, res)).toBe(true)
    expect(keepDroppedTurn(n, turn, res)).toBe(true)
    expect(n.count("dev")).toBe(1)
    expect(n.hasWork("dev")).toBe(true)
    expect(n.take("dev")).toContain("Card 12: approved. Go on.")
  })

  it.each([
    ["it ran", {}],
    ["it ran and failed", { errorKind: "timeout", error: "timed out" }],
    ["an operator cancelled it", { errorKind: "interrupted", error: "cancelled" }],
    ["it is stored for the next daemon", { errorKind: "interrupted", queueClosed: true, parked: true }],
    ["the registry kept it already", { errorKind: "agent_busy", error: "home_busy: …; kept as a notice for its next run, do not send it again" }],
  ])("keeps nothing when %s", (_why, res) => {
    const n = new AgentNotices()
    expect(keepDroppedTurn(n, turn, res)).toBe(false)
    expect(n.count("dev")).toBe(0)
  })

  it("gives the notices of a dropped notices run back, with their times, before newer ones", () => {
    let t = 0
    const n = new AgentNotices({ now: () => t, maxHoldMs: 1000 })
    n.add("coo", "devops", "disk is full")
    n.add("coo", "a hand-off", "old state", { key: "dlg:1", act: true })
    const taken = n.takeList("coo")
    expect(n.count("coo")).toBe(0)
    t = 5 * 60_000
    n.add("coo", "devops", "disk is fine")
    n.add("coo", "a hand-off", "new state", { key: "dlg:1", act: true })
    expect(keepDroppedNotices(n, "coo", taken, { errorKind: "agent_busy" })).toBe(true)
    expect(n.overdue()).toEqual(["coo"])
    const text = n.take("coo")
    expect(text).toContain("5 min ago, from devops: disk is full")
    expect(text.indexOf("disk is full")).toBeLessThan(text.indexOf("disk is fine"))
    expect(text).toContain("new state")
    expect(text).not.toContain("old state")
  })

  it("does not give them back when the run started, and keeps the limit when it does", () => {
    const n = new AgentNotices()
    for (let i = 0; i < MAX_NOTICES; i++) n.add("coo", "x", `first ${i}`)
    const taken = n.takeList("coo")
    expect(formatNotices(taken, Date.now())).toContain(`count=${MAX_NOTICES}`)
    expect(keepDroppedNotices(n, "coo", taken, {})).toBe(false)
    expect(n.count("coo")).toBe(0)
    n.add("coo", "x", "later")
    keepDroppedNotices(n, "coo", taken, { errorKind: "no_room" })
    expect(n.count("coo")).toBe(MAX_NOTICES)
    expect(n.take("coo")).toContain("later")
  })
})
