import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import Database from "better-sqlite3"
import { GitHubAdapter, type ForgeComment } from "../src/channels/github"
import { EventWaker } from "../src/events/wake"
import { JobListeners } from "../src/events/job-listeners"
import { maybeOwnComment } from "../src/events/own-comment"
import { matchesFilters, sameRef } from "../src/events/subscriptions"
import type { EventEnvelope } from "../src/events/envelope"
import { JobEventPublisher } from "../src/jobs/publisher"
import { JobStore } from "../src/jobs/store"
import { RequestStore } from "../src/requests/store"
import { PlanStore } from "../src/requests/plan-store"
import { TypedEventBus } from "../src/events/bus"
import { commentFact } from "../src/workflows/facts"

// GitHub comments and reviews are events with an exact ref, and an agent's
// own comment never wakes it (#3881).

const REPO = "Acme/api"
const SHARED = "acme-bot"
const T0 = Date.now() - 5_000
const iso = (ms: number) => new Date(ms).toISOString()

function adapter() {
  const gh = new GitHubAdapter({
    routes: [{ repo: REPO, agent: "coder" }],
    agentMappings: [{ agentId: "coder", githubUsernames: [SHARED] }],
  } as any, () => {})
  gh.onMessage(async () => {})
  const heard: ForgeComment[] = []
  gh.onForgeComment((c) => heard.push(c))
  return { gh, heard }
}

const repository = { full_name: REPO, html_url: `https://github.com/${REPO}` }
const user = (login: string) => ({ login, id: 1 })
const pull = { number: 9, title: "t", body: "", state: "open", html_url: `https://github.com/${REPO}/pull/9`, user: user("alex"), head: { ref: "f", sha: "a" }, base: { ref: "main" } }

let id = 100
const comment = (login: string, body: string, over: { pr?: boolean; action?: string; id?: number } = {}) => ({
  action: over.action ?? "created",
  comment: { id: over.id ?? ++id, body, html_url: "", user: user(login), created_at: iso(T0) },
  issue: { number: 7, title: "t", body: "", state: "open", html_url: "", user: user("alex"), labels: [], assignees: [], ...(over.pr ? { pull_request: {} } : {}) },
  sender: user(login), repository,
})
const review = (login: string, state: string, reviewId: number) => ({
  action: "submitted", review: { id: reviewId, body: "", state, html_url: "", user: user(login), commit_id: "a", submitted_at: iso(T0) },
  pull_request: pull, sender: user(login), repository,
})
const inline = (login: string, reviewId: number) => ({
  action: "created",
  comment: { id: ++id, body: "here", path: "a.ts", line: 1, diff_hunk: "", html_url: "", user: user(login), created_at: iso(T0), pull_request_review_id: reviewId },
  pull_request: pull, sender: user(login), repository,
})
const send = (gh: GitHubAdapter, event: string, body: unknown) => gh.handleWebhook({ "x-github-event": event }, body as any)

describe("GitHub adapter", () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it("reports a person's comment on an issue and on a pull request, with the exact ref", async () => {
    const { gh, heard } = adapter()
    await send(gh, "issue_comment", comment("octocat", "hi"))
    await send(gh, "issue_comment", comment("octocat", "hi", { pr: true }))
    expect(heard).toEqual([
      { type: "issue.commented", ref: "acme/api#7", login: "octocat", byAgentx: false, writtenAt: iso(T0) },
      { type: "pr.commented", ref: "acme/api#7", login: "octocat", byAgentx: false, writtenAt: iso(T0) },
    ])
  })

  it("names the agent of a marked comment, only from an account AgentX posts with", async () => {
    const { gh, heard } = adapter()
    const marked = "Done.\n\n<!-- agentx:helper -->"
    await send(gh, "issue_comment", comment(SHARED, marked))
    await send(gh, "issue_comment", comment("octocat", marked))
    await send(gh, "issue_comment", comment(SHARED, "no mark"))
    expect(heard.map((c) => [c.agentId, c.byAgentx])).toEqual([["helper", true], [undefined, false], ["unknown", false]])
  })

  it("skips edits and a second delivery of the same comment", async () => {
    const { gh, heard } = adapter()
    await send(gh, "issue_comment", comment("octocat", "hi", { action: "edited" }))
    await send(gh, "issue_comment", comment("octocat", "hi", { id: 5 }))
    await send(gh, "issue_comment", comment("octocat", "hi", { id: 5 }))
    expect(heard).toHaveLength(1)
  })

  it("makes one event of a review and its inline comments", async () => {
    const { gh, heard } = adapter()
    await send(gh, "pull_request_review_comment", inline("octocat", 50))
    await send(gh, "pull_request_review_comment", inline("octocat", 50))
    await send(gh, "pull_request_review", review("octocat", "changes_requested", 50))
    await vi.advanceTimersByTimeAsync(20_000)
    expect(heard).toMatchObject([{ type: "pr.reviewed", ref: "acme/api#9", state: "changes_requested" }])
  })

  it("lets an inline comment speak when no review event comes", async () => {
    const { gh, heard } = adapter()
    await send(gh, "pull_request_review_comment", inline("octocat", 51))
    expect(heard).toEqual([])
    await vi.advanceTimersByTimeAsync(20_000)
    expect(heard).toMatchObject([{ type: "pr.reviewed", ref: "acme/api#9" }])
  })
})

describe("from the webhook to the wake", () => {
  let db: Database.Database
  let jobs: JobStore

  beforeEach(() => {
    db = new Database(":memory:")
    new RequestStore(db)
    new PlanStore(db)
    jobs = new JobStore(db)
    db.exec("CREATE TABLE IF NOT EXISTS task_traces (agent_id TEXT, started_at INTEGER, finished_at INTEGER)")
  })
  afterEach(() => { db.close() })

  const run = (agent: string, from: number, to: number | null) =>
    db.prepare("INSERT INTO task_traces (agent_id, started_at, finished_at) VALUES (?, ?, ?)").run(agent, from, to)

  const fact = (over: Partial<ForgeComment> = {}): ForgeComment =>
    ({ type: "pr.commented", ref: "acme/api#9", login: "octocat", byAgentx: false, writtenAt: iso(T0), ...over })

  /** Publish one comment and return what each listener on the PR got. */
  function publish(c: ForgeComment, refs = ["acme/api#9"]) {
    const bus = new TypedEventBus()
    const outcomes: Record<string, string> = {}
    const seen: EventEnvelope[] = []
    const sub = { kinds: ["pr.commented", "pr.reviewed"], refs, delivery: "wake" as const }
    const w = new EventWaker({
      agents: () => ({ coder: { subscriptions: [sub] }, helper: { subscriptions: [sub] } }) as any,
      dispatch: () => {},
      maybeOwn: (a, e, data) => maybeOwnComment(db, a, e, data),
      log: () => {},
    })
    bus.subscribe((e, data) => {
      seen.push(e)
      for (const o of w.handle(e, data)) outcomes[o.agentId] = o.woke ? "woke" : (o as any).reason
    })
    const pub = new JobEventPublisher(db, bus, () => {})
    pub.record(commentFact(c))
    pub.drain()
    return { outcomes, seen }
  }

  it("says who and the verdict, never the text", () => {
    const { seen } = publish(fact({ type: "pr.reviewed", state: "approved" }))
    expect(seen[0]).toMatchObject({ kind: "fact", type: "pr.reviewed", ref: "acme/api#9", summary: "pr.reviewed acme/api#9 by octocat: approved" })
  })

  it("wakes every listener on a person's comment, running or not", () => {
    run("coder", T0 - 60_000, null)
    expect(publish(fact()).outcomes).toEqual({ coder: "woke", helper: "woke" })
  })

  it("does not wake the agent that wrote it", () => {
    expect(publish(fact({ agentId: "coder", byAgentx: true })).outcomes).toEqual({ coder: "own-event", helper: "woke" })
  })

  it("does not wake an agent that was running when an unmarked comment came from the shared account", () => {
    run("coder", T0 - 60_000, null)
    run("helper", T0 - 3_600_000, T0 - 1_800_000)
    expect(publish(fact({ agentId: "unknown", login: SHARED })).outcomes).toEqual({ coder: "maybe-own", helper: "woke" })
  })

  it("counts a run that ended before the webhook came", () => {
    run("coder", T0 - 60_000, T0 + 1_000)
    expect(publish(fact({ agentId: "unknown", login: SHARED })).outcomes.coder).toBe("maybe-own")
  })

  it("takes the comment as its own when the runs cannot be read", () => {
    db.exec("DROP TABLE task_traces")
    const e = publish(fact({ agentId: "unknown" })).seen[0]
    expect(maybeOwnComment(db, "coder", e)).toBe(true)
    expect(maybeOwnComment(null, "coder", e)).toBe(true)
  })

  it("wakes nobody for another pull request, and takes a link as the ref", () => {
    expect(publish(fact(), ["acme/api#90"]).outcomes).toEqual({})
    expect(publish(fact(), ["https://github.com/acme/api/pull/9"]).outcomes).toEqual({ coder: "woke", helper: "woke" })
  })

  it("wakes a waiting job on its GitHub home, but not by a comment that may be its agent's", () => {
    const later = Date.now() + 3_600_000
    jobs.open({ id: "job-a", door: "a2a", requester: "pm", assignee: "coder", channel: "a2a", chatId: "pm", text: "x", home: { kind: "pr", link: "https://github.com/acme/api/pull/9" }, now: Date.now() } as any)
    expect(jobs.declare("job-a", { state: "waiting", on: "review", until: later } as any, { now: Date.now() })).toBe(true)
    const l = new JobListeners({ db, wake: (i, why, now) => jobs.wakeOnEvent(i, why, now), maybeOwn: (a, e, d) => maybeOwnComment(db, a, e, d), log: () => {} })
    const e = (agentId?: string): EventEnvelope => ({ id: `e${++id}`, rootId: `e${id}`, node: "mac", kind: "fact", type: "pr.commented", at: iso(T0), summary: "s", ref: "acme/api#9", ...(agentId ? { agentId } : {}) })
    run("coder", T0 - 60_000, null)
    expect(l.handle(e("unknown"), { writtenAt: iso(T0) })).toMatchObject([{ jobId: "job-a", woke: false, reason: "maybe-own" }])
    expect(l.handle(e("helper"), { byAgentx: true })).toEqual([])
    expect(l.handle(e(), {})).toMatchObject([{ jobId: "job-a", woke: true }])
  })
})

describe("sameRef", () => {
  it("matches a link with the short form, and two links only when equal", () => {
    expect(sameRef("Acme/api#9", "https://github.com/acme/api/pull/9")).toBe(true)
    expect(sameRef("group/app!3", "https://gitlab.example.test/group/app/-/merge_requests/3")).toBe(true)
    expect(sameRef("https://a.test/acme/api/pull/9", "https://b.test/acme/api/pull/9")).toBe(false)
    expect(sameRef("v1.2.0", "https://ci.example.test/run/3")).toBe(false)
    expect(matchesFilters({ kinds: ["*"], refs: ["acme/api#9"] } as any, { ref: "acme/api#99" } as any)).toBe(false)
  })
})
