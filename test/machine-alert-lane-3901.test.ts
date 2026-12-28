import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { mkdtempSync, rmSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"

// #3901: a machine alert (watchdog, disk watch, local incident) runs in the
// agent's alert lane: past a long project run and a voice run, one at a time,
// and a newer alert for the same shortage replaces the one still waiting.
// On 12-28 three critical watchdog runs waited since 09:04Z behind one run.

const hang = vi.hoisted(() => ({ on: false }))
vi.mock("../src/agents/request-planner", async (importOriginal) => {
  const real: any = await importOriginal()
  return {
    ...real,
    evaluateRequest: (...args: any[]) => hang.on ? new Promise(() => {}) : real.evaluateRequest(...args),
  }
})
// A voice run skips the request gate and goes on to spawn. Hold the spawn
// until the run is cancelled, so each run keeps its slot: on CI there is no
// claude, the spawn failed at once and freed the slot; on a Mac it ran a
// real claude.
vi.mock("../src/agents/runtime", async (importOriginal) => {
  const real: any = await importOriginal()
  return {
    ...real,
    executeTask: (...args: any[]) => {
      if (!hang.on) return real.executeTask(...args)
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
import { daemonConfigSchema } from "../src/daemon/config"
import { liveAskAllowed } from "../src/daemon/mesh-auth"

let dir: string
const prevCwd = process.cwd()
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "agentx-extra-slot-")); process.chdir(dir); hang.on = true })
afterEach(() => { hang.on = false; process.chdir(prevCwd); rmSync(dir, { recursive: true, force: true }) })

const config = () => daemonConfigSchema.parse({
  node: { id: "test", name: "test" },
  agents: { ops: { name: "Ops", tier: "claude-code", workspace: dir, maxConcurrent: 1 } },
})

function start(r: AgentRegistry, channel: string, chatId: string, context: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) {
  let onStart!: (taskId: string) => void
  const started = new Promise<string>((resolve) => { onStart = resolve })
  const run = r.execute({ message: "hello", agentId: "ops", context: { channel, chatId, ...context }, onStart, ...extra })
  return { started, run }
}
const pending = (ms = 700) => new Promise((res) => setTimeout(() => res("pending"), ms))
const alert = (key = "alert:watchdog:ops") => ({ machineAlert: key, admissionPriority: "critical" })

describe("a machine alert while the agent is at its run cap", () => {
  it("starts beside a project run and a voice run; a second alert waits", async () => {
    const r = new AgentRegistry(config(), () => {})
    const project = start(r, "a2a", "a2a:project")
    const projectId = await project.started
    const voice = start(r, "voice", "voice:ops", {}, { extraSlot: true })
    const voiceId = await Promise.race([voice.started, pending()])
    expect(voiceId).not.toBe("pending")

    const first = start(r, "api", "api:alert1", alert("alert:watchdog:ops"))
    const firstId = await Promise.race([first.started, pending()])
    expect(firstId).not.toBe("pending")

    const second = start(r, "api", "api:alert2", alert("alert:disk-watch:ops"))
    expect(await Promise.race([second.started, pending()])).toBe("pending")

    r.cancelRunningTask(firstId as string, "done")
    await first.run
    const secondId = await Promise.race([second.started, pending(3000)])
    expect(secondId).not.toBe("pending")

    r.cancelRunningTask(secondId as string, "done")
    r.cancelRunningTask(voiceId as string, "done")
    r.cancelRunningTask(projectId, "done")
    await Promise.all([second.run, voice.run, project.run])
  })

  it("a critical run without the alert mark still waits for the cap", async () => {
    const r = new AgentRegistry(config(), () => {})
    const project = start(r, "a2a", "a2a:project")
    const projectId = await project.started
    const other = start(r, "api", "api:other", { admissionPriority: "critical" })
    expect(await Promise.race([other.started, pending()])).toBe("pending")
    r.cancelRunningTask(projectId, "done")
    await project.run
    r.cancelRunningTask(await other.started, "done")
    await other.run
  })

  it("a newer alert for the same shortage replaces the waiting one", async () => {
    const r = new AgentRegistry(config(), () => {})
    const project = start(r, "a2a", "a2a:project")
    const projectId = await project.started
    const running = start(r, "api", "api:alert0", alert("alert:other:ops"))
    const runningId = await running.started

    const older = start(r, "api", "api:alert1", alert())
    expect(await Promise.race([older.started, pending()])).toBe("pending")
    const newer = start(r, "api", "api:alert2", alert())
    const replaced = await older.run
    expect(replaced.content).toContain("replaced")
    expect(await Promise.race([newer.started, pending()])).toBe("pending")

    r.cancelRunningTask(runningId, "done")
    await running.run
    const newerId = await newer.started
    r.cancelRunningTask(newerId, "done")
    r.cancelRunningTask(projectId, "done")
    await Promise.all([newer.run, project.run])
  })
})
