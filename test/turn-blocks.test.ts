import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { mkdtempSync, rmSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { changedTurnBlocks, turnBlockHash } from "../src/agents/turn-blocks"
import { JOB_STATE_RULE } from "../src/agents/run-state"

// #2891 part 2: a per-turn block goes again on a resumed turn only when its
// text changed since the session last got it.

describe("changedTurnBlocks", () => {
  it("a fresh session gets every block and drops old hashes", () => {
    const out = changedTurnBlocks({ landscape: turnBlockHash("L"), gone: "x" }, { landscape: "L", memory: "M" }, true)
    expect(out.send).toEqual({ landscape: "L", memory: "M" })
    expect(out.skipped).toEqual([])
    expect(out.hashes).toEqual({ landscape: turnBlockHash("L"), memory: turnBlockHash("M") })
  })

  it("a resumed session does not get an unchanged block again", () => {
    const prev = { landscape: turnBlockHash("L"), memory: turnBlockHash("M") }
    const out = changedTurnBlocks(prev, { landscape: "L", memory: "M" }, false)
    expect(out.send).toEqual({})
    expect(out.skipped).toEqual(["landscape", "memory"])
    expect(out.hashes).toEqual(prev)
  })

  it("a resumed session gets a changed block, and only that one", () => {
    const prev = { landscape: turnBlockHash("L"), "cross-chat": turnBlockHash("X") }
    const out = changedTurnBlocks(prev, { landscape: "L", "cross-chat": "X2" }, false)
    expect(out.send).toEqual({ "cross-chat": "X2" })
    expect(out.skipped).toEqual(["landscape"])
    expect(out.hashes["cross-chat"]).toBe(turnBlockHash("X2"))
  })

  it("a block absent this turn keeps its hash; empty text is absent", () => {
    const prev = { landscape: turnBlockHash("L") }
    const out = changedTurnBlocks(prev, { landscape: undefined, memory: "" }, false)
    expect(out.send).toEqual({})
    expect(out.hashes).toEqual(prev)
    // and comes back unchanged later without being sent
    expect(changedTurnBlocks(out.hashes, { landscape: "L" }, false).skipped).toEqual(["landscape"])
  })
})

const calls = vi.hoisted(() => [] as Array<{ context: string; message: string; resume?: string }>)
const fail = vi.hoisted(() => ({ next: false }))
vi.mock("../src/agents/runtime", async (importOriginal) => {
  const real: any = await importOriginal()
  return {
    ...real,
    executeTask: (_def: any, task: any, _providers: any, _onDelta: any, historyContext: string, resumeSessionId?: string) => {
      calls.push({ context: historyContext ?? "", message: task.message, resume: resumeSessionId })
      if (fail.next) { fail.next = false; return Promise.resolve({ content: "", error: "boom", duration: 1 }) }
      return Promise.resolve({ content: "ok\n\nState: done — test", duration: 1 })
    },
  }
})

import { AgentRegistry } from "../src/agents/registry"
import { daemonConfigSchema } from "../src/daemon/config"
import { getEventBus } from "../src/events/bus"

let dir: string
const prevCwd = process.cwd()
let landscape = "LANDSCAPE_A_2891"

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "agentx-turn-blocks-"))
  process.chdir(dir)
  calls.length = 0
  landscape = "LANDSCAPE_A_2891"
  getEventBus().removeAllListeners()
})
afterEach(() => {
  process.chdir(prevCwd)
  rmSync(dir, { recursive: true, force: true })
})

function registry(): AgentRegistry {
  const config = daemonConfigSchema.parse({
    node: { id: "test", name: "test" },
    // Landscape pushed (not on demand), so the block is in the prompt.
    session: { fullContextOnDemand: false },
    agents: { ops: { name: "Ops", tier: "claude-code", workspace: dir } },
  })
  const r = new AgentRegistry(config, () => {})
  ;(r as any).landscape = { getForAgent: () => landscape }
  return r
}

const run = (r: AgentRegistry, channel = "telegram", message = "hello") =>
  r.execute({ message, agentId: "ops", context: { channel, chatId: "chat-1" } })
const resume = (r: AgentRegistry, channel = "telegram") =>
  (r as any).sessions.setClaudeSessionId("ops", channel, "chat-1", "sess-1")

describe("per-turn blocks on a resumed session (registry)", () => {
  it("turn 1 sends the landscape; resumed turn 2 does not; a changed one goes on turn 3", async () => {
    const r = registry()
    await run(r)
    expect(calls[0].resume).toBeUndefined()
    expect(calls[0].context).toContain("LANDSCAPE_A_2891")

    resume(r)
    await run(r, "telegram", "again")
    expect(calls[1].resume).toBe("sess-1")
    expect(calls[1].context).not.toContain("LANDSCAPE_A_2891")

    landscape = "LANDSCAPE_B_2891"
    await run(r, "telegram", "third")
    expect(calls[2].context).toContain("LANDSCAPE_B_2891")
  })

  it("a new native session gets the block again", async () => {
    const r = registry()
    await run(r)
    resume(r)
    await run(r)
    expect(calls[1].context).not.toContain("LANDSCAPE_A_2891")
    ;(r as any).sessions.clearClaudeSessionId("ops", "telegram", "chat-1")
    await run(r)
    expect(calls[2].resume).toBeUndefined()
    expect(calls[2].context).toContain("LANDSCAPE_A_2891")
  })

  it("the [Job state] rule goes once per session on an agent channel", async () => {
    const r = registry()
    await run(r, "a2a")
    expect(calls[0].message).toContain(JOB_STATE_RULE.trim())
    resume(r, "a2a")
    await run(r, "a2a", "next")
    expect(calls[1].resume).toBe("sess-1")
    expect(calls[1].message).not.toContain("[Job state]")
    expect(calls[1].message).toContain("next")
  })

  it("a failed turn does not count as sent", async () => {
    const r = registry()
    fail.next = true
    await run(r)
    expect(calls[0].context).toContain("LANDSCAPE_A_2891")
    expect((r as any).sessions.getSession("ops", "telegram", "chat-1").blockHashes).toBeUndefined()
    resume(r)
    await run(r)
    expect(calls[1].resume).toBe("sess-1")
    expect(calls[1].context).toContain("LANDSCAPE_A_2891")
  })
})
