import { describe, it, expect, beforeEach } from "vitest"
import { askClaude, forgetTalkModels, readTalkModels } from "../src/voice/talk-models"
import { isMeshGatedPath } from "../src/daemon/mesh-auth"

// #3833: the talk models come from Claude Code, never from a list here.

const fake = new URL("./fixtures/fake-claude.mjs", import.meta.url).pathname
const entry = (value: string, label: string, resolvedModel: string, supportsEffort = true) => ({ value, displayName: label, resolvedModel, supportsEffort })

describe("readTalkModels", () => {
  beforeEach(() => forgetTalkModels())

  it("asks a starting claude, and shows one entry per family with today's version", async () => {
    const list = await readTalkModels(() => askClaude(fake))
    expect(list.models).toEqual([
      { id: "opus", label: "Opus 9", resolved: "claude-opus-9", effort: true },
      { id: "haiku", label: "Haiku 9", resolved: "claude-haiku-9", effort: true },
    ])
    expect(list.fallback.resolved).toBe("claude-haiku-4-5-20251001")
  })

  it("asks once for callers at the same time, and keeps the answer", async () => {
    let asked = 0
    const ask = async () => { asked++; return [entry("sonnet", "Sonnet 9", "claude-sonnet-9")] }
    await Promise.all([readTalkModels(ask), readTalkModels(ask)])
    await readTalkModels(ask)
    expect(asked).toBe(1)
  })

  it("fails with no list, and asks again the next time", async () => {
    await expect(readTalkModels(async () => undefined)).rejects.toThrow("no model list")
    await expect(readTalkModels(() => askClaude("/nonexistent/claude"))).rejects.toThrow()
    expect((await readTalkModels(async () => [entry("opus", "Opus 9", "claude-opus-9")])).models).toHaveLength(1)
  })

  it("is read by the operator only", () => expect(isMeshGatedPath("/voice/talk-models")).toBe(true))
})
