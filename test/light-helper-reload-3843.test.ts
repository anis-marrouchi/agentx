import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { configureLightHelper, lightHelperHealth } from "../src/agents/agent-mcp"
import { AgentXDaemon } from "../src/daemon"
import { loadDaemonConfig } from "../src/daemon/config"

// #3843: each agent's .mcp.json names the tool helper its runs start. It was
// written at boot only, so node.lightHelper, or a helper file added later,
// did nothing until a restart.

let dir: string
let logs: string[]
let daemon: any
const prevCwd = process.cwd()
const prevCli = process.argv[1]!
const raw = { node: { id: "test", name: "test", lightHelper: false }, requests: { enabled: true }, agents: {} as Record<string, unknown> }

const save = (lightHelper: boolean) => writeFileSync(join(dir, "agentx.json"), JSON.stringify({ ...raw, node: { ...raw.node, lightHelper } }))
const command = (agent: string) => JSON.parse(readFileSync(join(dir, agent, ".mcp.json"), "utf-8")).mcpServers.agentx?.command
const helper = () => join(dir, "app", "bin", "mcp-helper", `${process.platform}-${process.arch}`, "agentx-mcp-helper")
const addHelper = () => { mkdirSync(join(helper(), ".."), { recursive: true }); writeFileSync(helper(), "", { mode: 0o755 }) }
const warnings = () => logs.filter((l) => l.includes("has no light helper")).length

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "agentx-light-reload-")))
  process.chdir(dir)
  process.argv[1] = join(dir, "app", "dist", "cli.js")
  for (const a of ["one", "two", "own"]) {
    mkdirSync(join(dir, a))
    raw.agents[a] = { name: a, tier: "claude-code", workspace: join(dir, a) }
  }
  writeFileSync(join(dir, "own", ".mcp.json"), JSON.stringify({ mcpServers: { agentx: { command: "mine" } } }))
  save(false)
  logs = []
  daemon = Object.assign(Object.create(AgentXDaemon.prototype), {
    configPath: join(dir, "agentx.json"),
    config: loadDaemonConfig(join(dir, "agentx.json")),
    log: (l: string) => { logs.push(l) },
    hooks: { clear: () => {} },
    contacts: { size: () => 0, reload: () => ({ count: 0 }) },
    router: { updateConfig: () => {} },
    registry: {},
    broadcastSSE: () => {},
  })
  daemon.installAgentMcpConfig()
})
afterEach(() => {
  configureLightHelper({ lightHelper: false, bind: "" })
  process.argv[1] = prevCli
  process.chdir(prevCwd)
  rmSync(dir, { recursive: true, force: true })
})

describe("node.lightHelper on config reload (#3843)", () => {
  it("rewrites every managed agent's file, both ways, with no restart asked", async () => {
    addHelper()
    expect([command("one"), command("two")]).toEqual([process.execPath, process.execPath])
    save(true)
    expect(await daemon.reload()).toEqual({ applied: ["node.lightHelper", ".mcp.json(2)"], restartRequired: [] })
    expect([command("one"), command("two"), command("own")]).toEqual([helper(), helper(), "mine"])
    expect(await daemon.reload()).toEqual({ applied: [], restartRequired: [] })
    save(false)
    await daemon.reload()
    expect([command("one"), command("two")]).toEqual([process.execPath, process.execPath])
    expect(warnings()).toBe(0)
  })

  it("warns while the helper file is missing, and uses it on the next reload once it is there", async () => {
    expect(lightHelperHealth()).toBe("off")
    save(true)
    await daemon.reload()
    expect(lightHelperHealth()).toBe("missing")
    expect(warnings()).toBe(1)
    expect(command("one")).toBe(process.execPath)
    addHelper()
    expect((await daemon.reload()).applied).toEqual([".mcp.json(2)"])
    expect(command("one")).toBe(helper())
    expect(lightHelperHealth()).toBe("on")
    expect(warnings()).toBe(1)
  })
})
