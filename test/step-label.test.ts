// #2838: the plain line the orb shows while an agent works in silence.
import { describe, expect, it } from "vitest"
import { GENERAL_LINE, stepLabel, stepLabelOf } from "../src/voice/step-label"

const snapshot = (name: string, input?: object) =>
  ({ type: "assistant", message: { content: [{ type: "tool_use", name, input }] } })

describe("stepLabel", () => {
  it("names the common tools in plain words", () => {
    expect(stepLabel("Bash")).toBe("Running a command")
    expect(stepLabel("Read")).toBe("Reading a file")
    expect(stepLabel("WebSearch")).toBe("Searching the web")
    expect(stepLabel("WebFetch")).toBe("Reading a web page")
    expect(stepLabel("Agent")).toBe("Handing work to a helper")
    expect(stepLabel("Task")).toBe("Handing work to a helper")
  })

  it("names agentx's own tools by what they do", () => {
    expect(stepLabel("mcp__agentx__agentx_send_agent")).toBe("Messaging another agent")
    expect(stepLabel("mcp__agentx__agentx_task")).toBe("Handing work to another agent")
    expect(stepLabel("mcp__plugin_github_github__issue_read")).toBe("Checking GitHub")
  })

  it("gives the general line for a tool nobody mapped", () => {
    expect(stepLabel("mcp__someserver__do_thing")).toBe(GENERAL_LINE)
    expect(stepLabel("NewTool")).toBe(GENERAL_LINE)
    expect(stepLabel("")).toBeNull()
  })

  it("never carries a path, a command or a key from the input", () => {
    const secret = "sk-live-abc123"
    const lines = [
      stepLabel("Read", { file_path: "/Users/x/.env" }),
      stepLabel("Bash", { command: `curl -H 'Authorization: ${secret}' https://x` }),
      stepLabel("WebFetch", { url: `https://x/?key=${secret}` }),
      stepLabel("Skill", { skill: `../../${secret} /etc` }),
    ]
    for (const l of lines) {
      expect(l).not.toMatch(/\/|sk-live|curl|\.env/)
    }
    expect(stepLabel("Skill", { skill: "anthropic-skills:pdf" })).toBe("Using the pdf skill")
  })
})

describe("stepLabelOf", () => {
  it("reads the newest tool call of an assistant snapshot", () => {
    expect(stepLabelOf({ type: "assistant", message: { content: [
      { type: "text", text: "Let me look" },
      { type: "tool_use", name: "Read", input: {} },
      { type: "tool_use", name: "WebSearch", input: { query: "x" } },
    ] } })).toBe("Searching the web")
  })

  it("reads a tool_use block as it opens, before its input", () => {
    expect(stepLabelOf({ type: "stream_event", event: { type: "content_block_start", content_block: { type: "tool_use", name: "WebSearch" } } }))
      .toBe("Searching the web")
  })

  it("is null for text and results", () => {
    expect(stepLabelOf({ type: "assistant", message: { content: [{ type: "text", text: "hi" }] } })).toBeNull()
    expect(stepLabelOf({ type: "user", message: { content: [{ type: "tool_result" }] } })).toBeNull()
    expect(stepLabelOf(null)).toBeNull()
    expect(stepLabelOf(snapshot("Grep"))).toBe("Searching the code")
  })
})
