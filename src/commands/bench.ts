// --- agentx bench (#3138) ---
//
//   agentx bench freeze <label> --since <date> --until <date>
//          [--per-group 5] [--min-runs 20] [--out .agentx/bench] [--force]
//          [--summary]
//
// Freezes a window's runs as a named baseline: per-group figures and a fixed
// case list that later benchmark phases replay. Reads the db (read-only) and
// the Claude Code logs; writes only <out>/<label>/baseline.json and cases.json.

import { Command } from "commander"
import chalk from "chalk"
import Database from "better-sqlite3"
import { existsSync } from "fs"
import { resolve } from "path"
import { freezeBaseline, writeFrozen } from "@/bench/freeze/freeze"
import { summaryMarkdown } from "@/bench/freeze/summary"
import { workspaceResolver } from "./trace-flow"

/** A date (2026-12-02), a full ISO time, or epoch ms. */
export function parseWhen(input: string): number {
  if (/^\d{12,}$/.test(input)) return Number(input)
  const t = Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(input) ? `${input}T00:00:00Z` : input)
  if (Number.isNaN(t)) throw new Error(`not a date: ${input}`)
  return t
}

export const bench = new Command()
  .name("bench")
  .description("benchmark baselines: freeze a window's runs as fixed numbers and cases")

bench
  .command("freeze <label>")
  .description("freeze a window's runs as a baseline: per-group figures and a fixed case list, each case proven against its run row")
  .requiredOption("--since <date>", "window start, UTC date or ISO time (included)")
  .requiredOption("--until <date>", "window end, UTC date or ISO time (not included)")
  .option("--per-group <n>", "cases per group", "5")
  .option("--min-runs <n>", "runs a group needs before it gets cases", "20")
  .option("--cwd <cwd>", "working directory (holds agentx.json)", process.cwd())
  .option("--path <path>", "db path relative to cwd", ".agentx/db.sqlite")
  .option("--out <dir>", "where baselines are kept, relative to cwd", ".agentx/bench")
  .option("--force", "overwrite a label that is already frozen")
  .option("--summary", "print the public summary (markdown: tokens, calls, time; no spend, no run ids)")
  .action((label: string, opts) => {
    if (!/^[a-z0-9][a-z0-9._-]*$/i.test(label)) { console.error(chalk.red("  A label is letters, digits, dot, dash or underscore.")); process.exit(1) }
    const cwd = resolve(opts.cwd)
    const dbPath = resolve(cwd, opts.path)
    if (!existsSync(dbPath)) { console.error(chalk.red(`  No db at ${dbPath}`)); process.exit(1) }
    const since = parseWhen(opts.since)
    const until = parseWhen(opts.until)
    if (until <= since) { console.error(chalk.red("  --until must be after --since.")); process.exit(1) }
    const db = new Database(dbPath, { readonly: true })
    const started = Date.now()
    const frozen = freezeBaseline(db, {
      label, since, until,
      perGroup: Math.max(1, Number(opts.perGroup) || 5),
      minRuns: Math.max(2, Number(opts.minRuns) || 20),
      workspaceOf: workspaceResolver(cwd),
      onCase: (done, total) => { if (done % 25 === 0 || done === total) console.error(chalk.dim(`  ${done}/${total} cases read`)) },
    })
    db.close()
    const files = writeFrozen(resolve(cwd, opts.out, label), frozen, !!opts.force)
    const b = frozen.baseline
    console.error(chalk.bold(`Froze ${label}`) + chalk.dim(` in ${Math.round((Date.now() - started) / 1000)}s`))
    console.error(`  ${b.totals.runs} runs · ${b.totals.groups} groups · ${b.totals.groupsWithEnough} with cases · ${b.accuracy.cases}/${b.accuracy.casesWanted} cases, all exact`)
    console.error(chalk.dim(`  ${files.baseline}\n  ${files.cases}`))
    if (opts.summary) console.log(summaryMarkdown(b))
  })
