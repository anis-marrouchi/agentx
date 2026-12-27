import { afterEach, beforeEach, describe, expect, it } from "vitest"
import Database from "better-sqlite3"
import { GitHubAdapter } from "../src/channels/github"
import { mergeRequestEventInfo } from "../src/channels/gitlab"
import { TypedEventBus } from "../src/events/bus"
import type { EventEnvelope } from "../src/events/envelope"
import { JobListeners, jobListensFor, namesExactly } from "../src/events/job-listeners"
import type { SubscriptionInput } from "../src/events/subscriptions"
import { EventWaker } from "../src/events/wake"
import { JobEventPublisher } from "../src/jobs/publisher"
import { JobStore } from "../src/jobs/store"
import { PlanStore } from "../src/requests/plan-store"
import { RequestStore } from "../src/requests/store"
import { mergedFact } from "../src/workflows/facts"

// `pr.merged` and `deploy.done` wake only the agent waiting on that exact
// ref; everyone else keeps the notice (#3881).

let n = 0
const event = (type: string, ref: string | undefined, over: Partial<EventEnvelope> = {}): EventEnvelope => {
  const id = `e${++n}`
  return { id, rootId: id, node: "mac", kind: "custom", type, at: new Date().toISOString(), summary: type, ...(ref ? { ref } : {}), ...over }
}
const wake = (kinds: string[], refs?: string[], over: Partial<SubscriptionInput> = {}): SubscriptionInput =>
  ({ kinds, delivery: "wake", ...(refs ? { refs } : {}), ...over })

function waker(agents: Record<string, SubscriptionInput[]>, over: { notice?: false; peer?: boolean; listeners?: Record<string, any[]> } = {}) {
  const notices: Array<{ agentId: string; prompt?: string }> = []
  const w = new EventWaker({
    agents: () => Object.fromEntries(Object.entries(agents).map(([id, subscriptions]) => [id, { subscriptions }])),
    listeners: () => new Map(Object.entries(over.listeners ?? {})),
    dispatch: () => {},
    ...(over.notice === false ? {} : { notice: (agentId, _e, s) => { notices.push({ agentId, prompt: s.prompt }); return true } }),
    isLocal: () => !over.peer,
    log: () => {},
  })
  const handle = (e: EventEnvelope) =>
    Object.fromEntries(w.handle(e).map((o) => [o.agentId, o.woke ? "woke" : "noticed" in o ? "notice" : o.reason]))
  return { handle, notices }
}

describe("subscriptions and listeners", () => {
  for (const [type, ref, other] of [["pr.merged", "acme/app#12", "acme/app#13"], ["deploy.done", "v1.4.0", "v1.4.1"]]) {
    it(`${type} wakes the exact ref and is a notice for the rest`, () => {
      const { handle, notices } = waker({
        exact: [wake([type], [ref])],
        everyone: [wake([type], undefined, { prompt: "read it" })],
        star: [wake(["*"], undefined, { agents: ["shipper"] })],
        other: [wake([type], [other])],
        plain: [wake([type], undefined, { delivery: "notice" })],
      })
      expect(handle(event(type, ref, { agentId: "shipper" }))).toEqual({ exact: "woke", everyone: "notice", star: "notice", plain: "notice" })
      expect(notices).toContainEqual({ agentId: "everyone", prompt: "read it" })
    })

    it(`an urgent ${type} still wakes only the exact ref`, () => {
      const { handle } = waker({
        exact: [wake([type], [ref], { delivery: "notice" })],
        everyone: [wake([type])],
        plain: [wake([type], undefined, { delivery: "notice" })],
      })
      expect(handle(event(type, ref, { urgent: true }))).toEqual({ exact: "woke", everyone: "notice", plain: "notice" })
    })
  }

  it("leaves every other event as it was", () => {
    expect(waker({ a: [wake(["pr.ready"])] }).handle(event("pr.ready", "acme/app#12"))).toEqual({ a: "woke" })
  })

  it("applies to a listener the agent added, and the exact one wins over a broad one", () => {
    const { handle } = waker({ a: [], b: [wake(["pr.merged"])] }, {
      listeners: { a: [{ id: "l1", ...wake(["pr.merged"]) }], b: [{ id: "l2", ...wake(["pr.merged"], ["acme/app#12"]) }] },
    })
    expect(handle(event("pr.merged", "acme/app#12"))).toEqual({ a: "notice", b: "woke" })
  })

  it("an event with no ref wakes nobody", () => {
    expect(waker({ a: [wake(["deploy.done"])] }).handle(event("deploy.done", undefined))).toEqual({ a: "notice" })
  })

  it("without a place for notices, starts nothing", () => {
    expect(waker({ a: [wake(["pr.merged"])] }, { notice: false }).handle(event("pr.merged", "acme/app#12"))).toEqual({})
  })

  it("holds for an event from another machine", () => {
    const { handle } = waker({
      exact: [wake(["deploy.done"], ["v1.4.0"], { nodes: ["mac"] })],
      everyone: [wake(["deploy.done"], undefined, { nodes: ["mac"] })],
    }, { peer: true })
    expect(handle(event("deploy.done", "v1.4.0"))).toEqual({ exact: "woke", everyone: "notice" })
  })

  it("takes one merge once, sent with a link and by the daemon", () => {
    const { handle } = waker({ a: [wake(["pr.merged"], ["acme/app#12"])], b: [wake(["pr.merged"])], shipper: [wake(["pr.merged"], ["acme/app#12"])] })
    expect(handle(event("pr.merged", "https://github.com/Acme/app/pull/12", { agentId: "shipper" })))
      .toEqual({ a: "woke", b: "notice", shipper: "own-event" })
    expect(handle(event("pr.merged", "acme/app#12"))).toEqual({ a: "duplicate-root", b: "duplicate-root", shipper: "duplicate-root" })
  })

  it("wakes again when the same ref is deployed again", () => {
    const { handle } = waker({ a: [wake(["deploy.done"], ["production"])] })
    expect(handle(event("deploy.done", "production"))).toEqual({ a: "woke" })
    expect(handle(event("deploy.done", "production"))).toEqual({ a: "woke" })
  })
})

describe("waiting jobs", () => {
  let db: Database.Database
  let jobs: JobStore
  beforeEach(() => {
    db = new Database(":memory:")
    new RequestStore(db)
    new PlanStore(db)
    jobs = new JobStore(db)
  })
  afterEach(() => { db.close() })

  const waiting = (id: string, on: string) => {
    jobs.open({ id, door: "a2a", requester: "pm", assignee: "coder", channel: "a2a", chatId: id, text: "x", now: Date.now() } as any)
    expect(jobs.declare(id, { state: "waiting", on, until: Date.now() + 3_600_000 } as any, { now: Date.now() })).toBe(true)
  }
  const woken = (e: EventEnvelope) =>
    new JobListeners({ db, wake: (i, why, now) => jobs.wakeOnEvent(i, why, now), log: () => {} }).handle(e).filter((o) => o.woke).map((o) => o.jobId).sort()

  it("wakes the jobs that name the merged pull request, by link or short ref", () => {
    waiting("job-short", "the merge of Acme/app#12.")
    waiting("job-link", "https://github.com/acme/app/pull/12 to be merged")
    waiting("job-other", "acme/app#123 and x/acme/app#12")
    waiting("job-otherlink", "https://github.com/acme/app/pull/123")
    expect(woken(event("pr.merged", "acme/app#12"))).toEqual(["job-link", "job-short"])
    expect(woken(event("pr.merged", "acme/app#12"))).toEqual([])
  })

  it("wakes the short ref when the event carries the link", () => {
    waiting("job-mr", "group/sub/app!3")
    expect(woken(event("pr.merged", "https://gitlab.example.test/group/sub/app/-/merge_requests/3"))).toEqual(["job-mr"])
  })

  it("wakes the job that waits on that version, not on its release candidate", () => {
    waiting("job-v", "the deploy of v1.4.0")
    waiting("job-rc", "the deploy of v1.4.0-rc1")
    waiting("job-any", "the next deploy")
    expect(woken(event("deploy.done", "v1.4.0"))).toEqual(["job-v"])
  })

  it("shows the merge a link waits on", () => {
    const row = (waitingOn: string) => jobListensFor(db, { id: "j", state: "waiting", waitingOn, home: null })
    expect(row("https://github.com/acme/app/pull/12")).toEqual([{ kind: "ref", ref: "acme/app#12" }])
  })

  it("names a ref in full", () => {
    expect(namesExactly("deploy v1.4.0.", "v1.4.0")).toBe(true)
    expect(namesExactly("ref:v1.4.0, then", "v1.4.0")).toBe(true)
    for (const t of ["v1.4.0.1", "app@v1.4.0", "v11.4.0", "release/v1.4.0", "v1x4x0"]) expect(namesExactly(t, "v1.4.0"), t).toBe(false)
    expect(namesExactly("next.js: acme/next.js#12", "acme/next.js#12")).toBe(true)
    expect(namesExactly("https://ci.example.test/run/88/job/3", "https://ci.example.test/run/88")).toBe(false)
  })

  it("is written to the event log and published when a pull request is merged", async () => {
    const gh = new GitHubAdapter({ routes: [], agentMappings: [] } as any, () => {})
    const bus = new TypedEventBus()
    const seen: EventEnvelope[] = []
    bus.subscribe((e) => { seen.push(e) })
    const pub = new JobEventPublisher(db, bus, () => {})
    gh.onPullRequestEvent((e) => { const f = mergedFact(e, "github"); if (f) pub.record(f) })
    const user = { login: "octocat", id: 1 }
    const close = (number: number, merged: boolean) => gh.handleWebhook({ "x-github-event": "pull_request" }, {
      action: "closed", number, sender: user, repository: { full_name: "Acme/app", html_url: "" },
      pull_request: { number, merged, title: "t", body: "", state: "closed", html_url: "", user, head: { ref: "f", sha: "a" }, base: { ref: "main" } },
    } as any)
    await close(12, true)
    await close(13, false)
    pub.drain()
    expect(seen).toMatchObject([{ kind: "fact", type: "pr.merged", ref: "acme/app#12", summary: "pr.merged acme/app#12" }])
  })

  it("names a merged GitLab merge request with its `!` ref, and not a closed one", () => {
    const mr = (action: string) => mergeRequestEventInfo({
      user: { username: "alex" }, project: { path_with_namespace: "Group/App" },
      object_attributes: { iid: 3, action, title: "t", last_commit: { id: "a" }, source_branch: "f" },
    } as any)!
    expect(mergedFact(mr("merge"), "gitlab")).toMatchObject({ type: "pr.merged", ref: "group/app!3" })
    expect(mergedFact(mr("close"), "gitlab")).toBeNull()
  })
})
