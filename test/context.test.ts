import { describe, it, expect } from "vitest"
import { buildAgentContext, estimateTokens, type ContextInput } from "../src/agents/context"

const baseInput: ContextInput = {
  channel: "telegram",
  agentId: "marketing",
  agentName: "Marketing",
  sender: "Alex",
  message: "Hello",
}

describe("buildAgentContext", () => {
  it("includes channel layer", () => {
    const ctx = buildAgentContext(baseInput)
    expect(ctx).toContain("Channel: telegram")
  })

  it("includes sender", () => {
    const ctx = buildAgentContext(baseInput)
    expect(ctx).toContain("From: Alex")
  })

  it("includes agent handle on telegram", () => {
    const ctx = buildAgentContext({ ...baseInput, agentHandle: "@test_bot" })
    expect(ctx).toContain("@test_bot")
  })

  it("adds gitlab-specific rules", () => {
    const ctx = buildAgentContext({ ...baseInput, channel: "gitlab" })
    expect(ctx).toContain("GitLab comment")
    expect(ctx).toContain("Do NOT mention Telegram handles")
    expect(ctx).toContain("Do NOT delegate")
  })

  it("includes group scope", () => {
    const ctx = buildAgentContext({
      ...baseInput,
      channelScope: "group",
      groupName: "Dev Team",
    })
    expect(ctx).toContain("Group: Dev Team")
  })

  it("includes project scope", () => {
    const ctx = buildAgentContext({
      ...baseInput,
      channel: "gitlab",
      channelScope: "project",
      projectPath: "org/my-project",
    })
    expect(ctx).toContain("Project: org/my-project")
  })

  // (Deleted) "includes peers only on telegram" — the assertion was that
  // `buildAgentContext` renders peers, but peers handling moved to
  // src/agents/runtime.ts:131 where it lives on the AgentTask context
  // path. The test was passing extra-property `peers` to ContextInput
  // (which has no such field) and asserting behaviour that this layer
  // never had after the move. Coverage for the runtime peers logic is
  // a separate concern; tracked as a follow-up.

  it("extracts intent tags", () => {
    const ctx = buildAgentContext({ ...baseInput, message: "please deploy the latest build to staging" })
    expect(ctx).toContain("deployment")
  })

  it("includes reply-to context", () => {
    const ctx = buildAgentContext({ ...baseInput, replyToText: "What about the MR?" })
    expect(ctx).toContain("[Replying to]: What about the MR?")
  })

  it("includes media context", () => {
    const ctx = buildAgentContext({ ...baseInput, mediaPath: "/tmp/photo.jpg", mediaType: "image/jpeg" })
    expect(ctx).toContain("/tmp/photo.jpg")
    expect(ctx).toContain("view this image")
  })

  it("gives a voice note's words when speech to text already wrote them (#3908), else asks for them", () => {
    const note = { ...baseInput, mediaPath: "/tmp/note.ogg", mediaType: "audio/ogg" }
    expect(buildAgentContext(note)).toContain("Please transcribe this audio")
    const written = buildAgentContext({ ...note, mediaTranscript: "salem" })
    expect(written).toContain('"salem"')
    expect(written).toContain("/tmp/note.ogg")
    expect(written).not.toContain("Please transcribe")
  })

  it("includes wiki context", () => {
    const ctx = buildAgentContext({ ...baseInput, wikiContext: "[Wiki Knowledge]\n## Staging Deploy\nStaging on port 3000" })
    expect(ctx).toContain("Staging Deploy")
  })

  it("includes group history", () => {
    const ctx = buildAgentContext({ ...baseInput, groupHistory: "[Recent conversation]\nAnis: deploy?\nNadia: ready" })
    expect(ctx).toContain("deploy?")
  })

  it("respects total token budget", () => {
    const longHistory = "x".repeat(20000)
    const ctx = buildAgentContext({ ...baseInput, groupHistory: longHistory }, { totalBudget: 500 })
    expect(ctx.length).toBeLessThan(500 * 4 + 100) // 4 chars/token + some overhead
  })

  it("keeps the newest turns when history is over its budget", () => {
    const turns = Array.from({ length: 60 }, (_, i) => `Voice: turn ${i} ${"words ".repeat(20)}\nsecretary-agent: reply ${i}`)
    const history = ["[Conversation history for today (2026-10-20)]", ...turns, "[End of history — respond to the latest message above]"].join("\n")
    const ctx = buildAgentContext({ ...baseInput, channel: "voice", sessionHistory: history })
    expect(ctx).toContain("[Conversation history for today (2026-10-20)]")
    expect(ctx).toContain("reply 59")
    expect(ctx).toContain("[End of history — respond to the latest message above]")
    expect(ctx).not.toContain("turn 0 ")
    // Cut on a line boundary, right after the header's marker.
    expect(ctx).toMatch(/\(2026-10-20\)\]\n\.\.\.\nVoice: turn \d+ |\(2026-10-20\)\]\n\.\.\.\nsecretary-agent: reply \d+\n/)
  })

  it("keeps the time label above the oldest turns of a tail cut", () => {
    const lines = ["[Conversation history for today (2026-10-20)]"]
    for (let b = 0; b < 4; b++) {
      lines.push(`— 13:${(b * 15).toString().padStart(2, "0")} —`)
      for (let i = 0; i < 30; i++) lines.push(`Voice: b${b} turn ${i} ${"words ".repeat(20)}`)
    }
    lines.push("[End of history — respond to the latest message above]")
    const ctx = buildAgentContext({ ...baseInput, channel: "voice", sessionHistory: lines.join("\n") })
    // The cut lands inside the 13:30 bucket; its label is carried over once.
    expect(ctx).toMatch(/\(2026-10-20\)\]\n\.\.\.\n— 13:30 —\nVoice: b2 turn \d+ /)
    expect(ctx.match(/— 13:30 —/g)).toHaveLength(1)
    expect(ctx.match(/— 13:45 —/g)).toHaveLength(1)
    expect(ctx).not.toContain("— 13:15 —")
    expect(ctx).toContain("[End of history — respond to the latest message above]")
  })

  it("keeps the newest turns when the total budget cuts history", () => {
    const history = ["[Recent conversation]", ...Array.from({ length: 200 }, (_, i) => `Anis: line ${i}`)].join("\n")
    const ctx = buildAgentContext({ ...baseInput, groupHistory: history }, { totalBudget: 500 })
    expect(ctx.length).toBeLessThan(500 * 4 + 100)
    expect(ctx).toContain("Anis: line 199")
    expect(ctx).not.toContain("Anis: line 0\n")
  })

  it("prioritizes channel over wiki", () => {
    const ctx = buildAgentContext({
      ...baseInput,
      wikiContext: "WIKI_CONTENT_HERE",
    })
    const channelIdx = ctx.indexOf("Channel:")
    const wikiIdx = ctx.indexOf("WIKI_CONTENT_HERE")
    expect(channelIdx).toBeLessThan(wikiIdx)
  })
})

describe("estimateTokens", () => {
  it("estimates roughly 1 token per 4 chars", () => {
    expect(estimateTokens("hello world")).toBe(3) // 11 chars / 4 = 2.75 → 3
  })

  it("handles empty string", () => {
    expect(estimateTokens("")).toBe(0)
  })
})

describe("rotation continuity memo layer", () => {
  it("renders the memo with reason and an explicit carry-on instruction", () => {
    const ctx = buildAgentContext({
      ...baseInput,
      rotationMemo: {
        memo: "- Deploying erp-api to staging\n- DB is erp_db, no new composer deps\n- Next: run migrations",
        reason: "tier-2",
        capturedAt: "2026-07-02T10:00:00.000Z",
      },
    })
    expect(ctx).toContain("Continuity memo")
    expect(ctx).toContain("tier-2")
    expect(ctx).toContain("Deploying erp-api to staging")
    expect(ctx).toContain("do not claim you lack prior context")
  })

  it("renders nothing when absent", () => {
    const ctx = buildAgentContext(baseInput)
    expect(ctx).not.toContain("Continuity memo")
  })
})
