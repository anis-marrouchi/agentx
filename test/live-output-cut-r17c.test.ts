import { afterAll, beforeAll, describe, expect, it, vi } from "vitest"
import { mkdtempSync, rmSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"

// #2101 R17c: a node keeps only the last 64 KB of a live run's output. The
// Files tab reads that buffer, so it must know when the start was dropped.
// Real AgentRegistry; only the model process is faked.

const gate = vi.hoisted(() => ({ release: () => {}, started: false, big: false }))
vi.mock("../src/agents/runtime", async (importOriginal) => {
  const real: any = await importOriginal()
  return {
    ...real,
    executeTask: async (_def: any, _task: any, _providers: any, _onDelta: any, _history: any, _resume: any, onEvent: any) => {
      const say = (text: string) => onEvent?.({ type: "assistant", message: { content: [{ type: "text", text }] } })
      say("Reading first.md now.")
      if (gate.big) for (let i = 0; i < 70; i++) say(`part ${i} ` + "x".repeat(1024))
      gate.started = true
      await new Promise<void>((r) => { gate.release = r })
      return { content: "Done.", duration: 1 }
    },
  }
})

import { AgentRegistry } from "../src/agents/registry"
import { daemonConfigSchema } from "../src/daemon/config"

let tmp: string
const home = process.cwd()
beforeAll(() => { tmp = mkdtempSync(join(tmpdir(), "agentx-out-cut-")); process.chdir(tmp) })
afterAll(() => { gate.release(); process.chdir(home); rmSync(tmp, { recursive: true, force: true }) })

async function liveRun(big: boolean) {
  gate.big = big
  gate.started = false
  const config = daemonConfigSchema.parse({
    jobState: { enabled: false },
    node: { id: "n", name: "n" },
    agents: { helper: { name: "Helper", tier: "claude-code", workspace: tmp } },
  })
  const registry = new AgentRegistry(config, () => {})
  const run = registry.execute({ agentId: "helper", message: "go", context: { channel: "telegram", chatId: "1" } } as any)
  await vi.waitFor(() => expect(gate.started).toBe(true))
  const taskId = registry.list().find((a) => a.id === "helper")!.runningTasks[0].id
  const sub = registry.subscribeToTaskOutput(taskId, () => {})!
  sub.unsubscribe()
  gate.release()
  await run
  return sub
}

describe("live output says when its start was cut (#2101 R17c)", () => {
  it("is not cut while the output fits", async () => {
    const sub = await liveRun(false)
    expect(sub.initial).toContain("Reading first.md now.")
    expect(sub.cut).toBe(false)
  })

  it("is cut once the output passes 64 KB, and the start is gone", async () => {
    const sub = await liveRun(true)
    expect(sub.initial.length).toBe(64 * 1024)
    expect(sub.initial).not.toContain("first.md")
    expect(sub.cut).toBe(true)
  })
})
