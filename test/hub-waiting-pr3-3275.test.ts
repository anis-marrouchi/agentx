// #3275 PR 3: the same title from two agents stays two rows, and the agent
// whose one-time schedule passed off the owner's list is told once.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { afterEach, describe, expect, it } from "vitest"
import { collapseSame, entryKeys, wizardSteps, type WaitingItem } from "../src/hub/waiting"
import { passedMessage, runApprovalsSweep, type ApprovalSettings } from "../src/approvals/sweep"
import { readInboxState } from "../src/approvals/state"

const NOW = Date.parse("2026-12-10T10:50:00Z")
const card = (key: string, title: string, agent: string, extra: Partial<WaitingItem> = {}): WaitingItem =>
  ({ key: `card:${key}`, kind: "card", title, ask: `${title}?`, agent, askedAt: "2026-12-10T08:00:00Z", ...extra })

describe("copies are per agent (#3275 PR 3)", () => {
  it("keeps the same title from two agents as two rows", () => {
    const items = [card("a", "Keep the weekly digest", "pm-agent"), card("b", "Keep the weekly digest", "coder-agent")]
    expect(collapseSame(items).map(entryKeys)).toEqual([["card:a"], ["card:b"]])
    expect(wizardSteps(items)).toHaveLength(2)
  })

  it("keeps the same home and question from two agents as two rows", () => {
    const items = [card("a", "Ship it", "pm-agent", { home: "acme/x#1", ask: "Merge now?" }), card("b", "Release", "coder-agent", { home: "acme/x#1", ask: "Merge now?" })]
    expect(collapseSame(items)).toHaveLength(2)
  })

  it("still folds the same title from one agent into one row", () => {
    const items = [card("a", "Keep the weekly digest", "pm-agent"), card("b", "Keep the weekly digest", "pm-agent")]
    expect(collapseSame(items).map(entryKeys)).toEqual([["card:a", "card:b"]])
  })
})

describe("a passed one-time schedule is told to its agent once (#3275 PR 3)", () => {
  let root = ""
  afterEach(() => { if (root) rmSync(root, { recursive: true, force: true }); root = "" })

  const settings = {
    defaultExpiryDays: 7, maxExpiryDays: 30, laterHours: 4, notifyAgent: true, digest: { enabled: false, time: "09:00" },
  } as ApprovalSettings
  const write = (crons: Record<string, unknown>) => writeFileSync(join(root, "agentx.json"), JSON.stringify({ crons }))
  const pending = (at: string) => ({ action: "create", requestedBy: "coder-agent", requestedAt: at })
  const passedJob = (at: string) => ({ agent: "coder-agent", schedule: "0 12 4 12 *", runAt: "2026-12-04T12:00:00.000Z", timezone: "UTC", prompt: "Due check (R4) for acme/crm#470 (goal issue).", approval: pending(at) })

  async function sweep(told: Array<[string, string, string]>, now = NOW) {
    return runApprovalsSweep({
      ctx: { root, now },
      settings,
      hasAgent: (id) => id === "coder-agent",
      tellPassed: async (agent, text, key) => { told.push([agent, text, key]) },
      log: () => {},
    })
  }

  it("tells the agent once, not on every sweep, and not about a job still to come", async () => {
    root = mkdtempSync(join(tmpdir(), "agentx-3275-pr3-"))
    write({
      "coder-470-due": passedJob("2026-12-03T09:00:00Z"),
      "daily-pm": { agent: "pm-agent", schedule: "0 9 * * *", timezone: "UTC", prompt: "Check it.", approval: { ...pending("2026-12-07T09:00:00Z"), requestedBy: "pm-agent" } },
    })
    const told: Array<[string, string, string]> = []
    expect((await sweep(told)).notified).toBe(1)
    expect(told).toHaveLength(1)
    expect(told[0][0]).toBe("coder-agent")
    expect(told[0][2]).toBe("schedule:coder-470-due")
    expect(told[0][1]).toContain(`agentx_schedule delete "coder-470-due"`)
    await sweep(told)
    await sweep(told, NOW + 3_600_000)
    expect(told).toHaveLength(1)
    expect(readInboxState(root).passedTold).toEqual({ "schedule:coder-470-due": "2026-12-03T09:00:00Z" })
  })

  it("tells again when the agent raises it again, and forgets what is gone", async () => {
    root = mkdtempSync(join(tmpdir(), "agentx-3275-pr3-"))
    write({ "coder-470-due": passedJob("2026-12-03T09:00:00Z") })
    const told: Array<[string, string, string]> = []
    await sweep(told)
    write({ "coder-470-due": passedJob("2026-12-05T09:00:00Z") })
    await sweep(told)
    expect(told).toHaveLength(2)
    write({})
    await sweep(told)
    expect(readInboxState(root).passedTold).toEqual({})
    expect(JSON.parse(readFileSync(join(root, ".agentx", "approvals", "_state.json"), "utf-8")).passedTold).toEqual({})
  })

  it("tells nobody when agent notices are off or the agent is not on this node", async () => {
    root = mkdtempSync(join(tmpdir(), "agentx-3275-pr3-"))
    write({ "other-due": { ...passedJob("2026-12-03T09:00:00Z"), approval: { ...pending("2026-12-03T09:00:00Z"), requestedBy: "gone-agent" } } })
    const told: Array<[string, string, string]> = []
    await sweep(told)
    expect(told).toHaveLength(0)
    root && rmSync(root, { recursive: true, force: true })
    root = mkdtempSync(join(tmpdir(), "agentx-3275-pr3-"))
    write({ "coder-470-due": passedJob("2026-12-03T09:00:00Z") })
    await runApprovalsSweep({ ctx: { root, now: NOW }, settings: { ...settings, notifyAgent: false }, tellPassed: async (a, t, k) => { told.push([a, t, k]) }, log: () => {} })
    expect(told).toHaveLength(0)
  })

  it("says what passed and how to settle it", () => {
    expect(passedMessage({ key: "schedule:x-due", title: "One-time check: acme/crm#470", detail: "" }))
      .toBe(`Your request for the one-time schedule "x-due" (One-time check: acme/crm#470) was not answered before its time passed. It is off the owner's list now and is yours to settle: if it is still needed, ask again with a new time; if not, remove it (agentx_schedule delete "x-due").`)
  })
})
