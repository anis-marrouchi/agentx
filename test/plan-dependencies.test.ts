import { describe, it, expect, beforeEach, afterEach } from "vitest"
import { mkdtempSync, rmSync } from "fs"
import { tmpdir } from "os"
import path from "path"
import Database from "better-sqlite3"
import { RequestStore } from "../src/requests/store"
import { PlanStore } from "../src/requests/plan-store"
import { DEFAULT_PLAN_SETTINGS, parseSteps } from "../src/requests/plans"
import { ownerStepAction, planNotice, reportStep, runPlansSweep, type PlanSweepDeps } from "../src/requests/plan-sweep"
import { activeStepAgentOf } from "../src/requests/loops"
import { matchProof } from "../src/requests/proof-schemas"

const AGENTS = new Set(["coder", "devops", "secretary"])
const PR = "https://github.com/acme/app/pull/7"

let tmp: string
let db: Database.Database
let requests: RequestStore
let plans: PlanStore
let clock: number
let turns: string[]

beforeEach(() => {
  tmp = mkdtempSync(path.join(tmpdir(), "agentx-deps-"))
  db = new Database(path.join(tmp, "db.sqlite"))
  requests = new RequestStore(db)
  plans = new PlanStore(db)
  clock = 1_000_000_000
  turns = []
  requests.addCandidate({ id: "req-1", runId: "run-1", channel: "telegram", chatId: "owner-chat", agentId: "coder", text: "Ship the fix", now: clock })
  requests.progress("req-1", clock)
})

afterEach(() => {
  db.close()
  rmSync(tmp, { recursive: true, force: true })
})

const parse = (raw: unknown[]) => parseSteps(raw, { createdBy: "coder", hasAgent: (id) => AGENTS.has(id), settings: DEFAULT_PLAN_SETTINGS })

function plan(raw: unknown[]) {
  const parsed = parse(raw)
  if (!parsed.ok) throw new Error(parsed.error)
  plans.create("req-1", "coder", parsed.steps, clock)
}

function sweep(store: PlanStore = plans) {
  return runPlansSweep({
    requests, plans: store, settings: DEFAULT_PLAN_SETTINGS,
    tellAgent: async (agentId) => { turns.push(agentId) },
    send: async () => {},
    notify: async () => {},
    raiseCard: () => "card",
    readCard: () => null,
    hasAgent: (id: string) => AGENTS.has(id),
    fetch: (async () => new Response("down", { status: 503 })) as any,
    log: () => {},
    now: clock,
  } as PlanSweepDeps)
}

const done = (step: number, extra: { evidence?: string; proof?: unknown } = { evidence: "checked" }) =>
  reportStep(requests, plans, { requestId: "req-1", step, status: "done", agentId: "coder", ...extra }, clock)
const states = () => plans.steps("req-1").map((s) => s.state)

const step = (name: string, over: Record<string, unknown> = {}) => ({ name, done: `${name} is done`, ...over })
const FORK = [
  step("build"),
  step("test", { agent: "devops", depends_on: [1] }),
  step("docs", { agent: "secretary", depends_on: [1] }),
  step("ship", { depends_on: [2, 3] }),
]

describe("depends_on at accept", () => {
  it.each([[[2]], [[3]], [[9]], [[1, 1]], [[0]], ["1"]])("refuses %j on step 2", (deps) => {
    const parsed = parse([step("a"), step("b", { depends_on: deps })])
    expect(parsed).toMatchObject({ ok: false, error: expect.stringContaining("step 2: depends_on") })
  })
})

describe("multi-active sweep", () => {
  it("keeps a plan without depends_on serial", async () => {
    plan([step("a"), step("b", { agent: "devops" }), step("c")])
    await sweep()
    expect(states()).toEqual(["active", "pending", "pending"])
    expect(done(2)).toContain("step 2 waits for step 1")
    expect(done(1)).toBeNull()
    await sweep()
    expect(states()).toEqual(["done", "active", "pending"])
  })

  it("starts both independent steps, and the join only after both", async () => {
    plan(FORK)
    expect(done(1)).toBeNull()
    await sweep()
    expect(states()).toEqual(["done", "active", "active", "pending"])
    expect(turns.sort()).toEqual(["devops", "secretary"])
    expect(activeStepAgentOf(plans)("req-1")).toBe("devops, secretary")
    expect(done(4)).toContain("step 4 waits for step 2, 3")
    expect(done(2)).toBeNull()
    await sweep()
    expect(states()).toEqual(["done", "done", "active", "pending"])
    expect(done(3)).toBeNull()
    await sweep()
    expect(states()).toEqual(["done", "done", "done", "active"])
  })

  it("lets the other branch go on while a blocked step holds its child", async () => {
    plan([step("a"), step("b", { agent: "devops", depends_on: [] }), step("c", { depends_on: [1] })])
    await sweep()
    reportStep(requests, plans, { requestId: "req-1", step: 1, status: "blocked", agentId: "coder", note: "no access" }, clock)
    expect(done(2)).toBeNull()
    await sweep()
    expect(states()).toEqual(["blocked", "done", "pending"])
    expect(plans.get("req-1")?.state).toBe("active")
  })

  it("keeps the request needing attention when another branch moves", async () => {
    plan([step("a"), step("b", { agent: "devops", depends_on: [] })])
    await sweep()
    reportStep(requests, plans, { requestId: "req-1", step: 1, status: "blocked", agentId: "coder", note: "no access" }, clock)
    expect(done(2)).toBeNull()
    expect(requests.get("req-1")?.state).toBe("needs_attention")
    expect(planNotice(plans, requests.get("req-1")!)?.text).toContain("no access")
    expect(ownerStepAction(requests, plans, { requestId: "req-1", step: 1, action: "retry" }, clock)).toBeNull()
    expect(requests.get("req-1")?.state).toBe("in_progress")
  })

  it("hands nothing out twice after a restart", async () => {
    plan(FORK)
    done(1)
    await sweep()
    const before = [...turns]
    await sweep(new PlanStore(db))
    expect(turns).toEqual(before)
    expect(states()).toEqual(["done", "active", "active", "pending"])
  })
})

describe("proof schemas", () => {
  const TESTS = { kind: "test", passed: 3, failed: 0, command: "npm test" }

  it("refuses an unknown schema, and a schema on a step the daemon finishes", () => {
    expect(parse([step("a", { proof: "vibes@1" }), step("b")]).ok).toBe(false)
    expect(parse([step("a", { proof: "test-pass@1", check: { url: "https://example.com" } }), step("b")]).ok).toBe(false)
  })

  it("names the field that does not match and leaves the step active", () => {
    plan([step("a", { proof: "test-pass@1" }), step("b")])
    expect(done(1)).toContain("test-pass@1: this step needs proof")
    expect(done(1, { proof: { ...TESTS, failed: 2 } })).toBe("test-pass@1: failed must be 0, got 2")
    expect(states()[0]).toBe("active")
    expect(done(1, { proof: TESTS })).toBeNull()
    expect(plans.steps("req-1")[0].evidence).toBe("test: npm test (3 passed, 0 failed)")
  })

  it("holds a replacement proof to the schema", () => {
    plan([step("a", { proof: "pr-merged@1" }), step("b")])
    expect(done(1, { proof: { kind: "link", url: PR } })).toBeNull()
    expect(done(1, { evidence: "https://example.com/other" })).toContain("pr-merged@1")
    expect(done(1, { proof: { kind: "link", url: "https://github.com/acme/app/pull/8" } })).toBeNull()
    expect(plans.steps("req-1")[0].evidence).toBe("https://github.com/acme/app/pull/8")
  })

  it("takes only a pull or merge request link for pr-merged@1", () => {
    expect(matchProof("pr-merged@1", { kind: "link", url: "https://gitlab.example.com/a/b/-/merge_requests/4" })).toHaveProperty("evidence")
    expect(matchProof("pr-merged@1", { kind: "link", url: "https://github.com/acme/app/issues/7" })).toHaveProperty("error")
  })
})
