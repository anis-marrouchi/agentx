import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"

// #2902 step 1: a spoken turn starts lean (no landscape, no skill block),
// and a fresh start still gets the last lines of the talk pushed.

const calls = vi.hoisted(() => [] as Array<{ context: string; claudeArgs?: string[] }>)
vi.mock("../src/agents/runtime", async (importOriginal) => {
  const real: any = await importOriginal()
  return {
    ...real,
    executeTask: (_def: any, task: any, _providers: any, _onDelta: any, historyContext: string) => {
      calls.push({ context: historyContext ?? "", claudeArgs: task.claudeArgs })
      return Promise.resolve({ content: "ok", duration: 1 })
    },
  }
})

import { AgentRegistry } from "../src/agents/registry"
import { daemonConfigSchema } from "../src/daemon/config"
import { getEventBus } from "../src/events/bus"

const LANDSCAPE = "LANDSCAPE_MARK_2902"
const SKILL = "SKILL_BODY_MARK_2902"
let dir: string
const prevCwd = process.cwd()

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "agentx-voice-lean-"))
  process.chdir(dir)
  calls.length = 0
  getEventBus().removeAllListeners()
  // A skill that auto-injects on the word "hello".
  mkdirSync(join(dir, ".claude/skills/greet"), { recursive: true })
  writeFileSync(join(dir, ".claude/skills/greet/SKILL.md"), `---\nname: greet\ndescription: greet people\nautoInject: true\ntriggers:\n  - pattern: hello\n---\n${SKILL}\n`)
})
afterEach(() => {
  process.chdir(prevCwd)
  rmSync(dir, { recursive: true, force: true })
})

function registry(): AgentRegistry {
  const config = daemonConfigSchema.parse({
    jobState: { enabled: false },
    node: { id: "test", name: "test" },
    agents: { ops: { name: "Ops", tier: "claude-code", workspace: dir } },
  })
  const r = new AgentRegistry(config, () => {})
  ;(r as any).landscape = { getForAgent: () => LANDSCAPE }
  return r
}

const say = (r: AgentRegistry, message: string, channel = "voice") =>
  r.execute({ message, agentId: "ops", context: { channel, chatId: `${channel}:ops` } })

describe("a spoken turn (#2902)", () => {
  it("a chat turn still gets the skill block (the control)", async () => {
    await say(registry(), "hello there", "telegram")
    expect(calls[0].context).toContain(SKILL)
  })

  it("starts lean: agentx MCP only, no landscape, no skill block", async () => {
    await say(registry(), "hello there")
    expect(calls[0].claudeArgs).toContain("--strict-mcp-config")
    expect(calls[0].context).not.toContain(LANDSCAPE)
    expect(calls[0].context).not.toContain(SKILL)
    expect(calls[0].context).toContain("[Context on demand]")
    // The talk is pushed, so the note does not send the agent after it.
    expect(calls[0].context).not.toContain('agentx_recent with channel="voice"')
  })

  it("a fresh start after rotation still gets the last lines of the talk", async () => {
    const r = registry()
    ;(r as any).sessions.addUserMessage("ops", "voice", "voice:ops", "Voice", "the next stuck item please")
    ;(r as any).sessions.addAgentMessage("ops", "voice", "voice:ops", "It is the Telegram settings item.")
    await say(r, "and after that?")
    expect(calls[0].context).toContain("the next stuck item please")
    expect(calls[0].context).toContain("Telegram settings item")
  })
})

describe("a live talk's quick talk model (#3410)", () => {
  const talk = (r: AgentRegistry, message: string) =>
    r.execute({ message, agentId: "ops", talkOnly: true, context: { channel: "voice", chatId: "voice:ops" } })
  const resumed = (r: AgentRegistry, contextTokens: number) => {
    const s = (r as any).sessions
    s.setClaudeSessionId("ops", "voice", "voice:ops", "11111111-2222-3333-4444-555555555555")
    for (let i = 0; i < 2; i++) s.recordTurnUsage("ops", "voice", "voice:ops", { inputTokens: 0, outputTokens: 0, cacheReadTokens: contextTokens, cacheCreateTokens: 0 }, contextTokens)
    return s
  }

  it("starts with no built-in tool and only the agentx screen tool", async () => {
    await talk(registry(), "what time is it?")
    const args = calls[0].claudeArgs!
    expect(args[args.indexOf("--tools") + 1]).toBe("")
    const mcp = JSON.parse(args[args.indexOf("--mcp-config") + 1]).mcpServers
    expect(Object.keys(mcp)).toEqual(["agentx"])
    expect(mcp.agentx.env.AGENTX_MCP_TOOLS).toBe("agentx_computer")
  })

  it("rotates its session past 40k tokens of context, where a voice turn would go on to 80k", async () => {
    const r = registry()
    const s = resumed(r, 50_000)
    await say(r, "go on")
    expect(s.getSession("ops", "voice", "voice:ops").claudeSessionId).toBeDefined()
    resumed(r, 50_000)
    await talk(r, "go on")
    expect(s.getSession("ops", "voice", "voice:ops").claudeSessionId).toBeUndefined()
  })
})
