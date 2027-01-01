import { Command } from "commander"
import chalk from "chalk"
import type Database from "better-sqlite3"
import { openDb } from "@/storage/sqlite"
import { busyHoursOf, busyInWords } from "@/requests/busy"
import { minutesInWords, type Range } from "@/requests/label-estimates"
import { undoRules } from "@/requests/label-store"
import { acceptProposals, estimateReport, keptInWords, learn, narrowShare, percent, ruleInWords } from "@/requests/label-learning"

// --- agentx requests learn | estimates (#3342) ---
//
// learn      what the nightly run does: label old work, measure which labels
//            tell the time best, and propose merges and splits. The agent
//            that runs it accepts the ones that make sense.
// estimates  the weekly report: per agent, how long its work took and how
//            good the estimates were.

const DAY = 86_400_000

function db(): Database.Database | null {
  const d = openDb({ quiet: true })
  if (d && d.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'requests'").get()) return d
  console.error(chalk.red("  no requests here: run it from the folder that holds agentx.json"))
  process.exitCode = 1
  return null
}

const share = (d: Database.Database, now: number, days: number) => {
  const s = narrowShare(d, now - days * DAY)
  return s.all ? `${percent(s.narrow / s.all)} (${s.narrow} of ${s.all})` : "no new work"
}

export const learnCommand = new Command("learn")
  .description("learn from finished work: label it, measure which labels tell the time best, and propose labels to merge or split")
  .option("--accept <key,...>", "apply these proposals")
  .option("--undo <agent>", "take back the last merges and splits of this agent")
  .option("--json", "machine-readable output")
  .action((opts: { accept?: string; undo?: string; json?: boolean }) => {
    const d = db()
    if (!d) return
    const now = Date.now()
    if (opts.undo) {
      if (undoRules(d, opts.undo)) console.log(chalk.green(`  ✓ the last merges and splits of ${opts.undo} are taken back`))
      else { console.error(chalk.red(`  nothing to take back for ${opts.undo}`)); process.exitCode = 1 }
      return
    }
    if (opts.accept) {
      const out = acceptProposals(d, opts.accept.split(",").map((k) => k.trim()).filter(Boolean), now)
      for (const p of out.accepted) console.log(chalk.green(`  ✓ ${p.agentId}: ${ruleInWords(p.rule)}`))
      for (const k of out.unknown) { console.error(chalk.red(`  no proposal "${k}": run agentx requests learn to see them`)); process.exitCode = 1 }
      return
    }
    const out = learn(d, now)
    if (opts.json) { console.log(JSON.stringify({ ...out, narrow: narrowShare(d, now - DAY) }, null, 2)); return }
    console.log(`  ${out.recorded} finished jobs recorded, ${out.labelled} open ones labelled`)
    console.log(`  New work of the last day with an estimate narrower than its agent alone: ${share(d, now, 1)}`)
    for (const a of out.agents) {
      console.log(`\n  ${a.agentId} ${chalk.dim(`${a.finished} finished jobs${a.dropOrder.length ? `; labels dropped first to last: ${a.dropOrder.join(", ")}` : "; too few to learn from"}`)}`)
      for (const p of a.proposals) console.log(`    ${chalk.cyan(p.key)} ${ruleInWords(p.rule)} ${chalk.dim(`(${p.why})`)}`)
    }
    if (out.agents.some((a) => a.proposals.length)) console.log(chalk.dim("\n  Apply one with: agentx requests learn --accept <key>"))
  })

const off = (error: number | null) => (error === null ? "no estimate to compare" : `estimates off by ${percent(error)}`)
const range = (r: Range) => `typically ${minutesInWords(r.p50)}, slow ${minutesInWords(r.p90)}`

export const estimatesCommand = new Command("estimates")
  .description("how good the estimates are: per agent, how long its work took, what was on time and how far off the estimates were")
  .option("--days <n>", "days of finished work", "7")
  .option("--agent <id>", "one agent")
  .option("--json", "machine-readable output")
  .action((opts: { days: string; agent?: string; json?: boolean }) => {
    const days = Number(opts.days)
    if (!Number.isInteger(days) || days < 1 || days > 365) { console.error(chalk.red("  --days takes a whole number from 1 to 365")); process.exitCode = 1; return }
    const d = db()
    if (!d) return
    const now = Date.now()
    const agents = estimateReport(d, now, days, opts.agent)
    if (opts.json) { console.log(JSON.stringify({ days, narrow: narrowShare(d, now - days * DAY), agents }, null, 2)); return }
    console.log(`  New work of the last ${days} days with an estimate narrower than its agent alone: ${share(d, now, days)}`)
    if (!agents.length) console.log("  No finished work in these days.")
    for (const a of agents) {
      console.log(`\n  ${a.agentId} ${chalk.dim(`${a.jobs} finished, ${keptInWords(a.onTime)}; ${off(a.error)}${a.errorBefore === null ? "" : ` (${days} days before: ${percent(a.errorBefore)})`}`)}`)
      for (const c of a.combinations) {
        console.log(`    ${c.on}: ${c.jobs} jobs`)
        console.log(chalk.dim(`      work ${range(c.active)}; from ask to done ${range(c.elapsed)}; ${keptInWords(c.onTime)}; ${off(c.error)}`))
      }
      if (a.noEstimate) console.log(chalk.dim(`    ${a.noEstimate} had no estimate yet`))
      const busy = busyInWords(busyHoursOf(d, a.agentId, now))
      if (busy) console.log(chalk.dim(`    work comes in ${busy}`))
      for (const m of a.rules.merges) console.log(chalk.dim(`    learned: ${ruleInWords({ type: "merge", ...m })}`))
      for (const s of a.rules.splits) console.log(chalk.dim(`    learned: ${ruleInWords({ type: "split", ...s })}`))
    }
  })
