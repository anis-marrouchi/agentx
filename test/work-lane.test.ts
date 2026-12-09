import { describe, it, expect, afterEach } from "vitest"
import { mkdtempSync, rmSync } from "fs"
import { tmpdir } from "os"
import path from "path"
import { WorkLanes, workKeyOf, takesNotices, SAME_WORK_MARKER } from "../src/agents/work-lane"
import { openDb, closeDb } from "../src/storage/sqlite"
import { readSignals, setSignalDb } from "../src/improve/signals"

const REQ = "req-01M6TKA0XQ92ADP3408JTM88S6"

describe("workKeyOf", () => {
  it("keys an agent's message on the owner's request it names", () => {
    expect(workKeyOf(`About the posting box (${REQ}): go.`, "a2a")).toBe(REQ)
    expect(workKeyOf(`[agentx:plan-step id=${REQ} step=1] You own step 1`, "requests")).toBe(REQ)
  })
  it("never holds back a person's chat or a message with no request", () => {
    expect(workKeyOf(`Do ${REQ} now`, "app")).toBeNull()
    expect(workKeyOf(`Do ${REQ} now`, "telegram")).toBeNull()
    expect(workKeyOf("Deploy the fix", "a2a")).toBeNull()
  })
  it("never holds back the operator's or a visitor's chat", () => {
    for (const ch of ["dashboard", "web-chat", "tui", "admin", "test-drive", "guest", "public-api"]) {
      expect(workKeyOf(`Do ${REQ} now`, ch)).toBeNull()
    }
  })
})

describe("takesNotices", () => {
  it("lets notices ride only on agent work", () => {
    for (const ch of ["a2a", "cron", "workflow", "reminder", "events", "business"]) expect(takesNotices(ch)).toBe(true)
  })
  it("keeps notices off person, visitor and parsed internal runs", () => {
    for (const ch of ["app", "telegram", "guest", "public-api", "web-chat", "dashboard", "subagent", "api", "whatsapp-triage", "selftest", undefined]) {
      expect(takesNotices(ch)).toBe(false)
    }
  })
})

describe("WorkLanes.lastActivity (#2891)", () => {
  it("is now while a run holds the lane, its end after, and null once forgotten or only queued", async () => {
    let t = 1_000_000
    const lanes = new WorkLanes({ now: () => t })
    expect(lanes.lastActivity("devops", REQ)).toBeNull()
    const run = await lanes.enter("devops", REQ)
    t += 5_000
    expect(lanes.lastActivity("devops", REQ)).toBe(t)
    expect(lanes.lastActivity("coder", REQ)).toBeNull()
    run.release({ text: "done", ok: true })
    const endedAt = t
    t += 60_000
    expect(lanes.lastActivity("devops", REQ)).toBe(endedAt)
    t += 45 * 60_000
    expect(lanes.lastActivity("devops", REQ)).toBeNull()
    const queued = await lanes.enter("coder", REQ)
    queued.release({ text: "", ok: false, ran: false })
    expect(lanes.lastActivity("coder", REQ)).toBeNull()
  })
})

describe("WorkLanes", () => {
  it("makes a second run of the same agent on the same request wait, then tells it what the first said", async () => {
    const lanes = new WorkLanes()
    const first = await lanes.enter("devops", REQ, "root-a")
    expect(first.note).toBe("")
    let secondNote: string | null = null
    const second = lanes.enter("devops", REQ, "root-b").then((e) => { secondNote = e.note; return e })
    await new Promise((r) => setTimeout(r, 20))
    expect(secondNote).toBeNull()
    first.release({ text: "Box posting-1 built at 10.0.0.5.", ok: true })
    const e2 = await second
    expect(secondNote).toContain(SAME_WORK_MARKER)
    expect(e2.note).toContain("Box posting-1 built at 10.0.0.5.")
    expect(e2.note).toContain("Do not do again what it already did")
    e2.release({ text: "ok", ok: true })
  })

  it("lets other agents, other requests and the same chain of work through at once", async () => {
    const lanes = new WorkLanes()
    const held = await lanes.enter("devops", REQ, "root-a")
    const quick = (p: Promise<unknown>) => Promise.race([p.then(() => true), new Promise((r) => setTimeout(() => r(false), 50))])
    expect(await quick(lanes.enter("coder", REQ, "root-b"))).toBe(true)
    expect(await quick(lanes.enter("devops", "req-01M6TKA0XQ92ADP3408JTM88S7", "root-b"))).toBe(true)
    expect(await quick(lanes.enter("devops", REQ, "root-a"))).toBe(true)
    held.release({ text: "", ok: true })
  })

  it("goes ahead after the wait limit instead of dropping the run", async () => {
    let t = 0
    const lanes = new WorkLanes({ now: () => t, sleep: async () => { t += 60_000 }, waitMs: 120_000 })
    await lanes.enter("devops", REQ, "a")
    const e = await lanes.enter("devops", REQ, "b")
    expect(e.waitedMs).toBeGreaterThan(120_000)
  })

  it("offers a waiter's message to the holder's chat and ends it as delivered once read (#2891)", async () => {
    const lanes = new WorkLanes({ sleep: () => new Promise((r) => setTimeout(r, 5)) })
    const holder = await lanes.enter("devops", REQ, "root-a", undefined, { chat: { channel: "requests", chatId: "plan-1" } })
    const heldBy: unknown[] = []
    let read = false
    const waiter = lanes.enter("devops", REQ, "root-b", undefined, { onHeld: (c) => heldBy.push(c), delivered: () => read })
    await new Promise((r) => setTimeout(r, 20))
    expect(heldBy).toEqual([{ channel: "requests", chatId: "plan-1" }])
    read = true
    const e = await waiter
    expect(e.delivered).toBe(true)
    // The holder still holds the lane; the delivered waiter took nothing.
    expect(lanes.lastActivity("devops", REQ)).not.toBeNull()
    holder.release({ text: "done", ok: true })
  })

  it("runs the waiter as before when the holder ends without reading it (#2891)", async () => {
    const lanes = new WorkLanes()
    const holder = await lanes.enter("devops", REQ, "root-a", undefined, { chat: { channel: "a2a", chatId: "dlg-1" } })
    let offers = 0
    const waiter = lanes.enter("devops", REQ, "root-b", undefined, { onHeld: () => { offers++ }, delivered: () => false })
    await new Promise((r) => setTimeout(r, 20))
    holder.release({ text: "Built it.", ok: true })
    const e = await waiter
    expect(offers).toBe(1)
    expect(e.delivered).toBeUndefined()
    expect(e.note).toContain("Built it.")
    e.release({ text: "ok", ok: true })
  })

  it("takes the offer back when the wait runs out unread, then runs (#2891 B1)", async () => {
    const lanes = new WorkLanes({ waitMs: 30, sleep: () => new Promise((r) => setTimeout(r, 5)) })
    const holder = await lanes.enter("devops", REQ, "root-a", undefined, { chat: { channel: "a2a", chatId: "dlg-1" } })
    let withdrawn = 0
    const e = await lanes.enter("devops", REQ, "root-b", undefined, { onHeld: () => {}, delivered: () => false, withdraw: () => { withdrawn++; return false } })
    expect(withdrawn).toBe(1)
    expect(e.delivered).toBeUndefined()
    e.release({ text: "ok", ok: true })
    holder.release({ text: "done", ok: true })
  })

  it("ends as delivered when the holder read the offer just as the wait ran out (#2891 B1)", async () => {
    const lanes = new WorkLanes({ waitMs: 30, sleep: () => new Promise((r) => setTimeout(r, 5)) })
    const holder = await lanes.enter("devops", REQ, "root-a")
    const ac = new AbortController()
    const p = lanes.enter("devops", REQ, "root-b", ac.signal, { onHeld: () => {}, delivered: () => false, withdraw: () => true })
    ac.abort()
    const e = await p
    expect(e.delivered).toBe(true)
    holder.release({ text: "done", ok: true })
  })

  it("tells nothing about a run that was only queued", async () => {
    const lanes = new WorkLanes()
    const a = await lanes.enter("devops", REQ)
    a.release({ text: "", ok: true, ran: false })
    const b = await lanes.enter("devops", REQ)
    expect(b.note).toBe("")
  })
})

// #1997: the lane gave up waiting, so two runs of one agent go on the same request.
describe("duplicate_session", () => {
  let tmp = ""
  afterEach(() => {
    setSignalDb(null)
    closeDb()
    if (tmp) rmSync(tmp, { recursive: true, force: true })
  })
  function withDb() {
    closeDb()
    tmp = mkdtempSync(path.join(tmpdir(), "agentx-work-lane-"))
    const db = openDb({ path: path.join(tmp, "db.sqlite") })!
    setSignalDb(db)
    return () => readSignals(db, 0).map((r) => [r.kind, r.agentId, r.ref, r.detail])
  }

  it("is recorded once when the wait runs out beside a holder", async () => {
    const rows = withDb()
    let t = 0
    const lanes = new WorkLanes({ now: () => t, sleep: async () => { t += 5 * 60_000 }, waitMs: 15 * 60_000 })
    await lanes.enter("devops", REQ, "a")
    await lanes.enter("devops", REQ, "b")
    expect(rows()).toContainEqual(["duplicate_session", "devops", REQ, "two runs on one request: the lane wait ran out after 15 min"])
    expect(rows().filter((r) => r[0] === "duplicate_session")).toHaveLength(1)
  })

  it("is not recorded for the same root, an aborted wait, or a holder that ends in time", async () => {
    const rows = withDb()
    const lanes = new WorkLanes({ waitMs: 60_000 })
    const held = await lanes.enter("devops", REQ, "root-a")
    await lanes.enter("devops", REQ, "root-a")
    const ac = new AbortController()
    ac.abort()
    await lanes.enter("devops", REQ, "root-b", ac.signal)
    const waiting = lanes.enter("devops", REQ, "root-c")
    await new Promise((r) => setTimeout(r, 20))
    held.release({ text: "", ok: true })
    await waiting
    expect(rows().map((r) => r[0])).not.toContain("duplicate_session")
    expect(rows().map((r) => r[0])).toContain("same_work_waited")
  })
})
