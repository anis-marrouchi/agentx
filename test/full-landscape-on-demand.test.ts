import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { mkdtempSync, rmSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { DEFAULT_START_TOOLS, onDemandContextNote } from "../src/agents/session-profile"

// #2009 part 1, step 5: a full Claude Code fresh start gets the landscape
// on demand too, behind its own switch, session.fullContextOnDemand (off in
// part 1, review of PR #2035; on by default since part 2).
// Its chat history stays pushed, so its note does not offer it.

const calls = vi.hoisted(() => [] as Array<{ context: string; resume?: string; claudeArgs?: string[] }>)
vi.mock("../src/agents/runtime", async (importOriginal) => {
  const real: any = await importOriginal()
  return {
    ...real,
    executeTask: (_def: any, task: any, _providers: any, _onDelta: any, historyContext: string, resumeSessionId?: string) => {
      calls.push({ context: historyContext ?? "", resume: resumeSessionId, claudeArgs: task.claudeArgs })
      return Promise.resolve({ content: "ok", duration: 1 })
    },
  }
})

import { AgentRegistry } from "../src/agents/registry"
import { daemonConfigSchema } from "../src/daemon/config"
import { getEventBus } from "../src/events/bus"

const LANDSCAPE = "LANDSCAPE_MARK_2009"
let dir: string
const prevCwd = process.cwd()

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "agentx-full-landscape-"))
  process.chdir(dir)
  calls.length = 0
  getEventBus().removeAllListeners()
})
afterEach(() => {
  process.chdir(prevCwd)
  rmSync(dir, { recursive: true, force: true })
})

function registry(session?: Record<string, unknown>): AgentRegistry {
  const config = daemonConfigSchema.parse({
    jobState: { enabled: false },
    node: { id: "test", name: "test" },
    ...(session ? { session } : {}),
    agents: { ops: { name: "Ops", tier: "claude-code", workspace: dir } },
  })
  const r = new AgentRegistry(config, () => {})
  ;(r as any).landscape = { getForAgent: () => LANDSCAPE }
  return r
}

// telegram is a full-profile channel.
const run = (r: AgentRegistry) => r.execute({ message: "hello", agentId: "ops", context: { channel: "telegram", chatId: "chat-1" } })

describe("session.fullContextOnDemand (#2009, its own switch)", () => {
  it("defaults to true (#2009 part 2)", () => {
    expect(daemonConfigSchema.parse({ node: { id: "n", name: "N" } }).session.fullContextOnDemand).toBe(true)
  })

  it("the default: a full fresh start has the on-demand note and no landscape", async () => {
    await run(registry())
    expect(calls[0].context).toContain("[Context on demand]")
    expect(calls[0].context).not.toContain(LANDSCAPE)
  })

  it("off: a full fresh start pushes the landscape as before, even with lean on demand on", async () => {
    await run(registry({ fullContextOnDemand: false }))
    expect(calls[0].context).toContain(LANDSCAPE)
    expect(calls[0].context).not.toContain("[Context on demand]")
  })

  it("on: a full fresh start has the on-demand note and no landscape", async () => {
    await run(registry({ fullContextOnDemand: true }))
    expect(calls[0].context).toContain("[Context on demand]")
    expect(calls[0].context).toContain("agentx_agents with landscape=true")
    expect(calls[0].context).not.toContain(LANDSCAPE)
  })

  it("on: a resumed full session has neither", async () => {
    const r = registry({ fullContextOnDemand: true })
    ;(r as any).sessions.setClaudeSessionId("ops", "telegram", "chat-1", "sess-1")
    await run(r)
    expect(calls[0].resume).toBe("sess-1")
    expect(calls[0].context).not.toContain("[Context on demand]")
    expect(calls[0].context).not.toContain(LANDSCAPE)
  })

  it("on, with lean on demand off: still on demand (the two switches are separate)", async () => {
    await run(registry({ fullContextOnDemand: true, lean: { contextOnDemand: false } }))
    expect(calls[0].context).not.toContain(LANDSCAPE)
    expect(calls[0].context).toContain("[Context on demand]")
  })
})

describe("the note of a full start", () => {
  it("does not offer the chat history, which a full start pushes", () => {
    const note = onDemandContextNote("telegram", "chat-1", { historyPushed: true })
    expect(note).toContain("agentx_agents with landscape=true")
    expect(note).not.toContain("earlier messages on this chat")
    expect(note).toContain("If you need a tool or fact that is not loaded, say which and look it up.")
    expect(onDemandContextNote("telegram", "chat-1")).toContain("earlier messages on this chat")
  })
})

// #2009 part 2 (B2, Q2): one built-in tool list, session.tools /
// session.toolsByChannel, read by full starts too. Empty by default.
describe("--tools on a full start", () => {
  const toolsOf = (args?: string[]) => (args && args.includes("--tools") ? args[args.indexOf("--tools") + 1] : undefined)

  it("no list (the default): the lean default list with ToolSearch (#2891)", async () => {
    await run(registry())
    expect(calls[0].claudeArgs).toContain("--mcp-config")
    expect(toolsOf(calls[0].claudeArgs)).toBe([...DEFAULT_START_TOOLS, "ToolSearch"].join(","))
    expect(calls[0].claudeArgs).not.toContain("--strict-mcp-config")
  })

  it('["*"]: every built-in tool, no --tools', async () => {
    await run(registry({ tools: ["*"] }))
    expect(calls[0].claudeArgs).toContain("--mcp-config")
    expect(calls[0].claudeArgs).not.toContain("--tools")
  })

  it("session.tools: the list with ToolSearch, on the full start", async () => {
    await run(registry({ tools: ["Bash", "Read"] }))
    expect(toolsOf(calls[0].claudeArgs)).toBe("Bash,Read,ToolSearch")
    expect(calls[0].claudeArgs).not.toContain("--strict-mcp-config")
  })

  it("a channel's own list wins; another channel falls back to the shared list", async () => {
    const r = registry({ tools: ["Bash"], toolsByChannel: { telegram: ["Bash", "WebFetch"] } })
    await run(r)
    expect(toolsOf(calls[0].claudeArgs)).toBe("Bash,WebFetch,ToolSearch")
  })

  it("a resumed full session carries the same flags (they describe the process)", async () => {
    const r = registry({ tools: ["Bash"] })
    ;(r as any).sessions.setClaudeSessionId("ops", "telegram", "chat-1", "sess-1")
    await run(r)
    expect(calls[0].resume).toBe("sess-1")
    expect(toolsOf(calls[0].claudeArgs)).toBe("Bash,ToolSearch")
  })

  it("the old session.lean.tools is still read for one release", async () => {
    await run(registry({ lean: { tools: ["Read"] } }))
    expect(toolsOf(calls[0].claudeArgs)).toBe("Read,ToolSearch")
  })
})
