import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { mkdtempSync, rmSync } from "fs"
import { tmpdir } from "os"
import path from "path"
import Database from "better-sqlite3"
import { RequestStore } from "../src/requests/store"
import { JobStore } from "../src/jobs/store"
import { DEFAULT_WAKE_SETTINGS, JobWake } from "../src/jobs/wake"
import { openPromise } from "../src/requests/promise"
import { checkLoops } from "../src/requests/loops"
import type { ChecksWakeDeps } from "../src/requests/checks-wake"
import { DEFAULT_CHECKER_SETTINGS, describeCloseWhen, parseCloseWhen, runCheck, type CloseWhen } from "../src/requests/checkers"
import { forgeChecksReader } from "../src/requests/checkers/checks"
import { parseGoalCheck } from "../src/requests/goal-store"

// #3873: an agent ends its turn after a push and is woken once, with the
// result, when every check of that commit has finished.

const MIN = 60_000
const OLD = "a".repeat(40)
const NEW = "b".repeat(40)
const REF = "acme/api#7"

type Run = { name: string; status: string; conclusion?: string; completed_at?: string }
interface Forge { head: string; runs: Record<string, Run[]>; suites: Record<string, any[]>; statuses: Record<string, any[]>; down?: boolean }

let tmp: string
let db: Database.Database
let store: RequestStore
let jobs: JobStore
let clock: number
let started: Array<{ id: string; assignee: string; text: string }>
let live: boolean
let forge: Forge
let reads: string[]

const doFetch = (async (input: unknown) => {
  const url = new URL(String(input))
  reads.push(url.pathname)
  if (forge.down) return new Response("{}", { status: 502 })
  const page = Number(url.searchParams.get("page") ?? 1)
  const cut = (list: unknown[] = []) => list.slice((page - 1) * 100, page * 100)
  const m = /\/commits\/([0-9a-f]+)\/(.+)$/.exec(url.pathname)
  const body = !m ? { head: { sha: forge.head }, html_url: "https://github.com/acme/api/pull/7" }
    : m[2] === "check-runs" ? { check_runs: cut(forge.runs[m[1]]) }
    : m[2] === "check-suites" ? { check_suites: cut(forge.suites[m[1]]) }
    : { statuses: cut(forge.statuses[m[1]]) }
  return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } })
}) as unknown as typeof fetch

const reader = forgeChecksReader({ github: { apiUrl: "https://api.github.com", token: "t" } } as any, doFetch)
const done = (name: string, conclusion: string, ago = 5 * MIN): Run =>
  ({ name, status: "completed", conclusion, completed_at: new Date(clock - ago).toISOString() })
const running = (name: string): Run => ({ name, status: "in_progress" })

const makeWake = () => new JobWake({
  jobs, settings: () => ({ ...DEFAULT_WAKE_SETTINGS }), log: () => {}, now: () => clock,
  facts: () => ({ lastRunEndedAt: clock - 60 * MIN, liveRun: live }) as any,
  start: async (job, text) => { started.push({ id: job.id, assignee: job.assignee, text }); return {} },
  hasAgent: () => true,
})
let wake: JobWake

beforeEach(() => {
  tmp = mkdtempSync(path.join(tmpdir(), "agentx-checks-wake-"))
  db = new Database(path.join(tmp, "db.sqlite"))
  db.exec("CREATE TABLE task_traces (task_id TEXT PRIMARY KEY, status TEXT, started_at INTEGER, finished_at INTEGER, cost_usd REAL, error TEXT)")
  store = new RequestStore(db)
  jobs = new JobStore(db)
  clock = Date.UTC(2030, 2, 1, 8, 0, 0)
  started = []
  reads = []
  live = false
  forge = { head: OLD, runs: { [OLD]: [running("test")] }, suites: {}, statuses: {} }
  wake = makeWake()
})
afterEach(() => {
  db.close()
  rmSync(tmp, { recursive: true, force: true })
})

const spec = (commit = OLD) => parseCloseWhen({ kind: "checks", provider: "github", ref: REF, commit }) as CloseWhen
const waiting = (commit = OLD) => {
  const p = openPromise(store, { agentId: "builder", owedTo: "owner", text: "Fix the export", channel: "telegram", chatId: "c1", dueAt: null, now: clock } as any)
  store.setLoop(p.id, { closeWhen: spec(commit) }, clock)
  return p.id
}
const deps = (over: Partial<ChecksWakeDeps> = {}): ChecksWakeDeps => ({
  wakeJob: (id, note) => wake.wakeFor(id, note), jobBusy: (id) => wake.busy(id), hasAgent: () => true, ...over,
})
const look = (over: Partial<ChecksWakeDeps> = {}, commit?: string) => checkLoops(store,
  (s) => runCheck(s, { now: clock, settings: DEFAULT_CHECKER_SETTINGS, checks: reader }),
  { everyMinutes: 10, now: clock, log: () => {}, wake: deps(over), arrived: commit ? { provider: "github", project: "acme/api", commit } : undefined })
const flush = () => new Promise((r) => setTimeout(r, 0))
const tick = async () => { wake.tick(); await flush() }

describe("the wake when a commit's checks finish", () => {
  it("green: says nothing while they run, then wakes the agent once and leaves the loop open", async () => {
    const id = waiting()
    await look({}, OLD)
    await tick()
    expect(started).toHaveLength(0)
    expect(store.get(id)!.verifyDetail).toContain("1 of 1 checks still run")

    clock += MIN
    forge.runs[OLD] = [done("test", "success"), done("lint", "skipped")]
    await look({}, OLD)
    await tick()
    expect(started).toHaveLength(1)
    expect(started[0]).toMatchObject({ id, assignee: "builder" })
    expect(started[0].text).toContain("Checks finished green")
    expect(started[0].text).toContain("all 2 passed")
    expect(store.get(id)).toMatchObject({ state: "in_progress", closeWhen: null })
  })

  it("red: names the checks that did not pass", async () => {
    waiting()
    forge.runs[OLD] = [done("test", "failure"), done("lint", "success"), done("e2e", "timed_out")]
    await look({}, OLD)
    await tick()
    expect(started).toHaveLength(1)
    expect(started[0].text).toContain("Checks finished red")
    expect(started[0].text).toContain("2 of 3 did not pass (test: failure, e2e: timed_out)")
  })

  it("a new commit's checks do not count for the old one, nor the other way round", async () => {
    const id = waiting(OLD)
    forge.head = NEW
    forge.runs[NEW] = [done("test", "success")]
    expect((await look({}, NEW)).checked).toBe(0)
    await look()
    await tick()
    expect(started).toHaveLength(0)
    expect(store.get(id)!.verifyDetail).toContain(`newer commit, ${NEW.slice(0, 12)}`)

    store.setLoop(id, { closeWhen: spec(NEW) }, clock)
    await look({}, NEW)
    await tick()
    expect(started).toHaveLength(1)
    expect(started[0].text).toContain(NEW.slice(0, 12))
  })

  it("a repeated delivery, also at the same moment as the regular check, wakes once", async () => {
    waiting()
    forge.runs[OLD] = [done("test", "success")]
    await Promise.all([look({}, OLD), look({}, OLD), look()])
    await tick()
    await look({}, OLD)
    clock += 20 * MIN
    await look()
    await tick()
    expect(started).toHaveLength(1)
  })

  it("daemon restart during the wait: the regular check finds the finished checks", async () => {
    waiting()
    await look()
    // The event came while the daemon was down.
    forge.runs[OLD] = [done("test", "success")]
    store = new RequestStore(db)
    jobs = new JobStore(db)
    wake = makeWake()
    clock += 11 * MIN
    await look()
    await tick()
    expect(started).toHaveLength(1)
  })

  it("daemon restart between the check and the wake: the wake is kept, and not doubled", async () => {
    waiting()
    forge.runs[OLD] = [done("test", "success")]
    await look({}, OLD)
    store = new RequestStore(db)
    jobs = new JobStore(db)
    wake = makeWake()
    clock += 11 * MIN
    await look()
    await tick()
    await tick()
    expect(started).toHaveLength(1)
    expect(started[0].text).toContain("Checks finished green")
  })

  it("waits for the run that is on the job now, then wakes at the next look", async () => {
    const id = waiting()
    forge.runs[OLD] = [done("test", "success")]
    live = true
    await look({}, OLD)
    expect(store.get(id)!.closeWhen).toEqual(spec())
    live = false
    clock += MIN
    await look()
    await tick()
    expect(started).toHaveLength(1)
  })

  it("gives the agent a turn when its job cannot be woken, and keeps the check when nobody can be", async () => {
    const id = waiting()
    forge.runs[OLD] = [done("test", "success")]
    await look({ wakeJob: () => false }, OLD)
    expect(store.get(id)!.closeWhen).toEqual(spec())
    const told: string[] = []
    await look({ wakeJob: () => false, tellAgent: async (agent, text, _r, kind) => { told.push(`${agent} ${kind} ${text}`) } }, OLD)
    expect(told).toHaveLength(1)
    expect(told[0]).toContain(`builder checks-done [agentx:checks-done id=${id}]`)
    expect(store.get(id)!.closeWhen).toBeNull()
  })

  it("GitHub not answering: unverified, still waiting, no wake", async () => {
    const id = waiting()
    forge.down = true
    await look({}, OLD)
    await tick()
    expect(started).toHaveLength(0)
    expect(store.get(id)).toMatchObject({ verifyState: "unverified", closeWhen: spec() })
  })
})

describe("beside the red-CI wake", () => {
  beforeEach(() => { forge.runs[OLD] = [done("test", "failure", 5_000)] })

  it("does not wake the agent it already woke, and leaves the loop open", async () => {
    const id = waiting()
    let red: "pending" | { agentId: string } = "pending"
    await look({ redWake: () => red }, OLD)
    expect(store.get(id)!.closeWhen).toEqual(spec())
    red = { agentId: "builder" }
    clock += MIN
    await look({ redWake: () => red })
    await tick()
    expect(started).toHaveLength(0)
    expect(store.get(id)).toMatchObject({ state: "in_progress", closeWhen: null })
  })

  it("wakes when it woke another agent, or nobody", async () => {
    waiting()
    await look({ redWake: () => ({ agentId: "reviewer" }) }, OLD)
    await tick()
    expect(started).toHaveLength(1)
    waiting()
    await look({ redWake: () => null }, OLD)
    await tick()
    expect(started).toHaveLength(2)
  })

  it("a red only seconds old, found by the regular check, waits for the event", async () => {
    waiting()
    await look({ redWake: () => null })
    await tick()
    expect(started).toHaveLength(0)
    clock += 2 * MIN
    await look({ redWake: () => null })
    await tick()
    expect(started).toHaveLength(1)
  })
})

describe("reading the checks", () => {
  const run = () => runCheck(spec(), { now: clock, settings: DEFAULT_CHECKER_SETTINGS, checks: reader })

  it("no check yet is not finished", async () => {
    forge.runs = {}
    expect(await run()).toMatchObject({ verdict: "not_met", detail: expect.stringContaining("no check has started") })
  })

  it("a workflow between two jobs is not finished; an app that runs nothing here does not hold it", async () => {
    forge.runs[OLD] = [done("build", "success")]
    forge.suites[OLD] = [{ status: "in_progress", latest_check_runs_count: 1, app: { name: "GitHub Actions", slug: "github-actions" } }]
    expect((await run()).verdict).toBe("not_met")
    forge.suites[OLD] = [{ status: "queued", latest_check_runs_count: 0, app: { name: "Idle app", slug: "idle" } }]
    expect((await run()).verdict).toBe("met")
  })

  it("a workflow that could not start is red", async () => {
    forge.runs[OLD] = [done("build", "success")]
    forge.suites[OLD] = [{ status: "completed", conclusion: "startup_failure", latest_check_runs_count: 0, app: { name: "GitHub Actions" } }]
    expect(await run()).toMatchObject({ verdict: "met", ci: { red: true } })
  })

  it("counts commit statuses, except AgentX's own review ones, and reads every page", async () => {
    forge.runs[OLD] = Array.from({ length: 101 }, (_, i) => done(`t${i}`, i === 100 ? "failure" : "success"))
    forge.statuses[OLD] = [{ context: "agentx/review", state: "pending" }, { context: "agentx/merge-policy", state: "pending" }]
    expect(await run()).toMatchObject({ verdict: "met", ci: { red: true }, detail: expect.stringContaining("1 of 101 did not pass (t100: failure)") })
    forge.statuses[OLD].push({ context: "deploy/preview", state: "pending" })
    expect((await run()).verdict).toBe("not_met")
  })

  it("takes a pull request and a full hash only, and not for a goal", () => {
    const parse = (over: object) => parseCloseWhen({ kind: "checks", provider: "github", ref: REF, commit: OLD, ...over })
    expect(parse({ commit: "abc1234" })).toMatch(/full 40-character/)
    expect(parse({ provider: "gitlab" })).toMatch(/merge request address/)
    expect(parse({ provider: "bitbucket" })).toMatch(/github or gitlab/)
    expect(parse({ ref: "https://github.com/acme/api/issues/7" })).toMatch(/pull request address/)
    expect(parse({ commit: OLD.toUpperCase() })).toEqual(spec())
    expect(describeCloseWhen(spec())).toBe(`the checks of ${REF} at ${OLD.slice(0, 12)} have finished`)
    expect(typeof parseGoalCheck({ kind: "checks", provider: "github", ref: REF, commit: OLD } as any)).toBe("string")
  })
})
