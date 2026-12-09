import { Command } from "commander"
import chalk from "chalk"
import { existsSync } from "fs"
import { findConfigPath } from "@/daemon/config-mutator"
import { openDb } from "@/storage/sqlite"
import { SideCallLog } from "@/usage/side-calls"

// agentx usage side-calls — tokens of the daemon's small bare calls (#3139)
export const sideCalls = new Command("side-calls")
  .description("tokens of the daemon's small model calls (classifier, checks, headlines), per day and site")
  .option("--days <n>", "how many days back", "1")
  .option("--json", "print the rows as JSON")
  .action((opts: { days?: string; json?: boolean }) => {
    // openDb creates the file: never in a folder that is not an install.
    if (!existsSync(findConfigPath())) { console.error(chalk.red("  no agentx.json here: run this from the install folder, the one that holds agentx.json")); process.exitCode = 1; return }
    const days = Number(opts.days)
    if (!Number.isFinite(days) || days <= 0) { console.error(chalk.red(`  --days must be a positive number, not "${opts.days}"`)); process.exitCode = 1; return }
    const db = openDb()
    if (!db) { process.exitCode = 1; return }
    const rows = new SideCallLog(db).summary(days)
    if (opts.json) { console.log(JSON.stringify(rows, null, 2)); return }
    console.log()
    if (rows.length === 0) { console.log(chalk.dim(`  No side calls recorded in the last ${days} day(s).`)); console.log(); return }
    const fmt = (n: number) => Math.round(n).toLocaleString()
    console.log(chalk.dim("  day         site             calls  failed  avg in   avg out  cache read   usd"))
    for (const r of rows) {
      const ok = Math.max(r.calls - r.failed, 1)
      console.log(`  ${r.day}  ${chalk.cyan(r.site.padEnd(15))} ${String(r.calls).padStart(6)}  ${String(r.failed).padStart(6)}  ${fmt(r.input / ok).padStart(7)}  ${fmt(r.output / ok).padStart(7)}  ${fmt(r.cacheRead).padStart(10)}  ${r.usd.toFixed(2).padStart(6)}`)
    }
    console.log()
  })
