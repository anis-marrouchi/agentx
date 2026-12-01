import { describe, it, expect, beforeEach, afterEach } from "vitest"
import { mkdtempSync, rmSync } from "fs"
import { tmpdir } from "os"
import path from "path"
import Database from "better-sqlite3"
import { firstLink, RequestStore } from "../src/requests/store"
import { PlanStore } from "../src/requests/plan-store"
import { reportStep } from "../src/requests/plan-sweep"
import { planDeliverables, missingProofs } from "../src/requests/close-proof"

// req-01M8EHFX: a step whose only link was the request's home kept no
// proof, and a done step could not be given a new one, so the close of the
// plan was held for good.

const REQ = "req-home"
const HOME = "https://github.com/acme/app/pull/2481"
const PR = "https://github.com/acme/app/pull/2500"

let tmp: string
let db: Database.Database
let requests: RequestStore
let plans: PlanStore
const now = Date.UTC(2026, 11, 1, 9, 0)

beforeEach(() => {
  tmp = mkdtempSync(path.join(tmpdir(), "agentx-home-proof-"))
  db = new Database(path.join(tmp, "db.sqlite"))
  requests = new RequestStore(db)
  plans = new PlanStore(db)
  requests.addCandidate({ id: REQ, runId: "run-1", channel: "a2a", chatId: "a2a:pm:coder", agentId: "coder", text: "Fix it and deploy", now })
  requests.progress(REQ, now)
  requests.setHome(REQ, { kind: "issue", link: HOME }, now)
  plans.create(REQ, "pm", [
    { name: "Fix it", kind: "task", agentId: "coder", doneWhen: "PR merged", needsApproval: false },
    { name: "Deploy", kind: "deploy", agentId: "devops", doneWhen: "live", needsApproval: false },
  ], now)
})

afterEach(() => {
  db.close()
  rmSync(tmp, { recursive: true, force: true })
})

const step1 = () => plans.step(REQ, 1)!

describe("plan step proof is never the request's home", () => {
  it("refuses a done whose first link is the home, and the step stays open", () => {
    const err = reportStep(requests, plans, { requestId: REQ, step: 1, status: "done", agentId: "coder", evidence: `${HOME}/ merged` }, now)
    expect(err).toMatch(/home, which proves nothing/)
    expect(step1().state).not.toBe("done")
  })

  it("takes a done whose first link is another link, even with the home after it", () => {
    expect(reportStep(requests, plans, { requestId: REQ, step: 1, status: "done", agentId: "coder", evidence: `${PR} merged, home ${HOME}` }, now)).toBeNull()
    expect(step1().state).toBe("done")
  })

  it("takes a done with no link, as before", () => {
    expect(reportStep(requests, plans, { requestId: REQ, step: 1, status: "done", agentId: "coder", evidence: "merged" }, now)).toBeNull()
  })
})

describe("a done step's proof can be replaced", () => {
  beforeEach(() => {
    // A step finished before this fix, with the home as its only link.
    plans.updateStep(REQ, 1, { state: "done", evidence: `${HOME} merged`, updatedAt: now })
  })

  it("the step owner gives it a new link, and the close then counts it", () => {
    const linkOf = firstLink
    const before = planDeliverables(plans.steps(REQ), linkOf)!
    expect(missingProofs(requests.get(REQ)!, before)).toContain("1. Fix it")

    expect(reportStep(requests, plans, { requestId: REQ, step: 1, status: "done", agentId: "coder", evidence: `${PR} merged` }, now + 1)).toBeNull()
    expect(step1().state).toBe("done")
    expect(step1().evidence).toBe(`${PR} merged`)
    const after = planDeliverables(plans.steps(REQ), linkOf)!
    expect(missingProofs(requests.get(REQ)!, after)).not.toContain("1. Fix it")
  })

  it("the plan writer may replace it too; another agent may not", () => {
    expect(reportStep(requests, plans, { requestId: REQ, step: 1, status: "done", agentId: "devops", evidence: PR }, now)).toMatch(/belongs to coder/)
    expect(reportStep(requests, plans, { requestId: REQ, step: 1, status: "done", agentId: "pm", evidence: PR }, now)).toBeNull()
  })

  it("refuses the home again, the same link, and a re-report with no link", () => {
    expect(reportStep(requests, plans, { requestId: REQ, step: 1, status: "done", agentId: "coder", evidence: HOME }, now)).toMatch(/proves nothing/)
    expect(reportStep(requests, plans, { requestId: REQ, step: 1, status: "done", agentId: "coder", evidence: PR }, now)).toBeNull()
    expect(reportStep(requests, plans, { requestId: REQ, step: 1, status: "done", agentId: "coder", evidence: `${PR}/` }, now)).toMatch(/already has/)
    expect(reportStep(requests, plans, { requestId: REQ, step: 1, status: "done", agentId: "coder", evidence: "merged" }, now)).toMatch(/already done: to give it a new proof/)
  })

  it("progress on a done step is still refused", () => {
    expect(reportStep(requests, plans, { requestId: REQ, step: 1, status: "progress", agentId: "coder", note: "x" }, now)).toMatch(/already done/)
  })
})
