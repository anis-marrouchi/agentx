import { describe, it, expect, beforeEach, afterEach } from "vitest"
import { mkdtempSync, rmSync } from "fs"
import { tmpdir } from "os"
import path from "path"
import Database from "better-sqlite3"
import { RequestStore } from "../src/requests/store"
import { RequestTracker, type RequestSettings } from "../src/requests/tracker"
import { PlanStore, waitsText } from "../src/requests/plan-store"
import { DEFAULT_PLAN_SETTINGS, parseSteps, type PlanSettings } from "../src/requests/plans"
import { cutByRestart, outdatedStepTurn, ownerStepAction, planNotice, requeueCrashedStep, requeueInterruptedStep, runPlansSweep, type PlanSweepDeps } from "../src/requests/plan-sweep"
import { runRequestsSweep } from "../src/requests/sweep"
import { handleRequestsApi, type RequestsApiDeps } from "../src/requests/daemon-api"
import { requestsConfigSchema } from "../src/daemon/config"
import { createCard, decideCard, readCard } from "../src/approvals/cards"
import { MessageQueue } from "../src/agents/message-queue"
import { runApprovalsSweep } from "../src/approvals/sweep"

const MIN = 60_000
const AGENTS = new Set(["coder", "devops", "secretary"])
const REQ: RequestSettings = { enabled: true, channels: [], from: ["telegram:4242"], staleAfterHours: 24, retentionDays: 90 }

let tmp: string
let db: Database.Database
let requests: RequestStore
let plans: PlanStore
let tracker: RequestTracker
let settings: PlanSettings
let clock: number
let turns: Array<{ agentId: string; text: string }>
let sent: Array<{ to: string; text: string }>
let notices: Array<{ title: string; message: string }>
let cardsRaised: string[]

beforeEach(() => {
  tmp = mkdtempSync(path.join(tmpdir(), "agentx-plans-"))
  db = new Database(path.join(tmp, "db.sqlite"))
  requests = new RequestStore(db)
  plans = new PlanStore(db)
  tracker = new RequestTracker(requests, () => REQ, () => {}, () => clock)
  settings = { ...DEFAULT_PLAN_SETTINGS }
  clock = 1_000_000_000
  turns = []
  sent = []
  notices = []
  cardsRaised = []
  // The owner's request, open and with coder.
  requests.addCandidate({ id: "req-1", runId: "run-1", channel: "telegram", chatId: "owner-chat", agentId: "coder", text: "Fix the login bug, ship it, and tell the client", now: clock })
  requests.progress("req-1", clock)
})

afterEach(() => {
  db.close()
  rmSync(tmp, { recursive: true, force: true })
})

function deps(over: Partial<PlanSweepDeps> = {}): PlanSweepDeps {
  return {
    requests, plans, settings,
    tellAgent: async (agentId, text) => { turns.push({ agentId, text }) },
    send: async (step, text) => { sent.push({ to: `${step.toChannel}:${step.toChat}`, text }) },
    notify: async (title, message) => { notices.push({ title, message }) },
    raiseCard: (r, step, input) => {
      const res = createCard(tmp, { ...input, if_silent: "discard", raised_by: step.agentId }, { now: clock, origin: { kind: "plan-step", requestId: r.id, step: step.idx } })
      if (!res.ok) throw new Error(res.error)
      cardsRaised.push(res.card.id)
      return res.card.id
    },
    readCard: (id) => readCard(tmp, id),
    hasAgent: (id) => AGENTS.has(id),
    fetch: (async () => new Response("down", { status: 503 })) as any,
    log: () => {},
    now: clock,
    ...over,
  }
}

const sweep = (over: Partial<PlanSweepDeps> = {}) => runPlansSweep(deps(over))

function api(body: Record<string, unknown>, over: Partial<RequestsApiDeps> = {}) {
  return handleRequestsApi("POST", "/requests", body, {
    store: requests, tracker, enabled: true,
    hasAgent: (id) => AGENTS.has(id),
    runningTurn: () => ({ channel: "telegram", chatId: "owner-chat" }),
    plans, planSettings: settings, now: clock,
    ...over,
  })
}

const STEPS = [
  { name: "Build the fix", done: "PR merged" },
  { name: "Deploy", agent: "devops", kind: "deploy", done: "release live", check: { url: "https://example.com/version", contains: "1.2.3" } },
  { name: "Tell the client", kind: "message", message: "The login fix is live.", to: { channel: "telegram", chatId: "client-chat" } },
]

function makePlan(steps: unknown[] = STEPS) {
  const res = api({ action: "accept", work: "ops", agentId: "coder", id: "req-1", steps })
  expect(res.status).toBe(200)
  return res
}

describe("settings", () => {
  it("defaults to on, a 30 minute stall, 3 nudges, and approving messages up front", () => {
    expect(requestsConfigSchema.parse(undefined).plans).toEqual({
      enabled: true, stallMinutes: 30, maxNudges: 3, approveKinds: ["message"], disabledAgents: [], requireForWork: ["code"], requireOverMinutes: 30,
      continue: { enabled: false, only: [], maxTurnsPerDay: 10, maxCostUsdPerDay: 5 },
    })
    expect(requestsConfigSchema.parse(undefined).plans).toEqual(DEFAULT_PLAN_SETTINGS)
  })

  it("refuses a step kind that is not a short word", () => {
    expect(requestsConfigSchema.safeParse({ plans: { approveKinds: ["Send Email"] } }).success).toBe(false)
  })
})

describe("making a plan", () => {
  it("records named steps with owners when the agent accepts a request of 2+ steps", () => {
    const res = makePlan()
    const body = res.body as any
    expect(body.plan).toMatchObject({ requestId: "req-1", createdBy: "coder", state: "active" })
    expect(body.steps.map((s: any) => [s.idx, s.name, s.agentId, s.kind, s.state])).toEqual([
      [1, "Build the fix", "coder", "task", "active"],
      [2, "Deploy", "devops", "deploy", "pending"],
      [3, "Tell the client", "coder", "message", "pending"],
    ])
    expect(body.steps[2]).toMatchObject({ needsApproval: true, approval: "none", toChannel: "telegram", toChat: "client-chat" })
    expect(plans.events("req-1")[0]).toMatchObject({ kind: "created" })
  })

  it("shows the newest events of a long log, in order (#1582)", () => {
    makePlan()
    for (let i = 1; i <= 5; i++) plans.event("req-1", 1, "progress", `report ${i}`, Date.now() + i * 1000)
    expect(plans.events("req-1", 3).map((e) => e.detail)).toEqual(["report 3", "report 4", "report 5"])
  })

  it("needs two steps, a done check, an agent of this node, and a destination for a message", () => {
    const one = parseSteps([{ name: "a", done: "x" }], { createdBy: "coder", hasAgent: (id) => AGENTS.has(id), settings })
    expect(one.ok).toBe(false)
    const cases: Array<[unknown[], RegExp]> = [
      [[{ name: "a", done: "x" }, { name: "b" }], /needs done/],
      [[{ name: "a", done: "x" }, { name: "b", done: "y", agent: "ghost" }], /not an agent/],
      [[{ name: "a", done: "x" }, { name: "b", kind: "message", message: "hi" }], /needs to:/],
      [[{ name: "a", done: "x" }, { name: "b", done: "y", check: { url: "file:///etc/passwd" } }], /http/],
    ]
    for (const [steps, error] of cases) {
      const res = api({ action: "accept", work: "ops", agentId: "coder", id: "req-1", steps })
      expect(res.status).toBe(400)
      expect((res.body as any).error).toMatch(error)
    }
    expect(plans.get("req-1")).toBeNull()
  })

  it("is refused for an agent the plans are turned off for, and when off", () => {
    settings.disabledAgents = ["coder"]
    expect((api({ action: "accept", work: "ops", agentId: "coder", id: "req-1", steps: STEPS }).body as any).error).toMatch(/turned off for coder/)
    settings.disabledAgents = []
    settings.enabled = false
    expect((api({ action: "accept", work: "ops", agentId: "coder", id: "req-1", steps: STEPS }).body as any).error).toMatch(/turned off on this node/)
    // Accept without steps still works.
    expect(api({ action: "accept", work: "ops", agentId: "coder", id: "req-1" }).status).toBe(200)
  })

  it("keeps one plan per request", () => {
    makePlan()
    expect(api({ action: "accept", work: "ops", agentId: "coder", id: "req-1", steps: STEPS }).status).toBe(409)
  })
})

describe("the plan gate (#1048)", () => {
  const accept = (extra: Record<string, unknown>) => api({ action: "accept", agentId: "coder", id: "req-1", ...extra })

  it("refuses to start code work without steps, and starts it with them", () => {
    const res = accept({ work: "code" })
    expect(res.status).toBe(409)
    expect(res.body).toMatchObject({ planRequired: true })
    expect((res.body as any).error).toMatch(/code work needs a plan.*steps/)
    expect(plans.get("req-1")).toBeNull()
    // steps: null is no steps, so it is gated too.
    expect(accept({ work: "code", steps: null }).status).toBe(409)
    const ok = accept({ work: "code", estimateMinutes: 90, steps: STEPS })
    expect(ok.status).toBe(200)
    // The plan is the one the dashboard and `requests show` already list.
    expect(plans.steps("req-1")).toHaveLength(3)
  })

  it("refuses work estimated over the threshold, not at or under it", () => {
    expect(accept({ work: "ops", estimateMinutes: 45 }).status).toBe(409)
    expect((accept({ work: "ops", estimateMinutes: 45 }).body as any).error).toMatch(/45 minutes \(over 30\)/)
    expect(accept({ work: "research", estimateMinutes: 30 }).status).toBe(200)
  })

  it("needs work on an accept without steps while the gate is set, and keeps what was declared", () => {
    const bare = accept({})
    expect(bare.status).toBe(400)
    expect(bare.body).toMatchObject({ workRequired: true })
    expect((bare.body as any).error).toMatch(/accept needs `work`/)
    expect(accept({ work: "code", estimateMinutes: 90 }).status).toBe(409)
    expect(requests.get("req-1")).toMatchObject({ work: "code", estimateMinutes: 90 })
    // A later bare accept is gated on what was declared, not let through.
    expect(accept({}).status).toBe(409)
  })

  it("keeps the first declaration when a later accept changes it", () => {
    expect(accept({ work: "code", estimateMinutes: 90 }).status).toBe(409)
    expect(accept({ work: "research", estimateMinutes: 10 }).status).toBe(200)
    expect(requests.get("req-1")).toMatchObject({
      work: "research", estimateMinutes: 10, firstWork: "code", firstEstimateMinutes: 90,
    })
  })

  it("leaves other declared tasks alone: short, or other kinds", () => {
    expect(accept({ work: "research", estimateMinutes: 10 }).status).toBe(200)
    expect(requests.get("req-1")).toMatchObject({ work: "research", estimateMinutes: 10 })
    expect(accept({ work: "writing" }).status).toBe(200)
  })

  it("still needs work once the gate is off: every request has a kind (Anis 2026-11-25)", () => {
    settings.requireForWork = []
    settings.requireOverMinutes = 0
    expect(accept({}).body).toMatchObject({ workRequired: true })
    expect(accept({ work: "ops" }).status).toBe(200)
  })

  it("follows the owner's kinds and threshold", () => {
    settings.requireForWork = ["research"]
    settings.requireOverMinutes = 0
    expect(accept({ work: "code", estimateMinutes: 600 }).status).toBe(200)
    expect(accept({ work: "research" }).status).toBe(409)
    settings.requireForWork = []
    settings.requireOverMinutes = 120
    expect(accept({ work: "code", estimateMinutes: 60 }).status).toBe(200)
    expect(accept({ estimateMinutes: 121 }).status).toBe(409)
  })

  it("does not gate an agent or node without plans, nor a request that has one", () => {
    settings.disabledAgents = ["coder"]
    expect(accept({ work: "code" }).status).toBe(200)
    settings.disabledAgents = []
    expect(api({ action: "accept", agentId: "coder", id: "req-1", work: "code" }, { plans: undefined }).status).toBe(200)
    makePlan()
    expect(accept({ work: "code" }).status).toBe(200)
  })

  it("refuses a malformed work or estimate", () => {
    expect((accept({ work: "Big Code" }).body as any).error).toMatch(/short lower-case word/)
    expect((accept({ estimateMinutes: "soon" }).body as any).error).toMatch(/estimateMinutes/)
  })

  it("rejects a work kind that is not a short word in the settings", () => {
    expect(requestsConfigSchema.safeParse({ plans: { requireForWork: ["Code Work"] } }).success).toBe(false)
    expect(requestsConfigSchema.safeParse({ plans: { requireOverMinutes: -1 } }).success).toBe(false)
  })
})

describe("following a plan", () => {
  it("hands each step to its owner in order, and a URL check finishes a step by itself", async () => {
    makePlan()
    await sweep()
    // Step 1 is the writer's own, already under way: nobody is told.
    expect(turns).toEqual([])
    expect(api({ action: "step", agentId: "coder", id: "req-1", step: 1, status: "done", evidence: "https://example.com/pull/7" }).status).toBe(200)
    await sweep()
    expect(turns.map((t) => t.agentId)).toEqual(["devops"])
    expect(turns[0].text).toContain("[agentx:plan-step id=req-1 step=2]")
    expect(turns[0].text).toContain("Done when: release live")
    // The release goes live: the check sees it.
    await sweep({ fetch: (async () => new Response("version 1.2.3")) as any })
    expect(plans.step("req-1", 2)).toMatchObject({ state: "done", evidence: "https://example.com/version answered with \"1.2.3\"" })
  })

  it("lets only the step's owner, or the plan's writer, report on it", () => {
    makePlan()
    expect(api({ action: "step", agentId: "secretary", id: "req-1", step: 2, status: "done", evidence: "x" }).status).toBe(403)
    expect(api({ action: "step", agentId: "devops", id: "req-1", step: 2, status: "done", evidence: "" }).status).toBe(409)
    // Not before the step it waits for (#2150).
    expect((api({ action: "step", agentId: "devops", id: "req-1", step: 2, status: "done", evidence: "v1.2.3 live" }).body as any).error).toMatch(/waits for step 1/)
    expect(api({ action: "step", agentId: "coder", id: "req-1", step: 1, status: "done", evidence: "merged" }).status).toBe(200)
    expect(api({ action: "step", agentId: "devops", id: "req-1", step: 2, status: "done", evidence: "v1.2.3 live" }).status).toBe(200)
    // A message step is the daemon's to send.
    expect((api({ action: "step", agentId: "coder", id: "req-1", step: 3, status: "done", evidence: "sent" }).body as any).error).toMatch(/daemon sends/)
  })
})

describe("a queued step hand-off (#2280)", () => {
  // The daemon's wiring: the queue asks the plan when the hand-off's turn
  // comes, not when it is queued.
  let queue: MessageQueue
  beforeEach(async () => {
    makePlan([{ name: "Build", done: "PR merged" }, { name: "Review the PR", agent: "devops", done: "verdict posted" }])
    api({ action: "step", agentId: "coder", id: "req-1", step: 1, status: "done", evidence: "PR 7" })
    await sweep()
    queue = new MessageQueue()
    queue.outdated = (agentId, m) => outdatedStepTurn(plans, agentId, m.text, m.queuedAt ?? m.timestamp, clock) !== null
    // devops is already busy in the request's chat: the hand-off waits.
    queue.markRunning("devops", "requests", "req-1")
    queue.enqueue("devops", "requests", "req-1", { text: turns[0].text, sender: "operator", timestamp: clock, channel: "requests", chatId: "req-1" })
  })

  it("starts no run for a step marked done between queue and start, and logs the drop with the step and why", async () => {
    clock += 4 * MIN
    expect(api({ action: "step", agentId: "devops", id: "req-1", step: 2, status: "done", evidence: "verdict on PR 7" }).status).toBe(200)
    expect(await queue.markDone("devops", "requests", "req-1")).toEqual([])
    expect(plans.events("req-1").filter((e) => e.kind === "dropped")).toEqual([
      expect.objectContaining({ step: 2, detail: "queued hand-off to devops not run: step 2 is already done" }),
    ])
  })

  it("starts no run for a step the agent's running session already took up", async () => {
    clock += 2 * MIN
    api({ action: "step", agentId: "devops", id: "req-1", step: 2, status: "progress", note: "reviewing PR 7" })
    expect(await queue.markDone("devops", "requests", "req-1")).toEqual([])
    expect(plans.events("req-1").find((e) => e.kind === "dropped")?.detail).toMatch(/devops already took step 2 up/)
  })

  it("starts one run for a step still open", async () => {
    clock += 4 * MIN
    const out = await queue.markDone("devops", "requests", "req-1")
    expect(out).toHaveLength(1)
    expect(out[0].text).toContain("[agentx:plan-step id=req-1 step=2]")
    expect(plans.events("req-1").some((e) => e.kind === "dropped")).toBe(false)
  })

  it("keeps other queued messages, and keeps the message when the check fails", async () => {
    queue.enqueue("devops", "requests", "req-1", { text: "Any news on the review?", sender: "operator", timestamp: clock, channel: "requests", chatId: "req-1" })
    api({ action: "step", agentId: "devops", id: "req-1", step: 2, status: "done", evidence: "verdict on PR 7" })
    expect((await queue.markDone("devops", "requests", "req-1")).map((m) => m.text)).toEqual(["Any news on the review?"])
    const q2 = new MessageQueue()
    q2.outdated = () => { throw new Error("db gone") }
    q2.markRunning("devops", "requests", "req-1")
    q2.enqueue("devops", "requests", "req-1", { text: turns[0].text, sender: "operator", timestamp: clock, channel: "requests", chatId: "req-1" })
    expect(await q2.markDone("devops", "requests", "req-1")).toHaveLength(1)
  })
})

describe("a plan nudge that waited (#2966)", () => {
  // The daemon's wiring at run start: no queue time, the request's state read.
  const state = (id: string) => requests.get(id)?.state
  let nudge: string
  beforeEach(async () => {
    makePlan([{ name: "Build", done: "PR merged" }, { name: "Review the PR", agent: "devops", done: "verdict posted" }])
    api({ action: "step", agentId: "coder", id: "req-1", step: 1, status: "done", evidence: "PR 7" })
    await sweep()
    clock += 31 * MIN
    await sweep()
    nudge = turns.at(-1)!.text
    expect(nudge).toContain("[agentx:plan-nudge id=req-1 step=2]")
  })

  it("starts no run once its request is closed, before the sweep closes the plan, and logs the drop", () => {
    requests.close("req-1", "done", "shipped", clock)
    expect(plans.get("req-1")?.state).toBe("active")
    expect(outdatedStepTurn(plans, "devops", nudge, null, clock, state)).toBe("queued nudge to devops not run: the request is already done")
    expect(plans.events("req-1").filter((e) => e.kind === "dropped")).toEqual([
      expect.objectContaining({ step: 2, detail: "queued nudge to devops not run: the request is already done" }),
    ])
  })

  it("starts no run once its step is done, with a same-work note before the mark", () => {
    api({ action: "step", agentId: "devops", id: "req-1", step: 2, status: "done", evidence: "verdict on PR 7" })
    const withNote = `[agentx:same-work req-1] Another run already answered.\n\n${nudge}`
    expect(outdatedStepTurn(plans, "devops", withNote, null, clock, state)).toMatch(/^queued nudge to devops not run: /)
  })

  it("runs while the request and step are open", () => {
    expect(outdatedStepTurn(plans, "devops", nudge, null, clock, state)).toBeNull()
    expect(plans.events("req-1").some((e) => e.kind === "dropped")).toBe(false)
  })
})

/** Past the longest nudge back-off (#3265): 240 minutes. */
const BACKED_OFF = 241 * MIN

describe("nudges", () => {
  beforeEach(() => {
    makePlan([{ name: "Build", done: "PR merged" }, { name: "Deploy", agent: "devops", done: "live" }])
    api({ action: "step", agentId: "coder", id: "req-1", step: 1, status: "done", evidence: "PR 7" })
  })

  it("nudges the owning agent of a step quiet past the stall time, and logs it", async () => {
    await sweep()
    expect(turns).toHaveLength(1) // handed over
    clock += 29 * MIN
    await sweep()
    expect(turns).toHaveLength(1)
    clock += 2 * MIN
    const res = await sweep()
    expect(res.nudged).toBe(1)
    expect(turns[1].agentId).toBe("devops")
    expect(turns[1].text).toContain("nudge 1 of 3")
    expect(plans.events("req-1").filter((e) => e.kind === "nudged")).toEqual([
      expect.objectContaining({ step: 2, detail: expect.stringContaining("devops, nudge 1 of 3") }),
    ])
    expect(plans.step("req-1", 2)).toMatchObject({ nudges: 1 })
  })

  it("does not count a nudge that only replaced one still held for the agent's next run (#2891)", async () => {
    await sweep()
    clock += 31 * MIN
    const merged = async (agentId: string, text: string) => { turns.push({ agentId, text }); return "merged" as const }
    const res = await sweep({ tellAgent: merged })
    expect(res.nudged).toBe(0)
    expect(plans.step("req-1", 2)).toMatchObject({ nudges: 0, lastNudgeAt: clock })
    expect(plans.events("req-1").filter((e) => e.kind === "nudge-held")).toHaveLength(1)
    // The stall time counts from the held nudge.
    clock += 10 * MIN
    expect((await sweep({ tellAgent: merged })).nudged).toBe(0)
    expect(turns).toHaveLength(2)
  })

  it("counts a nudge held as a new line: the agent reads it (#2891)", async () => {
    await sweep()
    clock += 31 * MIN
    const res = await sweep({ tellAgent: async () => "held" as const })
    expect(res.nudged).toBe(1)
    expect(plans.step("req-1", 2)).toMatchObject({ nudges: 1 })
  })

  it("does not nudge a step whose agent reports progress", async () => {
    await sweep()
    clock += 25 * MIN
    api({ action: "step", agentId: "devops", id: "req-1", step: 2, status: "progress", note: "build running" })
    clock += 25 * MIN
    expect((await sweep()).nudged).toBe(0)
  })

  it("does not nudge while a run of the step's agent is on the request, nor right after it ends (#2891)", async () => {
    await sweep()
    clock += 31 * MIN
    let ranAt: number | null = clock // live
    const runActivity = (agentId: string, requestId: string) => (agentId === "devops" && requestId === "req-1" ? ranAt : null)
    expect((await sweep({ runActivity })).nudged).toBe(0)
    ranAt = clock + 10 * MIN // it ended 10 min later
    clock += 20 * MIN
    expect((await sweep({ runActivity })).nudged).toBe(0)
    clock += 21 * MIN // 31 min after that run ended: quiet again
    expect((await sweep({ runActivity })).nudged).toBe(1)
    expect(plans.step("req-1", 2)).toMatchObject({ nudges: 1 })
  })

  it("still nudges when a run of another agent is on the request", async () => {
    await sweep()
    clock += 31 * MIN
    const runActivity = (agentId: string) => (agentId === "coder" ? clock : null)
    expect((await sweep({ runActivity })).nudged).toBe(1)
  })

  it("blocks the step after the last nudge and tells the owner once, not twice", async () => {
    await sweep()
    for (let i = 0; i < 3; i++) { clock += BACKED_OFF; await sweep() }
    expect(turns).toHaveLength(4)
    clock += BACKED_OFF
    const res = await sweep()
    expect(res.blocked).toBe(1)
    expect(plans.step("req-1", 2)).toMatchObject({ state: "blocked", note: "no progress after 3 nudges" })
    expect(requests.get("req-1")).toMatchObject({ state: "needs_attention" })
    // The plan check does not tell the owner itself: the requests check
    // does, the one escalation of every loop (#1138 D), in the plan's words.
    expect(notices).toEqual([])
    const kinds: Array<string | undefined> = []
    const requestsSweep = () => runRequestsSweep({
      store: requests, settings: REQ, noticeFor: (r) => planNotice(plans, r),
      notify: async (title, message, _r, kind) => { notices.push({ title, message }); kinds.push(kind) }, log: () => {}, now: clock,
    })
    await requestsSweep()
    // Titled with what the request is (#1126), and a notice, not a nag.
    expect(notices).toEqual([{ title: expect.stringMatching(/^Plan step blocked: \S/), message: expect.stringContaining("agentx requests step req-1 2 --retry") }])
    expect(kinds).toEqual(["notice"])
    expect(plans.step("req-1", 2)?.notifiedAt).toBe(clock)
    clock += 31 * MIN
    await sweep()
    await requestsSweep()
    expect(notices).toHaveLength(1)
    expect(turns).toHaveLength(4)
  })

  it("hands a step a restart cut off to its agent again, without blocking it or telling the owner", async () => {
    await sweep()
    expect(turns).toHaveLength(1)
    clock += 2 * MIN
    requeueInterruptedStep(requests, plans, plans.step("req-1", 2)!, "killed by daemon restart (drain limit 300s)", clock)
    expect(plans.step("req-1", 2)).toMatchObject({ state: "active", nudges: 0, dispatchedAt: null })
    expect(plans.events("req-1").at(-1)).toMatchObject({ kind: "interrupted" })
    expect(requests.get("req-1")?.state).not.toBe("needs_attention")
    clock += MIN
    await sweep()
    expect(turns).toHaveLength(2)
    expect(notices).toEqual([])
  })

  it("after a crash, hands the open step's turn to its agent again at the next sweep", async () => {
    await sweep()
    expect(turns).toHaveLength(1)
    const startedAt = clock + 1000 // the pickup turn starts just after the hand-off
    // The process dies: the turn's end never runs, so the step stays handed out.
    clock += 2 * MIN
    expect(requeueCrashedStep(requests, plans, "req-1", "coder", startedAt, clock)).toBeNull() // another agent's run
    expect(requeueCrashedStep(requests, plans, "req-1", "devops", startedAt, clock)?.idx).toBe(2)
    expect(plans.step("req-1", 2)).toMatchObject({ state: "active", nudges: 0, dispatchedAt: null })
    expect(plans.events("req-1").at(-1)).toMatchObject({ kind: "interrupted" })
    clock += MIN
    await sweep()
    expect(turns).toHaveLength(2)
    expect(turns[1].text).toContain("[agentx:plan-step id=req-1 step=2]")
    expect(turns[1].text).not.toContain("nudge 1 of")
    expect(notices).toEqual([])
    // The new process already handed it out again: the old run leaves it alone.
    expect(requeueCrashedStep(requests, plans, "req-1", "devops", startedAt, clock)).toBeNull()
    expect(turns).toHaveLength(2)
  })

  it("tells a restart from a stall", () => {
    expect(cutByRestart("killed by daemon restart (drain limit 300s)", "interrupted")).toBe(true)
    expect(cutByRestart('Agent "x" not started: the daemon is restarting', "interrupted")).toBe(true)
    expect(cutByRestart("I couldn't get started on this: preparing the run stalled twice", "interrupted")).toBe(false)
    expect(cutByRestart("killed by daemon restart", "stopped")).toBe(false)
  })

  it("starts the nudge count again when the owner agent reports new progress", async () => {
    await sweep()
    for (let i = 0; i < 2; i++) { clock += BACKED_OFF; await sweep() }
    expect(plans.step("req-1", 2)).toMatchObject({ nudges: 2 })
    api({ action: "step", agentId: "devops", id: "req-1", step: 2, status: "progress", note: "29 open, now 13" })
    // A reply to the nudge: the count starts again, the back-off stays (#3265).
    expect(plans.step("req-1", 2)).toMatchObject({ nudges: 0, backoff: 2 })
    expect(plans.events("req-1").filter((e) => e.kind === "progress").at(-1)?.detail)
      .toBe("devops: 29 open, now 13 (nudges reset from 2)")
    // Three more quiet spells: nudged three times again before it blocks.
    for (let i = 0; i < 3; i++) { clock += BACKED_OFF; await sweep() }
    expect(plans.step("req-1", 2)).toMatchObject({ state: "active", nudges: 3 })
    clock += BACKED_OFF
    expect((await sweep()).blocked).toBe(1)
  })

  it("backs off: 60, 120, then at most 240 quiet minutes between nudges answered only by replies (#3265)", async () => {
    await sweep()
    clock += 31 * MIN
    expect((await sweep()).nudged).toBe(1)
    expect(plans.step("req-1", 2)).toMatchObject({ backoff: 1 })
    const gaps = [60, 120, 240, 240]
    for (const [i, gap] of gaps.entries()) {
      // The agent replies to the nudge: the count resets, not the back-off.
      clock += 2 * MIN
      api({ action: "step", agentId: "devops", id: "req-1", step: 2, status: "progress", note: `still waiting, reply ${i}` })
      clock += (gap - 2) * MIN
      expect((await sweep()).nudged, `before ${gap}`).toBe(0)
      clock += 2 * MIN
      expect((await sweep()).nudged, `after ${gap}`).toBe(1)
    }
    expect(plans.step("req-1", 2)).toMatchObject({ state: "active", nudges: 1, backoff: 5 })
  })

  it("progress reported without a nudge ends the back-off (#3265)", async () => {
    await sweep()
    for (let i = 0; i < 2; i++) { clock += BACKED_OFF; await sweep() }
    expect(plans.step("req-1", 2)).toMatchObject({ backoff: 2 })
    clock += 61 * MIN
    api({ action: "step", agentId: "devops", id: "req-1", step: 2, status: "progress", note: "merged, deploying" })
    expect(plans.step("req-1", 2)).toMatchObject({ nudges: 0, backoff: 0 })
    clock += 31 * MIN
    expect((await sweep()).nudged).toBe(1)
  })

  it("keeps the nudge count when a progress report only repeats the last one", async () => {
    await sweep()
    api({ action: "step", agentId: "devops", id: "req-1", step: 2, status: "progress", note: "11 open" })
    for (let i = 0; i < 2; i++) { clock += BACKED_OFF; await sweep() }
    expect(plans.step("req-1", 2)).toMatchObject({ nudges: 2 })
    api({ action: "step", agentId: "devops", id: "req-1", step: 2, status: "progress", note: " 11  OPEN " })
    expect(plans.step("req-1", 2)).toMatchObject({ nudges: 2 })
    expect(plans.events("req-1").filter((e) => e.kind === "progress").at(-1)?.detail).toBe("devops: 11 OPEN")
  })

  it("compares with the newest report even when the plan's log is long", async () => {
    await sweep()
    for (let i = 0; i < 1200; i++) plans.event("req-1", 1, "note", `old ${i}`, clock - 1)
    api({ action: "step", agentId: "devops", id: "req-1", step: 2, status: "progress", note: "11 open" })
    for (let i = 0; i < 2; i++) { clock += BACKED_OFF; await sweep() }
    expect(plans.step("req-1", 2)).toMatchObject({ nudges: 2 })
    api({ action: "step", agentId: "devops", id: "req-1", step: 2, status: "progress", note: "11 open" })
    expect(plans.step("req-1", 2)).toMatchObject({ nudges: 2 })
  })

  it("keeps the count when a report repeats one that reset it, reset note and all", async () => {
    await sweep()
    for (let i = 0; i < 2; i++) { clock += BACKED_OFF; await sweep() }
    api({ action: "step", agentId: "devops", id: "req-1", step: 2, status: "progress", note: "11 open" })
    expect(plans.step("req-1", 2)).toMatchObject({ nudges: 0 })
    clock += BACKED_OFF; await sweep()
    expect(plans.step("req-1", 2)).toMatchObject({ nudges: 1 })
    api({ action: "step", agentId: "devops", id: "req-1", step: 2, status: "progress", note: "11 open" })
    expect(plans.step("req-1", 2)).toMatchObject({ nudges: 1 })
    expect(plans.events("req-1").filter((e) => e.kind === "progress").at(-1)?.detail).toBe("devops: 11 open")
  })

  it("does not nudge or block a step while the request waits on the owner, until its due time (#1661)", async () => {
    await sweep()
    api({ action: "step", agentId: "devops", id: "req-1", step: 2, status: "progress", note: "sent to the owner" })
    requests.waitOnOwner("req-1", "Yes or no on v4?", clock)
    requests.setDue("req-1", clock + 10 * 60 * MIN, requests.get("req-1")!.agentId, clock)
    for (let i = 0; i < 6; i++) { clock += 31 * MIN; await sweep() }
    expect(turns).toHaveLength(1)
    expect(plans.step("req-1", 2)).toMatchObject({ state: "active", nudges: 0 })
    expect(requests.get("req-1")?.state).toBe("waiting_owner")
    // Past the due time the step is followed again.
    clock += 8 * 60 * MIN
    expect((await sweep()).nudged).toBe(1)
  })

  it("does not nudge a step while the request waits on someone else with a due time ahead (#1661)", async () => {
    await sweep()
    requests.progress("req-1", clock, "waiting_other")
    requests.setDue("req-1", clock + 3 * 60 * MIN, requests.get("req-1")!.agentId, clock)
    for (let i = 0; i < 4; i++) { clock += 31 * MIN; await sweep() }
    expect(plans.step("req-1", 2)).toMatchObject({ state: "active", nudges: 0 })
    clock += 2 * 60 * MIN
    expect((await sweep()).nudged).toBe(1)
  })

  it("does not nudge a step whose owner waits until a time, then counts the stall from it (#1764)", async () => {
    await sweep()
    const until = clock + 24 * 60 * MIN
    const res = api({ action: "step", agentId: "devops", id: "req-1", step: 2, status: "progress", note: "24 h count", waitUntil: new Date(until).toISOString() })
    expect(res.status).toBe(200)
    expect(plans.step("req-1", 2)).toMatchObject({ waitUntil: until })
    expect(plans.events("req-1").at(-1)?.detail).toContain("(waits until ")
    for (let i = 0; i < 46; i++) { clock += 31 * MIN; await sweep() }
    expect(turns).toHaveLength(1)
    expect(plans.step("req-1", 2)).toMatchObject({ state: "active", nudges: 0 })
    // Past the wait: the stall time counts from it, not from the report.
    clock = until + 29 * MIN
    expect((await sweep()).nudged).toBe(0)
    clock = until + 31 * MIN
    expect((await sweep()).nudged).toBe(1)
  })

  it("ends a wait when a later progress report gives none (#1764)", async () => {
    await sweep()
    api({ action: "step", agentId: "devops", id: "req-1", step: 2, status: "progress", note: "waiting", waitUntil: new Date(clock + 10 * 60 * MIN).toISOString() })
    clock += 60 * MIN
    api({ action: "step", agentId: "devops", id: "req-1", step: 2, status: "progress", note: "back on it" })
    expect(plans.step("req-1", 2)).toMatchObject({ waitUntil: null })
    clock += 31 * MIN
    expect((await sweep()).nudged).toBe(1)
  })

  it("resets the nudges when a report names a wait, even in the same words (#1764)", async () => {
    await sweep()
    api({ action: "step", agentId: "devops", id: "req-1", step: 2, status: "progress", note: "11 open" })
    for (let i = 0; i < 2; i++) { clock += BACKED_OFF; await sweep() }
    expect(plans.step("req-1", 2)).toMatchObject({ nudges: 2 })
    api({ action: "step", agentId: "devops", id: "req-1", step: 2, status: "progress", note: "11 open", waitUntil: new Date(clock + 60 * MIN).toISOString() })
    expect(plans.step("req-1", 2)).toMatchObject({ nudges: 0 })
  })

  it("refuses a wait in the past, more than 7 days out, malformed, or on done (#1764)", () => {
    const step = (over: Record<string, unknown>) => api({ action: "step", agentId: "devops", id: "req-1", step: 2, status: "progress", note: "x", ...over })
    expect(step({ waitUntil: new Date(clock - MIN).toISOString() })).toMatchObject({ status: 400, body: { error: expect.stringMatching(/ahead/) } })
    expect(step({ waitUntil: new Date(clock + 8 * 24 * 60 * MIN).toISOString() })).toMatchObject({ status: 400, body: { error: expect.stringMatching(/7 days/) } })
    expect(step({ waitUntil: "tomorrow" })).toMatchObject({ status: 400, body: { error: expect.stringMatching(/^waitUntil must be an ISO/) } })
    expect(step({ status: "done", evidence: "x", waitUntil: new Date(clock + MIN).toISOString() })).toMatchObject({ status: 400 })
    expect(plans.step("req-1", 2)).toMatchObject({ waitUntil: null })
  })

  it("shows the wait on the step line while it lasts (#1764)", () => {
    const now = Date.parse("2026-11-09T16:00:00Z")
    expect(waitsText({ state: "active", waitUntil: Date.parse("2026-11-10T15:33:00Z") }, now)).toBe(" waits until 2026-11-10 15:33Z")
    expect(waitsText({ state: "active", waitUntil: now - 1 }, now)).toBe("")
    expect(waitsText({ state: "done", waitUntil: now + MIN }, now)).toBe("")
    expect(waitsText({ state: "active", waitUntil: null }, now)).toBe("")
  })

  it("still nudges a step whose request waits on someone else with no due time", async () => {
    await sweep()
    requests.progress("req-1", clock, "waiting_other")
    clock += 31 * MIN
    expect((await sweep()).nudged).toBe(1)
  })

  it("goes on when the owner retries a blocked step, with a fresh count", async () => {
    await sweep()
    for (let i = 0; i < 4; i++) { clock += 31 * MIN; await sweep() }
    expect(ownerStepAction(requests, plans, { requestId: "req-1", step: 2, action: "retry" }, clock)).toBeNull()
    expect(requests.get("req-1")?.state).toBe("in_progress")
    await sweep()
    expect(turns.at(-1)?.text).toContain("[agentx:plan-step id=req-1 step=2]")
    expect(plans.step("req-1", 2)).toMatchObject({ state: "active", nudges: 0 })
  })
})

describe("the client message", () => {
  it("is approved once at plan creation, then sent without asking again when the earlier steps are done", async () => {
    makePlan()
    await sweep()
    // One card, for the message, raised when the plan is new.
    expect(cardsRaised).toHaveLength(1)
    const card = readCard(tmp, cardsRaised[0])!
    expect(card).toMatchObject({ draft: "The login fix is live.", origin: { kind: "plan-step", requestId: "req-1", step: 3 } })
    expect(card.ask).toContain("telegram chat client-chat")
    // The owner says yes, with an edit.
    expect(decideCard(tmp, card.id, "yes", { text: "Good news: the login fix is live." }).ok).toBe(true)
    await sweep()
    expect(plans.step("req-1", 3)).toMatchObject({ approval: "approved", message: "Good news: the login fix is live.", state: "pending" })
    expect(sent).toEqual([])
    api({ action: "step", agentId: "coder", id: "req-1", step: 1, status: "done", evidence: "PR 7" })
    api({ action: "step", agentId: "devops", id: "req-1", step: 2, status: "done", evidence: "v1.2.3 live" })
    await sweep()
    expect(sent).toEqual([{ to: "telegram:client-chat", text: "Good news: the login fix is live." }])
    expect(cardsRaised).toHaveLength(1)
    expect(plans.step("req-1", 3)?.state).toBe("done")
  })

  it("is skipped when the owner says no, and blocks the plan when the card expires", async () => {
    makePlan()
    await sweep()
    decideCard(tmp, cardsRaised[0], "no")
    await sweep()
    expect(plans.step("req-1", 3)).toMatchObject({ state: "skipped", approval: "declined" })

    requests.addCandidate({ id: "req-2", runId: "run-2", channel: "telegram", chatId: "owner-chat", agentId: "coder", text: "x", now: clock })
    requests.progress("req-2", clock)
    expect(api({ action: "accept", work: "ops", agentId: "coder", id: "req-2", steps: STEPS }).status).toBe(200)
    await sweep()
    const card2 = cardsRaised[1]
    await runApprovalsSweep({ ctx: { root: tmp, now: clock + 4 * 24 * 60 * MIN }, settings: { notifyAgent: true, digest: { enabled: false } } as any, log: () => {} })
    expect(readCard(tmp, card2)?.status).toBe("expired")
    await sweep()
    expect(plans.step("req-2", 3)).toMatchObject({ state: "blocked", approval: "expired" })
  })

  it("is not told to the agent as a card result: the plan acts on it", async () => {
    makePlan()
    await sweep()
    decideCard(tmp, cardsRaised[0], "yes")
    const told: string[] = []
    await runApprovalsSweep({
      ctx: { root: tmp, now: clock }, settings: { notifyAgent: true, digest: { enabled: false } } as any, log: () => {},
      tellAgent: async (agentId) => { told.push(agentId) },
    })
    expect(told).toEqual([])
  })

  it("is sent straight away when its kind needs no approval", async () => {
    settings.approveKinds = []
    makePlan([{ name: "Build", done: "PR merged" }, STEPS[2]])
    api({ action: "step", agentId: "coder", id: "req-1", step: 1, status: "done", evidence: "PR 7" })
    await sweep()
    expect(cardsRaised).toEqual([])
    expect(sent).toEqual([{ to: "telegram:client-chat", text: "The login fix is live." }])
  })
})

describe("the end of a plan", () => {
  it("closes the request and sends the owner one summary when every step is done", async () => {
    settings.approveKinds = []
    makePlan()
    api({ action: "step", agentId: "coder", id: "req-1", step: 1, status: "done", evidence: "https://example.com/pull/7" })
    await sweep()
    expect(notices).toEqual([])
    api({ action: "step", agentId: "devops", id: "req-1", step: 2, status: "done", evidence: "v1.2.3 live" })
    const res = await sweep()
    expect(res.finished).toBe(1)
    expect(plans.get("req-1")?.state).toBe("done")
    expect(requests.get("req-1")).toMatchObject({ state: "done", evidence: expect.stringContaining("Plan finished.") })
    expect(notices).toHaveLength(1)
    expect(notices[0].title).toMatch(/^Plan finished: \S/)
    expect(notices[0].message).toContain("3. Tell the client (coder) [done]: sent to telegram chat client-chat")
    await sweep()
    expect(notices).toHaveLength(1)
  })

  it("tries the summary again when it could not be sent", async () => {
    settings.approveKinds = []
    makePlan([{ name: "a", done: "x" }, { name: "b", done: "y" }])
    api({ action: "step", agentId: "coder", id: "req-1", step: 1, status: "done", evidence: "1" })
    api({ action: "step", agentId: "coder", id: "req-1", step: 2, status: "done", evidence: "2" })
    await sweep({ notify: async () => { throw new Error("offline") } })
    expect(plans.get("req-1")?.notifiedAt).toBeNull()
    await sweep()
    expect(notices).toHaveLength(1)
  })

  it("stops following a plan whose request was closed some other way", async () => {
    makePlan()
    requests.close("req-1", "dropped", "not needed", clock)
    await sweep()
    expect(plans.get("req-1")?.state).toBe("closed")
    expect(turns).toEqual([])
    expect(notices).toEqual([])
  })

  it("takes a new plan, step reports and proofs after a request is reopened over its closed plan", async () => {
    makePlan()
    requests.close("req-1", "dropped", "not needed", clock)
    await sweep()
    expect(plans.get("req-1")?.state).toBe("closed")
    expect(requests.reopen("req-1", "still needed", clock)).toBe(true)
    // The old closed plan no longer refuses a step report without a way on.
    const old = api({ action: "step", agentId: "coder", id: "req-1", step: 1, status: "done", evidence: "https://example.com/a" })
    expect(old.status).not.toBe(200)
    expect((old.body as any).error).toMatch(/accept it with new steps/)
    // 1. accept with new steps replaces the closed plan.
    const res = api({ action: "accept", work: "ops", agentId: "coder", id: "req-1", steps: [{ name: "Model", done: "upload link" }, { name: "Render", done: "clip link" }] })
    expect(res.status).toBe(200)
    expect((res.body as any).plan).toMatchObject({ state: "active", finishedAt: null })
    expect(plans.steps("req-1").map((s) => [s.idx, s.name, s.state])).toEqual([[1, "Model", "active"], [2, "Render", "pending"]])
    expect(plans.events("req-1").map((e) => e.kind)).toEqual(expect.arrayContaining(["created", "replaced"]))
    // 2. step reports go through.
    expect(api({ action: "step", agentId: "coder", id: "req-1", step: 1, status: "done", evidence: "https://example.com/a" }).status).toBe(200)
    expect(plans.step("req-1", 1)?.state).toBe("done")
    // An active plan is still one per request.
    expect(api({ action: "accept", work: "ops", agentId: "coder", id: "req-1", steps: STEPS }).status).toBe(409)
  })

  it("takes proofs on a reopened request whose plan is closed (#692 path)", async () => {
    makePlan()
    requests.close("req-1", "dropped", "not needed", clock)
    await sweep()
    requests.reopen("req-1", "still needed", clock)
    // 3. proofs are not refused because of the closed plan.
    const res = api({ action: "step", agentId: "coder", id: "req-1", text: "first part", proofs: [{ deliverable: "model", link: "https://example.com/a" }] })
    expect(res.status).toBe(200)
    expect((res.body as any).proofsAdded).toBeGreaterThan(0)
  })

  it("lets the owner skip or finish a step", () => {
    makePlan()
    expect(ownerStepAction(requests, plans, { requestId: "req-1", step: 2, action: "skip", detail: "deployed by hand" }, clock)).toBeNull()
    expect(ownerStepAction(requests, plans, { requestId: "req-1", step: 1, action: "done", work: "ops" }, clock)).toBeNull()
    expect(plans.steps("req-1").map((s) => s.state)).toEqual(["done", "skipped", "pending"])
    expect(ownerStepAction(requests, plans, { requestId: "req-1", step: 2, action: "skip" }, clock)).toMatch(/already skipped/)
  })
})

describe("reading a plan", () => {
  it("returns the plan, its steps and its log with the request", () => {
    makePlan()
    const res = handleRequestsApi("GET", "/requests/req-1", undefined, {
      store: requests, tracker, enabled: true, hasAgent: () => true, runningTurn: () => null, plans,
    })
    expect((res.body as any).steps).toHaveLength(3)
    expect((res.body as any).events[0].kind).toBe("created")
  })
})

describe("the dashboard card", () => {
  it("lists the plan's steps with their state", async () => {
    const { requestCard } = await import("../src/requests/card-view")
    makePlan()
    const card = requestCard(requests.get("req-1")!, requests, plans)
    expect(card.plan?.steps.map((s) => [s.name, s.agentId, s.state, s.approval])).toEqual([
      ["Build the fix", "coder", "active", null],
      ["Deploy", "devops", "pending", null],
      ["Tell the client", "coder", "pending", "none"],
    ])
    expect(requestCard(requests.get("req-1")!, requests).plan).toBeNull()
  })
})
