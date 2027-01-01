import { afterEach, beforeEach, expect, it, vi } from "vitest"
import { mkdtempSync, rmSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"

// #3341: every new job has an origin, also when the caller sent no context
// (a plain POST /task with a message and a sender).

const ran = vi.hoisted(() => ({ contexts: [] as unknown[] }))
vi.mock("../src/agents/runtime", async (importOriginal) => ({
  ...(await importOriginal<any>()),
  executeTask: async (_def: any, task: any) => { ran.contexts.push(task.context); return { content: "ok", duration: 1 } },
}))

import { AgentRegistry } from "../src/agents/registry"
import { daemonConfigSchema } from "../src/daemon/config"
import { getEventBus } from "../src/events/bus"

let dir: string
const prevCwd = process.cwd()
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "agentx-no-context-"))
  process.chdir(dir)
  getEventBus().removeAllListeners()
})
afterEach(() => {
  process.chdir(prevCwd)
  rmSync(dir, { recursive: true, force: true })
})

it("a run with no context starts its own chain, and never ranks as the owner's", async () => {
  const r = new AgentRegistry(daemonConfigSchema.parse({
    jobState: { enabled: false },
    node: { id: "test", name: "test" },
    agents: { ops: { name: "Ops", tier: "claude-code", workspace: dir } },
  }), () => {})
  const origins: any[] = []
  getEventBus().on("task:started", (e) => { origins.push(e.origin) })

  await r.execute({ message: "one", agentId: "ops" })
  await r.execute({ message: "two", agentId: "ops" })

  expect(origins).toHaveLength(2)
  for (const o of origins) {
    expect(o).toMatchObject({ kind: "agent", channel: "api", agentId: "ops", id: expect.any(String) })
    expect(o.owner).toBeUndefined()
  }
  expect(origins[0].id).not.toBe(origins[1].id)
  // The run itself still gets no context, so its prompt is as before.
  expect(ran.contexts).toEqual([undefined, undefined])
}, 15_000)
