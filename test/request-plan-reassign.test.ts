import { describe, it, expect, beforeEach, afterEach } from "vitest"
import { mkdtempSync, rmSync } from "fs"
import { tmpdir } from "os"
import path from "path"
import Database from "better-sqlite3"
import { RequestStore } from "../src/requests/store"
import { RequestTracker, type RequestSettings } from "../src/requests/tracker"
import { PlanStore } from "../src/requests/plan-store"
import { DEFAULT_PLAN_SETTINGS } from "../src/requests/plans"
import { outdatedStepTurn, reassignStep, runPlansSweep, type PlanSweepDeps } from "../src/requests/plan-sweep"
import { handleRequestsApi } from "../src/requests/daemon-api"

// A plan step given to another agent (#2739).

const AGENTS = new Set(["coder", "devops", "secretary"])
const REQ: RequestSettings = { enabled: true, channels: [], from: ["telegram:4242"], staleAfterHours: 24, retentionDays: 90 }

let tmp: string
let db: Database.Database
let requests: RequestStore
let plans: PlanStore
let tracker: RequestTracker
let clock: number
let turns: Array<{ agentId: string; text: string }>
let notices: Array<{ agentId: string; text: string }>

beforeEach(() => {
  tmp = mkdtempSync(path.join(tmpdir(), "agentx-reassign-"))
  db = new Database(path.join(tmp, "db.sqlite"))
  requests = new RequestStore(db)
  plans = new PlanStore(db)
  clock = 1_000_000_000
  tracker = new RequestTracker(requests, () => REQ, () => {}, () => clock)
  turns = []
  notices = []
  requests.addCandidate({ id: "req-1", runId: "run-1", channel: "telegram", chatId: "owner-chat", agentId: "coder", text: "Build it and deploy it", now: clock })
  requests.progress("req-1", clock)
  const res = api({
    action: "accept", work: "code", agentId: "coder", id: "req-1",
    steps: [{ name: "Build", done: "PR merged" }, { name: "Deploy", agent: "devops", done: "release live" }],
  })
  expect(res.status).toBe(200)
})

afterEach(() => {
  db.close()
  rmSync(tmp, { recursive: true, force: true })
})

function api(body: Record<string, unknown>) {
  return handleRequestsApi("POST", "/requests", body, {
    store: requests, tracker, enabled: true,
    hasAgent: (id) => AGENTS.has(id),
    runningTurn: () => ({ channel: "telegram", chatId: "owner-chat" }),
    plans, planSettings: DEFAULT_PLAN_SETTINGS, now: clock,
  })
}

const sweep = (over: Partial<PlanSweepDeps> = {}) => runPlansSweep({
  requests, plans, settings: DEFAULT_PLAN_SETTINGS,
  tellAgent: async (agentId, text) => { turns.push({ agentId, text }) },
  tellNotice: async (agentId, text) => { notices.push({ agentId, text }) },
  hasAgent: (id) => AGENTS.has(id),
  log: () => {},
  now: clock,
  ...over,
})

const move = (agentId: string, step: number, to: string, note = "the operator gave it to them") =>
  api({ action: "step", agentId, id: "req-1", step, reassign: to, note })

describe("reassigning a plan step", () => {
  it("lets the plan's writer give a pending step to another agent, and logs it", () => {
    expect(move("coder", 2, "secretary").status).toBe(200)
    expect(plans.step("req-1", 2)).toMatchObject({ agentId: "secretary", state: "pending" })
    expect(plans.events("req-1").filter((e) => e.kind === "reassigned")).toEqual([
      expect.objectContaining({ step: 2, detail: "devops → secretary (by coder): the operator gave it to them" }),
    ])
  })

  it("is refused for another agent, an unknown agent, the same agent, or without a note", () => {
    // devops owns step 2 but did not write the plan and is not the request's agent.
    expect(move("devops", 2, "secretary").status).toBe(403)
    expect((move("coder", 2, "nobody").body as any).error).toMatch(/"nobody" is not on this node/)
    expect(move("coder", 2, "devops").status).toBe(409)
    expect((move("coder", 2, "secretary", "").body as any).error).toMatch(/needs note/)
    expect(plans.step("req-1", 2)?.agentId).toBe("devops")
  })

  it("refuses a finished step and keeps its agent", () => {
    api({ action: "step", agentId: "coder", id: "req-1", step: 1, status: "done", evidence: "PR 7" })
    expect((move("coder", 1, "secretary").body as any).error).toMatch(/already done/)
    expect(plans.step("req-1", 1)?.agentId).toBe("coder")
  })

  it("hands an active step to the new agent with the normal step turn, keeps its wait, and resets its nudges", async () => {
    const waitUntil = clock + 60 * 60_000
    plans.updateStep("req-1", 1, { nudges: 2, lastNudgeAt: clock, waitUntil })
    expect(move("coder", 1, "secretary").status).toBe(200)
    expect(plans.step("req-1", 1)).toMatchObject({ agentId: "secretary", state: "active", nudges: 0, lastNudgeAt: null, waitUntil, dispatchedAt: null })
    await sweep()
    expect(turns.map((t) => t.agentId)).toEqual(["secretary"])
    expect(turns[0].text).toContain("[agentx:plan-step id=req-1 step=1]")
  })

  it("unblocks a blocked step and hands it to the new agent", async () => {
    api({ action: "step", agentId: "coder", id: "req-1", step: 1, status: "blocked", note: "not mine: secretary owns it" })
    expect(requests.get("req-1")?.state).toBe("needs_attention")
    expect(move("coder", 1, "secretary").status).toBe(200)
    expect(plans.step("req-1", 1)).toMatchObject({ agentId: "secretary", state: "active", note: null })
    expect(requests.get("req-1")?.state).toBe("in_progress")
    await sweep()
    expect(turns.map((t) => t.agentId)).toEqual(["secretary"])
  })

  it("accepts the new agent's report and refuses the old agent's", () => {
    move("coder", 2, "secretary")
    expect((api({ action: "step", agentId: "devops", id: "req-1", step: 2, status: "progress", note: "deploying" }).body as any).error).toMatch(/belongs to secretary/)
    expect(api({ action: "step", agentId: "secretary", id: "req-1", step: 2, status: "progress", note: "deploying" }).status).toBe(200)
  })

  it("tells the old agent once that the step left it", async () => {
    move("coder", 1, "secretary")
    await sweep()
    await sweep()
    expect(notices).toHaveLength(1)
    expect(notices[0].agentId).toBe("coder")
    expect(notices[0].text).toContain("[agentx:plan-reassign id=req-1 step=1]")
    expect(notices[0].text).toContain("now belongs to secretary")
    // Moved back: the new old agent hears it too.
    move("coder", 1, "coder", "back to coder")
    await sweep()
    expect(notices.map((n) => n.agentId)).toEqual(["coder", "secretary"])
  })

  it("logs a failed notice and blocks nothing", async () => {
    move("coder", 1, "secretary")
    await sweep({ tellNotice: async () => { throw new Error("no slot") } })
    expect(plans.events("req-1").find((e) => e.kind === "reassign-tell-failed")?.detail).toBe("coder: no slot")
    expect(plans.step("req-1", 1)?.state).toBe("active")
  })

  it("drops the old agent's queued hand-off of the step", () => {
    move("coder", 1, "secretary")
    const text = "[agentx:plan-step id=req-1 step=1] Your step"
    expect(outdatedStepTurn(plans, "coder", text, clock, clock)).toMatch(/step 1 now belongs to secretary/)
    expect(outdatedStepTurn(plans, "secretary", text, clock, clock)).toBeNull()
  })

  it("lets the operator move a step (the CLI's path)", () => {
    expect(reassignStep(requests, plans, { requestId: "req-1", step: 2, to: "secretary", by: "operator", note: "wrong owner", hasAgent: (id) => AGENTS.has(id) }, clock)).toBeNull()
    expect(plans.events("req-1").find((e) => e.kind === "reassigned")?.detail).toBe("devops → secretary (by operator): wrong owner")
  })
})
