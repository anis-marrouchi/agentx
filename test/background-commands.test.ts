import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import Database from "better-sqlite3"
import { RequestStore } from "../src/requests/store"
import { JobStore } from "../src/jobs/store"
import { DEFAULT_WAKE_SETTINGS, JobWake, type JobWakeSettings } from "../src/jobs/wake"
import { BackgroundCommands, KEEP_MS, MAX_OPEN, TURNS_PER_HOUR, type BackgroundCommand, type BackgroundDeps } from "../src/background/commands"
import { groupAlive, processStart, readExit, readPid, startDetached } from "../src/background/run"
import { backgroundBody } from "../src/commands/background"
import { isControlPost } from "../src/daemon/mesh-auth"

// A long command that ends wakes the agent that started it, once (#3881).

const MIN = 60_000
let tmp: string
let db: Database.Database
let jobs: JobStore
let wake: JobWake
let settings: JobWakeSettings
let clock: number
let live: Set<string>
let started: Array<{ id: string; text: string }>
let turns: string[]
let notices: string[]
let busy: boolean
let starts: boolean
let alive: Set<number>
let procStart: string | null

function deps(over: Partial<BackgroundDeps> = {}): BackgroundDeps {
  return {
    db, root: join(tmp, "background"), log: () => {}, now: () => clock,
    hasAgent: (id) => id !== "ghost",
    busy: (c) => busy || (!!c.jobId && wake.refusal(c.jobId) === "busy"),
    jobAtCap: (id) => wake.refusal(id) === "cap",
    wakeJob: (id, note) => wake.wakeFor(id, note),
    turn: async (_c, text, began) => { if (starts) { turns.push(text); began() } return starts },
    notice: (_a, text) => { notices.push(text); return true },
    alive: (pid) => alive.has(pid), procStart: () => procStart,
    ...over,
  }
}

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "agentx-background-"))
  db = new Database(join(tmp, "db.sqlite"))
  db.exec("CREATE TABLE task_traces (task_id TEXT PRIMARY KEY, status TEXT, started_at INTEGER, finished_at INTEGER, cost_usd REAL, error TEXT)")
  new RequestStore(db)
  jobs = new JobStore(db)
  settings = { ...DEFAULT_WAKE_SETTINGS }
  clock = Date.UTC(2026, 10, 14, 10)
  live = new Set(); started = []; turns = []; notices = []; busy = false; starts = true; alive = new Set(); procStart = "start-1"
  wake = new JobWake({
    jobs, settings: () => settings, log: () => {}, now: () => clock,
    facts: (job) => (live.has(job.id) ? { liveRun: { runId: "r", startedAt: clock } } : { lastRunEndedAt: clock - MIN }),
    start: async (job, text) => { started.push({ id: job.id, text }); return {} },
    hasAgent: () => true,
  })
})
afterEach(() => { db.close(); rmSync(tmp, { recursive: true, force: true }) })

const flush = () => new Promise((r) => setTimeout(r, 0))
const openJob = (id = "job-1") => jobs.open({ id, door: "a2a", requester: "agent-a", assignee: "agent-b", channel: "a2a", chatId: "chat-1", text: "build the report", runId: `run-${id}`, now: clock })

function add(bg: BackgroundCommands, over: { jobId?: string | null; agentId?: string; label?: string; chatId?: string } = {}): BackgroundCommand {
  const r = bg.register({ agentId: "agent-b", channel: "a2a", chatId: "chat-1", jobId: null, label: "make report", ...over })
  if (!r.ok) throw new Error(r.error)
  return r.command
}
const pid = (c: BackgroundCommand, n = 4242) => { writeFileSync(join(c.dir, "pid"), `${n}\n`); alive.add(n) }
const exit = (c: BackgroundCommand, code: number) => writeFileSync(join(c.dir, "exit"), `${code}\n`)

describe("the wake", () => {
  it("wakes the open job once, with the exit code, also across a restart", () => {
    openJob()
    const bg = new BackgroundCommands(deps())
    const c = add(bg, { jobId: "job-1" })
    pid(c)
    bg.look()
    expect(jobs.get("job-1")!.wakeAt).toBeNull()

    clock += 12 * MIN
    exit(c, 3)
    // The daemon was down when it ended: a new one finds it.
    const again = new BackgroundCommands(deps())
    again.look()
    const job = jobs.get("job-1")!
    expect(job.wakeAt).toBe(clock)
    expect(job.note).toContain(`${c.id} "make report" ended with exit code 3 after 12 min`)
    expect(job.note).toContain(join(c.dir, "output.log"))

    const count = db.prepare("SELECT told_how FROM background_commands").all()
    expect(count).toEqual([{ told_how: "job" }])
    jobs.armWake("job-1", clock + MIN, "marker", clock)
    again.look()
    new BackgroundCommands(deps()).look()
    expect(jobs.get("job-1")!.note).toBe("marker")
    expect(turns).toEqual([])
  })

  it("waits while a run is on the job", () => {
    openJob()
    const bg = new BackgroundCommands(deps())
    const c = add(bg, { jobId: "job-1" })
    exit(c, 0)
    live.add("job-1")
    bg.look()
    expect(jobs.get("job-1")!.wakeAt).toBeNull()
    expect(bg.get(c.id)).toMatchObject({ outcome: "exit", exitCode: 0, toldAt: null })
    live.clear()
    bg.look()
    expect(jobs.get("job-1")!.wakeAt).toBe(clock)
  })

  it("is a notice when the job may not be woken again", () => {
    openJob()
    settings = { ...settings, maxWakes: 0 }
    const bg = new BackgroundCommands(deps())
    exit(add(bg, { jobId: "job-1" }), 0)
    bg.look(); bg.look()
    expect(notices).toHaveLength(1)
    expect(turns).toEqual([])
  })

  it("starts one run in the chat when no open job takes it", async () => {
    const bg = new BackgroundCommands(deps())
    const c = add(bg)
    exit(c, 0)
    bg.look(); bg.look()
    await flush()
    bg.look()
    await flush()
    expect(turns).toHaveLength(1)
    expect(turns[0]).toContain("exit code 0")
  })

  it("tries again when the run did not start", async () => {
    const bg = new BackgroundCommands(deps())
    const c = add(bg)
    exit(c, 0)
    starts = false
    bg.look(); await flush()
    expect(bg.get(c.id)!.toldAt).toBeNull()
    starts = true
    bg.look(); await flush()
    expect(turns).toHaveLength(0) // not before the retry time
    clock += MIN
    bg.look(); await flush()
    expect(turns).toHaveLength(1)
  })

  it("tells several that ended together in one run, and limits runs per hour", async () => {
    const bg = new BackgroundCommands(deps())
    exit(add(bg, { label: "one" }), 0)
    exit(add(bg, { label: "two" }), 1)
    bg.look(); await flush()
    expect(turns).toHaveLength(1)
    expect(turns[0]).toContain('"one"')
    expect(turns[0]).toContain('"two"')
    for (let i = 0; i < TURNS_PER_HOUR; i++) { exit(add(bg), 0); bg.look(); await flush() }
    expect(turns.length).toBeLessThan(TURNS_PER_HOUR + 1)
    expect(notices.length).toBeGreaterThan(0)
  })

  it("one agent that cannot be told does not hold up another", async () => {
    const bg = new BackgroundCommands(deps({ busy: (c) => { if (c.chatId === "bad") throw new Error("x"); return false } }))
    exit(add(bg, { chatId: "bad" }), 0)
    exit(add(bg), 0)
    bg.look(); await flush()
    expect(turns).toHaveLength(1)
  })
})

describe("a command that did not end by itself", () => {
  it("died: its processes are gone and there is no exit code", async () => {
    const bg = new BackgroundCommands(deps())
    const c = add(bg)
    pid(c)
    bg.look()
    alive.clear()
    bg.look(); await flush()
    expect(bg.get(c.id)!.outcome).toBe("died")
    expect(turns[0]).toContain("stopped without an exit code")
  })

  it("died: after a machine restart another process has its pid", async () => {
    const bg = new BackgroundCommands(deps())
    const c = add(bg)
    pid(c)
    bg.look()
    expect(bg.get(c.id)!.outcome).toBeNull()
    procStart = "start-2"
    new BackgroundCommands(deps()).look(); await flush()
    expect(turns).toHaveLength(1)
  })

  it("never started: no process id after a minute", async () => {
    const bg = new BackgroundCommands(deps())
    add(bg)
    bg.look(); await flush()
    expect(turns).toEqual([])
    clock += MIN
    bg.look(); await flush()
    expect(turns[0]).toContain("never started")
  })
})

describe("housekeeping", () => {
  it("limits open commands per agent, and deletes old ones with their output", async () => {
    const bg = new BackgroundCommands(deps())
    const first = add(bg)
    for (let i = 1; i < MAX_OPEN; i++) add(bg)
    expect(bg.register({ agentId: "agent-b", channel: "a2a", chatId: "x", jobId: null, label: "" })).toMatchObject({ ok: false })
    expect(bg.register({ agentId: "agent-c", channel: "a2a", chatId: "x", jobId: null, label: "" })).toMatchObject({ ok: true })
    exit(first, 0)
    bg.look(); await flush()
    expect(existsSync(first.dir)).toBe(true)
    clock += KEEP_MS + 1
    bg.look()
    expect(existsSync(first.dir)).toBe(false)
    expect(bg.get(first.id)).toBeNull()
  })

  it("only the daemon's own machine may register one, and the body names the turn", () => {
    expect(isControlPost("/background")).toBe(true)
    expect(backgroundBody("x", { AGENTX_AGENT_ID: "agent-b", AGENTX_TASK_ID: "t1", AGENTX_CHANNEL: "a2a", AGENTX_CHAT_ID: "chat-1" }))
      .toEqual({ label: "x", senderAgentId: "agent-b", callerTaskId: "t1", callerChannel: "a2a", callerChatId: "chat-1" })
  })
})

describe.skipIf(process.platform === "win32")("real processes", () => {
  const until = async (ok: () => boolean) => { for (let i = 0; i < 200 && !ok(); i++) await new Promise((r) => setTimeout(r, 25)); expect(ok()).toBe(true) }
  const folder = (name: string) => { const d = join(tmp, name); mkdirSync(d); return d }

  it("keeps the output, the arguments as given and the exit code", async () => {
    const dir = folder("a b")
    await startDetached([process.execPath, "-e", "console.log(process.argv[1]); console.error('err'); process.exit(7)", "two  words $HOME"], dir)
    await until(() => readExit(dir) !== null)
    expect(readExit(dir)).toBe(7)
    expect(readFileSync(join(dir, "output.log"), "utf8")).toBe("two  words $HOME\nerr\n")
  })

  it("a command that does not exist ends with 127", async () => {
    const dir = folder("none")
    await startDetached(["agentx-no-such-command"], dir)
    await until(() => readExit(dir) !== null)
    expect(readExit(dir)).toBe(127)
  })

  it("killed as a group it leaves no exit code, and is seen as gone", async () => {
    const dir = folder("killed")
    await startDetached(["sleep", "60"], dir)
    await until(() => readPid(dir) !== null)
    const pgid = readPid(dir)!
    expect(groupAlive(pgid)).toBe(true)
    expect(processStart(pgid)).toBeTruthy()
    expect(processStart(pgid)).toBe(processStart(pgid))
    process.kill(-pgid, "SIGKILL")
    await until(() => !groupAlive(pgid))
    expect(readExit(dir)).toBeNull()
  })
})
