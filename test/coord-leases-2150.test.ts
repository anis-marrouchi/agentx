// #2150 PR D: the home lease in SQLite (`coord_leases`) and the guest
// coordination verbs. One row per (home, agent): a local run and a guest
// acting as that agent are one writer on the home.
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import Database from "better-sqlite3"
import { RequestStore } from "../src/requests/store"
import { PlanStore } from "../src/requests/plan-store"
import { ThreadStore } from "../src/requests/thread-store"
import { reportStep } from "../src/requests/plan-sweep"
import { CoordLeaseStore, GUEST_LEASE_TTL_MS, type LeaseClaim } from "../src/coord/leases"
import { COORD_PREFIX, handleCoordVerb, type CoordVerbDeps } from "../src/coord/guest-verbs"
import { explainAccess } from "../src/coord/explain"
import { WorkLanes, leaseHomeOfText, type HomeEntry } from "../src/agents/work-lane"
import { ClaimTaken } from "../src/admission/queue"
import { crowdedHome,type HomeActor } from "../src/a2a/home-owner"
import type { GuestGrant } from "../src/guests/store"

const R1 = "req-01M9DR9BNWW3KAAGM471PKQS61"
const R2 = "req-01M9DR9BNWW3KAAGM471PKQS62"
const LINK = "https://github.com/o/r/issues/5"
const HOME = leaseHomeOfText(LINK)!
const OTHER_LINK = "https://github.com/o/r/issues/6"
const T0 = Date.parse("2026-12-01T10:00:00Z")

let db: Database.Database
let requests: RequestStore
let plans: PlanStore
let thread: ThreadStore
let leases: CoordLeaseStore
let now: number
let grants: Map<string, GuestGrant>
let logs: string[]

function grant(over: Partial<GuestGrant> = {}): GuestGrant {
  const g: GuestGrant = {
    id: "g_1", name: "Support", guest: "Acme", agentId: "coder", folders: [], skills: [], commands: [],
    homes: [HOME], level: "act", state: "active", tokenId: "t1",
    createdAt: "2026-11-30T00:00:00.000Z", expiresAt: "2027-01-01T00:00:00.000Z", usage: { turns: 0, tokens: 0 },
    ...over,
  }
  grants.set(g.id, g)
  return g
}

function deps(over: Partial<CoordVerbDeps> = {}): CoordVerbDeps {
  return {
    requests, plans, thread, leases, node: "mac", now: () => now, sleep: async (ms) => { now += ms },
    regrant: (id) => grants.get(id) ?? null, log: (l) => logs.push(l), ...over,
  }
}

const call = (g: GuestGrant, method: string, path: string, body?: Record<string, unknown>, query = "", d = deps()) =>
  handleCoordVerb(method, `${COORD_PREFIX}${path}`, new URLSearchParams(query), body, g, d)

const local = (lane: string, leaseId: string, node = "mac"): LeaseClaim =>
  ({ home: HOME, lane, leaseId, holderKind: "local", holderNode: node, expiresAt: null })
const guestClaim = (lane: string, leaseId: string, grantId: string, expiresAt: number): LeaseClaim =>
  ({ home: HOME, lane, leaseId, holderKind: "guest", holderNode: "mac", grantId, expiresAt })

beforeEach(() => {
  db = new Database(":memory:")
  requests = new RequestStore(db)
  plans = new PlanStore(db)
  thread = new ThreadStore(db)
  leases = new CoordLeaseStore(db)
  now = T0
  grants = new Map()
  logs = []
  requests.addPromise({ id: R1, channel: "a2a", chatId: `a2a:pm:coder:${R1}`, agentId: "coder", text: "work", owedTo: "pm", home: { kind: "issue", link: LINK }, now })
  requests.addPromise({ id: R2, channel: "a2a", chatId: `a2a:pm:coder:${R2}`, agentId: "coder", text: "other", owedTo: "pm", home: { kind: "issue", link: OTHER_LINK }, now })
  plans.create(R1, "pm", [
    { name: "Build", kind: "work", agentId: "coder", doneWhen: "PR open", needsApproval: false },
    { name: "Review", kind: "work", agentId: "pm", doneWhen: "PASS", needsApproval: false },
    { name: "Ship", kind: "work", agentId: "coder", doneWhen: "merged", needsApproval: false },
  ], now)
})
afterEach(() => db.close())

describe("coord_leases: the row", () => {
  it("one acquire wins; the loser reads the holder", () => {
    expect(leases.acquire(local("coder", "lease-1"), now)).toMatchObject({ ok: true })
    const lost = leases.acquire(guestClaim("coder", "glease-x", "g_1", now + GUEST_LEASE_TTL_MS), now)
    expect(lost).toMatchObject({ ok: false, holder: { leaseId: "lease-1", holderKind: "local", expiresAt: null } })
  })

  it("two agents on one home each hold their own row", () => {
    expect(leases.acquire(local("coder", "lease-1"), now).ok).toBe(true)
    expect(leases.acquire(local("devops", "lease-2"), now).ok).toBe(true)
    expect(leases.onHome(HOME, now).map((l) => l.lane).sort()).toEqual(["coder", "devops"])
  })

  it("a local row never expires: a day later, and after a clock jump, it still holds", () => {
    leases.acquire(local("coder", "lease-1"), now)
    for (const later of [now + 86_400_000, now + 10 * 365 * 86_400_000]) {
      expect(leases.acquire(guestClaim("coder", "glease-y", "g_1", later + 1), later).ok).toBe(false)
      expect(leases.holder(HOME, "coder", later)?.leaseId).toBe("lease-1")
    }
  })

  it("an expired guest row is taken; a live one is not", () => {
    leases.acquire(guestClaim("coder", "glease-a", "g_1", now + 1000), now)
    expect(leases.acquire(guestClaim("coder", "glease-b", "g_2", now + 5000), now + 500).ok).toBe(false)
    expect(leases.acquire(guestClaim("coder", "glease-b", "g_2", now + 5000), now + 1001)).toMatchObject({ ok: true, lease: { grantId: "g_2" } })
  })

  it("renew is for the own live guest row only", () => {
    leases.acquire(guestClaim("coder", "glease-a", "g_1", now + 1000), now)
    expect(leases.renew(HOME, "coder", "glease-a", "g_2", now + 9000, now)).toBeNull()
    expect(leases.renew(HOME, "coder", "glease-a", "g_1", now + 9000, now)?.expiresAt).toBe(now + 9000)
    expect(leases.renew(HOME, "coder", "glease-a", "g_1", now + 99_000, now + 9001)).toBeNull()
  })

  it("the boot delete clears this node's local rows and keeps guest rows and other nodes' rows", () => {
    leases.acquire(local("coder", "lease-1"), now)
    leases.acquire(local("devops", "lease-2", "box"), now)
    leases.acquire({ ...guestClaim("pm", "glease-a", "g_1", now + 60_000) }, now)
    expect(leases.clearLocal("mac")).toBe(1)
    expect(leases.onHome(HOME, now).map((l) => l.leaseId).sort()).toEqual(["glease-a", "lease-2"])
  })

  it("releaseGrant frees every row of that grant", () => {
    leases.acquire(guestClaim("coder", "glease-a", "g_1", now + 60_000), now)
    leases.acquire({ ...guestClaim("pm", "glease-b", "g_1", now + 60_000), home: "o/r#9" }, now)
    leases.acquire(guestClaim("devops", "glease-c", "g_2", now + 60_000), now)
    expect(leases.releaseGrant("g_1")).toBe(2)
    expect(leases.onHome(HOME, now).map((l) => l.leaseId)).toEqual(["glease-c"])
  })
})

describe("homeWait with the row", () => {
  function lanes(t: { now: number }) {
    const l = new WorkLanes({ now: () => t.now, log: (x) => logs.push(x) })
    l.setLeaseRows(leases, "mac")
    return l
  }
  function hold(l: WorkLanes): HomeEntry {
    const w = l.homeWait("coder", HOME)
    expect(w.check()).toBeNull()
    w.claim()
    return w.entry!
  }

  it("a local run writes its row and frees it on release; the task id lands on the row", () => {
    const t = { now }
    const l = lanes(t)
    const e = hold(l)
    e.setTaskId("task-1")
    expect(leases.holder(HOME, "coder", t.now)).toMatchObject({ leaseId: e.holderId, holderKind: "local", taskId: "task-1", expiresAt: null })
    e.release({ text: "ok", ok: true })
    expect(leases.row(HOME, "coder")).toBeNull()
  })

  it("the second run of the same agent waits for the first, then takes the row", async () => {
    const l = lanes({ now })
    const a = hold(l)
    expect(l.homeWait("coder", HOME).check()).toMatchObject({ holderId: a.holderId })
    a.release({ text: "done", ok: true })
    await new Promise((r) => setImmediate(r))
    expect(leases.holder(HOME, "coder", now)).toBeNull()
    const second = hold(l)
    expect(leases.holder(HOME, "coder", now)?.leaseId).toBe(second.holderId)
  })

  it("a claim on a guest's row says it is taken, and the guest stays named past the re-read", () => {
    leases.acquire({ ...guestClaim("coder", "glease-a", "g_1", now + GUEST_LEASE_TTL_MS), taskId: `${R1}#1` }, now)
    const t = { now }
    const w = lanes(t).homeWait("coder", HOME)
    let thrown: unknown
    try { w.claim() } catch (e) { thrown = e }
    expect(thrown).toBeInstanceOf(ClaimTaken)
    expect((thrown as ClaimTaken).wait).toMatchObject({ kind: "home", behind: `${R1}#1` })
    expect(w.entry).toBeUndefined()
    t.now += 3000
    expect(w.check()).toMatchObject({ holderId: "glease-a", taskId: `${R1}#1` })
    expect(w.refuse()).toEqual({ by: `${R1}#1`, waitedMs: 3000 })
  })

  it("a local run takes the home once the guest's row expires", () => {
    leases.acquire(guestClaim("coder", "glease-a", "g_1", now + 2500), now)
    const t = { now }
    const w = lanes(t).homeWait("coder", HOME)
    expect(() => w.claim()).toThrow(ClaimTaken)
    t.now += 1500
    expect(w.check()).not.toBeNull()
    t.now += 1500
    expect(w.check()).toBeNull()
    w.claim()
    expect(leases.holder(HOME, "coder", t.now)?.leaseId).toBe(w.entry!.holderId)
  })

  it("a leftover local row of this node (no run of this process) is freed and taken", () => {
    leases.acquire(local("coder", "lease-old"), now)
    const e = hold(lanes({ now }))
    expect(leases.holder(HOME, "coder", now)?.leaseId).toBe(e.holderId)
    expect(logs.some((x) => x.includes("lease-old") && x.includes("freed"))).toBe(true)
  })

  it("a database error does not stop the run: the home is held in this process", async () => {
    const l = new WorkLanes({ log: (x) => logs.push(x) })
    l.setLeaseRows({ acquire: () => { throw new Error("disk") }, release: () => false, setTask: () => {}, holder: () => null }, "mac")
    const e = hold(l)
    expect(l.homeHolder("coder", HOME)).toMatchObject({ holderId: e.holderId, kind: "local" })
    expect(logs.some((x) => x.includes("held in this process only"))).toBe(true)
    e.release({ text: "", ok: true })
  })

  it("homeHolder reads a guest's row when no local run holds the home", () => {
    leases.acquire(guestClaim("coder", "glease-a", "g_1", now + 60_000), now)
    expect(lanes({ now }).homeHolder("coder", HOME)).toMatchObject({ holderId: "glease-a", kind: "guest", grantId: "g_1", expiresAt: now + 60_000 })
  })
})

describe("guest verbs: claim and complete", () => {
  it("a guest claims its agent's step, renews by claiming again, and completes it; the row is freed", async () => {
    const g = grant()
    const c = await call(g, "POST", `/requests/${R1}/steps/1/claim`)
    expect(c).toMatchObject({ status: 200, body: { home: HOME, renewed: false } })
    const leaseId = (c!.body as any).leaseId as string
    expect(leases.holder(HOME, "coder", now)).toMatchObject({ holderKind: "guest", grantId: "g_1", taskId: `${R1}#1`, expiresAt: now + GUEST_LEASE_TTL_MS })
    now += 60_000
    expect(await call(g, "POST", `/requests/${R1}/steps/1/claim`)).toMatchObject({ status: 200, body: { leaseId, renewed: true } })
    expect(leases.row(HOME, "coder")?.expiresAt).toBe(now + GUEST_LEASE_TTL_MS)
    const done = await call(g, "POST", `/requests/${R1}/steps/1/complete`, { leaseId, evidence: "https://github.com/o/r/pull/7" })
    expect(done).toMatchObject({ status: 200, body: { state: "done" } })
    expect(plans.step(R1, 1)?.state).toBe("done")
    expect(leases.row(HOME, "coder")).toBeNull()
  })

  it("a claim while a local run of that agent holds the home gets home_busy, the holder named", async () => {
    leases.acquire({ ...local("coder", "lease-1"), taskId: "task-9" }, now)
    const r = await call(grant(), "POST", `/requests/${R1}/steps/1/claim`)
    expect(r).toMatchObject({ status: 409, body: { error: "home_busy", holder: { kind: "local", holderId: "lease-1", taskId: "task-9", node: "mac", expiresAt: null } } })
  })

  it("two guests of one agent race: one holds, the other gets home_busy with the first grant named", async () => {
    const [a, b] = await Promise.all([
      call(grant({ id: "g_1" }), "POST", `/requests/${R1}/steps/1/claim`),
      call(grant({ id: "g_2", tokenId: "t2" }), "POST", `/requests/${R1}/steps/1/claim`),
    ])
    expect([a!.status, b!.status]).toEqual([200, 409])
    expect(b!.body).toMatchObject({ error: "home_busy", holder: { kind: "guest", grantId: "g_1" } })
  })

  it("an expired guest row is taken by the next claim; the old lease is lost", async () => {
    const first = await call(grant({ id: "g_1" }), "POST", `/requests/${R1}/steps/1/claim`)
    now += GUEST_LEASE_TTL_MS + 1
    expect(await call(grant({ id: "g_2", tokenId: "t2" }), "POST", `/requests/${R1}/steps/1/claim`)).toMatchObject({ status: 200 })
    const lost = await call(grants.get("g_1")!, "POST", `/requests/${R1}/steps/1/complete`, { leaseId: (first!.body as any).leaseId, evidence: "https://github.com/o/r/pull/7" })
    expect(lost).toMatchObject({ status: 409, body: { error: "lease_lost" } })
    expect(plans.step(R1, 1)?.state).not.toBe("done")
  })

  it("complete without a lease, or with a freed one, is lease_lost", async () => {
    const g = grant()
    expect(await call(g, "POST", `/requests/${R1}/steps/1/complete`, { evidence: "x" })).toMatchObject({ status: 409, body: { error: "lease_lost" } })
    const c = await call(g, "POST", `/requests/${R1}/steps/1/claim`)
    leases.releaseGrant("g_1")
    expect(await call(g, "POST", `/requests/${R1}/steps/1/complete`, { leaseId: (c!.body as any).leaseId, evidence: "x" })).toMatchObject({ status: 409, body: { error: "lease_lost" } })
  })

  it("a guest may not claim another agent's step", async () => {
    expect(await call(grant(), "POST", `/requests/${R1}/steps/2/claim`)).toMatchObject({ status: 403, body: { rule: "step.owner" } })
  })

  it("the plan's rules still hold: step 3 cannot be finished before step 2", async () => {
    const g = grant()
    const c = await call(g, "POST", `/requests/${R1}/steps/3/claim`)
    const r = await call(g, "POST", `/requests/${R1}/steps/3/complete`, { leaseId: (c!.body as any).leaseId, evidence: "https://github.com/o/r/pull/7" })
    expect(r).toMatchObject({ status: 409 })
    expect((r!.body as any).error).toMatch(/waits for step/)
    expect(plans.step(R1, 3)?.state).not.toBe("done")
  })

  it("as a guest, the plan's writer may not finish another agent's step", () => {
    // pm wrote the plan; a guest acting as pm is not the writer.
    const err = reportStep(requests, plans, { requestId: R1, step: 1, status: "done", agentId: "pm", asGuest: true, evidence: "https://github.com/o/r/pull/7" }, now)
    expect(err).toBe("step 1 belongs to coder")
    expect(reportStep(requests, plans, { requestId: R1, step: 1, status: "done", agentId: "pm", evidence: "https://github.com/o/r/pull/7" }, now)).toBeNull()
  })

  it("a claim at level propose is refused by the level rule", async () => {
    expect(await call(grant({ level: "propose" }), "POST", `/requests/${R1}/steps/1/claim`)).toMatchObject({ status: 403, body: { rule: "grant.level" } })
  })

  it("a paused grant is refused", async () => {
    expect((await call(grant({ state: "paused" }), "POST", `/requests/${R1}/steps/1/claim`))!.status).toBe(403)
  })
})

describe("guest verbs: homes, thread and list", () => {
  it("a request on a home outside the grant reads as unknown", async () => {
    const r = await call(grant(), "GET", `/requests/${R2}/thread`)
    expect(r).toMatchObject({ status: 404, body: { rule: "grant.homes" } })
    expect((r!.body as any).error).toContain("no request")
  })

  it("a grant with no homes gets the rule's own refusal", async () => {
    const r = await call(grant({ homes: [] }), "GET", `/requests/${R1}/thread`)
    expect(r).toMatchObject({ body: { rule: "grant.homes" } })
  })

  it("lists the open requests on a home of the grant, with the steps that are its agent's", async () => {
    const r = await call(grant(), "GET", "/requests", undefined, `home=${encodeURIComponent(LINK)}`)
    expect(r!.status).toBe(200)
    const reqs = (r!.body as any).requests
    expect(reqs.map((x: any) => x.id)).toEqual([R1])
    expect(reqs[0].steps.map((s: any) => [s.step, s.yours])).toEqual([[1, true], [2, false], [3, true]])
    expect((await call(grant(), "GET", "/requests", undefined, `home=${encodeURIComponent(OTHER_LINK)}`))!.body).toMatchObject({ rule: "grant.homes" })
  })

  it("post at level report is refused; at propose it lands on the thread as the guest", async () => {
    expect((await call(grant({ level: "report" }), "POST", `/requests/${R1}/thread`, { kind: "message", body: "hi" }))!.status).toBe(403)
    const p = await call(grant({ level: "propose" }), "POST", `/requests/${R1}/thread`, { kind: "message", body: "found the cause" })
    expect(p!.status).toBe(200)
    expect(thread.after(R1).filter((r) => r.from?.startsWith("guest:")).map((r) => [r.from, r.body])).toEqual([["guest:g_1", "found the cause"]])
  })

  it("read with wait returns a row posted while waiting", async () => {
    const g = grant({ level: "report" })
    let wakes = 0
    const d = deps({ sleep: async (ms) => { now += ms; if (++wakes === 2) thread.post(R1, "coder", "PR open", now) } })
    const last = thread.after(R1).at(-1)?.id ?? 0
    const r = await call(g, "GET", `/requests/${R1}/thread`, undefined, `after=${last}&wait=30`, d)
    expect(r).toMatchObject({ status: 200, body: { rows: [{ body: "PR open" }] } })
    expect(wakes).toBe(2)
  })

  it("wait checks the grant again on each wake: paused while waiting is refused", async () => {
    const g = grant({ level: "report" })
    const d = deps({ sleep: async (ms) => { now += ms; grants.set("g_1", { ...g, state: "paused" }) } })
    const last = thread.after(R1).at(-1)?.id ?? 0
    expect((await call(g, "GET", `/requests/${R1}/thread`, undefined, `after=${last}&wait=30`, d))!.status).toBe(403)
  })

  it("wait over 60 s is refused", async () => {
    expect((await call(grant(), "GET", `/requests/${R1}/thread`, undefined, "wait=61"))!.status).toBe(400)
  })
})

describe("explain and the crowded note name the holder", () => {
  it("explain names a guest holder with its end", () => {
    const g = grant()
    const exp = explainAccess({ who: "coder", home: HOME, action: "claim" }, {
      hasAgent: () => true, getGrant: (id) => grants.get(id) ?? null,
      holder: () => ({ holderId: "glease-a", kind: "guest", grantId: "g_1", startedAt: now, expiresAt: now + 60_000 }),
    })
    expect(exp.ok).toBe(true)
    if (!exp.ok) return
    const rule = exp.explanation.because.find((r) => r.rule === "home.lease")!
    expect(rule.detail).toContain("guest grant g_1")
    expect(exp.explanation.holder).toMatchObject({ kind: "guest", grantId: "g_1", expiresAt: new Date(now + 60_000).toISOString() })
    void g
  })

  it("the crowded-home note names who is on the home now", () => {
    const rows: HomeActor[] = ["a", "b", "c", "d", "e", "f"].map((x, i) => ({ caller: "pm", callee: x, startedAt: i }))
    const crowd = crowdedHome(rows, HOME, 5, "a", ["coder (guest grant g_1)"])
    expect(crowd?.note).toContain(`On ${HOME} now: coder (guest grant g_1).`)
    expect(crowdedHome(rows, HOME, 5, "a")?.note).not.toContain("now:")
  })
})
