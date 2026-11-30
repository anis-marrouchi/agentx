import { describe, expect, it } from "vitest"
import { firstLineOf, startsToolCall, watchFirstLine, withFirstLine, withoutFirstLine } from "../src/voice/first-line"
import { daemonConfigSchema } from "../src/daemon/config"
import { remoteVoiceAppend } from "../src/voice/agent-voice"

const claudeToolStart = { type: "stream_event", event: { type: "content_block_start", content_block: { type: "tool_use", name: "Bash" } } }
const claudeTextStart = { type: "stream_event", event: { type: "content_block_start", content_block: { type: "text" } } }

describe("startsToolCall", () => {
  it("sees a tool call start in each runtime's events", () => {
    expect(startsToolCall(claudeToolStart)).toBe(true)
    expect(startsToolCall({ type: "assistant", message: { content: [{ type: "text", text: "x" }, { type: "tool_use" }] } })).toBe(true)
    expect(startsToolCall({ type: "item.started", item: { type: "command_execution" } })).toBe(true)
    expect(startsToolCall({ type: "tool_call", name: "read", id: "1" })).toBe(true)
  })

  it("ignores text, results and a sub-agent's tools", () => {
    expect(startsToolCall(claudeTextStart)).toBe(false)
    expect(startsToolCall({ type: "assistant", message: { content: [{ type: "text", text: "x" }] } })).toBe(false)
    expect(startsToolCall({ ...claudeToolStart, parent_tool_use_id: "toolu_1" })).toBe(false)
    expect(startsToolCall({ type: "item.started", item: { type: "agent_message" } })).toBe(false)
    expect(startsToolCall(null)).toBe(false)
    expect(startsToolCall("tool_call")).toBe(false)
  })
})

describe("firstLineOf", () => {
  it("keeps a short first paragraph whole, without markdown", () => {
    expect(firstLineOf("I'll check the **open PRs** now.\n\nMore later.")).toBe("I'll check the open PRs now.")
  })

  it("cuts a long paragraph at a sentence inside the cap", () => {
    const text = "Yes, the build passed. " + "Then a very long sentence follows that goes on and on ".repeat(6) + "."
    expect(firstLineOf(text, 60)).toBe("Yes, the build passed.")
  })

  it("cuts one long sentence at a word", () => {
    const line = firstLineOf("word ".repeat(100), 40)
    expect(line.length).toBeLessThanOrEqual(41)
    expect(line.endsWith("…")).toBe(true)
  })

  it("says nothing for a single word or nothing at all", () => {
    expect(firstLineOf("")).toBe("")
    expect(firstLineOf("Checking")).toBe("")
  })
})

describe("watchFirstLine", () => {
  it("says the text written before the first tool call, once", () => {
    const said: string[] = []
    const w = watchFirstLine((l) => said.push(l))
    w.onDelta("I'll look", "I'll look")
    w.onDelta(" at the logs.", "I'll look at the logs.")
    w.onEvent(claudeToolStart)
    w.onDelta("\n\nAll clear.", "I'll look at the logs.\n\nAll clear.")
    w.onEvent(claudeToolStart)
    expect(said).toEqual(["I'll look at the logs."])
    expect(w.said()).toBe("I'll look at the logs.")
  })

  it("says nothing for a turn without tools, or tools before any text", () => {
    const said: string[] = []
    const noTools = watchFirstLine((l) => said.push(l))
    noTools.onDelta("Two PRs are open.", "Two PRs are open.")
    noTools.end()
    const toolsFirst = watchFirstLine((l) => said.push(l))
    toolsFirst.onEvent(claudeToolStart)
    expect(said).toEqual([])
    expect(noTools.said()).toBeNull()
  })

  it("says nothing once the turn has ended", () => {
    const said: string[] = []
    const w = watchFirstLine((l) => said.push(l))
    w.onDelta("Let me check that.", "Let me check that.")
    w.end()
    w.onEvent(claudeToolStart)
    expect(said).toEqual([])
  })

  it("keeps the turn going when saying fails", () => {
    const w = watchFirstLine(() => { throw new Error("no speaker") })
    w.onDelta("Let me check that.", "Let me check that.")
    expect(() => w.onEvent(claudeToolStart)).not.toThrow()
    expect(w.said()).toBe("Let me check that.")
  })
})

describe("the answer around a first line", () => {
  it("is not said twice", () => {
    expect(withoutFirstLine("I'll check. Two are open.", "I'll check.")).toBe("Two are open.")
    expect(withoutFirstLine("Two are open.", "I'll check.")).toBe("Two are open.")
    expect(withoutFirstLine("I'll check.", "I'll check.")).toBe("I'll check.")
    expect(withoutFirstLine("Two are open.", null)).toBe("Two are open.")
  })

  it("reads whole when written", () => {
    expect(withFirstLine("Two are open.", "I'll check.")).toBe("I'll check.\n\nTwo are open.")
    expect(withFirstLine("I'll check. Two are open.", "I'll check.")).toBe("I'll check. Two are open.")
    expect(withFirstLine("", "I'll check.")).toBe("")
    expect(withFirstLine("Two are open.", null)).toBe("Two are open.")
  })
})

describe("voice.firstLine", () => {
  it("is on by default and can be turned off", () => {
    expect(daemonConfigSchema.parse({ node: { id: "n", name: "n" } }).voice.firstLine).toBe(true)
    expect(daemonConfigSchema.parse({ node: { id: "n", name: "n" }, voice: { firstLine: false } }).voice.firstLine).toBe(false)
  })
})

describe("remoteVoiceAppend for a warm process", () => {
  const ctx = { channel: "voice", voice: { introduce: true, intro: "Hi, I'm Helper." } }
  it("asks for the introduction only when the process is not kept warm", () => {
    expect(remoteVoiceAppend(ctx)).toContain("[VOICE INTRO]")
    // Its system prompt is fixed at start: an introduction there would be asked every turn.
    expect(remoteVoiceAppend(ctx, true)).toContain("[VOICE CASUAL]")
    expect(remoteVoiceAppend(ctx, true)).toContain("[VOICE MODE]")
  })
})
