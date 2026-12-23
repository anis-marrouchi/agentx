import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync, utimesSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { readClaudeRun, parseLines } from "../src/traces/flow/claude-log"
import { claudeProjectDir, findClaudeLog } from "../src/traces/flow/find-log"
import { buildFlow, flowRun, readRunFlow } from "../src/traces/flow/build"
import { promptBlocks } from "../src/traces/flow/prompt-blocks"
import { clearLogCache, logCacheSize, readLogLines } from "../src/traces/flow/log-cache"
import { flowParts } from "../src/hub/ui/views/adapt"
import { SOURCES_READ_MARK, SOURCES_READ_REDACTED } from "../src/situations/sources/redact"
import type { TraceRecord, TraceStepRecord } from "../src/storage/traces"

// Made-up session log: one run of two calls and one tool, between an earlier
// run's call and a call made after the run row closed.
const T0 = Date.parse("2026-12-01T10:00:00.000Z")
const iso = (ms: number) => new Date(T0 + ms).toISOString()
const usage = (input: number, output: number, cacheRead: number, cacheWrite: number) =>
  ({ input_tokens: input, output_tokens: output, cache_read_input_tokens: cacheRead, cache_creation_input_tokens: cacheWrite })

function sessionLog(): string {
  const lines: unknown[] = [
    // the previous run of a resumed session
    { type: "api-request", timestamp: iso(-60_000), shapeHash: "old" },
    { type: "assistant", timestamp: iso(-59_000), message: { id: "msg_old", model: "claude-opus-5-5", usage: usage(9, 9, 9, 9), content: [] } },
    // this run
    { type: "api-request-shape", timestamp: iso(500), shapeHash: "h1", shape: { system: [{ text: "S".repeat(400) }], tools: [{ name: "Bash" }] } },
    { type: "user", timestamp: iso(400), message: { content: "Hello there\n[Rules for this run]\nR R R\n[Agent Memory]\nM M" } },
    { type: "api-request", timestamp: iso(500), shapeHash: "h1" },
    { type: "assistant", timestamp: iso(2000), message: { id: "msg_a", model: "claude-opus-5-5", usage: usage(2, 100, 1000, 500), content: [{ type: "tool_use", id: "tu1", name: "Bash", input: { command: "ls" } }] } },
    { type: "user", timestamp: iso(2600), message: { content: [{ type: "tool_result", tool_use_id: "tu1", content: "a.txt\nb.txt" }] } },
    { type: "api-request", timestamp: iso(2700), shapeHash: "h1" },
    { type: "assistant", timestamp: iso(3500), message: { id: "msg_b", model: "claude-opus-5-5", usage: usage(1, 50, 1500, 100), content: [{ type: "text", text: "Done" }] } },
    // the CLI went on after the run row closed at +4000
    { type: "api-request", timestamp: iso(4500), shapeHash: "h1" },
    { type: "assistant", timestamp: iso(5000), message: { id: "msg_c", model: "claude-opus-5-5", usage: usage(3, 30, 1600, 0), content: [] } },
    { type: "cost-state", timestamp: iso(5100), totalCostUSD: 0.5 },
  ]
  return lines.map((l) => JSON.stringify(l)).join("\n") + "\n{half a line"
}

function trace(over: Partial<TraceRecord> = {}): TraceRecord {
  return {
    taskId: "run1", agentId: "coder", channel: "telegram", chatId: "c1", workflowRunId: null, workflowId: null, workflowNodeId: null,
    intentEventId: null, intentDecidedBy: null, resumeSessionId: null, finalSessionId: null, model: "claude-opus-5-5", status: "ok",
    startedAt: T0, finishedAt: T0 + 4000, durationMs: 4000, inputTokens: 3, outputTokens: 150, cacheReadTokens: 2500, cacheCreateTokens: 600,
    tier2InputTokens: null, tier2OutputTokens: null, tier2CacheReadTokens: null, tier2CacheCreateTokens: null, resumed: false, jevArm: null,
    numTurns: 2, startTokens: 1502, costUsd: 0.04, wakeKind: "message", injectedContext: null, error: null, messagePreview: null,
    originalMessage: null, finalResponse: "Done", ...over,
  }
}
const steps: TraceStepRecord[] = [{ taskId: "run1", seq: 0, name: "tool_use", action: "Bash", status: "ok", inputSummary: null, outputSummary: null, error: null, ms: 600, startedAt: T0 + 2000 }]

describe("readClaudeRun", () => {
  it("keeps only this run's calls: drops the earlier run's and the one after the run closed", () => {
    const log = readClaudeRun(parseLines(sessionLog()), { startedAt: T0, finishedAt: T0 + 4000 })
    expect(log.calls.map((c) => c.id)).toEqual(["msg_a", "msg_b"])
    expect(log.after.map((c) => c.id)).toEqual(["msg_c"])
    expect(log.calls[0]).toMatchObject({ start: T0 + 500, end: T0 + 2000 })
    expect(log.calls[1].start).toBe(T0 + 2700)
    expect(log.tools).toEqual([expect.objectContaining({ name: "Bash", callId: "msg_a", start: T0 + 2000, end: T0 + 2600, resultChars: 11, error: false })])
    expect(log.cliCostUsd).toBe(0.5)
  })

  it("leaves credentials and per-request reads out of a tool's input", () => {
    const inputOf = (command: string) => readClaudeRun(
      [{ type: "assistant", timestamp: iso(2000), message: { id: "m", content: [{ type: "tool_use", id: "t", name: "Bash", input: { command } }] } }],
      { startedAt: T0, finishedAt: T0 + 4000 },
    ).tools[0].input
    const url = "https://bob:hunter2hunter2@example.com"
    expect(inputOf(`curl ${url}`)).toContain("[redacted]")
    expect(inputOf(`curl ${url}`)).not.toContain("hunter2")
    // a credential that straddles the 160-character cut
    expect(inputOf(`${"x".repeat(125)} ${url}`)).not.toContain("hunter2")
    const read = inputOf(`echo ${SOURCES_READ_MARK} Bank tab`)
    expect(read).toContain(SOURCES_READ_REDACTED)
    expect(read).not.toContain("Bank tab")
    expect(inputOf("ls")).toBe('{"command":"ls"}')
  })

  it("builds a run still working: its window runs to now, so later calls show as they land", () => {
    const lines = parseLines(sessionLog())
    // just started (window = now + 3 s slack): only the first call is in
    expect(readClaudeRun(lines, { startedAt: T0, finishedAt: null }, T0).calls.map((c) => c.id)).toEqual(["msg_a"])
    // 4.6 s in: both calls of the run and the next one are in, none counted as "after"
    const live = readClaudeRun(lines, { startedAt: T0, finishedAt: null }, T0 + 4600)
    expect(live.calls.map((c) => c.id)).toEqual(["msg_a", "msg_b", "msg_c"])
    expect(live.after).toEqual([])
    expect(live.tools).toHaveLength(1)
    // the earlier run's call stays out
    expect(live.calls.some((c) => c.id === "msg_old")).toBe(false)
  })
})

describe("readLogLines (cache for the 4 s poll)", () => {
  let dir: string
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "flowc-")); clearLogCache() })
  afterEach(() => { rmSync(dir, { recursive: true, force: true }); clearLogCache() })

  it("reads a file once, then only what was appended; a line still being written waits for its newline", () => {
    const p = join(dir, "s.jsonl")
    writeFileSync(p, '{"a":1}\n{"b":2}\n{"c":')
    const first = readLogLines(p)
    expect(first).toEqual([{ a: 1 }, { b: 2 }])
    expect(readLogLines(p)).toBe(first) // unchanged file: same parsed lines, nothing read
    appendFileSync(p, '3}\n{"é":"ü"}')
    expect(readLogLines(p)).toEqual([{ a: 1 }, { b: 2 }, { c: 3 }, { "é": "ü" }]) // last line whole JSON, no newline yet
    appendFileSync(p, "\n")
    expect(readLogLines(p)).toEqual([{ a: 1 }, { b: 2 }, { c: 3 }, { "é": "ü" }])
    // rewritten smaller: read again from the start
    writeFileSync(p, '{"z":0}\n')
    expect(readLogLines(p)).toEqual([{ z: 0 }])
    expect(logCacheSize()).toBe(1)
  })
})

describe("buildFlow", () => {
  it("adds up exactly to the run row and says what it could not count", () => {
    const log = readClaudeRun(parseLines(sessionLog()), { startedAt: T0, finishedAt: T0 + 4000 })
    const f = buildFlow(flowRun(trace()), steps, { path: "/h/.claude/projects/x/s.jsonl", matchedBy: "session", candidates: 1, log }, "/h")
    expect(f.boxes.map((b) => b.kind)).toEqual(["trigger", "prompt", "call", "tool", "call", "reply"])
    expect(f.checks.find((c) => c.name.startsWith("Sum of calls"))).toMatchObject({ ok: true, detail: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } })
    expect(f.checks.find((c) => c.name.startsWith("Tool calls"))?.ok).toBe(true)
    expect(f.source).toEqual({ log: "~/.claude/projects/x/s.jsonl", matchedBy: "session" })
    expect(f.gaps.join(" ")).toMatch(/1 call went out after the run ended/)
    // per-call cost: the run's cost split by list price, adding up to it
    const costs = f.boxes.filter((b) => b.kind === "call").map((b) => b.cost ?? 0)
    expect(costs.reduce((a, b) => a + b, 0)).toBeCloseTo(0.04, 10)
    expect(f.boxes.filter((b) => b.costliest)).toHaveLength(1)
    // the prompt box: call 1's measured prompt
    expect(f.boxes[1].tokens?.prompt).toBe(2 + 1000 + 500)
  })

  it("flags a run whose calls do not add up", () => {
    const log = readClaudeRun(parseLines(sessionLog()), { startedAt: T0, finishedAt: T0 + 4000 })
    const f = buildFlow(flowRun(trace({ outputTokens: 151 })), steps, { path: "/p", matchedBy: "window", candidates: 2, log }, "/h")
    expect(f.checks[0]).toMatchObject({ ok: false, detail: { output: -1 } })
    expect(f.gaps.join(" ")).toMatch(/2 sessions of this workspace/)
  })

  it("names the gap when no log is found, and for a model whose calls are not drawn", () => {
    expect(buildFlow(flowRun(trace()), [], null).gaps[0]).toMatch(/No Claude Code log/)
    expect(buildFlow(flowRun(trace({ model: "gpt-5.5" })), [], null).gaps[0]).toMatch(/gpt-5.5 runs are not drawn yet/)
  })
})

describe("promptBlocks", () => {
  it("sizes the system prompt, tool schemas and the AgentX blocks, splitting the measured total by size", () => {
    const blocks = promptBlocks({ shape: { system: [{ text: "x".repeat(300) }], tools: [] }, firstUserText: "Hi\n[Rules for this run]\nabc" }, 1000)
    expect(blocks.map((b) => b.name)).toEqual(["Claude Code system prompt", "Tool schemas (0)", "Message", "Rules for this run"])
    expect(blocks.reduce((n, b) => n + b.estTokens, 0)).toBeGreaterThanOrEqual(998)
  })
})

describe("findClaudeLog", () => {
  let home: string
  beforeEach(() => { home = mkdtempSync(join(tmpdir(), "flow-")) })
  afterEach(() => rmSync(home, { recursive: true, force: true }))

  it("reads the session's own file when the run names it, else searches the workspace by time and sums", () => {
    const ws = "/work/coder"
    const dir = claudeProjectDir(home, ws)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, "sess-1.jsonl"), sessionLog())
    // another session of the same workspace at the same time, with other sums
    writeFileSync(join(dir, "sess-2.jsonl"), sessionLog().replace(/"output_tokens":100/, '"output_tokens":7'))
    // one written before the run: skipped without reading
    writeFileSync(join(dir, "old.jsonl"), sessionLog())
    utimesSync(join(dir, "old.jsonl"), new Date(T0 - 86400_000), new Date(T0 - 86400_000))
    for (const f of ["sess-1.jsonl", "sess-2.jsonl"]) utimesSync(join(dir, f), new Date(T0 + 5000), new Date(T0 + 5000))

    const run = flowRun(trace())
    expect(findClaudeLog({ home, workspace: ws, sessionId: "sess-2", run })).toMatchObject({ matchedBy: "session", path: join(dir, "sess-2.jsonl") })
    const byWindow = findClaudeLog({ home, workspace: ws, sessionId: null, run })
    expect(byWindow).toMatchObject({ matchedBy: "window", candidates: 2, path: join(dir, "sess-1.jsonl") })
    // a named session with nothing in the window falls back to the search
    writeFileSync(join(dir, "empty.jsonl"), "")
    expect(findClaudeLog({ home, workspace: ws, sessionId: "empty", run })?.matchedBy).toBe("window")
    expect(findClaudeLog({ home, workspace: null, sessionId: null, run })).toBeNull()

    const f = readRunFlow(trace(), steps, () => ws, home)
    expect(f.checks[0].ok).toBe(true)
  })
})

describe("flowParts (Hub Flow tab)", () => {
  it("puts calls and their tools on one axis, tools nested, the costliest call marked", () => {
    const log = readClaudeRun(parseLines(sessionLog()), { startedAt: T0, finishedAt: T0 + 4000 })
    const f = buildFlow(flowRun(trace()), steps, { path: "/p", matchedBy: "session", candidates: 1, log }, "/h")
    const { steps: parts, marker } = flowParts(f)
    expect(parts.map((p) => [p.title, p.depth, p.durationMs])).toEqual([["Model call 1", 0, 1500], ["Bash", 1, 600], ["Model call 2", 0, 800]])
    expect(parts[0].figures).toMatch(/^in 1.5 k · out 100 · ~\$0\.0/)
    // each box says where its numbers come from, the cost marked as an estimate
    expect(parts[0].source).toMatch(/Claude Code log usage, message …msg_a.*list price \(estimate\)/)
    expect(parts[1].source).toMatch(/tool_use to tool_result/)
    expect(parts[1].figures).toBe("result 11 chars")
    expect(marker).toEqual({ id: parts[0].id, word: "Costliest" })
  })
})
