import { describe, expect, it } from "vitest"
import { codingInstructions, PARALLEL_LOOKUPS_INSTRUCTION } from "../src/agents/registry"

// The edit-tool rule from #455 is gone: on Opus 5.6 it cost more and
// prevented no wrong answers (bench/results/edit-rule-dropped.md).
describe("coding instructions", () => {
  it("gives Claude Code the code-first principle and no rule on how to edit", () => {
    const text = codingInstructions("claude-code")
    expect(text).toContain("[Operating principle]")
    expect(text).not.toContain("Edit tool")
  })

  it("tells only Claude Code to run independent lookups together, and dependent steps in order", () => {
    expect(codingInstructions("claude-code")).toContain(PARALLEL_LOOKUPS_INSTRUCTION)
    expect(PARALLEL_LOOKUPS_INSTRUCTION).toContain("Keep steps in order when they change something")
    expect(codingInstructions("codex-cli")).not.toContain(PARALLEL_LOOKUPS_INSTRUCTION)
  })

  it("gives Codex the principle, and other tiers nothing", () => {
    expect(codingInstructions("codex-cli")).toContain("[Operating principle]")
    expect(codingInstructions("opencode")).toBe("")
  })
})
