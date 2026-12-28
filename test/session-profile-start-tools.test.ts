import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { mkdtempSync, rmSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import {
  AGENTX_MCP_START_TOOLS_ENV,
  AGENTX_MCP_TOOLS_ENV,
  describeProfile,
  fullClaudeArgs,
  leanAgentxTools,
  leanClaudeArgs,
  leanConfig,
} from "../src/agents/session-profile"
import { daemonConfigSchema } from "../src/daemon/config"
import { listedTools, withStartTools } from "../src/mcp"

// #3881 — Claude Code defers MCP tools, so an agent spends a ToolSearch step
// before its first call of each. The tools named in session.agentxToolsAtStart
// are marked to load at the start. No tool is named by default.

const agentx = { type: "stdio" as const, command: "node", args: ["cli.js", "serve", "--stdio"] }
const session = (s: object) => daemonConfigSchema.parse({ node: { id: "n", name: "N" }, session: s }).session
const server = (args: string[]) => JSON.parse(args[args.indexOf("--mcp-config") + 1]).mcpServers.agentx

describe("session.agentxToolsAtStart", () => {
  let ws: string
  beforeEach(() => { ws = mkdtempSync(join(tmpdir(), "start-tools-")) })
  afterEach(() => rmSync(ws, { recursive: true, force: true }))

  it("is empty by default and changes nothing then", () => {
    const lean = leanConfig(session({}))
    expect(lean.agentxToolsAtStart).toEqual([])
    expect(server(leanClaudeArgs(ws, lean, agentx, "github"))).toEqual(agentx)
    expect(server(fullClaudeArgs(ws, agentx, [], lean.agentxToolsAtStart))).toEqual(agentx)
    expect(describeProfile("lean", lean, "github")).not.toContain("agentx-at-start")
  })

  it("reaches the agentx server on lean and full starts", () => {
    const lean = leanConfig(session({ agentxToolsAtStart: ["agentx_request", "agentx_lookup"] }))
    const env = { [AGENTX_MCP_START_TOOLS_ENV]: "agentx_request,agentx_lookup" }
    expect(server(leanClaudeArgs(ws, lean, agentx, "github"))).toEqual({ ...agentx, env })
    expect(server(fullClaudeArgs(ws, agentx, [], lean.agentxToolsAtStart))).toEqual({ ...agentx, env })
    expect(describeProfile("lean", lean, "github")).toContain("agentx-at-start=2")
    expect(describeProfile("full", lean, "telegram")).toContain("agentx-at-start=2")
  })

  it("leaves an http agentx entry as written", () => {
    const http = { type: "http", url: "http://127.0.0.1:1/mcp" }
    writeFileSync(join(ws, ".mcp.json"), JSON.stringify({ mcpServers: { agentx: http } }))
    expect(server(fullClaudeArgs(ws, agentx, [], ["agentx_request"]))).toEqual(http)
  })

  it("is kept by a shortened lean list, and does not shorten the list itself", () => {
    const short = leanConfig(session({ agentxToolsAtStart: ["agentx_send"], lean: { agentxTools: ["agentx_crons"] } }))
    expect(leanAgentxTools(short, "github")).toEqual(expect.arrayContaining(["agentx_crons", "agentx_send"]))
    expect(server(leanClaudeArgs(ws, short, agentx, "github")).env[AGENTX_MCP_TOOLS_ENV]).toContain("agentx_send")
    expect(leanAgentxTools(leanConfig(session({ agentxToolsAtStart: ["agentx_send"] })), "github")).toEqual([])
  })

  it("rejects a name that is not an agentx tool", () => {
    expect(() => session({ agentxToolsAtStart: ["agentx_reqest"] })).toThrow(/not an agentx tool: agentx_reqest/)
  })
})

describe("the agentx server's start marks", () => {
  it("marks only the named tools and leaves the list whole", () => {
    const all = listedTools({}, "full")
    const marked = withStartTools(all, { AGENTX_MCP_START_TOOLS: "agentx_request, agentx_lookup,unknown" })
    expect(marked.map((t) => t.name)).toEqual(all.map((t) => t.name))
    expect(marked.filter((t) => t._meta).map((t) => t.name).sort()).toEqual(["agentx_lookup", "agentx_request"])
    expect(marked.find((t) => t.name === "agentx_request")!._meta).toEqual({ "anthropic/alwaysLoad": true })
  })

  it("marks nothing when the variable is unset", () => {
    const all = listedTools({}, "full")
    expect(withStartTools(all, {})).toEqual(all)
  })
})
