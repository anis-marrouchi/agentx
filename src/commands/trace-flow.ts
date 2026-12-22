// --- agentx trace flow (#3138) ---
//
//   agentx trace flow <taskId> [--json]       one run as a flow: trigger,
//                                             prompt, model calls and their
//                                             tools, reply; tokens, time and
//                                             cost per box, and the checks
//   agentx trace flow --check [--since 7d]    how many of the newest runs
//          [--limit 100] [--agent <id>]       add up exactly to their run row
//
// Reads only: the db (read-only handle) and the agents' Claude Code logs.

import type { Command } from "commander"
import chalk from "chalk"
import type Database from "better-sqlite3"
import { existsSync, readFileSync } from "fs"
import { resolve } from "path"
import { getTrace } from "@/storage/traces"
import { readRunFlow } from "@/traces/flow/build"
import { checkFlows } from "@/traces/flow/check"
import type { FlowBox, RunFlow } from "@/traces/flow/types"

/** An agent's workspace folder from agentx.json (agents as a map or a list). */
export function workspaceResolver(cwd: string): (agentId: string) => string | null {
  const path = resolve(cwd, "agentx.json")
  let agents: unknown = null
  try { if (existsSync(path)) agents = JSON.parse(readFileSync(path, "utf8")).agents } catch { /* no config: no workspaces */ }
  return (id) => {
    const def = Array.isArray(agents)
      ? agents.find((a) => a && a.id === id)
      : agents && typeof agents === "object" ? (agents as Record<string, any>)[id] : null
    return typeof def?.workspace === "string" ? resolve(cwd, def.workspace) : null
  }
}

const k = (n: number | null | undefined) => (n == null ? "–" : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n))
const secs = (ms: number | null | undefined) => (ms == null ? "" : ms < 60_000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s`)

function boxLine(b: FlowBox): string {
  const t = b.tokens ?? {}
  const nums = b.kind === "call"
    ? `in ${k(t.input)} · cache read ${k(t.cacheRead)} · cache write ${k(t.cacheWrite)} · out ${k(t.output)}${b.cost != null ? ` · ~$${b.cost.toFixed(4)}` : ""}`
    : b.kind === "prompt" ? `${k(t.prompt)} tokens`
    : b.kind === "tool" ? `result ${k(b.resultChars)} chars${b.error ? chalk.red(" · error") : ""}`
    : b.kind === "reply" ? `out ${k(t.output)}` : ""
  const pad = b.kind === "tool" ? "      " : "  "
  return `${pad}${chalk.dim(b.kind.padEnd(7))} ${chalk.bold(b.title)}${b.costliest ? chalk.yellow(" (costliest)") : ""}  ${nums}  ${chalk.dim(secs(b.ms))}`
}

export function printFlow(f: RunFlow, opts: { sources?: boolean } = {}): void {
  const r = f.run
  console.log(chalk.bold(`Flow of run ${r.taskId}`) + chalk.dim(`  ${r.agentId} · ${r.model ?? "?"} · ${secs(r.durationMs)} · ${r.costUsd != null ? `$${r.costUsd.toFixed(3)}` : "no cost"}`))
  for (const b of f.boxes) {
    console.log(boxLine(b))
    if (opts.sources) console.log(chalk.dim(`${b.kind === "tool" ? "              " : "          "}source: ${b.source}`))
    for (const x of b.blocks ?? []) console.log(chalk.dim(`            ${x.name.padEnd(36)} ${k(x.chars).padStart(7)} chars  ~${k(x.estTokens)} tokens`))
  }
  console.log(chalk.bold("\n  Checks"))
  for (const c of f.checks) console.log(`  ${c.ok ? chalk.green("match ") : chalk.red("differ")} ${c.name} ${chalk.dim(JSON.stringify(c.detail))}`)
  for (const g of f.gaps) console.log(chalk.yellow(`  gap    ${g}`))
  if (f.source) console.log(chalk.dim(`\n  Log: ${f.source.log} (found by ${f.source.matchedBy})`))
  if (f.boxes.some((b) => b.cost != null)) console.log(chalk.dim(`  ~$ is an estimate: the run's cost split by each call's list price.${opts.sources ? "" : " --sources shows where each number comes from."}`))
}

export function registerTraceFlow(trace: Command, deps: { openReadOnly: (o: { cwd?: string; path?: string }) => Database.Database; parseSince: (s: string | undefined) => number | undefined }): void {
  trace
    .command("flow [taskId]")
    .description("draw one run as a flow with tokens, time and cost per step; --check proves the sums")
    .option("--cwd <cwd>", "working directory (holds agentx.json)", process.cwd())
    .option("--path <path>", "db path relative to cwd", ".agentx/db.sqlite")
    .option("--json", "emit JSON")
    .option("--sources", "show where each box's numbers come from")
    .option("--check", "check the newest runs add up exactly to their run row")
    .option("--since <since>", "with --check: from when (7d, 24h, ms epoch)", "7d")
    .option("--limit <n>", "with --check: how many runs, newest first", "100")
    .option("--agent <id>", "with --check: one agent's runs only")
    .action((taskId: string | undefined, opts) => {
      const db = deps.openReadOnly(opts)
      const workspaceOf = workspaceResolver(resolve(opts.cwd))
      if (opts.check) {
        const report = checkFlows(db, { since: deps.parseSince(opts.since)!, limit: Math.max(1, Number(opts.limit) || 100), workspaceOf, agentId: opts.agent })
        if (opts.json) { console.log(JSON.stringify(report, null, 2)); return }
        console.log(chalk.bold(`Flow check since ${new Date(report.since).toISOString()}`))
        console.log(`  ${report.runs} runs read · ${report.matched} with a log (${report.bySession} by session id) · ${chalk.bold(`${report.exact} add up exactly`)}`)
        for (const m of report.misses.slice(0, 20)) console.log(chalk.dim(`  ${m.taskId} ${m.agentId}: ${m.why}`))
        if (report.exact !== report.runs) process.exitCode = 1
        return
      }
      if (!taskId) { console.log(chalk.red("  Give a run id, or --check.")); process.exit(1) }
      const rec = getTrace(db, taskId)
      if (!rec) { console.log(chalk.red(`  No trace at ${taskId}`)); process.exit(1) }
      const flow = readRunFlow(rec.task, rec.steps, workspaceOf)
      if (opts.json) console.log(JSON.stringify(flow, null, 2))
      else printFlow(flow, { sources: !!opts.sources })
    })
}
