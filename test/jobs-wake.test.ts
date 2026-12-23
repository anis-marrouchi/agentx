import { describe, it, expect, beforeEach, afterEach } from "vitest"
import { mkdtempSync, rmSync } from "fs"
import { tmpdir } from "os"
import path from "path"
import Database from "better-sqlite3"
import { RequestStore } from "../src/requests/store"
import { JobStore, type JobRecord } from "../src/jobs/store"
import { JobDoors } from "../src/jobs/doors"
import { AgentNotices, NOTICE_HOLD_MS } from "../src/agents/notices"
import { HELD_WORK_RUN_MESSAGE, NOTICES_ENDED_PROOF, NOTICES_RUN_MESSAGE } from "../src/jobs/headline"
import { BACKGROUND_WAITER, DEFAULT_WAKE_SETTINGS, JobWake, jobHandOver, jobWakeKind,markWakeKind, tellJobNotice, wakeContext, wakeKindOf, wakeText, wokenJobId, type JobWakeSettings } from "../src/jobs/wake"
import type { JobFacts } from "../src/jobs/status"
import { recordRunState, toDeclaration } from "../src/jobs/run-state-ledger"
import { refusedMoves } from "../src/jobs/transition"
import { requestsConfigSchema } from "../src/daemon/config"

const MIN = 60_000
const HOUR = 60 * MIN

let tmp: string
let db: Database.Database
let requests: RequestStore
let jobs: JobStore
let wake: JobWake
let doors: JobDoors
let settings: JobWakeSettings
let clock: number
let logs: string[]
let started: Array<{ id: string; text: string }>
let startError: string | undefined
let live: Set<string>
let held: Set<string>
let background: number

beforeEach(() => {
  tmp = mkdtempSync(path.join(tmpdir(), "agentx-wake-"))
  db = new Database(path.join(tmp, "db.sqlite"))
  db.exec("CREATE TABLE task_traces (task_id TEXT PRIMARY KEY, status TEXT, started_at INTEGER, finished_at INTEGER, cost_usd REAL, error TEXT)")
  requests = new RequestStore(db)
  jobs = new JobStore(db)
  settings = { ...DEFAULT_WAKE_SETTINGS }
  clock = Date.UTC(2026, 10, 14, 10, 0, 0)
  logs = []; started = []; startError = undefined; live = new Set(); held = new Set(); background = 0
  wake = new JobWake({
    jobs, settings: () => settings, log: (m) => logs.push(m), now: () => clock,
    facts: (job): JobFacts => (live.has(job.id) ? { liveRun: { runId: "r", startedAt: clock } } : { lastRunEndedAt: clock - HOUR }),
    start: async (job, text) => { started.push({ id: job.id, text }); return startError ? { error: startError } : {} },
    hasAgent: (id) => id !== "ghost",
    held: (job) => held.has(job.id),
  })
  doors = new JobDoors({
    jobs, requests, settings: () => ({ enabled: true }), log: (m) => logs.push(m), now: () => clock,
    leftBackground: (job, end) => wake.runLeftBackground(job, background, end.taskId),
  })
})

afterEach(() => {
  db.close()
  rmSync(tmp, { recursive: true, force: true })
})

function open(id = "job-1", over: Partial<Parameters<JobStore["open"]>[0]> = {}) {
  jobs.open({ id, door: "a2a", requester: "pm", assignee: "coder", channel: "a2a", chatId: "pm", text: "build the report", runId: `run-${id}`, now: clock, ...over })
}

const flush = () => new Promise((r) => setTimeout(r, 0))

// graph-agent, 2026-12-19 to 12-21: each notices run ended with no state,
// was reported stalled, and that notice started the next run.
describe("a run that only hands over notices (#3706)", () => {
  let notices: AgentNotices
  let ledger: JobWake
  let n: number

  beforeEach(() => {
    n = 0
    notices = new AgentNotices({ now: () => clock })
    // The door as the daemon wires it: a run that stated nothing is left
    // for the check. No run here ever states one: the agent cannot.
    doors.setOnUndeclared(() => true)
    ledger = new JobWake({
      jobs, settings: () => settings, log: (m) => logs.push(m), now: () => clock,
      facts: (): JobFacts => ({ lastRunEndedAt: clock - 11 * MIN }),
      start: async () => ({}), hasAgent: (id) => id === "coder",
      tell: (to, text, job) => tellJobNotice(notices, to, text, job),
    })
  })

  /** The daemon's hourly sweep: one run per agent with an overdue notice. */
  function sweep(during?: (runId: string) => void): string[] {
    return notices.overdue().map((agentId) => {
      const work = notices.hasWork(agentId)
      const runId = `sweep-${++n}`
      const run = { taskId: runId, agentId, channel: "a2a", chatId: "notices", sender: { name: "agent" } }
      doors.taskStarted({ ...run, fullMessage: notices.take(agentId) + (work ? HELD_WORK_RUN_MESSAGE : NOTICES_RUN_MESSAGE) } as any)
      during?.(runId)
      doors.taskCompleted({ ...run, finalResponse: '{"decision":"skip"}' } as any)
      return runId
    })
  }

  /** Two days, minute by minute: how many runs the sweep started. */
  function twoDays(): number {
    let runs = 0
    for (let i = 0; i < 48 * 60; i++) { clock += MIN; ledger.tick(); runs += sweep().length }
    return runs
  }

  it("does not start another one when the agent cannot state a state", () => {
    notices.add("coder", "devops", "Disk is fine.")
    expect(twoDays()).toBe(1)
    expect(jobs.byRun("sweep-1")).toMatchObject({ state: "done", proof: NOTICES_ENDED_PROOF })
    expect(notices.count("coder")).toBe(0)
  })

  it("is done, not stalled, when no state could be read from its answer", () => {
    notices.add("coder", "devops", "Disk is fine.")
    clock += NOTICE_HOLD_MS
    sweep()
    recordRunState(jobs, ["sweep-1"], { kind: "stalled", reason: "none could be read" }, clock)
    expect(jobs.byRun("sweep-1")).toMatchObject({ state: "done", proof: NOTICES_ENDED_PROOF })
  })

  it("keeps a wait it declared; when that stalls, the line waits for the next run and starts none", () => {
    notices.add("coder", "devops", "Disk is full.")
    clock += NOTICE_HOLD_MS
    sweep((runId) => jobs.declare(jobs.byRun(runId)!.id, { state: "waiting", on: "devops", until: clock + HOUR }, { runId, now: clock }))
    expect(jobs.byRun("sweep-1")!.state).toBe("waiting")
    expect(twoDays()).toBe(0)
    expect(jobs.byRun("sweep-1")!.state).toBe("stalled")
    expect(notices.take("coder")).toContain("[Job stalled] job-sweep-1")
  })

  it("still stalls when it carried held work", () => {
    notices.add("coder", "the requests check", "step 2 is yours", { key: "k", act: true })
    clock += NOTICE_HOLD_MS
    sweep()
    clock += 11 * MIN
    expect(ledger.tick().stalled).toBe(1)
    expect(jobs.byRun("sweep-1")!.state).toBe("stalled")
    // Its line starts one run, and that one ends there.
    expect(twoDays()).toBe(1)
  })
})

describe("the wake", () => {
  it("starts the next run when the time has come, once, in the job's chat with its note", async () => {
    open()
    jobs.declare("job-1", { state: "continue", wakeAt: clock + HOUR, note: "the build" }, { now: clock })
    expect(wake.tick()).toEqual({ woken: 0, capped: 0, stalled: 0 })
    clock += HOUR
    expect(wake.tick()).toEqual({ woken: 1, capped: 0, stalled: 0 })
    await flush()
    expect(started.map((s) => s.id)).toEqual(["job-1"])
    expect(started[0].text).toContain("[agentx:job-wake id=job-1]")
    expect(started[0].text).toContain("build the report")
    expect(started[0].text).toContain("Why you are woken now: the build")
    expect(started[0].text).toContain("(by pm)")
    expect(jobs.get("job-1")).toMatchObject({ wakeAt: null, wakeCount: 1 })
    expect(wake.tick().woken).toBe(0)
  })

  it("marks the run it starts, and the doors link that run to the job", () => {
    open()
    const job = jobs.get("job-1")!
    const ctx = wakeContext(job)
    expect(ctx).toMatchObject({ channel: "a2a", chatId: "pm", sender: "system:job-wake" })
    expect(wokenJobId(ctx)).toBe("job-1")
    // A JSON body cannot carry the mark.
    expect(wokenJobId(JSON.parse(JSON.stringify(ctx)))).toBeUndefined()
    expect(wokenJobId({ jobId: "job-1" })).toBeUndefined()
    // Its run is saved as wake kind "job" (#2012 C1); a JSON body cannot set a kind.
    expect(wakeKindOf(ctx)).toBe("job")
    expect(wakeKindOf(JSON.parse(JSON.stringify(markWakeKind({}, "overdue"))))).toBeUndefined()
    expect(wakeKindOf({ wakeKind: "overdue" })).toBeUndefined()
    jobs.declare("job-1", { state: "continue", wakeAt: clock, note: "x" }, { now: clock })
    doors.taskStarted({ agentId: "coder", channel: "a2a", chatId: "pm", taskId: "w1", messagePreview: "wake", at: "", jobId: "job-1" } as any)
    expect(jobs.byRun("w1")!.id).toBe("job-1")
    expect(jobs.get("job-1")!.state).toBe("working")
    expect(db.prepare("SELECT COUNT(*) FROM requests").pluck().get()).toBe(1)
  })

  it("stops at the cap of wakes, and at the cap of cost, and says why", async () => {
    settings.maxWakes = 2
    settings.batchMinutes = 0 // wakes back to back, no window between them
    open()
    for (let i = 0; i < 2; i++) {
      jobs.declare("job-1", { state: "continue", wakeAt: clock, note: "more" }, { now: clock })
      expect(wake.tick().woken).toBe(1)
      // The next wake waits for this start to come back.
      await flush()
    }
    jobs.declare("job-1", { state: "continue", wakeAt: clock, note: "still more" }, { now: clock })
    expect(wake.tick()).toEqual({ woken: 0, capped: 1, stalled: 0 })
    expect(jobs.get("job-1")).toMatchObject({ state: "stalled", wakeAt: null })
    expect(jobs.get("job-1")!.note).toMatch(/woken 2 times.*What was left: still more/)
    await flush()
    expect(started).toHaveLength(2)

    settings.maxWakes = 20; settings.maxCostUsd = 1
    open("job-2")
    db.prepare("INSERT INTO task_traces VALUES ('run-job-2', 'ok', ?, ?, 1.5, NULL)").run(clock, clock)
    jobs.declare("job-2", { state: "continue", wakeAt: clock, note: "more" }, { now: clock })
    expect(wake.tick().capped).toBe(1)
    expect(jobs.get("job-2")!.note).toMatch(/cost \$1\.50/)
  })

  it("does not start a second run beside a live one, and arms again when the start fails", async () => {
    open()
    jobs.declare("job-1", { state: "continue", wakeAt: clock, note: "x" }, { now: clock })
    live.add("job-1")
    expect(wake.tick().woken).toBe(0)
    live.clear()
    startError = "agent busy"
    expect(wake.tick().woken).toBe(1)
    await flush()
    expect(jobs.get("job-1")).toMatchObject({ state: "continue", wakeAt: clock + 5 * MIN, wakeCount: 1 })
  })

  it("a wake run that began and was stopped, failed or was cut is not armed again", async () => {
    settings.batchMinutes = 0 // one run per job, so each end is seen
    for (const id of ["job-stop", "job-fail", "job-cut"]) {
      open(id)
      jobs.declare(id, { state: "continue", wakeAt: clock, note: "x" }, { now: clock })
    }
    // The wake run begins (the doors link it), then ends with an error
    // before execute() resolves, as on the live bus.
    wake = new JobWake({
      jobs, settings: () => settings, log: (m) => logs.push(m), now: () => clock,
      facts: (): JobFacts => ({ lastRunEndedAt: clock - HOUR }),
      start: async (job) => {
        const runId = `wake-${job.id}`
        jobs.linkRun(job.id, runId, clock)
        const end = job.id === "job-stop" ? { stopped: true, error: "stopped by owner" }
          : job.id === "job-fail" ? { error: "model error" } : { interrupted: true, error: "daemon shutdown" }
        doors.taskCompleted({ taskId: runId, agentId: job.assignee, channel: job.channel, chatId: job.chatId, ...end } as any)
        return { error: end.error }
      },
      hasAgent: () => true,
    })
    expect(wake.tick().woken).toBe(3)
    await flush()
    expect(jobs.get("job-stop")).toMatchObject({ state: "blocked", wakeAt: null, wakeCount: 1 })
    expect(jobs.get("job-fail")).toMatchObject({ state: "blocked", wakeAt: null, wakeCount: 1 })
    expect(jobs.get("job-cut")).toMatchObject({ wakeAt: null, wakeCount: 1 })
    expect(logs.filter((l) => l.includes("not armed again"))).toHaveLength(3)
    clock += 10 * MIN
    expect(wake.tick().woken).toBe(0)
  })

  it("a wake queued behind a busy agent is not armed a second time, and its job is not stalled while it waits", async () => {
    open()
    jobs.declare("job-1", { state: "continue", wakeAt: clock, note: "x" }, { now: clock })
    startError = "__queued__:collect:2"
    expect(wake.tick().woken).toBe(1)
    await flush()
    expect(jobs.get("job-1")).toMatchObject({ state: "continue", wakeAt: null, wakeCount: 1 })
    clock += 20 * MIN
    expect(wake.tick()).toEqual({ woken: 0, capped: 0, stalled: 0 })
    // Past the wait for a slot, nobody holds it.
    clock += 30 * MIN
    expect(wake.tick().stalled).toBe(1)
  })

  it("a wake run that began and failed is not armed again: the state its end left stands", async () => {
    open()
    jobs.declare("job-1", { state: "continue", wakeAt: clock, note: "x" }, { now: clock })
    // The run starts, hits its time limit, and the registry answers with the error.
    const ctx = { agentId: "coder", channel: "a2a", chatId: "pm" }
    const w = new JobWake({
      jobs, settings: () => settings, log: (m) => logs.push(m), now: () => clock, hasAgent: () => true,
      start: async () => {
        doors.taskStarted({ ...ctx, taskId: "w1", messagePreview: "wake", at: "", jobId: "job-1" } as any)
        clock += 30 * MIN
        doors.taskCompleted({ ...ctx, taskId: "w1", durationMs: 5, at: "", error: "timed out after 30m" } as any)
        return { error: "timed out after 30m" }
      },
    })
    expect(w.tick().woken).toBe(1)
    await flush()
    expect(jobs.get("job-1")).toMatchObject({ state: "blocked", wakeAt: null, wakeCount: 1 })
    expect(jobs.get("job-1")!.note).toMatch(/coder timed out/)
    expect(logs.some((l) => l.includes("not armed again"))).toBe(true)
    clock += HOUR
    expect(w.tick()).toEqual({ woken: 0, capped: 0, stalled: 0 })
  })

  it("a run that declared waiting and then failed keeps what it declared", async () => {
    open()
    jobs.declare("job-1", { state: "continue", wakeAt: clock, note: "x" }, { now: clock })
    const w = new JobWake({
      jobs, settings: () => settings, log: (m) => logs.push(m), now: () => clock, hasAgent: () => true,
      start: async () => {
        jobs.linkRun("job-1", "w1", clock)
        jobs.working("job-1", clock)
        jobs.declare("job-1", { state: "waiting", on: "devops", until: clock + HOUR }, { runId: "w1", now: clock })
        return { error: "the model failed" }
      },
    })
    w.tick()
    await flush()
    expect(jobs.get("job-1")).toMatchObject({ state: "waiting", waitingOn: "devops", wakeAt: null })
  })

  it("holds the job while its wake waits for a slot, and wakes it once, even when a reply arms it meanwhile", async () => {
    open()
    jobs.declare("job-1", { state: "continue", wakeAt: clock, note: "x" }, { now: clock })
    let release!: (r: { error?: string }) => void
    let starts = 0
    const w = new JobWake({
      jobs, settings: () => settings, log: (m) => logs.push(m), now: () => clock, hasAgent: () => true,
      start: () => { starts++; return new Promise((r) => { release = r }) },
    })
    expect(w.tick().woken).toBe(1)
    await flush()
    // 25 minutes for a slot, with no run and no wake set: not stalled.
    clock += 25 * MIN
    expect(w.tick()).toEqual({ woken: 0, capped: 0, stalled: 0 })
    // A closing reply meanwhile: the waiting run will see the work itself.
    expect(w.backgroundEnded({ agentId: "coder", channel: "a2a", chatId: "pm" }, "done")).toBe(false)
    // And a wake set some other way is not taken beside the one waiting.
    jobs.armWake("job-1", clock, "again", clock)
    expect(w.tick().woken).toBe(0)
    expect(starts).toBe(1)
    // The slot never came: armed again, and the hold is gone.
    jobs.takeWake("job-1", clock)
    release({ error: 'Agent "coder" busy — slot wait timed out after 25m' })
    await flush()
    expect(jobs.get("job-1")).toMatchObject({ state: "continue", wakeAt: clock + 5 * MIN })
    clock += 5 * MIN
    expect(w.tick().woken).toBe(1)
  })

  it("a start that did not take does not arm a job something else moved meanwhile", async () => {
    open()
    jobs.declare("job-1", { state: "continue", wakeAt: clock, note: "x" }, { now: clock })
    const w = new JobWake({
      jobs, settings: () => settings, log: (m) => logs.push(m), now: () => clock, hasAgent: () => true,
      start: async () => {
        jobs.declare("job-1", { state: "blocked", why: "stopped by the operator" }, { now: clock })
        return { error: "agent busy" }
      },
    })
    w.tick()
    await flush()
    expect(jobs.get("job-1")).toMatchObject({ state: "blocked", wakeAt: null })
  })

  it("a schedule's job is never woken", async () => {
    open("job-1", { door: "cron", requester: "cron:nightly", channel: "cron", chatId: "cron:nightly" })
    expect(wake.runLeftBackground(jobs.get("job-1")!, 2)).toBe(false)
    expect(wake.backgroundEnded({ agentId: "coder", channel: "cron", chatId: "cron:nightly" }, "done")).toBe(false)
    jobs.declare("job-1", { state: "continue", wakeAt: clock, note: "the rest" }, { now: clock })
    expect(wake.tick()).toEqual({ woken: 0, capped: 0, stalled: 1 })
    await flush()
    expect(started).toEqual([])
    expect(jobs.get("job-1")!.note).toMatch(/schedule's job is not woken.*What was left: the rest/)
  })

  it("a schedule's job that continues is not stalled while its schedule is on: its next firing goes on with it", () => {
    const w = new JobWake({
      jobs, settings: () => settings, log: (m) => logs.push(m), now: () => clock, start: async () => ({}),
      hasAgent: () => true, scheduleOn: (id) => id === "hourly",
    })
    const fire = (taskId: string) => ({ taskId, agentId: "coder", channel: "cron", chatId: "cron:hourly", messagePreview: "report" }) as any
    doors.taskStarted(fire("run-1"))
    jobs.declare("job-run-1", { state: "continue", wakeAt: clock + HOUR, note: "step 4 is open" }, { runId: "run-1", now: clock })
    doors.taskCompleted({ ...fire("run-1"), finalResponse: "State: continue" })
    clock += HOUR + MIN
    expect(w.tick()).toEqual({ woken: 0, capped: 0, stalled: 0 })
    expect(jobs.get("job-run-1")).toMatchObject({ state: "continue", wakeAt: clock + HOUR })
    // The next firing is a run of the same job, not a new one.
    doors.taskStarted(fire("run-2"))
    expect(jobs.get("job-run-2")).toBeNull()
    expect(jobs.byRun("run-2")!.id).toBe("job-run-1")
    expect(jobs.get("job-run-1")).toMatchObject({ state: "working", wakeAt: null })
    jobs.declare("job-run-1", { state: "done", proof: "report sent" }, { runId: "run-2", now: clock })
    // With nothing left to continue, the firing after that opens its own job.
    doors.taskStarted(fire("run-3"))
    expect(jobs.get("job-run-3")!.state).toBe("working")
  })

  it("a schedule's job is stalled when its schedule is off or gone", () => {
    const w = new JobWake({
      jobs, settings: () => settings, log: (m) => logs.push(m), now: () => clock, start: async () => ({}),
      hasAgent: () => true, scheduleOn: () => false,
    })
    open("job-1", { door: "cron", requester: "cron:gone", channel: "cron", chatId: "cron:gone" })
    jobs.declare("job-1", { state: "continue", wakeAt: clock, note: "the rest" }, { now: clock })
    expect(w.tick().stalled).toBe(1)
    expect(jobs.get("job-1")!.note).toMatch(/its schedule is off or gone/)
  })

  it("a job whose agent is not here is stalled, not woken", () => {
    open("job-1", { assignee: "ghost" })
    jobs.declare("job-1", { state: "continue", wakeAt: clock, note: "x" }, { now: clock })
    expect(wake.tick()).toEqual({ woken: 0, capped: 0, stalled: 1 })
    expect(started).toEqual([])
  })

  it("does nothing when turned off", () => {
    settings.enabled = false
    open()
    jobs.declare("job-1", { state: "continue", wakeAt: clock, note: "x" }, { now: clock })
    clock += HOUR
    expect(wake.tick()).toEqual({ woken: 0, capped: 0, stalled: 0 })
    expect(jobs.get("job-1")!.state).toBe("continue")
  })

  it("has its settings in the config, on by default", () => {
    expect(requestsConfigSchema.parse({}).jobs).toEqual({ wake: DEFAULT_WAKE_SETTINGS })
  })

  it("tells the woken run what to do", () => {
    open("job-1", { home: { kind: "issue", link: "acme/app#12" } })
    const text = wakeText(jobs.get("job-1")!, settings)
    expect(text).toContain("Where the work lives: acme/app#12")
    expect(text).toContain("wake 1 of at most 5")
    expect(text).toMatch(/state the job's state: done with its proof, continue/)
  })
})

describe("the invariant, each minute", () => {
  it("marks an open job with no live run, no wake and no waiter as stalled, after the grace time", () => {
    open()
    expect(wake.tick().stalled).toBe(0) // inside the grace time
    clock += 11 * MIN
    live.add("job-1")
    expect(wake.tick().stalled).toBe(0) // a live run
    live.clear()
    expect(wake.tick().stalled).toBe(1)
    expect(jobs.get("job-1")).toMatchObject({ state: "stalled", note: "run ended 60 min ago with no state" })
    expect(wake.tick().stalled).toBe(0) // once
    expect(jobs.stalledUntold().map((j) => j.id)).toEqual(["job-1"])
  })

  it("leaves a job with an armed wake, a named waiter with a due time, or a hand-off still out", () => {
    open("job-a"); jobs.declare("job-a", { state: "continue", wakeAt: clock + 5 * HOUR, note: "x" }, { now: clock })
    open("job-b"); jobs.declare("job-b", { state: "waiting", on: "devops", until: clock + 2 * HOUR }, { now: clock })
    open("job-c"); held.add("job-c")
    open("job-d"); jobs.declare("job-d", { state: "blocked", why: "no access" }, { now: clock })
    clock += HOUR
    expect(wake.tick().stalled).toBe(0)
    // The wait ran out and nothing came.
    clock += 90 * MIN
    expect(wake.tick().stalled).toBe(1)
    expect(jobs.get("job-b")!.note).toMatch(/^waited on devops until .*, and nothing came$/)
    expect(jobs.get("job-a")!.state).toBe("continue")
    expect(jobs.get("job-c")!.state).toBe("working")
    expect(jobs.get("job-d")!.state).toBe("blocked")
  })

  it("leaves the owner's requests to their own checks until a run declares a job state, and jobs on another node to that node", () => {
    requests.addCandidate({ id: "req-1", runId: "o1", channel: "telegram", chatId: "c1", sender: "owner", agentId: "coder", text: "ship it", now: clock })
    requests.progress("req-1", clock)
    open("job-p", { peer: "clawd", state: "waiting", waitingOn: "devops@clawd" })
    clock += 5 * HOUR
    expect(wake.tick().stalled).toBe(0)
    expect(requests.get("req-1")!.state).toBe("in_progress")
    // Once a run declared a state on the request, the invariant holds it too.
    jobs.declare("req-1", { state: "waiting", on: "devops", until: clock + MIN }, { now: clock })
    clock += HOUR
    // The declared wait reads waiting_other on the request, and the stall
    // needs_attention: a job move writes the label (#3194 PR 1c, v2.1 §3).
    expect(requests.get("req-1")!.state).toBe("waiting_other")
    expect(wake.tick().stalled).toBe(1)
    expect(jobs.get("req-1")!.state).toBe("stalled")
    expect(requests.get("req-1")!.state).toBe("needs_attention")
  })

  it("hands an owner's request whose wake fired and was never spent back to its own checks", async () => {
    // Each on its own agent: one agent's owner requests due together share a run (#3265).
    const ownerRow = (id: string, agentId = "coder") => {
      requests.addCandidate({ id, runId: `o-${id}`, channel: "telegram", chatId: "c1", sender: "owner", agentId, text: "ship it", now: clock })
      requests.progress(id, clock)
      expect(requests.armDueWake(id, clock, "It is due now", clock)).toBe(true)
    }
    ownerRow("req-1")
    ownerRow("req-3", "devops")
    // The wakes fire; req-3's run is on it now.
    expect(wake.tick().woken).toBe(2)
    await flush()
    live.add("req-3")
    // req-2's wake fires too, and its run waits for a slot.
    ownerRow("req-2")
    startError = "__queued__:collect:1"
    expect(wake.tick().woken).toBe(1)
    await flush()
    expect(jobs.get("req-1")).toMatchObject({ state: "continue", wakeAt: null })
    // Within the grace time nothing moves.
    expect(wake.tick().stalled).toBe(0)
    expect(jobs.get("req-1")!.state).toBe("continue")
    clock += 11 * MIN
    wake.tick()
    // Back to the request's own state, its next due time can arm a wake.
    // Never NULL on a request row (#3194): the job state its own state reads as.
    expect(db.prepare("SELECT job_state FROM requests WHERE id = 'req-1'").pluck().get()).toBe("working")
    expect(jobs.get("req-1")).toMatchObject({ state: "working", note: null })
    expect(requests.armDueWake("req-1", clock + HOUR, "It is due now", clock)).toBe(true)
    // A wake whose run is still waiting for its slot, or a run on it: left.
    expect(jobs.get("req-2")!.state).toBe("continue")
    expect(jobs.get("req-3")!.state).toBe("continue")
    // A request that needs attention reads as blocked again, as its notice says.
    requests.needsAttention("req-3", "No activity for 24 h", clock)
    live.clear()
    clock += 11 * MIN
    wake.tick()
    expect(jobs.get("req-3")!.state).toBe("blocked")
  })
})

describe("a stalled job is told to the one who asked", () => {
  let sent: Array<{ to: string; text: string; id: string }>
  let full: Set<string>
  let teller: JobWake

  beforeEach(() => {
    sent = []; full = new Set()
    teller = new JobWake({
      jobs, settings: () => settings, log: (m) => logs.push(m), now: () => clock,
      facts: (): JobFacts => ({ lastRunEndedAt: clock - HOUR }),
      start: async () => ({}), hasAgent: (id) => id !== "ghost",
      tell: (to, text, job) => { if (full.has(to)) return false; sent.push({ to, text, id: job.id }); return true },
    })
  })

  it("a job stalled by the minute check ends with its requester told, by one message", () => {
    open("job-1", { home: { kind: "issue", link: "acme/app#12" } })
    jobs.declare("job-1", { state: "waiting", on: "devops", until: clock + HOUR }, { now: clock })
    clock += 2 * HOUR
    expect(teller.tick().stalled).toBe(1)
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({ to: "pm", id: "job-1" })
    expect(sent[0].text).toMatch(/^\[Job stalled\] job-1: the work you asked coder for is stalled: waited on devops until .*, and nothing came\./)
    expect(sent[0].text).toContain("It was: build the report")
    expect(sent[0].text).toContain("Where the work lives: acme/app#12")
    expect(jobs.get("job-1")!.requesterToldAt).toBe(clock)
    expect(jobs.stalledUntold()).toEqual([])
    // Once: the next checks send nothing more.
    clock += MIN
    teller.tick()
    expect(sent).toHaveLength(1)
  })

  it("a job stalled at its wake (a cap, an agent that is gone) is told too", () => {
    open("job-cap")
    jobs.declare("job-cap", { state: "continue", wakeAt: clock, note: "the rest" }, { now: clock })
    settings.maxWakes = 0
    expect(teller.tick().capped).toBe(1)
    expect(sent.map((s) => s.to)).toEqual(["pm"])
    expect(sent[0].text).toMatch(/not woken again/)
    expect(jobs.get("job-cap")!.requesterToldAt).not.toBeNull()
  })

  it("tells a schedule's own agent, and the agent that owes the job when the one who asked is no agent here", () => {
    open("job-cron", { door: "cron", requester: "cron:nightly", channel: "cron", chatId: "cron:nightly" })
    open("job-login", { door: "mention", requester: "someone", channel: "github", chatId: "acme/app:issue:3" })
    open("job-far", { requester: "ghost" })
    clock += 11 * MIN
    expect(teller.tick().stalled).toBe(3)
    expect(sent.map((s) => [s.id, s.to])).toEqual([["job-cron", "coder"], ["job-login", "coder"], ["job-far", "coder"]])
    expect(sent[0].text).toMatch(/the job of your schedule nightly is stalled/)
    expect(sent[1].text).toMatch(/a job you hold \(asked by someone\) is stalled/)
  })

  it("leaves a job untold while nobody can take the line, and tells it at a later check", () => {
    open("job-1")
    open("job-lost", { assignee: "ghost", requester: "ghost" })
    full.add("pm")
    clock += 11 * MIN
    expect(teller.tick().stalled).toBe(2)
    expect(sent).toEqual([])
    expect(jobs.stalledUntold().map((j) => j.id)).toEqual(["job-1", "job-lost"])
    full.clear()
    clock += MIN
    teller.tick()
    expect(sent.map((s) => s.id)).toEqual(["job-1"])
    expect(jobs.stalledUntold().map((j) => j.id)).toEqual(["job-lost"])
  })

  it("a full page of jobs nobody here can be told about does not hide a later one", () => {
    for (let i = 0; i < 50; i++) open(`job-lost-${String(i).padStart(2, "0")}`, { assignee: "ghost", requester: "ghost" })
    clock += 11 * MIN
    expect(teller.tick().stalled).toBe(50)
    expect(sent).toEqual([])
    open("job-late")
    clock += 11 * MIN
    expect(teller.tick().stalled).toBe(1)
    expect(sent.map((s) => s.id)).toEqual(["job-late"])
    expect(jobs.stalledUntold(100)).toHaveLength(50)
  })

  it("a job that goes back to work and stalls again is told again", () => {
    open("job-1")
    clock += 11 * MIN
    teller.tick()
    jobs.working("job-1", clock)
    clock += 11 * MIN
    teller.tick()
    expect(sent.map((s) => s.id)).toEqual(["job-1", "job-1"])
  })

  it("tells nobody when there is no sender, as before", () => {
    open("job-1")
    clock += 11 * MIN
    expect(wake.tick().stalled).toBe(1)
    expect(jobs.stalledUntold().map((j) => j.id)).toEqual(["job-1"])
  })
})

describe("background work belongs to the job", () => {
  const run = { agentId: "coder", channel: "a2a", chatId: "pm" }

  it("a run that ends with background work open leaves the job waiting on it, not closed", () => {
    doors.taskStarted({ ...run, taskId: "t1", messagePreview: "build", at: "", sender: { name: "agent:pm" } } as any)
    background = 2
    doors.taskCompleted({ ...run, taskId: "t1", durationMs: 5, at: "" } as any)
    expect(jobs.get("job-t1")).toMatchObject({
      state: "waiting", waitingOn: BACKGROUND_WAITER, until: clock + 180 * MIN, note: "2 background tasks still running when the run ended",
    })
    expect(wake.tick().stalled).toBe(0)
  })

  it("when the work ends, its closing reply wakes the job instead of being dropped", async () => {
    doors.taskStarted({ ...run, taskId: "t1", messagePreview: "build", at: "", sender: { name: "agent:pm" } } as any)
    background = 1
    doors.taskCompleted({ ...run, taskId: "t1", durationMs: 5, at: "" } as any)
    clock += 20 * MIN
    expect(wake.backgroundEnded(run, "The build passed:\n 412 tests green.")).toBe(true)
    expect(jobs.get("job-t1")).toMatchObject({ state: "continue", wakeAt: clock })
    expect(wake.tick().woken).toBe(1)
    await flush()
    expect(started[0].text).toContain("background work you left running has ended. Its closing reply: The build passed: 412 tests green.")
  })

  it("stalls the job when the work never reports back", () => {
    doors.taskStarted({ ...run, taskId: "t1", messagePreview: "build", at: "", sender: { name: "agent:pm" } } as any)
    background = 1
    doors.taskCompleted({ ...run, taskId: "t1", durationMs: 5, at: "" } as any)
    clock += 181 * MIN
    expect(wake.tick().stalled).toBe(1)
    expect(jobs.get("job-t1")!.note).toMatch(/^waited on its background work until/)
  })

  it("drops the reply as before when no open job is in that chat, a run is live, or it is an owner's request nobody declared on", () => {
    expect(wake.backgroundEnded(run, "done")).toBe(false)
    open("job-1")
    live.add("job-1")
    expect(wake.backgroundEnded(run, "done")).toBe(false)
    requests.addCandidate({ id: "req-1", runId: "o1", channel: "telegram", chatId: "c1", sender: "owner", agentId: "coder", text: "ship it", now: clock })
    requests.progress("req-1", clock)
    expect(wake.backgroundEnded({ agentId: "coder", channel: "telegram", chatId: "c1" }, "done")).toBe(false)
    expect(started).toEqual([])
  })

  it("a stray closing reply does not start a blocked, stalled or otherwise waiting job again", () => {
    open("job-1")
    jobs.declare("job-1", { state: "blocked", why: "stopped by the operator" }, { now: clock })
    expect(wake.backgroundEnded(run, "done")).toBe(false)
    expect(jobs.get("job-1")!.state).toBe("blocked")
    open("job-2"); clock += MIN
    jobs.declare("job-2", { state: "waiting", on: "devops", until: clock + HOUR }, { now: clock })
    expect(wake.backgroundEnded(run, "done")).toBe(false)
    expect(jobs.get("job-2")!.state).toBe("waiting")
  })

  it("wakes the job that waits on the work, not a newer job of the same chat", async () => {
    doors.taskStarted({ ...run, taskId: "t1", messagePreview: "build", at: "", sender: { name: "agent:pm" } } as any)
    background = 1
    doors.taskCompleted({ ...run, taskId: "t1", durationMs: 5, at: "" } as any)
    // A newer job in the same chat, working, and another waiting on a person.
    clock += MIN
    open("job-new")
    live.add("job-new")
    clock += MIN
    open("job-other")
    jobs.declare("job-other", { state: "waiting", on: "devops", until: clock + HOUR }, { now: clock })
    expect(jobs.latestInChat("coder", "a2a", "pm")!.id).toBe("job-other")
    clock += MIN
    expect(wake.backgroundEnded(run, "built")).toBe(true)
    expect(jobs.get("job-t1")).toMatchObject({ state: "continue", wakeAt: clock })
    expect(jobs.get("job-new")).toMatchObject({ state: "working", wakeAt: null })
    expect(jobs.get("job-other")).toMatchObject({ state: "waiting", waitingOn: "devops", wakeAt: null })
  })

  it("with several jobs waiting on background work in a chat, each reply wakes the one that waited longest", () => {
    for (const id of ["t1", "t2"]) {
      doors.taskStarted({ ...run, taskId: id, messagePreview: "build", at: "", sender: { name: "agent:pm" } } as any)
      background = 1
      doors.taskCompleted({ ...run, taskId: id, durationMs: 5, at: "" } as any)
      clock += MIN
    }
    expect(wake.backgroundEnded(run, "first")).toBe(true)
    expect(jobs.get("job-t1")!.state).toBe("continue")
    expect(jobs.get("job-t2")!.state).toBe("waiting")
    expect(wake.backgroundEnded(run, "second")).toBe(true)
    expect(jobs.get("job-t2")!.state).toBe("continue")
  })

  it("counts what the turn nobody asked for cost toward the job's cost cap", () => {
    settings.maxCostUsd = 1
    doors.taskStarted({ ...run, taskId: "t1", messagePreview: "build", at: "", sender: { name: "agent:pm" } } as any)
    background = 1
    doors.taskCompleted({ ...run, taskId: "t1", durationMs: 5, at: "" } as any)
    expect(wake.backgroundEnded(run, "built", 1.25)).toBe(true)
    expect(jobs.costUsd("job-t1")).toBeCloseTo(1.25)
    expect(wake.tick()).toEqual({ woken: 0, capped: 1, stalled: 0 })
    expect(jobs.get("job-t1")!.note).toMatch(/cost \$1\.25/)
  })

  it("a job marked stalled while its run was still on it closes when that run ends", () => {
    doors.taskStarted({ ...run, taskId: "t1", messagePreview: "build", at: "", sender: { name: "agent:pm" } } as any)
    expect(doors.hasLiveRun("job-t1")).toBe(true)
    jobs.markStalled("job-t1", "run ended 60 min ago with no state", clock)
    doors.taskCompleted({ ...run, taskId: "t1", durationMs: 5, at: "" } as any)
    expect(jobs.get("job-t1")!.state).toBe("done")
    expect(doors.hasLiveRun("job-t1")).toBe(false)
  })

  it("with no background work open, the run ends as before", () => {
    doors.taskStarted({ ...run, taskId: "t1", messagePreview: "build", at: "", sender: { name: "agent:pm" } } as any)
    doors.taskCompleted({ ...run, taskId: "t1", durationMs: 5, at: "" } as any)
    expect(jobs.get("job-t1")!.state).toBe("done")
  })
})

describe("store", () => {
  it("finds the newest open job of a chat and sums what its runs cost", () => {
    open("job-1"); clock += MIN
    open("job-2")
    jobs.declare("job-2", { state: "done", proof: "p" }, { now: clock })
    expect(jobs.latestInChat("coder", "a2a", "pm")!.id).toBe("job-1")
    expect(jobs.latestInChat("coder", "a2a", "other")).toBeNull()
    db.prepare("INSERT INTO task_traces VALUES ('run-job-1', 'ok', 1, 2, 0.25, NULL)").run()
    jobs.linkRun("job-1", "r2", clock)
    db.prepare("INSERT INTO task_traces VALUES ('r2', 'ok', 1, 2, 0.5, NULL)").run()
    expect(jobs.costUsd("job-1")).toBeCloseTo(0.75)
    const job: JobRecord = jobs.get("job-1")!
    expect(jobs.armWake(job.id, clock + MIN, "try again", clock)).toBe(true)
    expect(jobs.get("job-1")).toMatchObject({ state: "continue", wakeAt: clock + MIN, note: "try again" })
  })

  it("armWake never writes over a blocked or stalled job", () => {
    open("job-b")
    jobs.declare("job-b", { state: "blocked", why: "the key" }, { now: clock })
    expect(jobs.armWake("job-b", clock, "x", clock)).toBe(false)
    open("job-s")
    jobs.markStalled("job-s", "nobody", clock)
    expect(jobs.armWake("job-s", clock, "x", clock)).toBe(false)
    expect(jobs.get("job-s")).toMatchObject({ state: "stalled", note: "nobody", wakeAt: null })
  })
})

describe("other paths wake the job (#1861 box 4)", () => {
  it("wakeFor arms the job's wake, and the next tick starts the run with the note", async () => {
    open()
    expect(wake.wakeFor("job-1", "watcher w-1 fired: the hand-off is overdue")).toBe(true)
    expect(jobs.get("job-1")).toMatchObject({ state: "continue", wakeAt: clock })
    wake.tick()
    await flush()
    expect(started).toHaveLength(1)
    expect(started[0].text).toContain("watcher w-1 fired")
    expect(jobs.get("job-1")!.wakeCount).toBe(1)
  })

  it("wakeFor counts toward the job's cap, and at the cap leaves the caller its old path", async () => {
    open()
    settings.maxWakes = 1
    expect(wake.wakeFor("job-1", "first")).toBe(true)
    wake.tick()
    await flush()
    jobs.declare("job-1", { state: "waiting", on: "pm", until: clock + HOUR }, { now: clock })
    expect(wake.wakeFor("job-1", "second")).toBe(false)
    wake.tick()
    await flush()
    expect(started).toHaveLength(1)
    // Not armed, not stalled a second time: the job stays as its run left it.
    expect(jobs.get("job-1")).toMatchObject({ state: "waiting", wakeAt: null, waitingOn: "pm" })
  })

  it("wakeFor does not take a job at its cost cap", () => {
    open()
    settings.maxCostUsd = 1
    db.prepare("INSERT INTO task_traces VALUES ('run-job-1', 'ok', 1, 2, 1.5, NULL)").run()
    expect(wake.wakeFor("job-1", "x")).toBe(false)
    expect(jobs.get("job-1")!.wakeAt).toBeNull()
  })

  it("wakeFor never wakes a blocked or stalled job, and keeps its reason", () => {
    open("job-b")
    jobs.declare("job-b", { state: "blocked", why: "needs the client's key" }, { now: clock })
    expect(wake.wakeFor("job-b", "watcher fired")).toBe(false)
    expect(jobs.get("job-b")).toMatchObject({ state: "blocked", wakeAt: null })
    expect(jobs.get("job-b")!.note).toContain("client's key")
    open("job-s")
    jobs.markStalled("job-s", "nobody on it", clock)
    expect(wake.wakeFor("job-s", "watcher fired")).toBe(false)
    expect(jobs.get("job-s")).toMatchObject({ state: "stalled", wakeAt: null, note: "nobody on it" })
  })

  it("wakeFor does not take an alert while a run is on the job or about to start: that run would never see it", async () => {
    open()
    live.add("job-1")
    expect(wake.wakeFor("job-1", "x")).toBe(false)
    live.delete("job-1"); held.add("job-1")
    expect(wake.wakeFor("job-1", "x")).toBe(false)
    held.delete("job-1")
    // A wake started, its run still queued behind a busy agent.
    jobs.declare("job-1", { state: "continue", wakeAt: clock, note: "n" }, { now: clock })
    startError = "__queued__:collect:2"
    wake.tick()
    await flush()
    expect(wake.wakeFor("job-1", "x")).toBe(false)
    expect(jobs.get("job-1")!.wakeAt).toBeNull()
  })

  it("wakeFor on a job with a wake already armed keeps both reasons", async () => {
    open()
    jobs.declare("job-1", { state: "continue", wakeAt: clock + HOUR, note: "check the build" }, { now: clock })
    expect(wake.wakeFor("job-1", "watcher w-1 fired")).toBe(true)
    wake.tick()
    await flush()
    expect(started[0].text).toContain("watcher w-1 fired")
    expect(started[0].text).toContain("check the build")
  })

  it("the owner's pick-up or hand-over lifts a block a run declared on the request, so the wake takes it", () => {
    for (const [id, how] of [["req-p", "pickup"], ["req-h", "handover"]] as const) {
      requests.addCandidate({ id, runId: `o-${id}`, channel: "telegram", chatId: "c1", sender: "owner", agentId: "coder", text: "ship it", now: clock })
      requests.progress(id, clock)
      jobs.declare(id, { state: "blocked", why: "needs the client's key" }, { runId: `o-${id}`, now: clock })
      requests.needsAttention(id, "No activity for 24 h", clock)
      expect(wake.wakeFor(id, "picked up")).toBe(false)
      expect(how === "pickup" ? requests.requestPickup(id, clock) : requests.handOff(id, "coder", "go on", clock)).toBe(true)
      expect(jobs.get(id)).toMatchObject({ state: "working", note: null })
      expect(wake.wakeFor(id, "picked up")).toBe(true)
    }
    // The daemon's own resend after a usage limit is not the owner's word:
    // the block the agent declared stands.
    requests.addCandidate({ id: "req-r", runId: "o-req-r", channel: "telegram", chatId: "c1", sender: "owner", agentId: "coder", text: "ship it", now: clock })
    requests.progress("req-r", clock)
    jobs.declare("req-r", { state: "blocked", why: "needs the client's key" }, { runId: "o-req-r", now: clock })
    requests.needsAttention("req-r", "coder failed: You've hit your usage limit", clock)
    expect(requests.requestPickup("req-r", clock, { resend: true })).toBe(true)
    expect(jobs.get("req-r")).toMatchObject({ state: "blocked", note: "needs the client's key" })
    // Any other request keeps what a run declared on it.
    open("job-b")
    jobs.declare("job-b", { state: "blocked", why: "needs the client's key" }, { now: clock })
    expect(requests.requestPickup("job-b", clock)).toBe(false)
    expect(jobs.get("job-b")!.state).toBe("blocked")
  })

  it("wakeFor leaves the caller its old path: wake off, closed, missing, a schedule's or another node's job", () => {
    open()
    settings.enabled = false
    expect(wake.wakeFor("job-1", "x")).toBe(false)
    settings.enabled = true
    expect(wake.wakeFor("nope", "x")).toBe(false)
    open("job-cron", { door: "cron", requester: "cron:daily" })
    expect(wake.wakeFor("job-cron", "x")).toBe(false)
    open("job-peer", { peer: "clawd", remoteId: "r1", state: "waiting", waitingOn: "clawd" })
    expect(wake.wakeFor("job-peer", "x")).toBe(false)
    open("job-ghost", { assignee: "ghost" })
    expect(wake.wakeFor("job-ghost", "x")).toBe(false)
    jobs.declare("job-1", { state: "done", proof: "PR 1" }, { now: clock })
    expect(wake.wakeFor("job-1", "x")).toBe(false)
  })

})

describe("a time-limit stop is continued by its job (#1861)", () => {
  // The run's own end marks its job blocked, timed out (jobs/doors.ts).
  const timedOut = (id = "job-1") => jobs.declare(id, { state: "blocked", why: "coder timed out: Claude Code timed out after 30m" }, { runId: `run-${id}`, now: clock })

  it("turns the run's own time-out into a wake, and the next tick starts the run with the note", async () => {
    open()
    timedOut()
    expect(wake.timeLimitStopped(["run-job-1", "running-1"], "your last run was stopped at its 30 min time limit")).toBe("job-1")
    expect(jobs.get("job-1")).toMatchObject({ state: "continue", wakeAt: clock })
    // blocked → continue is in the state table: the hand-off is no refused move (#3194 PR 1c).
    expect(refusedMoves(db)).toBe(0)
    wake.tick()
    await flush()
    expect(started).toHaveLength(1)
    expect(started[0].text).toContain("30 min time limit")
  })

  it("finds the job by any of the run's ids, and takes one still marked working", () => {
    open()
    expect(wake.timeLimitStopped([undefined, "nope", "run-job-1"], "n")).toBe("job-1")
  })

  it("waits for the stopped run to leave the job before starting", async () => {
    open()
    timedOut()
    live.add("job-1")
    expect(wake.timeLimitStopped(["run-job-1"], "n")).toBe("job-1")
    wake.tick()
    await flush()
    expect(started).toHaveLength(0)
    live.delete("job-1")
    wake.tick()
    await flush()
    expect(started).toHaveLength(1)
  })

  it("keeps another reason: blocked by another run, stalled, closed", () => {
    open()
    jobs.declare("job-1", { state: "blocked", why: "needs the client's key" }, { runId: "run-other", now: clock })
    expect(wake.timeLimitStopped(["run-job-1"], "n")).toBeNull()
    expect(jobs.get("job-1")).toMatchObject({ state: "blocked", wakeAt: null })
    open("job-s")
    jobs.markStalled("job-s", "nobody on it", clock)
    expect(wake.timeLimitStopped(["run-job-s"], "n")).toBeNull()
    open("job-d")
    jobs.declare("job-d", { state: "done", proof: "PR 1" }, { now: clock })
    expect(wake.timeLimitStopped(["run-job-d"], "n")).toBeNull()
  })

  it("stays blocked at the job's cap of wakes or cost", () => {
    open()
    timedOut()
    settings.maxWakes = 0
    expect(wake.timeLimitStopped(["run-job-1"], "n")).toBeNull()
    settings.maxWakes = 20
    settings.maxCostUsd = 1
    db.prepare("INSERT INTO task_traces VALUES ('run-job-1', 'error', 1, 2, 1.5, NULL)").run()
    expect(wake.timeLimitStopped(["run-job-1"], "n")).toBeNull()
    expect(jobs.get("job-1")).toMatchObject({ state: "blocked", wakeAt: null })
  })

  it("takes no run with no job, the wake off, a schedule's, another node's or an absent agent's job", () => {
    expect(wake.timeLimitStopped(["run-none"], "n")).toBeNull()
    open()
    settings.enabled = false
    expect(wake.timeLimitStopped(["run-job-1"], "n")).toBeNull()
    settings.enabled = true
    open("job-cron", { door: "cron", requester: "cron:daily" })
    expect(wake.timeLimitStopped(["run-job-cron"], "n")).toBeNull()
    open("job-peer", { peer: "clawd", remoteId: "r1" })
    expect(wake.timeLimitStopped(["run-job-peer"], "n")).toBeNull()
    open("job-ghost", { assignee: "ghost" })
    expect(wake.timeLimitStopped(["run-job-ghost"], "n")).toBeNull()
  })
})

describe("a time-limit stop, through the doors", () => {
  it("the door's timed-out block is the one the hand-off turns into a wake", () => {
    open()
    doors.taskCompleted({
      taskId: "run-job-1", agentId: "coder", channel: "a2a", chatId: "pm", durationMs: 1,
      error: "Claude Code timed out after 30m. Bump …", errorKind: "timeout", at: new Date(clock).toISOString(),
    } as any)
    expect(jobs.get("job-1")).toMatchObject({ state: "blocked", declaredRun: "run-job-1" })
    expect(wake.timeLimitStopped(["run-job-1", "running-x"], "n")).toBe("job-1")
    expect(jobs.get("job-1")).toMatchObject({ state: "continue", wakeAt: clock, note: "n" })
  })
})

describe("batched wakes, one run per agent per window (#2891)", () => {
  const due = (id: string, over: Partial<Parameters<JobStore["open"]>[0]> = {}, note = `left on ${id}`) => {
    open(id, { chatId: `chat-${id}`, ...over })
    jobs.declare(id, { state: "continue", wakeAt: clock, note }, { now: clock })
  }

  it("starts one run for an agent's due jobs, listing the others, and holds them for the window", async () => {
    due("job-1"); clock += 1; due("job-2"); clock += 1; due("job-3")
    expect(wake.tick().woken).toBe(1)
    await flush()
    expect(started.map((s) => s.id)).toEqual(["job-1"])
    expect(started[0].text).toContain("Your other jobs that are due now (2)")
    expect(started[0].text).toContain("- job-2 (asked by pm): build the report")
    expect(started[0].text).toContain("Why it is due: left on job-3")
    expect(started[0].text).toContain("agentx_job_state and its jobId")
    // The listed jobs are not taken: no wake counted, wake moved a window on.
    expect(jobs.get("job-2")).toMatchObject({ state: "continue", wakeCount: 0, wakeAt: clock + HOUR })
    expect(jobs.get("job-1")).toMatchObject({ wakeCount: 1, wakeAt: null })
  })

  it("a job due inside the window waits for the next one; the next run takes all that are due", async () => {
    due("job-1")
    wake.tick(); await flush()
    clock += 10 * MIN
    due("job-2")
    expect(wake.tick().woken).toBe(0)
    expect(jobs.get("job-2")!.wakeAt).toBe(clock - 10 * MIN + HOUR)
    clock += 50 * MIN
    due("job-3")
    expect(wake.tick().woken).toBe(1)
    await flush()
    expect(started.map((s) => s.id)).toEqual(["job-1", "job-2"])
    expect(started[1].text).toContain("- job-3")
  })

  it("a job a lean wake handed over for a full run is woken at once, outside the window, as job-full (#2891 cut 2)", async () => {
    due("job-1")
    wake.tick(); await flush()
    clock += 5 * MIN
    // The lean run's hand-over: a continue state with the mark.
    jobs.declare("job-1", toDeclaration({ state: "continue", left: "write the fix [full run]" }, clock), { now: clock })
    due("job-2")
    expect(wake.tick().woken).toBe(1)
    await flush()
    expect(started.map((s) => s.id)).toEqual(["job-1", "job-1"])
    expect(started[1].text).toContain("handed it over for a full run")
    expect(jobWakeKind(jobs.get("job-2")!)).toBe("job")
    expect(jobWakeKind({ note: "write the fix [full run]" })).toBe("job-full")
    // The other job still waits for the agent's next window.
    expect(jobs.get("job-2")!.wakeAt).toBe(clock - 5 * MIN + HOUR)
  })

  it("a full run takes the mark off the job's note as it starts, so it is not woken as a full run again (#2891 cut 2b)", async () => {
    due("job-1", {}, "write the fix [full run]")
    expect(wake.tick().woken).toBe(1)
    await flush()
    // The run read the note as it was: the hand-over line, and job-full.
    expect(started[0].text).toContain("handed it over for a full run")
    expect(started[0].text).toContain("Why you are woken now: write the fix [full run]")
    // The stored note lost the mark; the next wake is a lean `job` one.
    expect(jobs.get("job-1")!.note).toBe("write the fix")
    expect(jobWakeKind(jobs.get("job-1")!)).toBe("job")
    // A job with no other words than the mark keeps no note.
    due("job-2", {}, "[full run]")
    clock += HOUR
    wake.tick(); await flush()
    expect(jobs.get("job-2")!.note).toBeNull()
  })

  it("only a lean job wake hands over: a job-full run never does again (#2891)", () => {
    const res = { content: "State: continue — write the fix [full run]" }
    expect(jobHandOver({ note: "check the PR" }, res)).toMatchObject({ state: "continue" })
    expect(jobHandOver({ note: null }, res)).toMatchObject({ state: "continue" })
    expect(jobHandOver({ note: "write the fix [full run]" }, res)).toBeNull()
  })

  it("a full run that could not start is armed again with its mark (#2891 cut 2b)", async () => {
    startError = "the agent's limit holds"
    due("job-1", {}, "write the fix [full run]")
    wake.tick(); await flush()
    expect(jobs.get("job-1")).toMatchObject({ state: "continue", note: "write the fix [full run]" })
    expect(jobWakeKind(jobs.get("job-1")!)).toBe("job-full")
  })

  it("waits while the last batched run is still on, even past its window", async () => {
    let finish!: () => void
    wake = new JobWake({
      jobs, settings: () => settings, log: (m) => logs.push(m), now: () => clock,
      facts: (): JobFacts => ({ lastRunEndedAt: clock - HOUR }),
      start: (job, text) => { started.push({ id: job.id, text }); return new Promise<void>((r) => { finish = r }) },
      hasAgent: () => true,
    })
    due("job-1")
    wake.tick(); await flush()
    clock += 2 * HOUR
    due("job-2")
    expect(wake.tick().woken).toBe(0)
    expect(jobs.get("job-2")!.wakeAt).toBe(clock + 5 * MIN)
    finish(); await flush()
    clock += 5 * MIN
    expect(wake.tick().woken).toBe(1)
  })

  it("each agent has its own window, and an owner's request is never held", async () => {
    due("job-1")
    due("job-2", { assignee: "devops" })
    expect(wake.tick().woken).toBe(2)
    await flush()
    clock += MIN
    due("job-3")
    requests.addCandidate({ id: "req-1", runId: "o-req-1", channel: "telegram", chatId: "c1", sender: "owner", agentId: "coder", text: "ship it", now: clock })
    requests.progress("req-1", clock)
    expect(requests.armDueWake("req-1", clock, "It is due now", clock)).toBe(true)
    wake.tick(); await flush()
    const ids = started.map((s) => s.id)
    expect(ids).toContain("req-1")
    expect(ids).not.toContain("job-3")
  })

  it("an agent's owner requests due within a few minutes share one run, and none waits (#3265)", async () => {
    const ownerDue = (id: string, at: number, agentId = "coder") => {
      requests.addCandidate({ id, runId: `o-${id}`, channel: "telegram", chatId: "c1", sender: "owner", agentId, text: `ship ${id}`, now: clock })
      requests.progress(id, clock)
      expect(requests.armDueWake(id, at, "It is due now", clock)).toBe(true)
    }
    ownerDue("req-1", clock); ownerDue("req-2", clock); ownerDue("req-3", clock + 3 * MIN)
    ownerDue("req-4", clock + 10 * MIN); ownerDue("req-5", clock, "devops")
    expect(wake.tick().woken).toBe(2)
    await flush()
    expect(started.map((s) => s.id)).toEqual(["req-1", "req-5"])
    expect(started[0].text).toContain("Your other jobs that are due now (2)")
    expect(started[0].text).toContain("- req-2 (the owner's request: report it with agentx_request)")
    expect(started[0].text).toContain("- req-3 (the owner's request")
    expect(started[0].text).not.toContain("req-4")
    // The listed ones are taken with it; the later one keeps its own wake.
    expect(jobs.get("req-3")).toMatchObject({ wakeAt: null, wakeCount: 1 })
    expect(jobs.get("req-4")!.wakeAt).toBe(clock + 10 * MIN)
    clock += 3 * MIN
    expect(wake.tick().woken).toBe(0)
  })

  it("an owner request listed in a run that could not start is armed again (#3265)", async () => {
    startError = "agent busy"
    for (const id of ["req-1", "req-2"]) {
      requests.addCandidate({ id, runId: `o-${id}`, channel: "telegram", chatId: "c1", sender: "owner", agentId: "coder", text: "ship it", now: clock })
      requests.progress(id, clock)
      requests.armDueWake(id, clock, "It is due now", clock)
    }
    wake.tick(); await flush()
    expect(jobs.get("req-2")!.wakeAt).toBe(clock + 5 * MIN)
  })

  it("keeps the agent's batch window through a restart (#3265)", async () => {
    due("job-1")
    wake.tick(); await flush()
    // A new daemon: a new JobWake on the same database.
    wake = new JobWake({
      jobs: new JobStore(db), settings: () => settings, log: (m) => logs.push(m), now: () => clock,
      facts: (): JobFacts => ({ lastRunEndedAt: clock - HOUR }),
      start: async (job, text) => { started.push({ id: job.id, text }) },
      hasAgent: () => true,
    })
    clock += 10 * MIN
    due("job-2")
    expect(wake.tick().woken).toBe(0)
    expect(jobs.get("job-2")!.wakeAt).toBe(clock - 10 * MIN + HOUR)
  })

  it("a start that did not take does not spend the agent's window", async () => {
    startError = "agent busy"
    due("job-1")
    wake.tick(); await flush()
    expect(jobs.get("job-1")!.wakeAt).toBe(clock + 5 * MIN)
    startError = undefined
    clock += 5 * MIN
    expect(wake.tick().woken).toBe(1)
  })

  it("batchMinutes 0 wakes each job at once, as before", async () => {
    settings.batchMinutes = 0
    due("job-1"); due("job-2")
    expect(wake.tick().woken).toBe(2)
    await flush()
    expect(started[0].text).not.toContain("Your other jobs")
  })

  it("the batched run states a listed job by its id; not another agent's, an owner's request, or one with a run on it", () => {
    due("job-1"); due("job-2"); due("job-3", { assignee: "devops" })
    expect(wake.stateListed("job-2", "coder", { state: "waiting", on: "pm review", until: "2026-11-15T10:00:00Z" }, "w1")).toBeNull()
    expect(jobs.get("job-2")).toMatchObject({ state: "waiting", waitingOn: "pm review", wakeAt: null })
    expect(wake.stateListed("job-1", "coder", { state: "done", proof: "https://x/pr/1" }, "w1")).toBeNull()
    expect(jobs.get("job-1")!.state).toBe("done")
    expect(wake.stateListed("job-1", "coder", { state: "done", proof: "again" }, "w1")).toMatch(/closed/)
    expect(wake.stateListed("job-3", "coder", { state: "done", proof: "p" }, "w1")).toMatch(/devops's job/)
    expect(wake.stateListed("nope", "coder", { state: "done", proof: "p" }, "w1")).toMatch(/no job/)
    due("job-4"); live.add("job-4")
    expect(wake.stateListed("job-4", "coder", { state: "done", proof: "p" }, "w1")).toMatch(/has a run on it/)
  })

  it("a hand-off's job is stated by its dlg- id too (#3258)", () => {
    due("job-dlg-abc")
    expect(wake.stateListed("dlg-abc", "coder", { state: "waiting", on: "budget reset", until: "2026-12-14T01:00:00Z" }, "w1")).toBeNull()
    expect(jobs.get("job-dlg-abc")).toMatchObject({ state: "waiting", waitingOn: "budget reset" })
    expect(wake.stateListed("dlg-abc", "devops", { state: "done", proof: "p" }, "w1")).toMatch(/job-dlg-abc is coder's job/)
  })
})
