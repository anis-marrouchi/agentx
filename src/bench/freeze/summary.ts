// --- Benchmark freeze: the public summary (#3138) ---
//
// What can be posted on a public issue: token, call and time figures per
// group. No spend, no run ids, no message text (the repo is public; cases
// point at real client work and stay on the machine).

import type { Baseline } from "./freeze"
import type { Spread } from "./stats"

const k = (n: number | null) => (n == null ? "–" : n >= 1_000_000 ? `${(n / 1_000_000).toFixed(2)}M` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n))
const mins = (ms: number | null) => (ms == null ? "–" : ms < 60_000 ? `${Math.round(ms / 1000)}s` : `${(ms / 60_000).toFixed(1)}m`)
const pair = (s: Spread, f: (n: number | null) => string = k) => `${f(s.p50)} / ${f(s.p90)}`
const ratio = (s: Spread) => (s.p50 && s.p90 != null ? `${(s.p90 / s.p50).toFixed(1)}×` : "–")

export function summaryMarkdown(b: Baseline): string {
  const lines: string[] = []
  lines.push(`### Benchmark ${b.label}: frozen baseline`)
  lines.push("")
  lines.push(`Window ${b.window.since.slice(0, 10)} to ${b.window.until.slice(0, 10)} (end not included), frozen ${b.frozenAt.slice(0, 16).replace("T", " ")}Z. Source: \`task_traces\` (finished Claude runs with tokens) and the Claude Code logs, read only.`)
  lines.push("")
  lines.push(`- **${b.totals.runs} runs** in **${b.totals.groups} groups** (agent × trigger × fresh/resumed); **${b.totals.groupsWithEnough} groups** have ${b.selection.minRuns} runs or more and get cases.`)
  const noLog = b.accuracy.rejected.filter((r) => !r.why.startsWith("sums differ")).length
  lines.push(`- **${b.accuracy.cases} cases frozen** of ${b.accuracy.casesWanted} wanted (${b.selection.perGroup} per group, smallest to largest). Every case's calls add up exactly to its run row. Of ${b.accuracy.tried} runs tried, ${b.accuracy.rejected.length - noLog} did not add up and ${noLog} had no log; each was set aside and its neighbour taken.`)
  lines.push(`- All runs, median / p90: call-1 prompt ${pair(b.totals.startTokens)} tokens · input side ${pair(b.totals.inputSide)} · output ${pair(b.totals.output)} · turns ${pair(b.totals.turns, (n) => (n == null ? "–" : String(n)))} · time ${pair(b.totals.ms, mins)}.`)
  lines.push("")
  lines.push(`**Groups with cases** (median / p90; "spread" = p90 ÷ median of input-side tokens):`)
  lines.push("")
  lines.push("| Group | Runs | Call-1 prompt | Input side | Spread | Output | Turns | Time |")
  lines.push("|---|---:|---:|---:|---:|---:|---:|---:|")
  for (const g of b.groups.filter((x) => x.enough)) {
    lines.push(`| ${g.key} | ${g.runs} | ${pair(g.startTokens)} | ${pair(g.inputSide)} | ${ratio(g.inputSide)} | ${pair(g.output)} | ${pair(g.turns, (n) => (n == null ? "–" : String(n)))} | ${pair(g.ms, mins)} |`)
  }
  if (b.groups.some((g) => g.enough && g.runs > 0 && g.startTokens.n === 0)) {
    lines.push("")
    lines.push("Call-1 prompt shows – where AgentX did not record `start_tokens` for any run of the group (today, resumed runs).")
  }
  const thin = b.groups.filter((x) => !x.enough)
  if (thin.length) {
    lines.push("")
    lines.push(`${thin.length} more groups have fewer than ${b.selection.minRuns} runs (${thin.reduce((n, g) => n + g.runs, 0)} runs together): described in the baseline, no cases, "not enough cases" for any verdict.`)
  }
  if (b.blocks.length) {
    lines.push("")
    lines.push("**What fills the call-1 prompt** over the cases (estimated tokens, median / p90; sizes measured in characters, the measured prompt split by size):")
    lines.push("")
    lines.push("| Block | Cases | Tokens |")
    lines.push("|---|---:|---:|")
    for (const x of b.blocks) lines.push(`| ${x.name} | ${x.cases} | ${k(x.p50Tokens)} / ${k(x.p90Tokens)} |`)
  }
  lines.push("")
  lines.push(`Case list sha256 \`${b.casesSha256.slice(0, 16)}…\`. The baseline and the case list stay on the Mac under \`.agentx/bench/${b.label}/\` (not in git): the cases point at real runs. Spend is left out of this public note on purpose.`)
  return lines.join("\n")
}
