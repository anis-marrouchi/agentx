import { describe, expect, it } from "vitest"
import { AgyStream, buildAgyArgs } from "../src/agents/antigravity-cli"
import { getConventions, skillHome } from "../src/agents/conventions"
import { DEFAULT_ADMISSION_SETTINGS } from "../src/admission/queue"

// The events of a real `agy -p … --output-format stream-json` run (agy
// 1.5.19, 28 Nov 2026), with the tool list cut short.
const RUN = [
  `{"event":"init","conversation_id":"ad7c9688","init":{"model":"gemini-3.8-flash-low","cwd":"/tmp/w","tools":["read_file"],"permission_mode":"always-proceed"}}`,
  `{"event":"step_update","step_update":{"conversation_id":"ad7c9688","step_index":0,"state":"DONE","step_type":"user_input"}}`,
  `{"event":"step_update","step_update":{"conversation_id":"ad7c9688","step_index":1,"state":"DONE","step_type":"agent_response","duration_seconds":3.2,"usage":{"input_tokens":12076,"output_tokens":30,"thinking_tokens":0,"cache_read_tokens":0,"total_tokens":12106}}}`,
  `{"event":"step_update","step_update":{"conversation_id":"ad7c9688","step_index":2,"state":"ACTIVE","step_type":"tool","tool_name":"read_file","tool_info":{"name":"read_file","parameters":{"Path":"/tmp/w/note.txt"}}}}`,
  `{"event":"step_update","step_update":{"conversation_id":"ad7c9688","step_index":2,"state":"DONE","step_type":"tool","tool_name":"read_file","tool_info":{"name":"read_file","parameters":{"Path":"/tmp/w/note.txt"},"output":"1 lines, 25 bytes"}}}`,
  `{"event":"step_update","step_update":{"conversation_id":"ad7c9688","step_index":3,"state":"ACTIVE","step_type":"agent_response","text_delta":"plum"}}`,
  `{"event":"step_update","step_update":{"conversation_id":"ad7c9688","step_index":3,"state":"DONE","step_type":"agent_response","text_delta":"\\n","duration_seconds":3.5,"usage":{"input_tokens":2168,"output_tokens":1,"thinking_tokens":0,"cache_read_tokens":10029,"total_tokens":2169}}}`,
  `{"event":"result","result":{"conversation_id":"ad7c9688","status":"SUCCESS","response":"plum\\n","duration_seconds":6.9,"num_turns":1,"usage":{"input_tokens":14244,"output_tokens":31,"thinking_tokens":0,"cache_read_tokens":10029,"total_tokens":14275}}}`,
]

describe("antigravity-cli: spawn arguments", () => {
  it("runs print mode with the stream-json output", () => {
    expect(buildAgyArgs({ prompt: "hello" })).toEqual(["-p", "hello", "--output-format", "stream-json"])
  })

  it("adds the model and the permission bypass only when set", () => {
    expect(buildAgyArgs({ prompt: "p", model: "gemini-4-neon-high", bypass: true })).toEqual([
      "-p", "p", "--output-format", "stream-json", "--model", "gemini-4-neon-high", "--dangerously-skip-permissions",
    ])
  })

  it("resumes a conversation by its id", () => {
    const args = buildAgyArgs({ prompt: "p", resumeSessionId: "ad7c9688" })
    expect(args.slice(args.indexOf("--conversation"), args.indexOf("--conversation") + 2)).toEqual(["--conversation", "ad7c9688"])
  })

  it("keeps a prompt that starts with a dash as the value of -p", () => {
    expect(buildAgyArgs({ prompt: "--help" }).slice(0, 2)).toEqual(["-p", "--help"])
  })
})

describe("antigravity-cli: stream parse", () => {
  it("reads the text, the conversation id, the model and the tokens of a real run", () => {
    const s = new AgyStream()
    const deltas = RUN.map((l) => s.push(l)?.delta).filter(Boolean)
    // The last word waits for whitespace, so a token always goes out whole (#2348).
    expect(deltas).toEqual(["plum\n"])
    expect(s.text).toBe("plum\n")
    expect(s.response).toBe("plum\n")
    expect(s.sessionId).toBe("ad7c9688")
    expect(s.model).toBe("gemini-3.8-flash-low")
    expect(s.error).toBeUndefined()
    // The two steps summed: the same numbers as the run's own total.
    expect(s.usage).toEqual({ inputTokens: 14244, outputTokens: 31, cacheReadTokens: 10029, cacheCreateTokens: 0 })
  })

  it("counts only this run's steps on a resumed conversation", () => {
    const s = new AgyStream()
    s.push(RUN[6])
    // A resumed conversation's result can carry more than this turn used.
    s.push(`{"event":"result","result":{"conversation_id":"ad7c9688","status":"SUCCESS","response":"x","num_turns":2,"usage":{"input_tokens":26629,"output_tokens":425,"cache_read_tokens":10029}}}`)
    expect(s.usage).toEqual({ inputTokens: 2168, outputTokens: 1, cacheReadTokens: 10029, cacheCreateTokens: 0 })
  })

  it("falls back to the result's tokens when no step carried any", () => {
    const s = new AgyStream()
    s.push(RUN[7])
    expect(s.usage?.inputTokens).toBe(14244)
  })

  it("keeps the cause of a failed run and drops the model list after it", () => {
    const s = new AgyStream()
    s.push(`{"event":"result","result":{"conversation_id":"","status":"ERROR","response":"","error":"invalid model selection: model nope is not recognized\\nAvailable models:\\n  Gemini 4 Neon (High)"}}`)
    expect(s.error).toBe("invalid model selection: model nope is not recognized")
    expect(s.sessionId).toBeUndefined()
  })

  it("ignores blank lines and lines that are not JSON", () => {
    const s = new AgyStream()
    expect(s.push("")).toBeNull()
    expect(s.push("Fetching available models...")).toBeNull()
    expect(s.text).toBe("")
  })
})

describe("antigravity-cli: tier", () => {
  it("goes through the run queue, as every tier that starts a local process", () => {
    expect(DEFAULT_ADMISSION_SETTINGS.tiers).toContain("antigravity-cli")
  })

  it("reads skills from .agents/skills and instructions from AGENTS.md", () => {
    expect(skillHome("antigravity-cli", "/w")).toBe("/w/.agents/skills")
    expect(getConventions("antigravity-cli")?.instructionsFile).toBe("AGENTS.md")
    expect(getConventions("antigravity-cli")?.cli?.command).toBe("agy")
  })
})

// #2606: agy's tool steps go out as claude-code events, so every reader of
// the live stream (Task page, trace steps, tool tallies, chat badges) sees them.
describe("antigravity-cli: live stream (#2606)", () => {
  const feed = (lines: string[]) => {
    const s = new AgyStream()
    const events: any[] = []
    for (const l of lines) {
      const r = s.push(l)
      if (!r) continue
      events.push(r.event, ...(r.toolEvents ?? []))
    }
    return events
  }

  it("turns a tool's ACTIVE and DONE lines into one tool_use and one tool_result", () => {
    const tools = feed(RUN).filter((e) => e.type === "assistant" || e.type === "user")
    expect(tools).toEqual([
      { type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id: "agy_ad7c9688_2", name: "read_file", input: { Path: "/tmp/w/note.txt" } }] } },
      { type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: "agy_ad7c9688_2", content: "1 lines, 25 bytes", is_error: false }] } },
    ])
  })

  it("starts a tool once, and still starts one whose ACTIVE line never came", () => {
    const tools = feed([RUN[3], RUN[3], RUN[4].replace('"step_index":2', '"step_index":9')])
      .filter((e) => e.type === "assistant" || e.type === "user")
    expect(tools.map((e) => e.type)).toEqual(["assistant", "assistant", "user"])
    expect(tools[2].message.content[0].tool_use_id).toBe("agy_ad7c9688_9")
  })

  it("marks a failed tool as an error result", () => {
    const failed = `{"event":"step_update","step_update":{"conversation_id":"c","step_index":4,"state":"ERROR","step_type":"tool","tool_name":"run_command","tool_info":{"name":"run_command","parameters":{"CommandLine":"false"},"error":"exit 1"}}}`
    const result = feed([failed]).find((e) => e.type === "user")
    expect(result.message.content[0]).toMatchObject({ content: "exit 1", is_error: true })
  })

  it("writes init, the tool call and its output, and done on the Task page, without the answer twice", async () => {
    const { makeStreamEventFormatter } = await import("../src/agents/registry")
    const format = makeStreamEventFormatter()
    const out = [{ type: "antigravity.spawned", model: "gemini-3.8-flash-low" }, ...feed(RUN)].map(format).join("")
    expect(out).toContain(". agy started model=gemini-3.8-flash-low\n")
    expect(out).toContain("· init model=gemini-3.8-flash-low session=ad7c9688\n")
    expect(out).toContain('→ read_file({"Path":"/tmp/w/note.txt"})\n')
    expect(out).toContain("← 1 lines, 25 bytes\n")
    expect(out.trimEnd().endsWith("· done (7s)")).toBe(true)
    // The answer reaches the buffer through onDelta, not the formatter.
    expect(out).not.toContain("plum")
  })

  it("writes a failed run's cause as an error line", async () => {
    const { makeStreamEventFormatter } = await import("../src/agents/registry")
    const out = makeStreamEventFormatter()({ event: "result", result: { status: "ERROR", error: "quota exceeded\nAvailable models:\n- a" } })
    expect(out).toBe("[error] quota exceeded\n")
  })

  it("counts agy tools in the workflow read-only check and the task trace", async () => {
    const { toolUsesOf } = await import("../src/workflows/required")
    const { emitTraceStepsFromStreamEvent } = await import("../src/agents/registry")
    const { getEventBus } = await import("../src/events/bus")
    const events = feed(RUN)
    expect(events.flatMap(toolUsesOf)).toEqual([{ name: "read_file", input: { Path: "/tmp/w/note.txt" } }])
    const bus = getEventBus()
    const seen: any[] = []
    const on = (p: any) => seen.push(p)
    bus.on("task:step", on)
    try {
      for (const e of events) emitTraceStepsFromStreamEvent("01AGY", "gem", e)
    } finally {
      bus.off("task:step", on)
    }
    expect(seen.map((s) => [s.name, s.action ?? null, s.status])).toEqual([["tool_use", "read_file", "in-flight"], ["tool_result", null, "ok"]])
  })
})

describe("antigravity-cli: a quota failure (#3077)", () => {
  it("is told apart by agy's own test, and its reset time is read when given", async () => {
    const { agyQuotaError, agyRetryAt } = await import("../src/agents/antigravity-cli")
    expect(agyQuotaError("RESOURCE_EXHAUSTED: Quota exceeded for gemini-4-neon-high")).toBe(true)
    expect(agyQuotaError("You have exhausted your capacity on this model")).toBe(true)
    expect(agyQuotaError("HTTP 429 Too Many Requests")).toBe(true)
    expect(agyQuotaError("model not found")).toBe(false)
    expect(agyRetryAt("quota exceeded, retry in 41.5s", 1000)).toBe(1000 + 41_500)
    expect(agyRetryAt("quota resets after 2h", 0)).toBe(7_200_000)
    expect(agyRetryAt("quota exceeded", 0)).toBeUndefined()
  })

  it("keeps each finished tool step as one line for the move memo", () => {
    const s = new AgyStream()
    RUN.forEach((l) => s.push(l))
    expect(s.toolSteps).toEqual(["read_file /tmp/w/note.txt"])
  })
})
