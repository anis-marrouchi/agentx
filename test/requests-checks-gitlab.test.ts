import { afterEach, beforeEach, describe, expect, it } from "vitest"
import Database from "better-sqlite3"
import { RequestStore } from "../src/requests/store"
import { openPromise } from "../src/requests/promise"
import { checkLoops } from "../src/requests/loops"
import type { ChecksWakeDeps } from "../src/requests/checks-wake"
import { DEFAULT_CHECKER_SETTINGS, parseCloseWhen, runCheck, type CloseWhen } from "../src/requests/checkers"
import { forgeChecksReader } from "../src/requests/checkers/checks"

// #3881: `closeWhen` kind `checks` on a GitLab merge request.

const NOW = Date.UTC(2030, 2, 1, 8, 0, 0)
const OLD = "a".repeat(40)
const NEW = "b".repeat(40)
const MERGED = "c".repeat(40)
const PROJECT = "example-org/tools/app"
const REF = `${PROJECT}!12`
const MERGE_REF = "refs/merge-requests/12/merge"

let gitlab: { head: string; pipelines: any[]; jobs: Record<number, any[]>; parents: Record<string, string[]>; down?: boolean }
let calls: Array<{ url: string; token?: string }>

const doFetch = (async (input: unknown, init?: { headers?: Record<string, string> }) => {
  const url = new URL(String(input))
  calls.push({ url: String(input), token: init?.headers?.["PRIVATE-TOKEN"] })
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })
  if (gitlab.down) return json({}, 502)
  const page = Number(url.searchParams.get("page") ?? 1)
  const cut = (list: unknown[] = []) => json(list.slice((page - 1) * 100, page * 100))
  if (url.pathname.endsWith("/merge_requests/12")) return json({ sha: gitlab.head, web_url: `https://git.example.org/${PROJECT}/-/merge_requests/12` })
  if (url.pathname.endsWith("/merge_requests/12/pipelines")) return cut(gitlab.pipelines)
  if (url.pathname.endsWith("/statuses")) return cut(gitlab.jobs[Number(url.searchParams.get("pipeline_id"))])
  const sha = /\/repository\/commits\/([0-9a-f]+)$/.exec(url.pathname)?.[1]
  return sha && gitlab.parents[sha] ? json({ id: sha, parent_ids: gitlab.parents[sha] }) : json({}, 404)
}) as unknown as typeof fetch

const reader = forgeChecksReader({ gitlab: { url: "https://git.example.org", token: "t" } } as any, doFetch)
const spec = (commit = OLD) => parseCloseWhen({ kind: "checks", provider: "gitlab", ref: REF, commit }) as CloseWhen
const read = (commit = OLD) => runCheck(spec(commit), { now: NOW, settings: DEFAULT_CHECKER_SETTINGS, checks: reader })
const job = (name: string, status: string, over: object = {}) =>
  ({ name, status, allow_failure: false, finished_at: ["success", "failed"].includes(status) ? new Date(NOW - 300_000).toISOString() : null, ...over })
const pipe = (id: number, status: string, jobs: any[], over: object = {}) => {
  gitlab.pipelines.push({ id, status, sha: OLD, ref: "feat/x", source: "push", project_id: 5, ...over })
  gitlab.jobs[id] = jobs.map((j) => ({ ...j, pipeline_id: id }))
}

beforeEach(() => {
  gitlab = { head: OLD, pipelines: [], jobs: {}, parents: {} }
  calls = []
})

describe("reading a merge request's pipelines", () => {
  it("green, on the server and with the token the connector gives", async () => {
    pipe(1, "success", [job("build", "success"), job("test", "success")])
    expect(await read()).toMatchObject({ verdict: "met", detail: expect.stringContaining("Checks finished green"), ci: { red: false, finishedAt: NOW - 300_000 } })
    expect(calls.every((c) => c.url.startsWith("https://git.example.org/api/v4/projects/") && c.token === "t")).toBe(true)
    expect(calls[0].url).toContain("example-org%2Ftools%2Fapp/merge_requests/12")
  })

  it("red, with the names of the jobs that failed", async () => {
    pipe(1, "failed", [job("build", "success"), job("test", "failed"), job("deploy", "skipped")])
    expect(await read()).toMatchObject({ verdict: "met", ci: { red: true }, detail: expect.stringContaining("1 of 3 did not pass (test: failed)") })
  })

  it("no pipeline yet is not finished", async () => {
    expect(await read()).toMatchObject({ verdict: "not_met", detail: expect.stringContaining("no check has started") })
  })

  it.each(["created", "pending", "running", "waiting_for_resource", "preparing", "scheduled", "canceling", "something_new"])("a job that is %s still runs", async (status) => {
    pipe(1, "running", [job("build", "success"), job("test", status)])
    expect(await read()).toMatchObject({ verdict: "not_met", detail: expect.stringContaining("test") })
  })

  it("a pipeline between two jobs, or with no job yet, still runs", async () => {
    pipe(1, "running", [job("build", "success")])
    expect((await read()).verdict).toBe("not_met")
    gitlab.jobs[1] = []
    expect((await read()).verdict).toBe("not_met")
  })

  it("a pipeline that failed with no failed job is red", async () => {
    pipe(1, "failed", [])
    expect(await read()).toMatchObject({ verdict: "met", ci: { red: true }, detail: expect.stringContaining("pipeline 1: failed") })
  })

  it("a job allowed to fail does not make it red", async () => {
    pipe(1, "success", [job("test", "success"), job("audit", "failed", { allow_failure: true }), job("e2e", "canceled", { allow_failure: true })])
    expect(await read()).toMatchObject({ verdict: "met", ci: { red: false }, detail: expect.stringContaining("all 3 passed") })
  })

  it("an optional manual job is left out", async () => {
    pipe(1, "success", [job("test", "success"), job("deploy", "manual", { allow_failure: true })])
    expect(await read()).toMatchObject({ verdict: "met", detail: expect.stringMatching(/all 1 passed\.$/) })
  })

  it("a manual job that holds the pipeline: says who has to start what", async () => {
    pipe(1, "manual", [job("test", "success"), job("approve", "manual"), job("deploy", "created")])
    expect(await read()).toMatchObject({ verdict: "met", ci: { red: false }, detail: expect.stringContaining("The rest waits for a person to start: approve.") })
    gitlab.jobs[1].push({ ...job("lint", "running"), pipeline_id: 1 })
    expect((await read()).verdict).toBe("not_met")
  })

  it("all skipped: says nothing ran", async () => {
    pipe(1, "skipped", [job("test", "skipped")])
    expect(await read()).toMatchObject({ verdict: "met", detail: expect.stringContaining("nothing ran") })
  })

  it("canceled is red, unless a newer pipeline ran for the commit", async () => {
    pipe(1, "canceled", [job("test", "canceled")])
    expect(await read()).toMatchObject({ verdict: "met", ci: { red: true } })
    pipe(2, "success", [job("test", "success")], { ref: "refs/merge-requests/12/head" })
    expect(await read()).toMatchObject({ verdict: "met", ci: { red: false } })
  })

  it("the branch's and the merge request's pipelines both count", async () => {
    pipe(1, "failed", [job("lint", "failed")])
    pipe(2, "running", [job("test", "running")], { ref: "refs/merge-requests/12/head" })
    expect((await read()).verdict).toBe("not_met")
    gitlab.pipelines[1].status = "success"
    gitlab.jobs[2][0].status = "success"
    expect(await read()).toMatchObject({ verdict: "met", ci: { red: true } })
  })

  it("a pipeline run again replaces the old one; a child pipeline does not", async () => {
    pipe(1, "failed", [job("test", "failed")])
    pipe(2, "success", [job("test", "success")])
    expect(await read()).toMatchObject({ verdict: "met", ci: { red: false } })
    gitlab.pipelines[1].source = "parent_pipeline"
    expect(await read()).toMatchObject({ verdict: "met", ci: { red: true } })
  })

  it("a newer commit's pipeline never counts for the old one", async () => {
    gitlab.head = NEW
    pipe(1, "running", [job("test", "running")])
    pipe(2, "success", [job("test", "success")], { sha: NEW })
    expect(await read()).toMatchObject({ verdict: "not_met", detail: expect.stringContaining(`The merge request has a newer commit, ${NEW.slice(0, 12)}`) })
    expect(await read(NEW)).toMatchObject({ verdict: "met", ci: { red: false } })
  })

  it("a merged-result pipeline counts for the commit it was made from, and only for it", async () => {
    pipe(1, "failed", [job("test", "failed")], { sha: MERGED, ref: MERGE_REF })
    expect((await read()).verdict).toBe("not_met")
    gitlab.parents[MERGED] = ["d".repeat(40), OLD]
    expect(await read()).toMatchObject({ verdict: "met", ci: { red: true, commits: [OLD, MERGED] } })
    expect((await read(NEW)).verdict).toBe("not_met")
  })

  it("AgentX's own review statuses do not count, whatever they do to the pipeline's state", async () => {
    pipe(1, "running", [job("test", "success"), job("agentx/review", "pending")])
    expect(await read()).toMatchObject({ verdict: "met", detail: expect.stringContaining("all 1 passed") })
    // A pipeline GitLab made for those statuses alone is no check.
    gitlab.pipelines = []
    pipe(2, "failed", [job("agentx/merge-policy", "failed")], { source: "external" })
    expect((await read()).verdict).toBe("not_met")
    pipe(1, "failed", [job("test", "failed")])
    expect(await read()).toMatchObject({ verdict: "met", ci: { red: true } })
  })

  it("reads every page of jobs", async () => {
    pipe(1, "failed", Array.from({ length: 101 }, (_, i) => job(`t${i}`, i === 100 ? "failed" : "success")))
    expect(await read()).toMatchObject({ detail: expect.stringContaining("1 of 101 did not pass (t100: failed)") })
  })

  it("GitLab not answering, or not set up: unverifiable", async () => {
    gitlab.down = true
    expect(await read()).toMatchObject({ verdict: "unverifiable", detail: expect.stringContaining("502") })
    const none = await runCheck(spec(), { now: NOW, settings: DEFAULT_CHECKER_SETTINGS, checks: forgeChecksReader({} as any, doFetch) })
    expect(none).toMatchObject({ verdict: "unverifiable", detail: expect.stringContaining("no gitlab connector") })
  })

  it("takes a merge request, by its short name or its address, and nothing else", () => {
    const parse = (ref: string) => parseCloseWhen({ kind: "checks", provider: "gitlab", ref, commit: OLD })
    expect(parse(`https://git.example.org/${PROJECT}/-/merge_requests/12`)).toMatchObject({ provider: "gitlab" })
    expect(parse(`${PROJECT}#12`)).toMatch(/merge request address/)
    expect(parse(`https://git.example.org/${PROJECT}/-/issues/12`)).toMatch(/merge request address/)
  })
})

describe("the wake", () => {
  let db: Database.Database
  let store: RequestStore
  let woken: string[]
  let id: string
  beforeEach(() => {
    db = new Database(":memory:")
    store = new RequestStore(db)
    woken = []
    id = openPromise(store, { agentId: "builder", owedTo: "owner", text: "Fix the export", channel: "telegram", chatId: "c1", dueAt: null, now: NOW } as any).id
    store.setLoop(id, { closeWhen: spec() }, NOW)
  })
  afterEach(() => { db.close() })
  const arrive = (commit = OLD, over: Partial<ChecksWakeDeps> = {}, number: number | undefined = 12, project = PROJECT) => checkLoops(store,
    (s) => runCheck(s, { now: NOW, settings: DEFAULT_CHECKER_SETTINGS, checks: reader }),
    { everyMinutes: 10, now: NOW, log: () => {}, arrived: { provider: "gitlab", project, commit, number },
      wake: { wakeJob: (_id, note) => { woken.push(note); return true }, jobBusy: () => false, hasAgent: () => true, ...over } })

  it("comes once, with the result and how to wait for the next push, and leaves the loop open", async () => {
    pipe(1, "success", [job("test", "success")])
    await Promise.all([arrive(), arrive()])
    await arrive()
    expect(woken).toHaveLength(1)
    expect(woken[0]).toContain("Checks finished green")
    expect(woken[0]).toContain('provider:"gitlab"')
    expect(store.get(id)).toMatchObject({ state: "in_progress", closeWhen: null })
  })

  it("comes for a merged-result pipeline, whose event names another commit", async () => {
    pipe(1, "success", [job("test", "success")], { sha: MERGED, ref: MERGE_REF })
    gitlab.parents[MERGED] = [NEW, OLD]
    expect((await arrive(MERGED, {}, 13)).checked).toBe(0)
    expect((await arrive(MERGED, {}, 12, "example-org/other")).checked).toBe(0)
    await arrive(MERGED)
    expect(woken).toHaveLength(1)
  })

  it("does not come when the red-CI wake went to the same agent, for either commit", async () => {
    pipe(1, "failed", [job("test", "failed")], { sha: MERGED, ref: MERGE_REF })
    gitlab.parents[MERGED] = [NEW, OLD]
    const asked: unknown[] = []
    const redWake = (...a: unknown[]) => { asked.push(a); return a[3] === MERGED ? { agentId: "builder" } : null }
    await arrive(MERGED, { redWake: redWake as any })
    expect(asked).toEqual([["gitlab", PROJECT, 12, OLD], ["gitlab", PROJECT, 12, MERGED]])
    expect(woken).toHaveLength(0)
    expect(store.get(id)).toMatchObject({ state: "in_progress", closeWhen: null })
  })
})
