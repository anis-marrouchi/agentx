import { Command } from "commander"
import chalk from "chalk"
import { existsSync } from "fs"
import { resolve } from "path"
import Database from "better-sqlite3"
import { loadDaemonConfig } from "@/daemon/config"
import { checkRow, REDO_LIMIT, type RowCheck } from "@/agents/routing-check"

// --- agentx routing ---
//
// Read-only view of the job → model table (decisions.routing.jobModels,
// #2012): whether each row still pays for itself (#2891). It never
// changes config; turning a row off is setting its `off`.

export const routing = new Command()
  .name("routing")
  .description("check the job → model rows (decisions.routing.jobModels)")

const pct = (x: number | null) => (x === null ? "-" : `${Math.round(x * 100)}%`)
const usd = (x: number | null | undefined) => (x === null || x === undefined ? "-" : `$${x.toFixed(3)}`)
const k = (n: number) => `${Math.round(n / 1000)}k`

function print(c: RowCheck): void {
  const colour = c.verdict === "keep" ? chalk.green : c.verdict === "turn off" ? chalk.red : chalk.yellow
  console.log(`${colour(c.verdict.padEnd(12))} ${c.row}`)
  console.log(chalk.dim(`  since ${new Date(c.from).toISOString().slice(0, 16)}Z: ${c.after.runs} runs, ${c.routed}/${c.fresh} fresh on the row's model (${pct(c.appliedShare)}), failed ${pct(c.failRate)}, redos ${c.redos} (${pct(c.redoRate)})`))
  const b = c.before
  console.log(chalk.dim(`  per run: ${usd(c.after.usdPerRun)}, median ${k(c.after.medianTokens)} tokens` + (b ? `; before: ${usd(b.usdPerRun)}, median ${k(b.medianTokens)} tokens (${b.runs} runs)` : "; no `since` on the row, so no before")))
  const kinds = Object.entries(c.redoKinds).sort((a, b) => b[1] - a[1]).map(([kind, n]) => `${kind} ×${n}`)
  if (kinds.length) console.log(chalk.dim(`  redos were: ${kinds.join(", ")}`))
  if (c.handOvers) console.log(chalk.dim(`  hand-overs to a full run (lean job wakes, not redos): ${c.handOvers} (${pct(c.handOverRate)})`))
  console.log(chalk.dim(`  ${c.why}`))
}

routing
  .command("check")
  .description(`per row: share applied, dollars per run before/after \`since\`, failures, redos (> ${pct(REDO_LIMIT)} flags it off)`)
  .option("--cwd <cwd>", "working directory", process.cwd())
  .option("--days <n>", "span for a row with no `since`", "7")
  .option("--json", "emit JSON")
  .action((opts) => {
    const cwd = resolve(opts.cwd)
    const rows = loadDaemonConfig(resolve(cwd, "agentx.json")).decisions.routing.jobModels
    if (!rows.length) {
      console.log(chalk.dim("  No rows in decisions.routing.jobModels: every job runs on its agent's model."))
      return
    }
    const path = resolve(cwd, ".agentx/db.sqlite")
    if (!existsSync(path)) {
      console.log(chalk.red(`  No SQLite at ${path}`))
      process.exit(1)
    }
    const db = new Database(path, { readonly: true })
    try {
      const checks = rows.map((r) => checkRow(db, r, Date.now(), Number(opts.days) || 7))
      if (opts.json) console.log(JSON.stringify(checks, null, 2))
      else checks.forEach(print)
    } finally {
      db.close()
    }
  })
