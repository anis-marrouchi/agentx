import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { mkdtempSync, rmSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"

// #3901: on 12-28 three disk alerts waited behind DevOps's long project run
// while its extra slot was taken too. A machine alert has one slot of its
// own per agent, and a repeat of the same shortage updates the waiting one.

const hang = vi.hoisted(() => ({ on: false, sent: [] as string[] }))
vi.mock("../src/agents/request-planner", async (importOriginal) => {
  const real: any = await importOriginal()
  return { ...real, evaluateRequest: async (...args: any[]) => hang.on ? { active: false, preprocess: false } : real.evaluateRequest(...args) }
})
// Hold the spawn until the run is cancelled, so each run keeps its slot.
vi.mock("../src/agents/runtime", async (importOriginal) => {
  const real: any = await importOriginal()
  return {
    ...real,
    executeTask: (...args: any[]) => {
      if (!hang.on) return real.executeTask(...args)
      hang.sent.push(args[1].message)
      const signal: AbortSignal | undefined = args[7]
      return new Promise((resolve) => {
        const end = () => resolve({ content: "", error: "cancelled" })
        if (signal?.aborted) end()
        else signal?.addEventListener("abort", end, { once: true })
      })
    },
  }
})

import { AgentRegistry } from "../src/agents/registry"
import { alertKeyOf } from "../src/agents/machine-alert"
import { daemonConfigSchema } from "../src/daemon/config"

let dir: string
const prevCwd = process.cwd()
const prevAdmission = process.env.AGENTX_ADMISSION
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "agentx-alert-slot-"))
  process.chdir(dir)
  delete process.env.AGENTX_ADMISSION
  hang.on = true
  hang.sent = []
})
afterEach(() => {
  hang.on = false
  if (prevAdmission === undefined) delete process.env.AGENTX_ADMISSION
  else process.env.AGENTX_ADMISSION = prevAdmission
  process.chdir(prevCwd)
  rmSync(dir, { recursive: true, force: true })
})

const registry = () => new AgentRegistry(daemonConfigSchema.parse({
  node: { id: "test", name: "test" },
  agents: { ops: { name: "Ops", tier: "claude-code", workspace: dir, maxConcurrent: 1 } },
  // This machine's own memory, disk and start pace are not under test.
  admission: {
    enabled: true, maxSessions: 20, minStartGapSeconds: 0, boot: { startsPerInterval: 100 }, sampleSeconds: 1,
    minAvailableMemoryMB: 0, minAvailableMemoryPercent: 0, maxSwapUsedMB: 10_000_000, minDiskFreeMB: 0, maxLoadPerCpu: 0,
  },
}), () => {})

const pending = (ms = 700) => new Promise<string>((res) => setTimeout(() => res("pending"), ms))

function start(r: AgentRegistry, chatId: string, extra: Record<string, unknown> = {}) {
  let onStart!: (taskId: string) => void
  const started = new Promise<string>((resolve) => { onStart = resolve })
  const run = r.execute({ message: "hello", agentId: "ops", context: { channel: "a2a", chatId }, onStart, ...extra } as any)
  return { started, run, soon: () => Promise.race([started, pending()]) }
}
let n = 0
const alert = (r: AgentRegistry, key: string, from: string, message: string, extra: Record<string, unknown> = {}) => {
  const onCovered = vi.fn()
  return { onCovered, ...start(r, `a2a:alert-${++n}`, { message, machineAlert: { key, from, onCovered }, ...extra }) }
}

/** The agent at its cap, with its one extra slot taken too. */
async function fullAgent(r: AgentRegistry) {
  const project = start(r, "a2a:project")
  const extra = start(r, "a2a:handed-over", { extraSlot: true })
  const ids = [await project.started, await extra.started]
  return async () => {
    for (const id of ids) r.cancelRunningTask(id, "done")
    await Promise.all([project.run, extra.run])
  }
}

describe("a machine alert has its own slot (#3901)", () => {
  it("starts while a project run and a handed-over run hold every other slot", async () => {
    const r = registry()
    const end = await fullAgent(r)
    const a = alert(r, "disk", "watchdog", "disk 9 GB")
    const id = await a.soon()
    expect(id).not.toBe("pending")
    r.cancelRunningTask(id, "done")
    await a.run
    await end()
  })

  it("one at a time: another shortage waits for it, then starts", async () => {
    const r = registry()
    const end = await fullAgent(r)
    const disk = alert(r, "disk", "watchdog", "disk 9 GB")
    const diskId = await disk.started
    const memory = alert(r, "memory", "watchdog", "memory 1 GB")
    expect(await memory.soon()).toBe("pending")
    expect(r.hasFreeSlot("ops", true)).toBe(false)
    r.cancelRunningTask(diskId, "done")
    await disk.run
    r.cancelRunningTask(await memory.started, "done")
    await memory.run
    expect(r.hasFreeSlot("ops", true)).toBe(true)
    expect(r.hasFreeSlot("ops")).toBe(false)
    await end()
  })

  it("a critical message without the mark still waits, and an alert takes no normal slot", async () => {
    const r = registry()
    const a = alert(r, "disk", "watchdog", "disk 9 GB")
    const aId = await a.started
    const project = start(r, "a2a:project")
    const projectId = await project.soon()
    expect(projectId).not.toBe("pending")
    r.cancelRunningTask(aId, "done")
    await a.run
    const critical = start(r, "a2a:critical", { context: { channel: "a2a", chatId: "a2a:critical", admissionPriority: "critical" } })
    expect(await critical.soon()).toBe("pending")
    r.cancelRunningTask(projectId, "done")
    await project.run
    r.cancelRunningTask(await critical.started, "done")
    await critical.run
  })
})

describe("repeats of one shortage while it waits (#3901)", () => {
  it("are one run, with each reporter's newest text", async () => {
    const r = registry()
    const first = alert(r, "swap", "watchdog", "swap 9 GB")
    const firstId = await first.started
    const a = alert(r, "disk", "watchdog", "disk 9 GB")
    const b = alert(r, "disk", "disk watch", "disk 8 GB")
    const c = alert(r, "disk", "disk watch", "disk 7 GB")
    expect(await Promise.race([a.started, b.started, c.started, pending(300)])).toBe("pending")
    expect(b.onCovered).not.toHaveBeenCalled()
    r.cancelRunningTask(firstId, "done")
    await first.run
    const id = await a.started
    await vi.waitFor(() => expect(hang.sent).toHaveLength(2))
    expect(b.onCovered).toHaveBeenCalledTimes(1)
    expect(c.onCovered).toHaveBeenCalledTimes(1)
    expect(hang.sent[1]).toContain("disk 9 GB")
    expect(hang.sent[1]).toContain("disk 7 GB")
    expect(hang.sent[1]).not.toContain("disk 8 GB")
    r.cancelRunningTask(id, "done")
    await Promise.all([a.run, b.run, c.run])
    expect(hang.sent).toHaveLength(2)
  })

  it("a sensor's wake takes over the waiting message instead of joining it", async () => {
    const r = registry()
    const first = alert(r, "swap", "watchdog", "swap 9 GB")
    const firstId = await first.started
    const pushed = alert(r, "disk", "watchdog", "disk 9 GB")
    expect(await Promise.race([pushed.started, pending(300)])).toBe("pending")
    const sensor = alert(r, "disk", "the machine's sensors", "disk 6 GB", { extraSlot: true })
    r.cancelRunningTask(firstId, "done")
    await first.run
    const id = await sensor.started
    await vi.waitFor(() => expect(hang.sent).toHaveLength(2))
    expect(hang.sent[1]).toContain("disk 6 GB")
    expect(hang.sent[1]).toContain("disk 9 GB")
    r.cancelRunningTask(id, "done")
    await Promise.all([sensor.run, pushed.run])
    expect(hang.sent).toHaveLength(2)
  })

  it("a repeat runs by itself when the waiting one's caller left", async () => {
    const r = registry()
    const first = alert(r, "swap", "watchdog", "swap 9 GB")
    const firstId = await first.started
    const caller = new AbortController()
    const a = alert(r, "disk", "watchdog", "disk 9 GB", { callerSignal: caller.signal })
    const b = alert(r, "disk", "disk watch", "disk 8 GB")
    expect(await Promise.race([a.started, b.started, pending(300)])).toBe("pending")
    caller.abort()
    await a.run
    r.cancelRunningTask(firstId, "done")
    await first.run
    const id = await b.started
    await vi.waitFor(() => expect(hang.sent).toHaveLength(2))
    expect(hang.sent[1]).toContain("disk 8 GB")
    r.cancelRunningTask(id, "done")
    await b.run
  })
})

describe("alertKeyOf", () => {
  it("names one shortage the same from a sensor and from a script", () => {
    expect(alertKeyOf("machine.disk_low")).toBe("disk")
    expect(alertKeyOf("machine.swap_high")).toBe("swap")
    expect(alertKeyOf(" Disk ")).toBe("disk")
    expect(alertKeyOf("queue.held")).toBe("queue.held")
  })
  it("refuses what is not a name", () => {
    for (const v of ["", "two words", "x".repeat(41), true, 3, null, undefined]) expect(alertKeyOf(v)).toBeUndefined()
  })
})
