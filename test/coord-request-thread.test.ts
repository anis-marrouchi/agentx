// #2150 PR A (design v2 + v3): a request's thread. Hand-off answers land on
// the request they were recorded under, once; plan events a reader needs
// are copied in the same transaction; a reader pages by the last id.
import { describe, it, expect, beforeEach, afterEach } from "vitest"
import { mkdtempSync, rmSync } from "fs"
import { tmpdir } from "os"
import path from "path"
import Database from "better-sqlite3"
import { RequestStore } from "../src/requests/store"
import { RequestTracker, type RequestSettings } from "../src/requests/tracker"
import { PlanStore, THREAD_PLAN_EVENTS, BOOKKEEPING_PLAN_EVENTS, isThreadPlanEvent } from "../src/requests/plan-store"
import { ThreadStore, threadHandoffEnd, describeThread, THREAD_BODY_MAX } from "../src/requests/thread-store"
import { handleRequestsApi } from "../src/requests/daemon-api"
import { runRequestTool } from "../src/requests/tool"
import { DelegationManager } from "../src/a2a/delegation"
import { HandoffStore } from "../src/a2a/handoff-store"

const R1 = "req-01M9DR9BNWW3KAAGM471PKQS61"
const R2 = "req-01M9DR9BNWW3KAAGM471PKQS62"
const HOME = { kind: "issue" as const, link: "https://github.com/o/r/issues/5" }
const settings: RequestSettings = { enabled: true, channels: [], from: [], staleAfterHours: 24, retentionDays: 90 }

let tmp: string
let file: string
let db: Database.Database
let store: RequestStore
let thread: ThreadStore

function open() {
  db = new Database(file)
  store = new RequestStore(db)
  thread = new ThreadStore(db)
}

beforeEach(() => {
  tmp = mkdtempSync(path.join(tmpdir(), "agentx-2150-thread-"))
  file = path.join(tmp, "db.sqlite")
  open()
  for (const id of [R1, R2]) {
    store.addPromise({ id, channel: "a2a", chatId: `a2a:pm:coder:${id}`, agentId: "coder", text: `work ${id}`, owedTo: "pm", home: HOME, now: 1_000 })
  }
})
afterEach(() => {
  db.close()
  rmSync(tmp, { recursive: true, force: true })
})

const api = (p: string, query = "") => handleRequestsApi("GET", p, undefined, {
  store, tracker: new RequestTracker(store, () => settings, () => {}), enabled: true, hasAgent: () => true,
  runningTurn: () => null, thread, query: new URLSearchParams(query),
})

describe("hand-off answers on the thread", () => {
  it("two open requests on one home: each answer lands on its own request only", () => {
    expect(threadHandoffEnd(thread, { id: "dlg-1", requestId: R1, callee: "devops" }, { status: "done", text: "deployed" }, 2_000)).not.toBeNull()
    expect(threadHandoffEnd(thread, { id: "dlg-2", requestId: R2, callee: "builder", peer: "box" }, { status: "done", text: "built" }, 2_001)).not.toBeNull()
    expect(thread.after(R1).map((r) => [r.from, r.body, r.handoffId])).toEqual([["devops", "deployed", "dlg-1"]])
    expect(thread.after(R2).map((r) => [r.from, r.body, r.handoffId])).toEqual([["builder@box", "built", "dlg-2"]])
  })

  it("a hand-off with no request id writes no row; the home is never used to guess", () => {
    expect(threadHandoffEnd(thread, { id: "dlg-3", callee: "devops" }, { status: "done", text: "x" }, 2_000)).toBeNull()
    expect(thread.after(R1)).toEqual([])
    expect(thread.after(R2)).toEqual([])
  })

  it("an answer delivered twice, or again after a restart, is on the thread once and read once with after", () => {
    const first = threadHandoffEnd(thread, { id: "dlg-4", requestId: R1, callee: "devops" }, { status: "done", text: "ok" }, 2_000)
    expect(threadHandoffEnd(thread, { id: "dlg-4", requestId: R1, callee: "devops" }, { status: "done", text: "ok" }, 2_005)).toBe(first)
    const seen = thread.after(R1)
    expect(seen).toHaveLength(1)
    // Restart: a new connection on the same file.
    db.close()
    open()
    expect(threadHandoffEnd(thread, { id: "dlg-4", requestId: R1, callee: "devops" }, { status: "done", text: "ok" }, 3_000)).toBe(first)
    threadHandoffEnd(thread, { id: "dlg-5", requestId: R1, callee: "devops" }, { status: "error", text: "it failed" }, 3_001)
    const next = thread.after(R1, seen[seen.length - 1].id)
    expect(next.map((r) => [r.handoffId, r.body])).toEqual([["dlg-5", "[error] it failed"]])
  })

  it("keeps at most THREAD_BODY_MAX characters of an answer", () => {
    threadHandoffEnd(thread, { id: "dlg-6", requestId: R1, callee: "devops" }, { status: "done", text: "a".repeat(THREAD_BODY_MAX + 500) }, 2_000)
    expect(thread.after(R1)[0].body.length).toBe(THREAD_BODY_MAX)
  })

  it("an answer for a request that is gone writes nothing", () => {
    expect(thread.handoffAnswer("req-01M9DR9BNWW3KAAGM471PKQS69", "dlg-7", "devops", "x", 2_000)).toBeNull()
  })

  it("the delegation manager's end reaches the thread through the row's request id", async () => {
    const hs = new HandoffStore(db)
    let finish!: (text: string) => void
    const ended: Array<Promise<void>> = []
    const mgr = new DelegationManager({
      timeoutMs: 60_000, store: hs,
      runLocal: () => new Promise((res) => { finish = (text) => res({ content: text } as any) }),
      runPeer: () => new Promise<string>(() => {}),
      injectTurn: async () => ({ content: "ok" }),
      isChatBusy: () => false, canDeliver: () => false, deliver: async () => {}, log: () => {},
      onDone: (rec, result) => { ended.push(Promise.resolve(void threadHandoffEnd(thread, rec, result, 4_000))) },
    })
    try {
      const { taskId } = mgr.start({ caller: { agentId: "coder", taskId: "run-1", context: { channel: "a2a", chatId: "a2a:pm:coder:x" }, requestId: R2 }, callee: "devops", message: "deploy", kind: "send" })
      finish("deployed v1")
      await new Promise((r) => setTimeout(r, 50))
      await Promise.all(ended)
      expect(thread.after(R2).map((r) => [r.handoffId, r.body])).toEqual([[taskId, "deployed v1"]])
      expect(thread.after(R1)).toEqual([])
    } finally {
      mgr.stop()
    }
  })
})

describe("plan events on the thread", () => {
  it("every plan event kind is on exactly one list", () => {
    const both = THREAD_PLAN_EVENTS.filter((k) => (BOOKKEEPING_PLAN_EVENTS as readonly string[]).includes(k))
    expect(both).toEqual([])
  })

  it("copies the kinds a reader needs, in the same write, and keeps bookkeeping out", () => {
    const plans = new PlanStore(db)
    plans.create(R1, "coder", [{ name: "Build", kind: "work", agentId: "coder", doneWhen: "PR merged", needsApproval: false }], 1_500)
    plans.event(R1, 1, "dispatched", "sent to coder", 2_000)
    plans.event(R1, 1, "nudged", "nudge 1", 2_001)
    plans.event(R1, 1, "done", "https://github.com/o/r/pull/9", 2_002)
    expect(plans.events(R1).map((e) => e.kind)).toEqual(["created", "dispatched", "nudged", "done"])
    const rows = thread.after(R1).filter((r) => r.step === 1)
    expect(rows.map((r) => [r.kind, r.event])).toEqual([["plan-event", "dispatched"], ["plan-event", "done"]])
    expect(thread.after(R1).map((r) => r.event)).toContain("created")
    expect(isThreadPlanEvent("nudged")).toBe(false)
  })

  it("the owner's no on a step's card reaches the thread, like a yes", () => {
    const plans = new PlanStore(db)
    plans.create(R1, "coder", [{ name: "Send", kind: "message", agentId: "coder", doneWhen: "sent", needsApproval: true }], 1_500)
    plans.event(R1, 1, "approval-asked", "card c1", 2_000)
    plans.event(R1, 1, "declined", "card c1", 2_001)
    const rows = thread.after(R1).filter((r) => r.step === 1)
    expect(rows.map((r) => [r.kind, r.event, r.body])).toEqual([["plan-event", "declined", "card c1"]])
    expect(isThreadPlanEvent("declined")).toBe(true)
    expect(isThreadPlanEvent("approved")).toBe(true)
  })
})

describe("reading the thread", () => {
  it("a request with no plan takes a message", () => {
    const id = thread.post(R2, "pm", "please check the logs", 2_000)
    expect(thread.after(R2)).toEqual([{ id, requestId: R2, kind: "message", from: "pm", body: "please check the logs", at: 2_000 }])
  })

  it("pages by id: rows with the same time are neither lost nor repeated", () => {
    for (let i = 0; i < 7; i++) thread.post(R1, "pm", `m${i}`, 5_000)
    const a = thread.after(R1, 0, 3)
    const b = thread.after(R1, a[2].id, 3)
    const c = thread.after(R1, b[2].id, 3)
    expect([...a, ...b, ...c].map((r) => r.body)).toEqual(["m0", "m1", "m2", "m3", "m4", "m5", "m6"])
  })

  it("GET /requests/:id/thread returns rows after the cursor and the next cursor", () => {
    const first = thread.post(R1, "pm", "one", 2_000)
    thread.post(R1, "pm", "two", 2_001)
    const all = api(`/requests/${R1}/thread`)
    expect(all.status).toBe(200)
    expect((all.body as any).items.map((r: any) => r.body)).toEqual(["one", "two"])
    const rest = api(`/requests/${R1}/thread`, `after=${first}`)
    expect((rest.body as any).items.map((r: any) => r.body)).toEqual(["two"])
    expect((rest.body as any).next).toBe((all.body as any).next)
    const none = api(`/requests/${R1}/thread`, `after=${(all.body as any).next}`)
    expect((none.body as any)).toMatchObject({ count: 0, next: (all.body as any).next })
    expect(api(`/requests/${R1}/thread`, "after=-1").status).toBe(400)
    expect(api(`/requests/${R1}/thread`, "limit=51").status).toBe(400)
    expect(api("/requests/req-01M9DR9BNWW3KAAGM471PKQS69/thread").status).toBe(404)
  })

  it("agentx_request read shows the rows and the cursor to read on from", async () => {
    thread.post(R1, "pm", "hello", Date.parse("2026-12-10T05:00:00Z"))
    const fetch = async (url: string) => {
      const u = new URL(url)
      const r = api(u.pathname, u.search.slice(1))
      return new Response(JSON.stringify(r.body), { status: r.status })
    }
    const text = await runRequestTool({ action: "read", id: R1 }, { daemonUrl: "http://x", fetch: fetch as any })
    expect(text).toContain("pm: hello")
    expect(text).toMatch(/Read on with after: \d+\./)
    expect(await runRequestTool({ action: "read" }, { daemonUrl: "http://x", fetch: fetch as any })).toMatch(/needs the request id/)
    expect(describeThread(R1, 9, [])).toBe(`Nothing new on ${R1}'s thread after 9.`)
  })
})
