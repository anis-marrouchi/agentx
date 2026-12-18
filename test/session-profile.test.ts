import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import {
  DEFAULT_LEAN,
  DEFAULT_START_TOOLS,
  DEFAULT_LEAN_CHANNELS,
  describeProfile,
  fullClaudeArgs,
  leanClaudeArgs,
  leanConfig,
  leanLoadsWorkspace,
  leanMcpServers,
  leanTools,
  isSpokenChannel,
  onDemandContextNote,
  resolveSessionProfile,
  SPOKEN_HISTORY_CAP,
  startTools,
  shouldRotateTalk,
  TALK_CONTEXT_CAP_TOKENS,
  talkOnlyClaudeArgs,
} from "../src/agents/session-profile"
import { daemonConfigSchema, removedSettingNotes } from "../src/daemon/config"

const agentx = { type: "stdio" as const, command: "node", args: ["cli.js", "serve", "--stdio"] }

describe("resolveSessionProfile", () => {
  it("is lean for the automation channels and full for chat channels by default", () => {
    for (const ch of DEFAULT_LEAN_CHANNELS) expect(resolveSessionProfile(undefined, ch, "claude-code")).toBe("lean")
    for (const ch of ["telegram", "whatsapp", "dashboard", "desktop", "api", "exec"]) {
      expect(resolveSessionProfile(undefined, ch, "claude-code")).toBe("full")
    }
  })

  it("starts a spoken turn lean, with only the talk's last lines pushed (#2902)", () => {
    expect(resolveSessionProfile(undefined, "voice", "claude-code")).toBe("lean")
    expect(resolveSessionProfile({ profileByChannel: { voice: "full" } }, "voice", "claude-code")).toBe("full")
    expect(isSpokenChannel("voice")).toBe(true)
    expect(isSpokenChannel("telegram")).toBe(false)
    expect(SPOKEN_HISTORY_CAP.maxMessages).toBeLessThanOrEqual(6)
    // The note does not send the agent after history it already has.
    expect(onDemandContextNote("voice", "voice:pm-agent", { historyPushed: true })).not.toContain("agentx_recent with channel")
  })

  it("lets the config override one channel without losing the other defaults", () => {
    const cfg = { profileByChannel: { github: "full" as const, telegram: "lean" as const } }
    expect(resolveSessionProfile(cfg, "github", "claude-code")).toBe("full")
    expect(resolveSessionProfile(cfg, "telegram", "claude-code")).toBe("lean")
    expect(resolveSessionProfile(cfg, "a2a", "claude-code")).toBe("lean")
    expect(resolveSessionProfile(cfg, "whatsapp", "claude-code")).toBe("full")
  })

  it("is always full for tiers without the agentx MCP tools", () => {
    for (const tier of ["sdk", "orchestrator", "opencode"]) {
      expect(resolveSessionProfile({ profileByChannel: { github: "lean" } }, "github", tier)).toBe("full")
    }
    expect(resolveSessionProfile(undefined, "github", "codex-cli")).toBe("lean")
  })

  it("reads the parsed daemon config as is", () => {
    const parsed = daemonConfigSchema.parse({ node: { id: "n", name: "N" }, session: { profileByChannel: { cron: "full" } } })
    expect(resolveSessionProfile(parsed.session, "cron", "claude-code")).toBe("full")
    expect(resolveSessionProfile(parsed.session, "github", "claude-code")).toBe("lean")
    expect(leanConfig(parsed.session)).toEqual({ ...DEFAULT_LEAN, tools: [...DEFAULT_START_TOOLS] })
  })
})

describe("leanMcpServers / leanClaudeArgs", () => {
  let ws: string
  beforeEach(() => { ws = mkdtempSync(join(tmpdir(), "lean-ws-")) })
  afterEach(() => rmSync(ws, { recursive: true, force: true }))

  it("keeps only the named servers from the workspace .mcp.json and always adds agentx", () => {
    writeFileSync(join(ws, ".mcp.json"), JSON.stringify({
      _agentxManaged: true,
      mcpServers: { codegraph: { command: "codegraph" }, canva: { type: "http", url: "https://example.com/mcp" } },
    }))
    expect(leanMcpServers(ws, DEFAULT_LEAN, agentx)).toEqual({ agentx })
    expect(leanMcpServers(ws, { ...DEFAULT_LEAN, mcpServers: ["agentx", "codegraph"] }, agentx))
      .toEqual({ codegraph: { command: "codegraph" }, agentx })
    // Dropping agentx from the list does not drop the tool server.
    expect(Object.keys(leanMcpServers(ws, { ...DEFAULT_LEAN, mcpServers: ["codegraph"] }, agentx))).toEqual(["codegraph", "agentx"])
  })

  it("prefers the workspace's own agentx entry when the operator declared one", () => {
    const own = { command: "/opt/agentx/bin/agentx", args: ["serve", "--stdio"] }
    writeFileSync(join(ws, ".mcp.json"), JSON.stringify({ mcpServers: { agentx: own } }))
    expect(leanMcpServers(ws, DEFAULT_LEAN, agentx)).toEqual({ agentx: own })
  })

  it("copes with a missing or broken .mcp.json", () => {
    expect(leanMcpServers(ws, DEFAULT_LEAN, agentx)).toEqual({ agentx })
    writeFileSync(join(ws, ".mcp.json"), "{ not json")
    expect(leanMcpServers(ws, DEFAULT_LEAN, agentx)).toEqual({ agentx })
    mkdirSync(join(ws, "sub"))
    expect(leanMcpServers(join(ws, "sub"), DEFAULT_LEAN, agentx)).toEqual({ agentx })
  })

  it("produces the strict MCP config and the setting sources", () => {
    const args = leanClaudeArgs(ws, DEFAULT_LEAN, agentx)
    expect(args).toContain("--strict-mcp-config")
    expect(JSON.parse(args[args.indexOf("--mcp-config") + 1])).toEqual({ mcpServers: { agentx } })
    expect(args[args.indexOf("--setting-sources") + 1]).toBe("project,local")
    expect(leanClaudeArgs(ws, { ...DEFAULT_LEAN, settingSources: [] }, agentx)).toContain("")
    expect(leanClaudeArgs(ws, { ...DEFAULT_LEAN, settingSources: ["project"] }, agentx)).toContain("project")
  })

  // Full sessions add the agentx tool server to what they load anyway, so
  // agentx_approval is there on a node with no user-level servers (#668).
  it("full sessions get the agentx server on top of the rest, never instead of it", () => {
    const args = fullClaudeArgs(ws, agentx)
    expect(args).toEqual(["--mcp-config", JSON.stringify({ mcpServers: { agentx } })])
    expect(args).not.toContain("--strict-mcp-config")
    expect(args).not.toContain("--setting-sources")
    // The operator's own agentx entry wins here as in lean sessions; the
    // workspace's other servers are left to Claude Code to load.
    const own = { command: "/opt/agentx/bin/agentx", args: ["serve", "--stdio"] }
    writeFileSync(join(ws, ".mcp.json"), JSON.stringify({ mcpServers: { agentx: own, codegraph: { command: "codegraph" } } }))
    expect(JSON.parse(fullClaudeArgs(ws, agentx)[1])).toEqual({ mcpServers: { agentx: own } })
    writeFileSync(join(ws, ".mcp.json"), "{ not json")
    expect(JSON.parse(fullClaudeArgs(ws, agentx)[1])).toEqual({ mcpServers: { agentx } })
  })

  // #2009 part 2: --tools on full starts, always with ToolSearch so the
  // user-level MCP servers a full start still loads stay deferred (#615).
  it("full sessions pass --tools with ToolSearch when a list is set, and no --tools when it is empty", () => {
    const args = fullClaudeArgs(ws, agentx, ["Bash", "Read"])
    expect(args.slice(2)).toEqual(["--tools", "Bash,Read,ToolSearch"])
    expect(fullClaudeArgs(ws, agentx, ["ToolSearch", "Bash"]).slice(2)).toEqual(["--tools", "ToolSearch,Bash"])
    expect(fullClaudeArgs(ws, agentx, [])).not.toContain("--tools")
    expect(fullClaudeArgs(ws, agentx)).not.toContain("--tools")
  })

  it("knows when Claude Code reads the workspace itself", () => {
    expect(leanLoadsWorkspace(DEFAULT_LEAN)).toBe(true)
    expect(leanLoadsWorkspace({ ...DEFAULT_LEAN, settingSources: ["local"] })).toBe(false)
    expect(leanLoadsWorkspace({ ...DEFAULT_LEAN, settingSources: [] })).toBe(false)
  })
})

describe("a live talk's quick talk model (#3410)", () => {
  let ws: string
  beforeEach(() => { ws = mkdtempSync(join(tmpdir(), "talk-ws-")) })
  afterEach(() => rmSync(ws, { recursive: true, force: true }))

  it("starts with no built-in tool, only agentx listing agentx_computer, and no other MCP server", () => {
    writeFileSync(join(ws, ".mcp.json"), JSON.stringify({ mcpServers: { codegraph: { command: "codegraph" } } }))
    const args = talkOnlyClaudeArgs(ws, DEFAULT_LEAN, agentx)
    expect(args).toContain("--strict-mcp-config")
    expect(args[args.indexOf("--tools") + 1]).toBe("")
    expect(args[args.indexOf("--setting-sources") + 1]).toBe(DEFAULT_LEAN.settingSources.join(","))
    const mcp = JSON.parse(args[args.indexOf("--mcp-config") + 1]).mcpServers
    expect(Object.keys(mcp)).toEqual(["agentx"])
    expect(mcp.agentx.env).toEqual({ AGENTX_MCP_TOOLS: "agentx_computer" })
  })

  it("keeps the operator's own agentx entry, told to list only the screen tool", () => {
    const own = { command: "/opt/agentx/bin/agentx", args: ["serve", "--stdio"] }
    writeFileSync(join(ws, ".mcp.json"), JSON.stringify({ mcpServers: { agentx: own } }))
    const args = talkOnlyClaudeArgs(ws, DEFAULT_LEAN, agentx)
    expect(JSON.parse(args[args.indexOf("--mcp-config") + 1]).mcpServers.agentx).toEqual({ ...own, env: { AGENTX_MCP_TOOLS: "agentx_computer" } })
  })

  it("rotates once a turn's context reaches the cap, but not a start that is already over it", () => {
    expect(TALK_CONTEXT_CAP_TOKENS).toBe(40_000)
    expect(shouldRotateTalk({ contextTokens: 39_999, turns: 5 })).toBe(false)
    expect(shouldRotateTalk({ contextTokens: 40_000, turns: 2 })).toBe(true)
    expect(shouldRotateTalk({ contextTokens: 120_000, turns: 1 })).toBe(false)
  })
})

describe("onDemandContextNote / describeProfile", () => {
  it("names the tool for each piece of context and the chat it belongs to", () => {
    const note = onDemandContextNote("github", "acme/widgets:issue:12")
    expect(note.startsWith("[Context on demand]")).toBe(true)
    expect(note).toContain("agentx_agents")
    expect(note).toContain("agentx_recent")
    expect(note).toContain("agentx_wiki_query")
    expect(note).toContain('channel="github"')
    expect(note).toContain('chatId="acme/widgets:issue:12"')
    expect(note.split("\n")).toHaveLength(2)
  })

  it("describes what a lean start keeps, for the log", () => {
    expect(describeProfile("full", DEFAULT_LEAN)).toBe("full")
    expect(describeProfile("lean", DEFAULT_LEAN)).toBe("lean (mcp=agentx settings=project,local context=on-demand)")
    expect(describeProfile("lean", { ...DEFAULT_LEAN, contextOnDemand: false })).toContain("context=pushed")
  })
})

describe("one tool list for both profiles (#2009 part 2, Q2)", () => {
  const parse = (session: Record<string, unknown>) =>
    daemonConfigSchema.parse({ node: { id: "n", name: "N" }, session }).session

  it("session.tools feeds full and lean starts alike", () => {
    const s = parse({ tools: ["Bash", "Read"] })
    expect(startTools(s, "telegram")).toEqual(["Bash", "Read"])
    expect(leanTools(leanConfig(s), "github")).toEqual(["Bash", "Read"])
  })

  it("a channel's non-empty list wins; an empty one falls back", () => {
    const s = parse({ tools: ["Bash"], toolsByChannel: { voice: ["Read"], app: [] } })
    expect(startTools(s, "voice")).toEqual(["Read"])
    expect(startTools(s, "app")).toEqual(["Bash"])
  })

  it("the old lean keys are read while the new ones say nothing, and lose to them", () => {
    expect(startTools(parse({ lean: { tools: ["Read"] } }), "telegram")).toEqual(["Read"])
    expect(startTools(parse({ tools: ["Bash"], lean: { tools: ["Read"] } }), "telegram")).toEqual(["Bash"])
    const s = parse({ toolsByChannel: { a2a: ["Bash"] }, lean: { toolsByChannel: { a2a: ["Read"], cron: ["Edit"] } } })
    expect(startTools(s, "a2a")).toEqual(["Bash"])
    expect(startTools(s, "cron")).toEqual(["Edit"])
  })

  it("no list set: the lean default list (#2891)", () => {
    expect(startTools(parse({}), "telegram")).toEqual([...DEFAULT_START_TOOLS])
    expect(DEFAULT_START_TOOLS).toContain("Bash")
    expect(DEFAULT_START_TOOLS).toContain("Agent")
    expect(DEFAULT_START_TOOLS).not.toContain("Workflow")
  })

  it('["*"] keeps every built-in tool, shared or per channel', () => {
    expect(startTools(parse({ tools: ["*"] }), "telegram")).toEqual([])
    expect(startTools(parse({ tools: ["Bash"], toolsByChannel: { voice: ["*"] } }), "voice")).toEqual([])
    expect(startTools(parse({ tools: ["Bash"], toolsByChannel: { voice: ["*"] } }), "a2a")).toEqual(["Bash"])
  })

  it("the old session.lean.tools still wins over the default for one release", () => {
    expect(startTools(parse({ lean: { tools: ["Read"] } }), "telegram")).toEqual(["Read"])
  })

  it("the loader names the moved lean keys", () => {
    expect(removedSettingNotes({ session: { lean: { tools: ["Bash"], toolsByChannel: {} } } })).toEqual([
      expect.stringContaining("session.lean.tools moved to session.tools"),
      expect.stringContaining("session.lean.toolsByChannel moved to session.toolsByChannel"),
    ])
    expect(removedSettingNotes({ session: { lean: { contextOnDemand: true } } })).toEqual([])
  })

  it("describes a full start's list", () => {
    expect(describeProfile("full", leanConfig(parse({ tools: ["Bash"] })), "telegram")).toBe("full (tools=Bash+ToolSearch)")
  })
})
