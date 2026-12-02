import { describe, expect, it } from "vitest"
import Database from "better-sqlite3"
import { requestOfRun } from "../src/daemon/wall-api"
import { isOwnDaemonUrl } from "../src/daemon/board-dashboard"
import { taskThreadPath } from "../src/hub/task/task-data"

// #2777: the Hub's run address holds a run id (`<epoch ms>-<random>`), a
// request's run link holds the run's trace id (a ULID). The Task page
// finds the request from either; the node's own name is this node.

const RUN_AT = 1_764_670_000_000
const RUN = `${RUN_AT}-ab12cd`
const TRACE = "01KBEX0000AAAAAAAAAAAAAAAA"
const OTHER = "01KBEX0000BBBBBBBBBBBBBBBB"

function db() {
  const d = new Database(":memory:")
  d.exec("CREATE TABLE task_traces (task_id TEXT PRIMARY KEY, agent_id TEXT NOT NULL, status TEXT NOT NULL, started_at INTEGER NOT NULL)")
  const add = d.prepare("INSERT INTO task_traces (task_id, agent_id, status, started_at) VALUES (?, ?, 'ok', ?)")
  add.run(OTHER, "ops", RUN_AT + 500) // another agent's run, nearer in time
  add.run(TRACE, "coder", RUN_AT + 2_000)
  return d
}

const req = { id: "req-1" } as any
const store = { byLink: (kind: string, ref: string) => (kind === "run" && ref === TRACE ? req : null) } as any

describe("requestOfRun (#2777)", () => {
  it("finds the request from the trace id, as the run link holds it", () => {
    expect(requestOfRun(TRACE, null, { store, db: db() })).toBe(req)
  })
  it("finds it from the run id: the agent's trace started just after the run", () => {
    expect(requestOfRun(RUN, "coder", { store, db: db() })).toBe(req)
    // Without the agent, the first trace in the window a request links.
    expect(requestOfRun(RUN, null, { store, db: db() })).toBe(req)
  })
  it("is null for a run no request tracks, a trace too late, or no database", () => {
    expect(requestOfRun(RUN, "ops", { store, db: db() })).toBeNull()
    expect(requestOfRun(`${RUN_AT - 120_000}-zz`, "coder", { store, db: db() })).toBeNull()
    expect(requestOfRun(RUN, "coder", { store, db: null })).toBeNull()
    expect(requestOfRun("not-a-run", "coder", { store, db: db() })).toBeNull()
  })
})

describe("the Task page's read path names the run's agent (#2777)", () => {
  it("adds agent= to a read by run", () => {
    expect(taskThreadPath({ id: null, task: RUN, agent: "coder" })).toBe(`/api/admin/wall/thread?task=${RUN}&agent=coder`)
    expect(taskThreadPath({ id: "req-1", task: RUN, agent: "coder" })).toBe("/api/admin/wall/thread?id=req-1")
  })
})

describe("isOwnDaemonUrl (#2777)", () => {
  const config = { node: { name: "macbook-local" }, dashboard: { daemonUrl: "http://127.0.0.1:18800/" } } as any
  it("is this node by its daemon URL or by its own name", () => {
    expect(isOwnDaemonUrl("http://127.0.0.1:18800", config)).toBe(true)
    expect(isOwnDaemonUrl("macbook-local", config)).toBe(true)
    expect(isOwnDaemonUrl("local", {} as any)).toBe(true)
  })
  it("is not a peer's name or URL, nor nothing", () => {
    expect(isOwnDaemonUrl("vps-1", config)).toBe(false)
    expect(isOwnDaemonUrl("http://10.0.0.2:18800", config)).toBe(false)
    expect(isOwnDaemonUrl("", config)).toBe(false)
  })
})
