import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs"
import { join } from "path"
import { tmpdir } from "os"
import { executeClaudeCodeStreaming } from "../src/agents/runtime"
import { AUTO_COMPACT_ENV, staleHandleReason, withAutoCompactWindow, type ProcessHandle, type SpawnOptions } from "../src/agents/process-registry"
import { agentConfigSchema, type AgentDef } from "../src/daemon/config"

// #2891 cut 3: an agent's `autoCompactWindow` reaches its `claude` process.
describe("autoCompactWindow", () => {
  const base = { name: "A", workspace: "/tmp/a" }

  it("is off by default and takes no value Claude Code would ignore", () => {
    expect(agentConfigSchema.parse(base).autoCompactWindow).toBeUndefined()
    expect(agentConfigSchema.parse({ ...base, autoCompactWindow: 150_000 }).autoCompactWindow).toBe(150_000)
    expect(() => agentConfigSchema.parse({ ...base, autoCompactWindow: 50_000 })).toThrow()
  })

  it("sets the env variable only when the agent has a window", () => {
    expect(withAutoCompactWindow({}, 150_000)[AUTO_COMPACT_ENV]).toBe("150000")
    expect(withAutoCompactWindow({}, undefined)[AUTO_COMPACT_ENV]).toBeUndefined()
  })

  it("replaces a warm process when the setting changes", () => {
    const opts = (autoCompactWindow?: number): SpawnOptions => ({ agentId: "a", channel: "c", chatId: "1", workspace: "/tmp/a", autoCompactWindow })
    const handle = (o: SpawnOptions) => ({ opts: o, state: () => "idle", snapshot: () => ({}) }) as unknown as ProcessHandle
    expect(staleHandleReason(handle(opts()), opts(150_000))).toBe("compact window changed (default -> 150000)")
    expect(staleHandleReason(handle(opts(150_000)), opts(150_000))).toBeNull()
  })

  describe("spawn path", () => {
    let tmp: string
    let oldPath: string | undefined
    let oldWindow: string | undefined

    beforeEach(() => {
      tmp = mkdtempSync(join(tmpdir(), "agentx-compact-"))
      oldPath = process.env.PATH
      oldWindow = process.env[AUTO_COMPACT_ENV]
      delete process.env[AUTO_COMPACT_ENV]
    })
    afterEach(() => {
      process.env.PATH = oldPath
      if (oldWindow !== undefined) process.env[AUTO_COMPACT_ENV] = oldWindow
      rmSync(tmp, { recursive: true, force: true })
    })

    it("starts claude with the agent's window", async () => {
      const seen = join(tmp, "seen")
      const result = JSON.stringify({ type: "result", subtype: "success", result: "ok", session_id: "s1", usage: { input_tokens: 1, output_tokens: 1 } })
      writeFileSync(join(tmp, "claude"), `#!/usr/bin/env node
require("fs").writeFileSync(${JSON.stringify(seen)}, process.env.${AUTO_COMPACT_ENV} || "unset");
process.stdout.write(${JSON.stringify(result)} + "\\n");
`)
      chmodSync(join(tmp, "claude"), 0o755)
      process.env.PATH = `${tmp}:${oldPath}`
      const agent = { name: "A", workspace: tmp, tier: "claude-code", autoCompactWindow: 150_000 } as unknown as AgentDef
      await executeClaudeCodeStreaming(agent, { agentId: "a", message: "hi" }, () => {})
      expect(readFileSync(seen, "utf8")).toBe("150000")
    })
  })
})
