import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { mkdtempSync, rmSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"

// #1258 — a queued /send/agent to a busy agent was refused after the 25 min
// slot wait meant for callers holding a request open, and the message was
// lost. The wait is now per task: a task that names a longer one keeps its
// place until a slot frees.

const hang = vi.hoisted(() => ({ on: false }))
vi.mock("../src/agents/request-planner", async (importOriginal) => {
  const real: any = await importOriginal()
  return {
    ...real,
    evaluateRequest: (...args: any[]) => hang.on ? new Promise(() => {}) : real.evaluateRequest(...args),
  }
})

import { AgentRegistry, DEFAULT_SLOT_WAIT_MS } from "../src/agents/registry"
import { daemonConfigSchema } from "../src/daemon/config"

let dir: string
const prevCwd = process.cwd()

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "agentx-slot-wait-"))
  process.chdir(dir)
  hang.on = true
})
afterEach(() => {
  hang.on = false
  process.chdir(prevCwd)
  rmSync(dir, { recursive: true, force: true })
})

function start(r: AgentRegistry, channel: string, slotWaitMs?: number) {
  let onStart!: (taskId: string) => void
  const started = new Promise<string>((resolve) => { onStart = resolve })
  let didStart = false
  const run = r.execute({
    message: "report", agentId: "builder", context: { channel, chatId: `${channel}:x` },
    onStart: (id) => { didStart = true; onStart(id) }, ...(slotWaitMs !== undefined ? { slotWaitMs } : {}),
  })
  return { started, run, didStart: () => didStart }
}

describe("the slot wait of a caller that waits for a busy agent", () => {
  it("defaults to 25 minutes", () => {
    expect(DEFAULT_SLOT_WAIT_MS).toBe(25 * 60_000)
  })

  it("is refused past its own limit, while a longer one keeps its place and runs", async () => {
    const config = daemonConfigSchema.parse({
      node: { id: "test", name: "test" },
      agents: { builder: { name: "Builder", tier: "claude-code", workspace: dir, maxConcurrent: 1 } },
    })
    const logs: string[] = []
    const r = new AgentRegistry(config, (m) => logs.push(m))
    const busy = start(r, "cron")
    const busyId = await busy.started

    const short = start(r, "a2a", 200)
    const long = start(r, "a2a", 60_000)
    const shortRes = await short.run
    expect(shortRes.error).toMatch(/slot wait timed out/)
    expect(shortRes.errorKind).toBe("agent_busy")
    expect(short.didStart()).toBe(false)
    expect(long.didStart()).toBe(false)
    expect(logs.some((l) => /waiting for a slot \(up to 1m\)/.test(l))).toBe(true)

    r.cancelRunningTask(busyId, "done")
    await busy.run
    const id = await long.started
    r.cancelRunningTask(id, "done")
    const longRes = await long.run
    expect(longRes.error ?? "").not.toMatch(/slot wait timed out/)
  })

  // #3288: the slot wait is a line of the admission queue, for a gated and
  // an ungated tier alike, and the ticket alone gives the slot back.
  it.each(["claude-code", "sdk"] as const)("waits in the queue with its reason and deadline, starts when the slot frees, and leaves no slot taken (%s)", async (tier) => {
    const config = daemonConfigSchema.parse({
      node: { id: "test", name: "test" },
      agents: { builder: { name: "Builder", tier, workspace: dir, maxConcurrent: 1 } },
      // A re-check only once a minute: the freed slot itself must wake it.
      admission: { sampleSeconds: 60, minStartGapSeconds: 0, boot: { startsPerInterval: 0 }, maxLoadPerCore: 0, maxSwapPercent: 100, minMemFreeMB: 0, minDiskFreeMB: 0 },
    })
    const r = new AgentRegistry(config, () => {})
    const state = (r as any).agents.get("builder")
    const busy = start(r, "a2a")
    const busyId = await busy.started
    const next = start(r, "api", 50_000)
    await vi.waitFor(() => expect((r as any).admission.waitingCount).toBe(1))
    const [row] = (r as any).admission.snapshot().waiting
    expect(row.waits).toEqual([{ kind: "slot", text: "agent busy", behind: busyId }])
    expect(Date.parse(row.dropAt) - Date.parse(row.queuedAt)).toBeGreaterThan(45_000)
    expect(state.activeTasks).toBe(1)

    r.cancelRunningTask(busyId, "done")
    await busy.run
    const id = await next.started
    expect(state.activeTasks).toBe(1)
    r.cancelRunningTask(id, "done")
    await next.run
    expect(state.activeTasks).toBe(0)
  })
})
