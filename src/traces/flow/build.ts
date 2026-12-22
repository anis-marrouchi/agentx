// --- Build one run's flow from what is already recorded (#3138) ---
//
// The one adapter behind `agentx trace flow`, the trace.flow action and the
// Hub's Flow tab. Reads only: the run row, its steps and the Claude Code
// log. Every box names its source; measured numbers and estimates are told
// apart (prompt blocks, per-call cost).

import { homedir } from "os"
import { CACHE_AWARE_PRICING, getModelFamily, isClaudeModel } from "@/daemon/token-tracker"
import type { TraceRecord, TraceStepRecord } from "@/storage/traces"
import { sumCalls, type ClaudeLogRun } from "./claude-log"
import { findClaudeLog, type FoundLog } from "./find-log"
import { promptBlocks } from "./prompt-blocks"
import type { FlowBox, FlowCheck, FlowRun, RunFlow } from "./types"

export function flowRun(t: TraceRecord): FlowRun {
  return {
    taskId: t.taskId, agentId: t.agentId, channel: t.channel, chatId: t.chatId, model: t.model, status: t.status,
    startedAt: t.startedAt, finishedAt: t.finishedAt, durationMs: t.durationMs,
    tokens: { input: t.inputTokens ?? 0, output: t.outputTokens ?? 0, cacheRead: t.cacheReadTokens ?? 0, cacheWrite: t.cacheCreateTokens ?? 0 },
    costUsd: t.costUsd, numTurns: t.numTurns, resumed: t.resumed, wakeKind: t.wakeKind, startTokens: t.startTokens,
  }
}

/** List price of a call's tokens, USD; 0 for a model the table does not price. */
function listPrice(model: string | null, t: { input: number; output: number; cacheRead: number; cacheWrite: number }): number {
  if (!model || !isClaudeModel(model)) return 0
  const p = CACHE_AWARE_PRICING[getModelFamily(model)]
  return (t.input * p.input + t.output * p.output + t.cacheRead * p.cacheRead + t.cacheWrite * p.cacheCreate) / 1e6
}

/** The flow of a run whose log was read (or not found: then gaps say why). */
export function buildFlow(run: FlowRun, steps: readonly TraceStepRecord[], found: Pick<FoundLog, "path" | "matchedBy" | "candidates"> & { log: ClaudeLogRun } | null, home = homedir()): RunFlow {
  const flow: RunFlow = { run, boxes: [], checks: [], gaps: [] }
  flow.boxes.push({
    kind: "trigger", title: `Woken by ${run.wakeKind || run.channel || "a message"}`,
    detail: run.chatId ?? undefined, start: run.startedAt, source: "task_traces channel and wake_kind",
  })
  if (!found) {
    flow.gaps.push(run.model && !isClaudeModel(run.model)
      ? `Calls of ${run.model} runs are not drawn yet; only the run's totals are known.`
      : "No Claude Code log was found for this run, so its calls cannot be drawn.")
    return flow
  }
  const { log } = found
  flow.source = { log: found.path.startsWith(home) ? "~" + found.path.slice(home.length) : found.path, matchedBy: found.matchedBy }
  if (found.matchedBy === "window") {
    flow.gaps.push(found.candidates > 1
      ? `The run has no session id; ${found.candidates} sessions of this workspace ran at that time and the one whose calls add up closest was kept.`
      : "The run has no session id; its log was found by workspace and time.")
  }

  if (log.after.length) {
    const t = sumCalls(log.after)
    flow.gaps.push(`${log.after.length} call${log.after.length > 1 ? "s" : ""} went out after the run ended (${t.input + t.cacheRead + t.cacheWrite} tokens in, ${t.output} out); the run row does not count them, so neither does this flow.`)
  }

  // Per-call cost: the run's own cost split by each call's list price.
  const prices = log.calls.map((c) => listPrice(c.model ?? run.model, c.tokens))
  const listTotal = prices.reduce((a, b) => a + b, 0)
  const runCost = run.costUsd ?? listTotal

  const first = log.calls[0]?.tokens
  const promptTokens = first ? first.input + first.cacheRead + first.cacheWrite : 0
  flow.boxes.push({
    kind: "prompt", title: "Prompt sent on call 1",
    tokens: { prompt: promptTokens, cacheRead: first?.cacheRead ?? 0, cacheWrite: first?.cacheWrite ?? 0 },
    blocks: promptBlocks(log, promptTokens),
    source: "Call 1's usage (measured); split into blocks by size (estimate)",
  })

  let costliest: FlowBox | null = null
  log.calls.forEach((c, i) => {
    const box: FlowBox = {
      kind: "call", title: `Model call ${i + 1}`, start: c.start, end: c.end,
      ms: c.start != null ? c.end - c.start : null, tokens: c.tokens,
      cost: listTotal > 0 ? (runCost * prices[i]) / listTotal : undefined,
      source: `Tokens: Claude Code log usage, message …${c.id.slice(-8)} (measured). Cost: ${run.costUsd != null ? "the run's cost split by each call's list price" : "list price, the run has no cost yet"} (estimate)`,
    }
    flow.boxes.push(box)
    if (box.cost != null && (!costliest || box.cost > (costliest.cost ?? 0))) costliest = box
    for (const t of log.tools.filter((x) => x.callId === c.id)) {
      flow.boxes.push({
        kind: "tool", title: t.name, detail: t.input, start: t.start, end: t.end,
        ms: t.end != null ? t.end - t.start : null, resultChars: t.resultChars, error: t.error,
        source: "tool_use to tool_result times in the Claude Code log",
      })
    }
  })
  if (costliest && log.calls.length > 1) (costliest as FlowBox).costliest = true
  const last = log.calls[log.calls.length - 1]
  if (last) flow.boxes.push({ kind: "reply", title: "Reply", end: run.finishedAt, tokens: { output: last.tokens.output }, source: "Last call and task_traces final response" })

  flow.checks.push(...flowChecks(run, steps, log))
  return flow
}

/** The accuracy checks: what the diagram adds up to against what AgentX recorded. */
export function flowChecks(run: FlowRun, steps: readonly TraceStepRecord[], log: ClaudeLogRun): FlowCheck[] {
  const s = sumCalls(log.calls)
  const diff = {
    input: s.input - run.tokens.input, output: s.output - run.tokens.output,
    cacheRead: s.cacheRead - run.tokens.cacheRead, cacheWrite: s.cacheWrite - run.tokens.cacheWrite,
  }
  const checks: FlowCheck[] = [{ name: "Sum of calls equals the run's tokens", ok: Object.values(diff).every((v) => v === 0), detail: diff }]
  const loggedTools = steps.filter((x) => x.name === "tool_use").length
  checks.push({ name: "Tool calls in the log equal the run's tool steps", ok: loggedTools === log.tools.length, detail: { steps: loggedTools, log: log.tools.length } })
  // The CLI's cost total is per session: it equals the run only on a fresh one.
  if (log.cliCostUsd != null && run.resumed === false && run.costUsd != null) {
    checks.push({ name: "Run cost equals the Claude Code session total", ok: Math.abs(log.cliCostUsd - run.costUsd) < 1e-6, detail: { cli: log.cliCostUsd, run: run.costUsd } })
  }
  return checks
}

/** Read a run's flow: find its log, then build. `workspaceOf` maps an agent to its folder. */
export function readRunFlow(trace: TraceRecord, steps: readonly TraceStepRecord[], workspaceOf: (agentId: string) => string | null | undefined, home = homedir()): RunFlow {
  const run = flowRun(trace)
  const claude = !run.model || isClaudeModel(run.model)
  const found = claude ? findClaudeLog({ home, workspace: workspaceOf(run.agentId), sessionId: trace.finalSessionId ?? trace.resumeSessionId, run }) : null
  return buildFlow(run, steps, found, home)
}
