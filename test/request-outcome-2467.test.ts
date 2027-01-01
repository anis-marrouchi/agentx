import { describe, it, expect, beforeEach, afterEach } from "vitest"
import Database from "better-sqlite3"
import { RequestStore } from "../src/requests/store"
import { RequestTracker, type RequestSettings } from "../src/requests/tracker"
import { handleRequestsApi } from "../src/requests/daemon-api"
import { PlanStore } from "../src/requests/plan-store"
import { DEFAULT_PLAN_SETTINGS, parseSteps, planEvidence } from "../src/requests/plans"
import { DEFAULT_OWNER_CHECK, OwnerWordsCheck, ownerCheckPrompt } from "../src/requests/owner-check"
import { claimsOutcome, planWithoutOutcome, standInOnly, unprovenHeadline } from "../src/requests/outcome"

// #2467 item 11: a close proved by "/health shows 0.297.0" was read to the
// owner as "the new Settings is live", and nobody had opened Settings.

const SAID = "if 0.297 has the new settings pages, apply it and restart"
const settings: RequestSettings = { enabled: true, channels: [], from: ["telegram:4242"], staleAfterHours: 24, retentionDays: 90 }
const ID = "req-t1"
const SEEN = "the Settings button opens the new page, screenshot taken"

let db: Database.Database
let store: RequestStore
let plans: PlanStore
let tracker: RequestTracker

beforeEach(() => {
  db = new Database(":memory:")
  store = new RequestStore(db)
  plans = new PlanStore(db)
  tracker = new RequestTracker(store, () => settings, () => {}, () => 5_000)
  tracker.taskStarted({
    agentId: "coder", channel: "telegram", chatId: "chat-1", taskId: "t1", messagePreview: SAID, fullMessage: SAID,
    at: "", humanRoot: true, sender: { id: "4242" },
  } as any)
})
afterEach(() => { db.close() })

const api = (body: Record<string, unknown>) =>
  handleRequestsApi("POST", "/requests", { agentId: "coder", ...body }, {
    store, tracker, plans, enabled: true, hasAgent: (id) => id === "coder", now: 6_000,
    runningTurn: (agentId) => (agentId === "coder" ? { channel: "telegram", chatId: "chat-1" } : null),
  }, { taskId: "t1" })

const steps = (...done: string[]) => done.map((d, i) => ({ name: `step ${i + 1}`, done: d }))

describe("a plan names what the owner sees", () => {
  it("tells a stand-in from a visible outcome", () => {
    for (const t of ["/health shows version 0.297.0, commit 934e5cfe", "PR merged", "CI green and release published"]) expect(standInOnly(t), t).toBe(true)
    for (const t of [SEEN, "/health shows 0.487.0 and the toggle is on", "report posted", "invoice total matches", ""]) expect(standInOnly(t), t).toBe(false)
  })

  it("refuses one finished only by stand-ins, a message step included", () => {
    const parse = (raw: unknown) => parseSteps(raw, { createdBy: "coder", hasAgent: () => true, settings: DEFAULT_PLAN_SETTINGS })
    const blind = steps("PR merged", "/health shows 0.297.0")
    expect(parse(blind)).toMatchObject({ ok: false, error: expect.stringMatching(/no step checks what the owner will see/) })
    const told = { name: "Tell them", kind: "message", message: "The new Settings opens.", to: { channel: "telegram", chatId: "1" } }
    expect(parse([...blind, told]).ok).toBe(false)
    expect(parse([...blind, ...steps(SEEN)]).ok).toBe(true)
  })

  it("leaves a plan that is only about merges alone", () => {
    expect(planWithoutOutcome([{ kind: "task", doneWhen: "checks green" }, { kind: "task", doneWhen: "PR merged" }])).toBeNull()
  })

  it("keeps the screenshot of a long step evidence in the close", () => {
    const evidence = `Checked live. /health = 0.297.0, commit 934e5cfe. ${"The footer shows the version. ".repeat(5)}Screenshots: /tmp/proofs/settings-mesh.png (Mesh on)`
    expect(planEvidence([{ idx: 2, state: "done", evidence } as any])).toContain("(seen: /tmp/proofs/settings-mesh.png)")
  })
})

describe("a headline does not claim an outcome", () => {
  it("knows a claim from a task, a question and a condition", () => {
    for (const h of ["New release live on the Mac", "Team: the sign-in fix is live", "Mac on 0.297.0 with the new Settings", "Voice fix deployed"]) expect(claimsOutcome(h), h).toBe(true)
    for (const h of ["Put the partners page live", "Confirm the release is live on the Mac", "Tell you when the deploy is live", "Is the fix live?",
      "Team: check the fix is live", "Close issues whose work is merged", "Compare three hosting offers"]) expect(claimsOutcome(h), h).toBe(false)
  })

  it("allows one a plan step checks, and not one a stand-in or a message covers", () => {
    const h = "New Settings is live"
    expect(unprovenHeadline(h, [{ kind: "task", doneWhen: SEEN }])).toBeNull()
    expect(unprovenHeadline(h, [{ kind: "task", doneWhen: "the invoice page opens" }])).toMatch(/no plan step checks that/)
    expect(unprovenHeadline(h, [{ kind: "task", doneWhen: "settings PR merged" }])).toMatch(/no plan step/)
    expect(unprovenHeadline(h, [{ kind: "message", doneWhen: "the settings told" }])).toMatch(/no plan step/)
  })

  it("is refused by describe, accept and promise, and written once the plan checks it", () => {
    const headline = "New Settings is live"
    expect(api({ action: "describe", id: ID, headline }).status).toBe(400)
    expect(api({ action: "promise", owedTo: "owner", text: "send the link", headline }).status).toBe(400)
    expect(api({ action: "accept", id: ID, work: "ops", headline }).status).toBe(400)
    expect(store.get(ID)?.headline).toBeNull()
    expect(api({ action: "accept", id: ID, work: "ops", headline, steps: steps("release published", SEEN) }).status).toBe(200)
    expect(store.get(ID)?.headline).toBe(headline)
    expect(api({ action: "describe", id: ID, headline: "New Settings is live on the Mac" }).status).toBe(200)
  })
})

describe("every close has a filled verification", () => {
  const check = (at: number, over = {}) => new OwnerWordsCheck({
    store, settings: () => ({ ...DEFAULT_OWNER_CHECK, ...over }), generate: async () => '{"verdict":"match","why":"ok"}', now: () => at,
  })

  it("asks the judge to call a stand-in a mismatch", () => {
    store.close(ID, "done", "/health answered 0.297.0", 6_000, null, "plan")
    expect(ownerCheckPrompt(store.get(ID)!)).toMatch(/only a stand-in: a version or health answer[\s\S]*not "unclear"/)
  })

  it("says no check ran on a plan close", () => {
    store.close(ID, "done", "done", 6_000, null, "plan")
    expect(store.get(ID)).toMatchObject({ verifyState: "unverified", verifyDetail: "no check ran: closed on the word of plan" })
  })

  it("keeps an earlier check's answer", () => {
    store.markChecked(ID, "unverified", "its check never ran", 5_500)
    store.close(ID, "done", "done", 6_000, null, "coder")
    expect(store.get(ID)?.verifyDetail).toBe("its check never ran")
  })

  it("marks a close past the age limit skipped, also while the check is off", async () => {
    store.close(ID, "done", "done", 6_000, null, "coder")
    await check(7_000).run()
    expect(store.get(ID)?.ownerCheck).toBe("pending")
    await check(6_001 + 48 * 3600_000).run()
    expect(store.get(ID)).toMatchObject({ ownerCheck: "skipped", ownerCheckNote: "not checked: closed more than 48 hours ago" })
  })
})
