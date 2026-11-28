import { describe, it, expect, afterEach } from "vitest"
import { mkdtempSync, rmSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { AgentXDaemon } from "../src/daemon"
import { AgentRegistry } from "../src/agents/registry"
import { loadDaemonConfig } from "../src/daemon/config"
import { tableModelFor } from "../src/agents/routing"
import { jobTypeOf } from "../src/improve/cost"

// #2012 C3: adding or deleting a row in agentx.json reaches the registry on
// reload, and the next start uses it, with no restart. The registry reads
// the table from its own config reference, which reload() used to swap
// only when `agents` changed.

let dir: string
const prevCwd = process.cwd()
afterEach(() => {
  process.chdir(prevCwd)
  rmSync(dir, { recursive: true, force: true })
})

const sonnet = "claude-sonnet-5-5"
const row = { agent: "ops", channel: "cron", job: "hourly-status", model: sonnet }

describe("job → model table reload", () => {
  it("hands an added or deleted row to the registry, and the next start follows it", async () => {
    dir = mkdtempSync(join(tmpdir(), "agentx-job-model-reload-"))
    process.chdir(dir)
    const path = join(dir, "agentx.json")
    const raw = { node: { id: "test", name: "test" }, agents: {}, decisions: { routing: { jobModels: [] as unknown[] } } }
    writeFileSync(path, JSON.stringify(raw))
    const config = loadDaemonConfig(path)
    // The real setRouting on a bare registry: the start reads this reference.
    const registry = Object.assign(Object.create(AgentRegistry.prototype), { config }) as AgentRegistry
    const daemon = Object.assign(Object.create(AgentXDaemon.prototype), {
      configPath: path,
      config,
      log: () => {},
      hooks: { clear: () => {} },
      contacts: { size: () => 0, reload: () => ({ count: 0 }) },
      router: { updateConfig: () => {} },
      registry,
      broadcastSSE: () => {},
    })
    const start = () => tableModelFor({
      tier: "claude-code",
      jobType: jobTypeOf("ops", "cron", "cron:hourly-status", null),
      rows: (registry as any).config.decisions.routing.jobModels,
      isFollowUp: false,
    })

    expect((await daemon.reload()).applied).toEqual([])
    expect(start().downgraded).toBe(false)

    raw.decisions.routing.jobModels = [row]
    writeFileSync(path, JSON.stringify(raw))
    let result = await daemon.reload()
    expect(result.applied).toEqual(["decisions.routing.jobModels(1)"])
    expect(result.restartRequired).toEqual([])
    expect(start().model).toBe(sonnet)

    raw.decisions.routing.jobModels = []
    writeFileSync(path, JSON.stringify(raw))
    result = await daemon.reload()
    expect(result.applied).toEqual(["decisions.routing.jobModels(0)"])
    expect(result.restartRequired).toEqual([])
    expect(start().downgraded).toBe(false)
  })
})
