// #2598: the real POST /api/assistant handler, over a real socket. A drain
// answers 503 with a calm notice and writes nothing; an upgrade's start hold
// and the node's admission hold put a notice on the pending row; the run's
// start clears it; a queued answer resolves as a notice, not an error.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { createServer, type Server } from "http"
import { mkdirSync, mkdtempSync, rmSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import type { AddressInfo } from "net"
import Database from "better-sqlite3"
import { AgentXDaemon } from "../src/daemon"
import { AssistantStore } from "../src/daemon/assistant-store"
import { daemonConfigSchema } from "../src/daemon/config"
import { heldLine } from "../src/admission/wait-notice"
import { queuedMarker, queuedText } from "../src/agents/queued"

const servers: Server[] = []
const home = process.cwd()
let tmp: string
let workspace: string
let db: Database.Database

type Hooks = { onStart?: (taskId: string) => void; onHeld?: (w: { blockedBy: string[] }) => void }
type Exec = (a: Hooks & { message: string }) => Promise<{ content?: string; error?: string }>

function buildDaemon(execute: Exec, extra: { shuttingDown?: boolean; startHold?: { until: string } | null } = {}) {
  const config = daemonConfigSchema.parse({ node: { id: "n", name: "n" } })
  return Object.assign(Object.create(AgentXDaemon.prototype), {
    config,
    log: () => {},
    shuttingDown: extra.shuttingDown ?? false,
    drainEndsAt: Date.now() + 2 * 60_000,
    _assistant: new AssistantStore(db),
    registry: {
      list: () => [{ id: "helper" }],
      getAgent: (id: string) => (id === "helper" ? { workspace } : undefined),
      runningAgentDrainSeconds: () => 0,
      admission: { startHold: extra.startHold ?? null },
      execute,
    },
  })
}

async function serve(daemon: { handleHttp: Function }): Promise<string> {
  const server = createServer((req, res) => { void daemon.handleHttp(req, res) })
  servers.push(server)
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()))
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}

const post = (base: string, body: object) =>
  fetch(`${base}/api/assistant`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })

/** The assistant row the post wrote. */
const row = (daemon: any, threadId: string, seq: number) =>
  (daemon._assistant as AssistantStore).messages(threadId).find((m) => m.seq === seq)!

/** A promise and the hand that settles it. */
function gate<T = void>() {
  let open!: (v: T) => void
  const p = new Promise<T>((r) => { open = r })
  return { p, open }
}

beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), "agentx-assistant-notice-"))
  process.chdir(tmp)
  workspace = join(tmp, "workspace")
  mkdirSync(workspace)
})

beforeEach(() => {
  db = new Database(":memory:")
  vi.stubEnv("MESH_TOKEN", "")
  vi.stubEnv("AGENTX_ALLOWED_ORIGINS", "")
})

afterEach(() => {
  vi.unstubAllEnvs()
  db.close()
})

afterAll(async () => {
  for (const s of servers) {
    s.closeAllConnections?.()
    await new Promise<void>((r) => s.close(() => r()))
  }
  process.chdir(home)
  rmSync(tmp, { recursive: true, force: true })
})

describe("POST /api/assistant notices (#2598)", () => {
  it("answers 503 with a calm drain notice and writes nothing while draining", async () => {
    const execute = vi.fn<Exec>(async () => ({ content: "never" }))
    const daemon = buildDaemon(execute, { shuttingDown: true })
    const res = await post(await serve(daemon), { agentId: "helper", message: "hello" })
    expect(res.status).toBe(503)
    expect(res.headers.get("retry-after")).toBe("30")
    const body = await res.json()
    expect(body).toMatchObject({ notice: true, restarting: true })
    expect(body.error).toMatch(/^AgentX is upgrading, back in about \d+ minutes?\. This message was not taken: send it again then\.$/)
    expect(execute).not.toHaveBeenCalled()
    expect(daemon._assistant.listThreads()).toEqual([])
  })

  it("puts the start-hold notice on the pending row, and the run's start clears it", async () => {
    const started = gate()
    const finish = gate<{ content: string }>()
    let hooks: Hooks = {}
    const daemon = buildDaemon(async (a) => { hooks = a; started.open(); return finish.p },
      { startHold: { until: new Date(Date.now() + 3 * 60_000).toISOString() } })
    const res = await post(await serve(daemon), { agentId: "helper", message: "hello" })
    expect(res.status).toBe(200)
    const { threadId, seq } = await res.json()
    await started.p
    const held = row(daemon, threadId, seq)
    expect(held.status).toBe("pending")
    expect(held.notice).toMatch(/^AgentX is upgrading, back in about \d+ minutes\. If the restart stops this message, send it again then\.$/)

    hooks.onStart!("task-1")
    const running = row(daemon, threadId, seq)
    expect(running.notice).toBeNull()
    expect(running.taskId).toBe("task-1")

    finish.open({ content: "Done." })
    await vi.waitFor(() => expect(row(daemon, threadId, seq).status).toBe("done"))
    expect(row(daemon, threadId, seq)).toMatchObject({ content: "Done.", notice: null })
  })

  it("onHeld writes heldLine on the pending row; onStart clears it", async () => {
    const started = gate()
    const finish = gate<{ content: string }>()
    let hooks: Hooks = {}
    const daemon = buildDaemon(async (a) => { hooks = a; started.open(); return finish.p })
    const { threadId, seq } = await (await post(await serve(daemon), { agentId: "helper", message: "hello" })).json()
    await started.p
    expect(row(daemon, threadId, seq).notice ?? null).toBeNull()

    hooks.onHeld!({ blockedBy: ["disk"] })
    expect(row(daemon, threadId, seq).notice).toBe(heldLine(["disk"]))

    hooks.onStart!("task-2")
    expect(row(daemon, threadId, seq).notice).toBeNull()
    finish.open({ content: "ok" })
    await vi.waitFor(() => expect(row(daemon, threadId, seq).status).toBe("done"))
  })

  it("resolves a queued answer as a calm notice with /ask's words", async () => {
    const daemon = buildDaemon(async () => ({ content: "", error: queuedMarker("collect", 2) }))
    const { threadId, seq } = await (await post(await serve(daemon), { agentId: "helper", message: "hello" })).json()
    await vi.waitFor(() => expect(row(daemon, threadId, seq).status).toBe("done"))
    expect(row(daemon, threadId, seq)).toMatchObject({ content: queuedText(2), notice: queuedText(2) })
  })
})
