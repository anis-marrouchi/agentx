import { describe, it, expect, afterEach, vi } from "vitest"
import { mkdtempSync, rmSync } from "fs"
import { tmpdir } from "os"
import path from "path"
import { WorkLanes, workKeyOf, takesNotices, SAME_WORK_MARKER, type RequestWaitOptions } from "../src/agents/work-lane"
import { ClaimTaken } from "../src/admission/queue"
import { openDb, closeDb } from "../src/storage/sqlite"
import { readSignals, setSignalDb } from "../src/improve/signals"

const REQ = "req-01M6TKA0XQ92ADP3408JTM88S6"
const MIN = 60_000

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

/** A run that got the lane at once, as the admission queue takes it. */
function hold(lanes: WorkLanes, agentId: string, opts: RequestWaitOptions = {}) {
  const w = lanes.requestWait(agentId, REQ, opts)
  expect(w.check()).toBeNull()
  w.claim()
  w.keep()
  return { end: (text: string, ran = true) => { w.entry!.release({ text, ok: true, ran }); w.leave() } }
}

describe("WorkLanes.lastActivity (#2891)", () => {
  it("is now while a run holds the lane or waits for it, its end after, and null once forgotten or only queued", () => {
    let t = 1_000_000
    const lanes = new WorkLanes({ now: () => t })
    expect(lanes.lastActivity("devops", REQ)).toBeNull()
    const run = hold(lanes, "devops")
    t += 5_000
    expect(lanes.lastActivity("devops", REQ)).toBe(t)
    expect(lanes.lastActivity("coder", REQ)).toBeNull()
    run.end("done")
    const endedAt = t
    t += MIN
    expect(lanes.lastActivity("devops", REQ)).toBe(endedAt)
    const waiting = lanes.requestWait("devops", REQ)
    expect(lanes.lastActivity("devops", REQ)).toBe(t)
    expect(lanes.held("devops", REQ)).toBe(true)
    waiting.leave()
    waiting.leave() // counted once
    expect(lanes.held("devops", REQ)).toBe(false)
    t += 45 * MIN
    expect(lanes.lastActivity("devops", REQ)).toBeNull()
    hold(lanes, "coder").end("", false)
    expect(lanes.lastActivity("coder", REQ)).toBeNull()
  })
})

describe("WorkLanes request wait", () => {
  it("makes a second run of the same agent on the same request wait, then tells it what the first said", () => {
    const lanes = new WorkLanes()
    const freed = vi.fn()
    lanes.onFree = freed
    const first = hold(lanes, "devops", { rootId: "root-a", chat: { channel: "a2a", chatId: "dlg-1" } })
    const second = lanes.requestWait("devops", REQ, { rootId: "root-b" })
    expect(second.check()).toEqual({ kind: "request", text: "another run is on the same request", goesAhead: true, behind: "a2a:dlg-1" })
    first.end("Box posting-1 built at 10.0.0.5.")
    expect(freed).toHaveBeenCalledTimes(1)
    expect(second.check()).toBeNull()
    second.claim()
    expect(second.entry!.note).toContain(SAME_WORK_MARKER)
    expect(second.entry!.note).toContain("Box posting-1 built at 10.0.0.5.")
    expect(second.entry!.note).toContain("Do not do again what it already did")
  })

  it("lets other agents, other requests and the same chain of work through at once", () => {
    const lanes = new WorkLanes()
    hold(lanes, "devops", { rootId: "root-a" })
    expect(lanes.requestWait("coder", REQ, { rootId: "root-b" }).check()).toBeNull()
    expect(lanes.requestWait("devops", "req-01M6TKA0XQ92ADP3408JTM88S7", { rootId: "root-b" }).check()).toBeNull()
    expect(lanes.requestWait("devops", REQ, { rootId: "root-a" }).check()).toBeNull()
    expect(lanes.requestWait("devops", REQ, { rootId: "root-b" }).check()).not.toBeNull()
  })

  it("goes ahead after the wait limit, and the lane stays the first holder's", () => {
    let t = 0
    const lanes = new WorkLanes({ now: () => t, waitMs: 15 * MIN })
    hold(lanes, "devops", { rootId: "a" })
    const second = lanes.requestWait("devops", REQ, { rootId: "b" })
    expect(second.check()).not.toBeNull()
    t = 15 * MIN
    expect(second.check()).not.toBeNull()
    t += 1000
    expect(second.check()).toBeNull()
    second.claim()
    second.keep()
    second.entry!.release({ text: "ok", ok: true })
    second.leave()
    expect(lanes.requestWait("devops", REQ, { rootId: "c" }).check()).not.toBeNull()
  })

  it("offers a waiter's message to the holder's chat once and ends it as delivered once read (#2891)", () => {
    const lanes = new WorkLanes()
    const holder = hold(lanes, "devops", { chat: { channel: "requests", chatId: "plan-1" } })
    const heldBy: unknown[] = []
    let read = false
    const w = lanes.requestWait("devops", REQ, { onHeld: (c) => heldBy.push(c), delivered: () => read })
    w.check()
    w.check()
    expect(heldBy).toEqual([{ channel: "requests", chatId: "plan-1" }])
    expect(w.delivered()).toBe(false)
    read = true
    expect(w.delivered()).toBe(true)
    expect(w.leave()).toBe(true)
    expect(w.entry).toBeUndefined()
    // The holder still holds the lane; the delivered waiter took nothing.
    expect(lanes.held("devops", REQ)).toBe(true)
    holder.end("done")
  })

  it("takes the offer back before it runs, once, when it was not read (#2891 B1)", () => {
    const lanes = new WorkLanes()
    const holder = hold(lanes, "devops")
    const withdraw = vi.fn(() => false)
    const w = lanes.requestWait("devops", REQ, { withdraw })
    w.check()
    expect(withdraw).not.toHaveBeenCalled()
    holder.end("Built it.")
    expect(w.check()).toBeNull()
    w.claim()
    expect(withdraw).toHaveBeenCalledTimes(1)
    expect(w.entry!.note).toContain("Built it.")
    expect(w.leave()).toBe(false)
    expect(withdraw).toHaveBeenCalledTimes(1)
  })

  it("does not start when the holder read the offer at the last moment (#2891 B1)", () => {
    const lanes = new WorkLanes()
    const holder = hold(lanes, "devops")
    const w = lanes.requestWait("devops", REQ, { withdraw: () => true })
    w.check()
    holder.end("done")
    expect(() => w.claim()).toThrow(ClaimTaken)
    expect(w.entry).toBeUndefined()
    expect(w.delivered()).toBe(true)
  })

  it("a run that gives up says whether its message was read after all", () => {
    const lanes = new WorkLanes()
    hold(lanes, "devops")
    const read = lanes.requestWait("devops", REQ, { withdraw: () => true })
    const unread = lanes.requestWait("devops", REQ, { withdraw: () => false })
    const never = lanes.requestWait("devops", REQ, { withdraw: () => true }) // never found it held: no offer
    read.check()
    unread.check()
    expect([read.leave(), unread.leave(), never.leave()]).toEqual([true, false, false])
  })

  it("gives the lane back when the start fails, and not once it is kept", () => {
    const lanes = new WorkLanes()
    const freed = vi.fn()
    lanes.onFree = freed
    const w = lanes.requestWait("devops", REQ, { rootId: "a" })
    const other = lanes.requestWait("devops", REQ, { rootId: "b" })
    w.claim()
    w.undo()
    expect(w.entry).toBeUndefined()
    // Nobody saw it taken: waking the queue here would spin it.
    expect(freed).not.toHaveBeenCalled()
    expect(other.check()).toBeNull()
    w.claim()
    w.keep()
    w.undo()
    expect(w.entry).toBeTruthy()
    expect(other.check()).not.toBeNull()
  })

  it("tells nothing about a run that was only queued", () => {
    const lanes = new WorkLanes()
    hold(lanes, "devops").end("", false)
    const b = lanes.requestWait("devops", REQ)
    b.claim()
    expect(b.entry!.note).toBe("")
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

  it("is recorded once when the wait runs out beside a holder, a start that fails first included", () => {
    const rows = withDb()
    let t = 0
    const lanes = new WorkLanes({ now: () => t, waitMs: 15 * MIN })
    hold(lanes, "devops", { rootId: "a" })
    const w = lanes.requestWait("devops", REQ, { rootId: "b" })
    w.check()
    t = 15 * MIN + 1000
    w.claim()
    w.undo()
    w.claim()
    expect(rows()).toContainEqual(["duplicate_session", "devops", REQ, "two runs on one request: the lane wait ran out after 15 min"])
    expect(rows().filter((r) => r[0] === "duplicate_session")).toHaveLength(1)
  })

  it("is not recorded for the same root, a run that gave up, or a holder that ends in time", () => {
    const rows = withDb()
    const lanes = new WorkLanes()
    const held = hold(lanes, "devops", { rootId: "root-a" })
    hold(lanes, "devops", { rootId: "root-a" })
    const gone = lanes.requestWait("devops", REQ, { rootId: "root-b" })
    gone.check()
    gone.leave()
    const waiting = lanes.requestWait("devops", REQ, { rootId: "root-c" })
    waiting.check()
    held.end("")
    waiting.claim()
    expect(rows().map((r) => r[0])).not.toContain("duplicate_session")
    expect(rows().map((r) => r[0])).toContain("same_work_waited")
  })
})
