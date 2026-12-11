import { describe, it, expect, afterEach } from "vitest"
import { mkdtempSync, rmSync } from "fs"
import { tmpdir } from "os"
import path from "path"
import Database from "better-sqlite3"
import { RequestStore } from "../src/requests/store"
import { PlanStore } from "../src/requests/plan-store"
import { handleRequestsCall } from "../src/requests/daemon-api"
import type { ProofChecker } from "../src/requests/proof-check"

const PR = "https://github.com/acme/app/pull/7"
let tmp: string
let db: Database.Database

afterEach(() => {
  db.close()
  rmSync(tmp, { recursive: true, force: true })
})

async function report(proofCheck: ProofChecker) {
  tmp = mkdtempSync(path.join(tmpdir(), "agentx-merged-"))
  db = new Database(path.join(tmp, "db.sqlite"))
  const store = new RequestStore(db)
  const plans = new PlanStore(db)
  store.addCandidate({ id: "req-1", runId: "run-1", channel: "telegram", chatId: "c", agentId: "coder", text: "Ship it", now: Date.now() })
  store.progress("req-1", Date.now())
  const base = { kind: "task", agentId: "coder", doneWhen: "merged", needsApproval: false }
  plans.create("req-1", "coder", [{ ...base, name: "merge", proofSchema: "pr-merged@1" }, { ...base, name: "tell" }], Date.now())
  const reply = await handleRequestsCall(
    "POST", "/requests",
    { action: "step", id: "req-1", agentId: "coder", step: 1, status: "done", proof: { kind: "link", url: PR } },
    { store, plans, proofCheck, enabled: true, hasAgent: () => true, runningTurn: () => ({ channel: "telegram", chatId: "c" }) } as any,
  )
  return { reply, step: plans.steps("req-1")[0] }
}

describe("pr-merged@1 on a step report", () => {
  it("finishes the step when the link is found merged", async () => {
    const { reply, step } = await report(async () => ({ verify: { state: "verified", detail: "merged" }, refuse: null, results: [] }))
    expect(reply.status).toBe(200)
    expect(step).toMatchObject({ state: "done", evidence: PR })
  })

  it("leaves the step active when the check refuses", async () => {
    const { reply, step } = await report(async () => ({ verify: { state: "unverified", detail: "open" }, refuse: "the pull request is still open", results: [] }))
    expect(reply).toMatchObject({ status: 409, body: { error: "pr-merged@1: the pull request is still open" } })
    expect(step.state).toBe("active")
  })

  it("marks the proof unverified in warn mode", async () => {
    const { step } = await report(async () => ({ verify: { state: "unverified", detail: "still open" }, refuse: null, results: [] }))
    expect(step).toMatchObject({ state: "done", evidence: `${PR} · [unverified: still open]` })
  })
})
