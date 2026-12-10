// #2150 B1–B3 (design v3, v3.1, v3.2): a hand-off learns the request its
// asking run works on by one path, AGENTX_TASK_ID → running task → its
// work key, carried on the task from the moment it arrived. Never from a
// run that came from a peer, never from notes put before the message.
import { describe, it, expect, vi, beforeEach, afterEach, onTestFinished } from "vitest"
import { mkdtempSync, rmSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import Database from "better-sqlite3"

const hang = vi.hoisted(() => ({ on: false }))
vi.mock("../src/agents/request-planner", async (importOriginal) => {
  const real: any = await importOriginal()
  return {
    ...real,
    evaluateRequest: (...args: any[]) => hang.on ? new Promise(() => {}) : real.evaluateRequest(...args),
  }
})

import { AgentRegistry } from "../src/agents/registry"
import { requestIdOfRun } from "../src/agents/run-request"
import { daemonConfigSchema } from "../src/daemon/config"
import { resolveCallerTurn, type CallerHint } from "../src/daemon/delegation-wiring"
import { DelegationManager } from "../src/a2a/delegation"
import { HandoffStore } from "../src/a2a/handoff-store"
import { pickupContext } from "../src/requests/tracker"
import type { AgentTask } from "../src/agents/runtime"

const REQ_A = "req-01M9DR9BNWW3KAAGM471PKQS6K"
const REQ_B = "req-01M9DR9BNWW3KAAGM471PKQS7Z"

let dir: string
const prevCwd = process.cwd()
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "agentx-2150-req-"))
  process.chdir(dir)
  hang.on = true
})
afterEach(() => {
  hang.on = false
  process.chdir(prevCwd)
  rmSync(dir, { recursive: true, force: true })
})

const config = () => daemonConfigSchema.parse({
  node: { id: "test", name: "test" },
  agents: { front: { name: "Front", tier: "claude-code", workspace: dir, maxConcurrent: 3 } },
})

/** Starts a run that hangs, and gives its running turn once it started. */
async function turnOf(r: AgentRegistry, task: Partial<AgentTask> & { message: string; context: Record<string, unknown> }) {
  let onStart!: (id: string) => void
  const started = new Promise<string>((res) => { onStart = res })
  const run = r.execute({ agentId: "front", ...task, context: task.context as any, onStart })
  const id = await started
  const turn = r.findRunningTurn("front", { taskId: id })
  r.cancelRunningTask(id, "done")
  await run
  return turn
}

const hint = (h: Partial<CallerHint>): CallerHint => ({ meshForwarded: false, local: true, ...h })

describe("requestIdOfRun", () => {
  it("is the work key, or a plan turn's picked-up request, and null for a run from a peer", () => {
    expect(requestIdOfRun({ channel: "a2a", chatId: "x" }, REQ_A)).toBe(REQ_A)
    expect(requestIdOfRun(pickupContext(REQ_A), null)).toBe(REQ_A)
    // A plain chat that only looks like a request id is not a pick-up.
    expect(requestIdOfRun({ channel: "requests", chatId: REQ_A }, null)).toBeNull()
    expect(requestIdOfRun({ channel: "a2a", chatId: "x", fromPeer: true }, REQ_A)).toBeNull()
    expect(requestIdOfRun({ channel: "a2a", chatId: "x", placed: true }, REQ_A)).toBeNull()
    expect(requestIdOfRun(undefined, null)).toBeNull()
  })
})

describe("the request a run works on (#2150)", () => {
  it("a request chat run (not a plan turn) carries the request its message names", async () => {
    const r = new AgentRegistry(config(), () => {})
    const turn = await turnOf(r, { message: `Please do step 2 of ${REQ_A}`, context: { channel: "a2a", chatId: "a2a:pm:front:dlg-1", sender: "agent:pm" } })
    expect(turn?.requestId).toBe(REQ_A)
  })

  it("a plan turn carries the request it picks up", async () => {
    const r = new AgentRegistry(config(), () => {})
    const turn = await turnOf(r, { message: "Your step is next.", context: pickupContext(REQ_A) })
    expect(turn?.requestId).toBe(REQ_A)
  })

  it("a run that came from a peer carries none, even when its message names the sender's request", async () => {
    const r = new AgentRegistry(config(), () => {})
    const turn = await turnOf(r, { message: `From the other Mac: ${REQ_A}`, context: { channel: "a2a", chatId: "a2a:pm:front:dlg-2", fromPeer: true } })
    expect(turn?.requestId).toBeUndefined()
  })

  it("notes put before the message later, naming another request, do not change it", async () => {
    const r = new AgentRegistry(config(), () => {})
    const turn = await turnOf(r, {
      message: `Work on ${REQ_A}`,
      notices: `[notice] the hand-off on ${REQ_B} ended\n`,
      queuedAt: Date.now() - 60 * 60_000,
      context: { channel: "a2a", chatId: "a2a:pm:front:dlg-3" },
    } as any)
    expect(turn?.requestId).toBe(REQ_A)
  })

  it("a copy of the task (the job-state and due-time asks, a retry) keeps the key it was given", async () => {
    const r = new AgentRegistry(config(), () => {})
    // An ask's message names no request, or another one: the carried key wins.
    const turn = await turnOf(r, { message: `What is the job's state? (see ${REQ_B})`, workKey: REQ_A, context: { channel: "a2a", chatId: "a2a:pm:front:dlg-4" } })
    expect(turn?.requestId).toBe(REQ_A)
  })

  it("a person's chat run names no request", async () => {
    const r = new AgentRegistry(config(), () => {})
    const turn = await turnOf(r, { message: `About ${REQ_A}`, context: { channel: "telegram", chatId: "123", sender: "Sam" } })
    expect(turn?.requestId).toBeUndefined()
  })
})

describe("the hand-off row's request_id (#2150)", () => {
  function setup() {
    const db = new Database(":memory:")
    onTestFinished(() => db.close())
    const store = new HandoffStore(db)
    const mgr = new DelegationManager({
      timeoutMs: 60_000,
      store,
      runLocal: () => new Promise(() => {}),
      runPeer: () => new Promise<string>(() => {}),
      injectTurn: async () => ({ content: "ok" }),
      isChatBusy: () => false,
      canDeliver: () => false,
      deliver: async () => {},
      log: () => {},
    })
    onTestFinished(() => mgr.stop())
    const requestIdOf = (id: string) => (db.prepare("SELECT request_id FROM handoffs WHERE id = ?").get(id) as { request_id: string | null }).request_id
    return { db, store, mgr, requestIdOf }
  }

  it("resolveCallerTurn passes the turn's request on", () => {
    const registry = {
      runningTaskOwner: () => ({ agentId: "front", channel: "a2a", chatId: "c" }),
      findRunningTurn: () => ({ taskId: "run-1", context: { channel: "a2a", chatId: "c" }, requestId: REQ_A }),
    }
    expect(resolveCallerTurn(hint({ callerTaskId: "run-1" }), registry as any)?.requestId).toBe(REQ_A)
    // A mesh forward names no turn, so no request either.
    expect(resolveCallerTurn(hint({ callerTaskId: "run-1", meshForwarded: true }), registry as any)).toBeNull()
  })

  it("is written with the row, local or to a peer, and read back; null when the turn has none", () => {
    const s = setup()
    const caller = { agentId: "front", taskId: "run-1", context: { channel: "a2a", chatId: "a2a:pm:front:dlg-1" } }
    const local = s.mgr.start({ caller: { ...caller, requestId: REQ_A }, callee: "worker", message: "step 2", kind: "send" })
    const peer = s.mgr.start({ caller: { ...caller, requestId: REQ_A }, callee: "builder", peer: "box", message: "build it", kind: "send" })
    const none = s.mgr.start({ caller, callee: "worker", message: "unrelated", kind: "send" })
    expect(s.requestIdOf(local.taskId)).toBe(REQ_A)
    expect(s.requestIdOf(peer.taskId)).toBe(REQ_A)
    expect(s.requestIdOf(none.taskId)).toBeNull()
    const open = new Map(s.store.open().map((r) => [r.id, r]))
    expect(open.get(local.taskId)?.requestId).toBe(REQ_A)
    expect(open.get(peer.taskId)?.peer).toBe("box")
    expect(open.get(none.taskId)?.requestId).toBeUndefined()
  })

  it("adds the column to a table made before it", () => {
    const db = new Database(":memory:")
    onTestFinished(() => db.close())
    db.exec("CREATE TABLE handoffs (id TEXT PRIMARY KEY, caller TEXT, callee TEXT, peer TEXT, kind TEXT, depth INTEGER, home TEXT, task_type TEXT, request TEXT, origin_json TEXT, root_json TEXT, started_at INTEGER, status TEXT, ended_at INTEGER, relay_json TEXT, relay_attempt INTEGER, relay_at INTEGER, source TEXT NOT NULL DEFAULT 'db', updated_at INTEGER NOT NULL)")
    new HandoffStore(db)
    const cols = (db.prepare("PRAGMA table_info(handoffs)").all() as Array<{ name: string }>).map((c) => c.name)
    expect(cols).toContain("request_id")
  })
})
