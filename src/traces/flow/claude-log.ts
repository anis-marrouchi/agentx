// --- Read one run out of a Claude Code session log (#3138) ---
//
// Claude Code writes one JSONL file per session under
// ~/.claude/projects/<workspace>/<session>.jsonl. Per line, what this reads:
//   assistant           message.id, model, usage (one line per content
//                       block of a message; the last one wins), tool_use
//   user                tool_result (its size, is_error)
//   api-request         when each request went out
//   api-request-shape   the system prompt and tool schemas of a request
//   cost-state          the CLI's own session cost total
// A resumed session holds earlier runs too, so only lines inside the run's
// time window count, and a call that ended before the run started is the
// answer to the previous run.

import { redactSecrets } from "@/agents/memory-trust"
import { redactSourcesRead } from "@/situations/sources/redact"
import type { FlowCall, FlowTool } from "./types"

/** The start of a tool's input. The log is the CLI's own and unredacted, so
 *  this leaves out what trace steps leave out, and credentials. Redacted
 *  before the final cut, so a credential on the cut is not half shown. */
function inputPreview(input: unknown): string {
  return redactSecrets(redactSourcesRead(JSON.stringify(input ?? null)).slice(0, 4000)).slice(0, 160)
}

/** Lines this far outside the run row's start and end still count: the
 *  row's times are taken by the daemon, the log's by the CLI. */
export const WINDOW_SLACK_MS = 3000

export interface RunWindow {
  startedAt: number
  finishedAt: number | null
}

export interface ClaudeLogRun {
  calls: FlowCall[]
  tools: FlowTool[]
  /** The api-request-shape of the run's first request, when logged. */
  shape: { system?: Array<{ text?: string }>; tools?: unknown[] } | null
  /** The first user message's text inside the window. */
  firstUserText: string | null
  /** The CLI's last session cost total, USD. */
  cliCostUsd: number | null
  /** Calls whose request went out after the run row closed: real spend
   *  the run row does not count (the CLI went on after its result). */
  after: FlowCall[]
  /** Whether any api-request falls in the window. */
  hasRequests: boolean
}

type Line = Record<string, any>

const at = (s: unknown): number => (typeof s === "string" ? Date.parse(s) : NaN)

export function parseLines(text: string): Line[] {
  const out: Line[] = []
  for (const l of text.split("\n")) {
    if (!l.trim()) continue
    try { out.push(JSON.parse(l)) } catch { /* a half-written last line */ }
  }
  return out
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content
  if (!Array.isArray(content)) return ""
  return content.map((c) => (c && typeof c === "object" && typeof c.text === "string" ? c.text : "")).join("")
}

/** `now` closes the window of a run still working (finishedAt null), so
 *  the live Flow tab grows with each call. */
export function readClaudeRun(lines: Line[], run: RunWindow, now = Date.now()): ClaudeLogRun {
  const lo = run.startedAt - WINDOW_SLACK_MS
  const hi = (run.finishedAt ?? Math.max(now, run.startedAt)) + WINDOW_SLACK_MS
  const inWindow = (r: Line) => { const t = at(r.timestamp); return t >= lo && t <= hi }

  const shapes = new Map<string, Line>()
  const requestTimes: number[] = []
  let firstRequest: Line | null = null
  const calls = new Map<string, FlowCall>()
  const tools = new Map<string, FlowTool>()
  let firstUserText: string | null = null
  let cliCostUsd: number | null = null

  for (const r of lines) {
    if (r.type === "api-request-shape" && typeof r.shapeHash === "string") shapes.set(r.shapeHash, r)
    if (r.type === "cost-state" && typeof r.totalCostUSD === "number") cliCostUsd = r.totalCostUSD
    if (!inWindow(r)) continue
    const t = at(r.timestamp)
    if (r.type === "api-request") {
      requestTimes.push(t)
      firstRequest ??= r
    } else if (r.type === "assistant" && !r.isSidechain && r.message?.id) {
      const m = r.message
      const u = m.usage ?? {}
      calls.set(m.id, {
        id: m.id,
        model: m.model ?? null,
        start: null,
        end: t,
        tokens: {
          input: u.input_tokens ?? 0,
          output: u.output_tokens ?? 0,
          cacheRead: u.cache_read_input_tokens ?? 0,
          cacheWrite: u.cache_creation_input_tokens ?? 0,
          thinking: u.output_tokens_details?.thinking_tokens ?? 0,
        },
      })
      for (const c of Array.isArray(m.content) ? m.content : []) {
        if (c?.type !== "tool_use" || tools.has(c.id)) continue
        tools.set(c.id, {
          id: c.id, name: String(c.name), callId: m.id, start: t, end: null,
          resultChars: null, error: false, input: inputPreview(c.input),
        })
      }
    } else if (r.type === "user" && !r.isSidechain) {
      const content = r.message?.content
      if (firstUserText === null) firstUserText = textOf(content)
      for (const c of Array.isArray(content) ? content : []) {
        if (c?.type !== "tool_result") continue
        const tool = tools.get(c.tool_use_id)
        if (!tool) continue
        const body = c.content
        tool.end = t
        tool.resultChars = (typeof body === "string" ? body : JSON.stringify(body ?? "")).length
        tool.error = c.is_error === true
      }
    }
  }

  requestTimes.sort((a, b) => a - b)
  const kept: FlowCall[] = []
  const after: FlowCall[] = []
  for (const c of calls.values()) {
    if (c.end < run.startedAt) continue
    let start: number | null = null
    for (const t of requestTimes) if (t <= c.end) start = t
    const call = { ...c, start }
    if (start != null && run.finishedAt != null && start > run.finishedAt) after.push(call)
    else kept.push(call)
  }
  const keptIds = new Set(kept.map((c) => c.id))
  const shape = firstRequest ? shapes.get(firstRequest.shapeHash)?.shape ?? null : null
  return {
    calls: kept,
    tools: [...tools.values()].filter((t) => keptIds.has(t.callId)),
    shape,
    firstUserText,
    cliCostUsd,
    after,
    hasRequests: requestTimes.length > 0,
  }
}

/** Sum of the calls' tokens. */
export function sumCalls(calls: readonly FlowCall[]) {
  const s = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }
  for (const c of calls) {
    s.input += c.tokens.input
    s.output += c.tokens.output
    s.cacheRead += c.tokens.cacheRead
    s.cacheWrite += c.tokens.cacheWrite
  }
  return s
}
