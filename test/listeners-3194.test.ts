import { describe, it, expect, beforeEach, afterEach } from "vitest"
import { mkdtempSync, rmSync } from "fs"
import { tmpdir } from "os"
import path from "path"
import Database from "better-sqlite3"
import { RequestStore } from "../src/requests/store"
import { PlanStore } from "../src/requests/plan-store"
import { JobStore } from "../src/jobs/store"
import { ensureHandoffTable } from "../src/a2a/handoff-store"
import { ListenerStore, AGENT_LISTENER_MAX } from "../src/events/listeners"
import { JobListeners, homeSuffixes, namesRef } from "../src/events/job-listeners"
import { WakeJournal } from "../src/events/wake-journal"
import { WakeLog } from "../src/events/wake-log"
import { EventWaker } from "../src/events/wake"
import { matchesFilters } from "../src/events/subscriptions"
import { wantsFullRun } from "../src/jobs/lean-wake"
import type { EventEnvelope } from "../src/events/envelope"

const T0 = Date.UTC(2026, 11, 10, 20, 0, 0)

let tmp: string
let db: Database.Database
let jobs: JobStore

beforeEach(() => {
  tmp = mkdtempSync(path.join(tmpdir(), "agentx-listeners-"))
  db = new Database(path.join(tmp, "db.sqlite"))
  new RequestStore(db)
  new PlanStore(db)
  jobs = new JobStore(db)
  ensureHandoffTable(db)
})

afterEach(() => {
  db.close()
  rmSync(tmp, { recursive: true, force: true })
})

let n = 0
const ev = (over: Partial<EventEnvelope>): EventEnvelope => {
  const id = over.id ?? `e${++n}`
  return { id, rootId: id, node: "mac", kind: "fact", type: "x", at: new Date(T0).toISOString(), summary: "s", ...over }
}

const open = (id: string, over: { assignee?: string; parentId?: string; home?: string; waitingOn?: string } = {}) =>
  jobs.open({
    id, door: "a2a", requester: "pm", assignee: over.assignee ?? "coder", channel: "a2a", chatId: "pm", text: "build it",
    parentId: over.parentId ?? null, home: over.home ? { kind: "issue", link: over.home } : null, now: T0,
  })

const wait = (id: string, on: string) => {
  expect(jobs.declare(id, { state: "waiting", on, until: T0 + 3_600_000 } as any, { now: T0 })).toBe(true)
}

const stateOf = (id: string) => jobs.get(id)!.state

function waker(journal = new WakeJournal()) {
  return new JobListeners({ db, wake: (id, why, now) => jobs.wakeOnEvent(id, why, now), journal, log: () => {}, now: () => T0 + 60_000 })
}

describe("refs filter (#3194 B4)", () => {
  it("matches the ref exactly after normalizing", () => {
    const sub = { kinds: ["issue.commented"], refs: ["Noqta/AgentX#12/"] }
    expect(matchesFilters(sub, ev({ type: "issue.commented", ref: "noqta/agentx#12" }))).toBe(true)
    expect(matchesFilters(sub, ev({ type: "issue.commented", ref: "noqta/agentx#123" }))).toBe(false)
    expect(matchesFilters(sub, ev({ type: "issue.commented" }))).toBe(false)
  })
})

describe("listeners table (#3194 B3)", () => {
  it("adds, lists, pauses and removes an agent's own listener", () => {
    const store = new ListenerStore(db, () => T0)
    const added = store.add("coder", { id: "review", kinds: ["handoff.answered"], refs: ["dlg-abc123"], why: "pm review" })
    expect(added.ok).toBe(true)
    expect(store.list("coder").map((l) => l.id)).toEqual(["review"])
    expect(store.active().get("coder")?.[0]).toMatchObject({ id: "review", delivery: "wake", refs: ["dlg-abc123"] })
    expect(store.setPaused("coder", "review", true).ok).toBe(true)
    expect(store.active().get("coder")).toBeUndefined()
    expect(store.remove("coder", "review").ok).toBe(true)
    expect(store.list("coder")).toEqual([])
  })

  it("keeps agentx.json rows locked and replaces only them on sync", () => {
    const store = new ListenerStore(db, () => T0)
    store.add("coder", { id: "mine", kinds: ["pr.merge_ready"] })
    expect(store.syncConfig({ coder: { subscriptions: [{ kinds: ["job.done"], delivery: "wake" }] } })).toBe(1)
    expect(store.list("coder").map((l) => [l.id, l.source, l.locked])).toEqual([["config:0", "config", true], ["mine", "agent", false]])
    expect(store.remove("coder", "config:0")).toMatchObject({ ok: false })
    expect(store.setPaused("coder", "config:0", true)).toMatchObject({ ok: false })
    expect(store.add("coder", { id: "config:0", kinds: ["x"] })).toMatchObject({ ok: false })
    store.syncConfig({ coder: { subscriptions: [] } })
    expect(store.list("coder").map((l) => l.id)).toEqual(["mine"])
    // The waker gets only the agent's own rows: config ones reach it from the config.
    expect(store.active().get("coder")?.map((l) => l.id)).toEqual(["mine"])
  })

  it("refuses a wake on every event, and more than the cap", () => {
    const store = new ListenerStore(db, () => T0)
    expect(store.add("coder", { kinds: ["*"] })).toMatchObject({ ok: false })
    // `config:` ids are kept for agentx.json rows (#3307 review nit).
    expect(store.add("coder", { id: "config:0", kinds: ["x"] })).toMatchObject({ ok: false })
    expect(store.add("coder", { kinds: ["*"], refs: ["noqta/agentx#1"] }).ok).toBe(true)
    for (let i = 1; i < AGENT_LISTENER_MAX; i++) expect(store.add("coder", { id: `l${i}`, kinds: ["x"] }).ok).toBe(true)
    expect(store.add("coder", { id: "one-more", kinds: ["x"] })).toMatchObject({ ok: false })
  })

  it("is the waker's second source, with its own hourly bucket", async () => {
    const store = new ListenerStore(db, () => T0)
    store.add("coder", { id: "merge", kinds: ["pr.merge_ready"], maxPerHour: 1 })
    const dispatched: string[] = []
    const w = new EventWaker({
      agents: () => ({ coder: { subscriptions: [{ kinds: ["other"], delivery: "wake" }] } }),
      listeners: () => store.active(),
      dispatch: (agentId, e) => { dispatched.push(`${agentId}:${e.id}`) },
      log: () => {},
      now: () => T0,
    })
    expect(w.handle(ev({ id: "m1", type: "pr.merge_ready" }))).toEqual([{ agentId: "coder", eventId: "m1", woke: true }])
    expect(w.handle(ev({ id: "m2", type: "pr.merge_ready" }))[0]).toMatchObject({ woke: false, reason: "rate-limit" })
    // The config subscription's bucket is its own.
    expect(w.handle(ev({ id: "o1", type: "other" }))[0]).toMatchObject({ woke: true })
    await new Promise((r) => setImmediate(r))
    expect(dispatched).toEqual(["coder:m1", "coder:o1"])
    w.stop()
  })
})

describe("listeners read from waiting jobs (#3194 PR 3)", () => {
  it("wakes the parent when its child job ends, once", () => {
    open("parent", { assignee: "pm" })
    wait("parent", "coder")
    open("child", { parentId: "parent" })
    const journal = new WakeJournal()
    const l = waker(journal)
    const out = l.handle(ev({ type: "job.state", agentId: "coder", ref: "child" }), { jobId: "child", to: "done" })
    expect(out).toEqual([{ jobId: "parent", agentId: "pm", woke: true }])
    const job = jobs.get("parent")!
    expect(job.state).toBe("continue")
    expect(job.wakeAt).toBe(T0 + 60_000)
    expect(wantsFullRun(job.note)).toBe(true)
    expect(job.note).toContain("its child job child is done")
    expect(journal.list()[0]).toMatchObject({ agentId: "pm", status: "armed", listener: "job:parent" })
    // The job is no longer waiting: a second event does nothing.
    expect(l.handle(ev({ type: "job.state", agentId: "coder" }), { jobId: "child", to: "done" })).toEqual([])
  })

  it("does not wake on a child that only moved to working", () => {
    open("parent", { assignee: "pm" })
    wait("parent", "coder")
    open("child", { parentId: "parent" })
    expect(waker().handle(ev({ type: "job.state" }), { jobId: "child", to: "working" })).toEqual([])
    expect(stateOf("parent")).toBe("waiting")
  })

  it("wakes on a hand-off answer that is not delivered, not on one that is", () => {
    open("job-a", { assignee: "pm" })
    wait("job-a", "devops")
    open("job-b", { assignee: "pm" })
    wait("job-b", "devops")
    const ins = db.prepare("INSERT INTO handoffs (id, caller, callee, started_at, updated_at, request_id, way_home) VALUES (?, 'pm', 'devops', ?, ?, ?, ?)")
    ins.run("dlg-none01", T0, T0, "job-a", "none")
    ins.run("dlg-deliv1", T0, T0, "job-b", "deliver")
    const l = waker()
    expect(l.handle(ev({ type: "handoff.answered", agentId: "devops", ref: "dlg-deliv1" }))).toEqual([])
    expect(stateOf("job-b")).toBe("waiting")
    expect(l.handle(ev({ type: "handoff.answered", agentId: "devops", ref: "dlg-none01" }))).toEqual([{ jobId: "job-a", agentId: "pm", woke: true }])
  })

  it("wakes a job whose waiter names the ref, not on the hand-off being sent", () => {
    open("job-c", { assignee: "pm" })
    wait("job-c", "DevOps merge (dlg-mxhf7p06)")
    const l = waker()
    expect(l.handle(ev({ type: "handoff.sent", ref: "dlg-mxhf7p06" }))).toEqual([])
    expect(l.handle(ev({ type: "pr.merge_ready", ref: "DLG-MXHF7P06" }))).toEqual([{ jobId: "job-c", agentId: "pm", woke: true }])
  })

  it("wakes on a person's note on the job's home, not on AgentX's own", () => {
    open("job-d", { assignee: "coder", home: "https://gitlab.noqta.tn/noqta/agentx/-/issues/42" })
    wait("job-d", "Hakim's review")
    const l = waker()
    expect(l.handle(ev({ type: "issue.commented", ref: "noqta/agentx#42" }), { byAgentx: true })).toEqual([])
    expect(l.handle(ev({ type: "issue.commented", ref: "noqta/agentx#4" }), {})).toEqual([])
    expect(l.handle(ev({ type: "issue.commented", ref: "noqta/agentx#42" }), {})).toEqual([{ jobId: "job-d", agentId: "coder", woke: true }])
  })

  it("never wakes a job on its own agent's event, nor one waiting on the owner", () => {
    open("job-e", { assignee: "pm" })
    wait("job-e", "owner")
    open("job-f", { assignee: "pm" })
    wait("job-f", "pm-thing-123456")
    const l = waker()
    expect(l.handle(ev({ type: "x.done", ref: "owner" }))).toEqual([])
    expect(l.handle(ev({ type: "x.done", agentId: "pm", ref: "pm-thing-123456" }))).toEqual([{ jobId: "job-f", agentId: "pm", woke: false, reason: "own-event" }])
    expect(stateOf("job-e")).toBe("waiting")
    expect(stateOf("job-f")).toBe("waiting")
  })

  it("does nothing when switched off or for a peer's event", () => {
    open("parent", { assignee: "pm" })
    wait("parent", "coder")
    open("child", { parentId: "parent" })
    const off = new JobListeners({ db, wake: (id, why, now) => jobs.wakeOnEvent(id, why, now), log: () => {}, enabled: () => false })
    expect(off.handle(ev({ type: "job.state" }), { jobId: "child", to: "done" })).toEqual([])
    const peer = new JobListeners({ db, wake: (id, why, now) => jobs.wakeOnEvent(id, why, now), log: () => {}, isLocal: () => false })
    expect(peer.handle(ev({ type: "job.state" }), { jobId: "child", to: "done" })).toEqual([])
    expect(stateOf("parent")).toBe("waiting")
  })

  it("knows the home link shapes of an issue and an MR ref", () => {
    expect(homeSuffixes("noqta/agentx!3")).toContain("/noqta/agentx/-/merge_requests/3")
    expect(homeSuffixes("anis-marrouchi/agentx#3194")).toContain("/anis-marrouchi/agentx/issues/3194")
    expect(homeSuffixes("dlg-abc")).toEqual([])
    expect(homeSuffixes("noqta/agentx#3173")).toContain("/noqta/agentx/-/work_items/3173")
  })

  it("wakes a job whose home is a GitLab work item (#3307 review B1)", () => {
    open("job-w", { assignee: "coder", home: "https://gitlab.noqta.tn/noqta/agentx/-/work_items/77" })
    wait("job-w", "Hakim's review")
    const l = waker()
    expect(l.handle(ev({ type: "issue.commented", ref: "noqta/agentx#7" }), {})).toEqual([])
    expect(l.handle(ev({ type: "issue.commented", ref: "noqta/agentx#77" }), {})).toEqual([{ jobId: "job-w", agentId: "coder", woke: true }])
  })

  it("does not wake a job waiting on #123 for an event on #12 (#3307 review B2)", () => {
    open("job-x", { assignee: "pm" })
    wait("job-x", "Hakim on noqta/agentx#123")
    open("job-y", { assignee: "pm" })
    wait("job-y", "Hakim on noqta/agentx#12.")
    const l = waker()
    expect(l.handle(ev({ type: "issue.commented", ref: "noqta/agentx#12" }), {})).toEqual([{ jobId: "job-y", agentId: "pm", woke: true }])
    expect(stateOf("job-x")).toBe("waiting")
    expect(namesRef("waiting on dlg-abc123", "dlg-abc12")).toBe(false)
    expect(namesRef("waiting on xdlg-abc123", "dlg-abc123")).toBe(false)
    expect(namesRef("(dlg-abc12) then dlg-abc123", "dlg-abc123")).toBe(true)
    expect(namesRef(null, "dlg-abc123")).toBe(false)
  })
})

describe("wake_log (#3194 S4)", () => {
  it("writes every journal change through, one row per agent and event", () => {
    const journal = new WakeJournal(500, () => T0)
    const log = new WakeLog(db, () => {}, () => T0)
    const stop = log.follow(journal)
    const e = ev({ id: "w1" })
    journal.decided("coder", e, undefined, "review")
    journal.finished("coder", "w1")
    journal.jobWake("pm", ev({ id: "w2" }), "job-1")
    stop()
    const rows = log.recent(10)
    expect(rows.map((r) => [r.agentId, r.eventId, r.listenerId, r.outcome])).toEqual(
      expect.arrayContaining([["coder", "w1", "review", "ran"], ["pm", "w2", "job:job-1", "armed"]]),
    )
    expect(rows).toHaveLength(2)
    expect(log.recent(10, "pm")).toHaveLength(1)
  })
})

describe("signal facts (#3306 review)", () => {
  it("leave credential-named payload fields out of the log", async () => {
    const { signalFact } = await import("../src/workflows/facts")
    const fact = signalFact({ name: "deployed", scope: "global", payload: { url: "https://x", apiToken: "abc", nested: { password: "p", n: 1 } }, emittedAt: "x" } as any)
    expect((fact.data as any).payload).toEqual({ url: "https://x", nested: { n: 1 } })
  })
})
