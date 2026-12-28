import { describe, it, expect, beforeEach, afterEach } from "vitest"
import { mkdtempSync, rmSync } from "fs"
import { tmpdir } from "os"
import path from "path"
import Database from "better-sqlite3"
import { RequestStore } from "../src/requests/store"
import { PlanStore } from "../src/requests/plan-store"
import { JobStore } from "../src/jobs/store"
import { ensureHandoffTable } from "../src/a2a/handoff-store"
import { jobListensFor, homeRef } from "../src/events/job-listeners"
import { JOBS_HUB_PATH, jobsHubReply } from "../src/jobs/hub-api"
import { jlLastMove, jlMoves, jlRowHtml, type HubJob } from "../src/daemon/ui/pages/wall-jobledger"

// The Jobs page shows what a waiting job listens for and its last move
// (#3194 S7). What it listens for is read at reply time from the same
// sources the waker reads, so the page and the waker cannot disagree.

const T0 = Date.UTC(2026, 11, 10, 20, 0, 0)
const HOUR = 3_600_000

let tmp: string
let db: Database.Database
let jobs: JobStore

beforeEach(() => {
  tmp = mkdtempSync(path.join(tmpdir(), "agentx-jobs-on-"))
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

const open = (id: string, over: { assignee?: string; parentId?: string; home?: string } = {}) =>
  jobs.open({
    id, door: "a2a", requester: "pm", assignee: over.assignee ?? "coder", channel: "a2a", chatId: "pm", text: "build it",
    parentId: over.parentId ?? null, home: over.home ? { kind: "issue", link: over.home } : null, now: T0,
  })

const wait = (id: string, on: string) => {
  expect(jobs.declare(id, { state: "waiting", on, until: T0 + HOUR } as any, { runId: "run-1", now: T0 })).toBe(true)
}

const on = (id: string) => jobListensFor(db, jobs.get(id)!)

describe("homeRef", () => {
  it("reads GitLab issue, work item and MR links and bare refs", () => {
    expect(homeRef("https://gitlab.example.test/Acme/Shop/-/issues/12")).toBe("acme/shop#12")
    expect(homeRef("https://gitlab.example.test/acme/shop/-/work_items/7#note_3")).toBe("acme/shop#7")
    expect(homeRef("https://gitlab.example.test/acme/sub/shop/-/merge_requests/3")).toBe("acme/sub/shop!3")
    expect(homeRef("acme/shop#12")).toBe("acme/shop#12")
    expect(homeRef("https://github.com/Acme/api/pull/9#issuecomment-1")).toBe("acme/api#9")
    expect(homeRef("https://github.com/acme/api/issues/7")).toBe("acme/api#7")
    expect(homeRef("https://example.test/page")).toBe("")
    expect(homeRef("")).toBe("")
  })
})

describe("jobListensFor (#3194 S7)", () => {
  it("is null for a job that is not waiting", () => {
    open("job-a")
    expect(on("job-a")).toBeNull()
  })

  it("names the owner and nothing else for a job waiting on the owner", () => {
    open("job-a")
    wait("job-a", "owner")
    expect(on("job-a")).toEqual([{ kind: "owner" }])
  })

  it("lists its open hand-offs not delivered, its open children and its GitLab home", () => {
    open("job-a", { assignee: "pm", home: "https://gitlab.example.test/acme/shop/-/issues/42" })
    open("job-kid", { assignee: "designer", parentId: "job-a" })
    open("job-kid2", { assignee: "writer", parentId: "job-a" })
    expect(jobs.declare("job-kid2", { state: "done", proof: "posted the copy" } as any, { runId: "run-2", now: T0 })).toBe(true)
    const ins = db.prepare("INSERT INTO handoffs (id, caller, callee, started_at, updated_at, request_id, way_home) VALUES (?, 'pm', ?, ?, ?, ?, ?)")
    ins.run("dlg-none01", "devops", T0, T0, "job-a", "none")
    ins.run("dlg-deliv1", "devops", T0, T0, "job-a", "deliver")
    wait("job-a", "devops and the designer")
    expect(on("job-a")).toEqual([
      { kind: "handoff", ref: "dlg-none01", who: "devops" },
      { kind: "job", ref: "job-kid", who: "designer" },
      { kind: "home", ref: "acme/shop#42" },
    ])
  })

  it("adds what its waiter names: an open hand-off, a job and a GitLab ref", () => {
    open("job-a", { assignee: "pm" })
    open("job-other", { assignee: "coder" })
    db.prepare("INSERT INTO handoffs (id, caller, callee, started_at, updated_at, request_id, way_home) VALUES ('dlg-abc123', 'sales', 'devops', ?, ?, 'job-x', 'none')").run(T0, T0)
    wait("job-a", "DevOps merge (dlg-abc123), job-other and Acme/Shop!9")
    expect(on("job-a")).toEqual([
      { kind: "handoff", ref: "dlg-abc123", who: "devops" },
      { kind: "job", ref: "job-other", who: "coder" },
      { kind: "ref", ref: "acme/shop!9" },
    ])
  })

  it("says none when nothing it waits on publishes an event", () => {
    open("job-a")
    wait("job-a", "Hakim's review")
    expect(on("job-a")).toEqual([{ kind: "none" }])
  })

  it("reads a database without the hand-off table", () => {
    db.exec("DROP TABLE handoffs")
    open("job-a")
    wait("job-a", "dlg-abc123")
    expect(on("job-a")).toEqual([{ kind: "none" }])
  })
})

describe("the job ledger reply (#3194 S7)", () => {
  it("adds `on` and the last move to each job", () => {
    open("job-a", { home: "https://gitlab.example.test/acme/shop/-/issues/42" })
    wait("job-a", "a review")
    open("job-b")
    expect(jobs.wakeOnEvent("job-b", "woken by issue.commented acme/shop#42 (Rania) [full run]", T0 + 60_000)).toBe(false)
    const body = jobsHubReply(db, JOBS_HUB_PATH, new URLSearchParams(), T0 + HOUR).body as any
    const a = body.jobs.find((j: any) => j.id === "job-a")
    const b = body.jobs.find((j: any) => j.id === "job-b")
    expect(a.on).toEqual([{ kind: "home", ref: "acme/shop#42" }])
    expect(a.lastMove).toMatchObject({ from: "working", to: "waiting", by: "run:run-1" })
    expect(b.on).toBeNull()
    expect(b.lastMove).toMatchObject({ from: null, to: "working", by: "pm" })
    const one = jobsHubReply(db, JOBS_HUB_PATH + "/job-a", new URLSearchParams(), T0 + HOUR).body as any
    expect(one.job.on).toEqual([{ kind: "home", ref: "acme/shop#42" }])
  })

  it("still sends the list when the wait lines cannot be read", () => {
    db.exec("DROP TABLE handoffs; CREATE TABLE handoffs (id TEXT PRIMARY KEY)")
    open("job-a")
    wait("job-a", "a review")
    const reply = jobsHubReply(db, JOBS_HUB_PATH, new URLSearchParams(), T0 + HOUR)
    expect(reply.status).toBe(200)
    const a = (reply.body as any).jobs.find((j: any) => j.id === "job-a")
    expect(a).toBeTruthy()
    expect(a.on).toBeUndefined()
  })

  it("records an event wake as the last move", () => {
    open("job-a", { home: "https://gitlab.example.test/acme/shop/-/issues/42" })
    wait("job-a", "a review")
    expect(jobs.wakeOnEvent("job-a", "woken by issue.commented acme/shop#42 (Rania) [full run]", T0 + 60_000)).toBe(true)
    const a = (jobsHubReply(db, JOBS_HUB_PATH, new URLSearchParams(), T0 + HOUR).body as any).jobs.find((j: any) => j.id === "job-a")
    expect(a.on).toBeNull()
    expect(a.lastMove).toMatchObject({ from: "waiting", to: "continue", by: null })
    expect(a.lastMove.note).toMatch(/^woken by issue.commented acme\/shop#42 /)
  })
})

describe("the row's words (#3194 S7)", () => {
  const names = { "devops-agent": "DevOps", designer: "Designer", coder: "Coder" }
  const w = { state: "waiting", status: "waiting on a review", assignee: "coder", waitingOn: "a review", until: T0 + HOUR }

  it("says what wakes a waiting job, else its check time", () => {
    const s = jlMoves({ ...w, on: [{ kind: "handoff", ref: "dlg-1", who: "devops-agent" }, { kind: "job", ref: "job-k", who: "designer" }, { kind: "home", ref: "acme/shop#42" }] }, names, T0)
    expect(s).toMatch(/^Wakes when DevOps answers, or Designer's part ends, or a person comments on or labels acme\/shop#42; else it looks again at .+\.$/)
  })

  it("says any event on a ref its waiter names wakes it, not only a comment", () => {
    const s = jlMoves({ ...w, on: [{ kind: "home", ref: "acme/shop#42" }, { kind: "ref", ref: "acme/shop!7" }] }, names, T0)
    expect(s).toMatch(/^Wakes when a person comments on or labels acme\/shop#42, or something happens on acme\/shop!7; else it looks again at .+\.$/)
  })

  it("says plainly when no event wakes it", () => {
    expect(jlMoves({ ...w, on: [{ kind: "none" }] }, names, T0)).toMatch(/^No event wakes it: it looks again at .+\.$/)
    expect(jlMoves({ ...w, until: null, on: [{ kind: "none" }] }, names, T0)).toBe("No event wakes it: it has no check time.")
  })

  it("says a blocked job is blocked, in plain words (#1001)", () => {
    expect(jlMoves({ ...w, state: "blocked", status: "blocked: needs a token", waitingOn: null, on: null }, names, T0)).toBe("Blocked until the thing it waits for is cleared. Then Coder goes on.")
  })

  it("keeps the owner line for a job waiting on the owner", () => {
    expect(jlMoves({ ...w, waitingOn: "owner", on: [{ kind: "owner" }] }, names, T0)).toBe("Moves when you answer Coder.")
  })

  it("names the last move, its cause and when", () => {
    const at = T0 - 5 * 60_000
    const ev = jlLastMove({ assignee: "coder", lastMove: { from: "waiting", to: "continue", by: null, note: "woken by issue.commented acme/shop#42 (Rania) [full run]", at } }, names, T0)
    expect(ev).toMatch(/^Sleeping, woken by a comment on acme\/shop#42 <time datetime="2026-12-10T19:55:00.000Z"[^>]*>5 min ago<\/time>$/)
    expect(jlLastMove({ assignee: "coder", lastMove: { from: "waiting", to: "continue", by: null, note: "background work ended", at } }, names, T0)).toMatch(/^Sleeping, by AgentX </)
    expect(jlLastMove({ assignee: "coder", lastMove: { from: "working", to: "waiting", by: "run:run-1", note: null, at } }, names, T0)).toMatch(/^Waiting, by Coder </)
    expect(jlLastMove({ assignee: "coder", lastMove: { from: "waiting", to: "dropped", by: "devops-agent", note: null, at } }, names, T0)).toMatch(/^Dropped, by DevOps </)
    expect(jlLastMove({ assignee: "coder", lastMove: { from: "working", to: "stalled", by: null, note: null, at } }, names, T0)).toMatch(/^Stalled, no word from its run </)
    expect(jlLastMove({ assignee: "coder", lastMove: { from: "working", to: "<b>", by: "<i>", note: null, at } }, names, T0)).toMatch(/^&lt;b&gt;, by &lt;i&gt; </)
    expect(jlLastMove({ assignee: "coder", lastMove: null }, names, T0)).toBe("")
  })

  it("shows the last move in the row in place of the update time", () => {
    const j: HubJob = {
      id: "job-1", door: "a2a", state: "waiting", status: "waiting on a review", requester: "pm", assignee: "coder", waitingOn: "a review",
      text: "build the report", headline: "Build the report", home: null, parentId: null, updatedAt: T0 - HOUR, createdAt: T0 - 2 * HOUR, ownerRequest: false,
      until: T0 + HOUR, on: [{ kind: "none" }], lastMove: { from: "working", to: "waiting", by: "run:run-1", note: null, at: T0 - HOUR },
    }
    const html = jlRowHtml(j, { open: false, detail: null, detailErr: "", multi: false, now: T0, names })
    expect(html).toContain("Waiting, by Coder")
    expect(html).toContain("No event wakes it")
  })
})
