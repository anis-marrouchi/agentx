import { Command } from "commander"
import chalk from "chalk"
import { loadDaemonConfig } from "@/daemon/config"
import { sideCalls } from "./usage-side-calls"

export const usage = new Command()
  .name("usage")
  .description("token usage analysis and reporting")

usage.addCommand(sideCalls)

// agentx usage — quick today summary
usage
  .command("today", { isDefault: true })
  .description("show today's token usage")
  .action(async () => {
    try {
      const config = loadDaemonConfig()
      const [host, port] = config.node.bind.split(":")
      const res = await fetch(`http://${host || "127.0.0.1"}:${port}/usage`, { signal: AbortSignal.timeout(3000) })
      const data = await res.json() as any

      console.log()
      console.log(chalk.bold(`  Token Usage (last 7 days)`))
      console.log()

      if (data.totalTasks === 0) {
        console.log(chalk.dim("  No tasks recorded yet"))
        console.log()
        return
      }

      const fmt = (n: number) => n.toLocaleString()

      console.log(`  Total: ${chalk.bold(fmt(data.totalTokens))} tokens across ${data.totalTasks} tasks`)
      console.log(`    Input:        ${fmt(data.totalInput)}`)
      console.log(`    Output:       ${fmt(data.totalOutput)}`)
      console.log(`    Cache read:   ${fmt(data.totalCacheRead)}`)
      console.log(`    Cache create: ${fmt(data.totalCacheCreate)}`)
      if (data.cacheHitRatio > 0) {
        console.log(`    Cache hit:    ${(data.cacheHitRatio * 100).toFixed(1)}%`)
      }
      if (data.totalErrors > 0) {
        console.log(`    Errors:       ${chalk.red(String(data.totalErrors))}`)
      }

      console.log()
      console.log(chalk.bold("  By Agent:"))
      const agents = Object.entries(data.byAgent || {}) as Array<[string, any]>
      agents.sort((a, b) => b[1].total - a[1].total)

      for (const [id, ag] of agents) {
        const total = fmt(ag.total || (ag.input + ag.output + ag.cacheRead + ag.cacheCreate))
        const avgMs = ag.avgDuration ? `${(ag.avgDuration / 1000).toFixed(1)}s avg` : ""
        console.log(`    ${chalk.cyan(id)}: ${total} tokens (${ag.tasks} tasks) ${chalk.dim(avgMs)}`)
      }
      console.log()
    } catch (e: any) {
      if (e.cause?.code === "ECONNREFUSED") {
        console.log(chalk.red("  Daemon not running. Start with: agentx daemon start"))
      } else {
        console.log(chalk.red(`  ${e.message}`))
      }
    }
  })

// agentx usage plan — the Claude plan windows the dispatch gate acts on
usage
  .command("plan")
  .description("show the Claude plan windows as Claude Code last reported them, and any hold on fresh sessions")
  .option("--lift", "lift the hold on fresh sessions now, without waiting for the reset time")
  .option("--account <name>", "with --lift: the Claude account whose holds to lift (default: the active one)")
  .option("--json", "raw JSON output")
  .action(async (opts) => {
    try {
      const config = loadDaemonConfig()
      const [host, port] = config.node.bind.split(":")
      const base = `http://${host || "127.0.0.1"}:${port}`
      const res = opts.lift
        ? await fetch(`${base}/usage/plan/lift${opts.account ? `?account=${encodeURIComponent(opts.account)}` : ""}`, { method: "POST", signal: AbortSignal.timeout(3000) })
        : await fetch(`${base}/usage/plan`, { signal: AbortSignal.timeout(3000) })
      if (!res.ok) throw new Error(`Daemon answered ${res.status}. It may be older than this command; restart it.`)
      const data = await res.json() as any
      if (opts.json) { console.log(JSON.stringify(data, null, 2)); return }
      const label = (w: string) => w.replace(/_/g, " ")

      console.log()
      if (opts.lift) {
        const names = (data.lifted as Array<{ window: string }>).map((s) => label(s.window))
        console.log(names.length
          ? `  Lifted the hold on: ${names.join(", ")}${data.account ? ` (account ${data.account})` : ""}. The next fresh session asks Claude again.`
          : chalk.dim("  No hold to lift."))
        console.log()
        return
      }

      const now: number = data.now
      const held = new Set((data.holds as Array<{ window: string }>).map((s) => s.window))
      console.log(chalk.bold("  Claude plan (as Claude Code last reported it)"))
      console.log()
      if (data.provider.length === 0) {
        console.log(chalk.dim("  No report yet. Claude Code reports on each turn; the list is empty after a daemon restart."))
      }
      for (const s of data.provider as Array<any>) {
        const status = s.usingOverage ? "extra usage" : s.status === "allowed_warning" ? "nearly full" : s.status
        const used = typeof s.utilization === "number" ? `${Math.round(s.utilization * 100)}% used` : ""
        const mins = Math.max(1, Math.round((s.resetsAt - now) / 60_000))
        const reset = !(s.resetsAt > now) ? ""
          : mins < 60 ? `resets in ${mins} min`
          : mins < 48 * 60 ? `resets in ${Math.round(mins / 60)} h`
          : `resets in ${Math.round(mins / 1440)} days`
        const hold = held.has(s.window) ? chalk.red("holding fresh sessions") : ""
        console.log(`  ${label(s.window).padEnd(18)} ${status.padEnd(12)} ${[used, reset, hold].filter(Boolean).join(", ")}`)
      }
      console.log()
      printPlanReading(data, now)
      const cap = (n?: number) => (n ? ` of ${n}` : "")
      console.log(`  Fresh sessions started: ${data.lastHour}${cap(data.maxPerHour)} in the last hour, ${data.last5h}${cap(data.maxPer5h)} in the last 5 hours`)
      if (held.size) console.log(chalk.dim("  To try again now: agentx usage plan --lift"))
      console.log()
    } catch (e: any) {
      if (e.cause?.code === "ECONNREFUSED") {
        console.log(chalk.red("  Daemon not running. Start with: agentx daemon start"))
      } else {
        console.log(chalk.red(`  ${e.message}`))
      }
    }
  })

function resetIn(resetsAt: number | undefined, now: number): string {
  if (!resetsAt || !(resetsAt > now)) return ""
  const mins = Math.max(1, Math.round((resetsAt - now) / 60_000))
  return mins < 60 ? `resets in ${mins} min` : mins < 48 * 60 ? `resets in ${Math.round(mins / 60)} h` : `resets in ${Math.round(mins / 1440)} days`
}

/** The usage reader's reading and the run classes it holds (#2161). */
function printPlanReading(data: any, now: number): void {
  const reader = data.reader
  if (!reader) return
  const label = (w: string) => w.replace(/_/g, " ")
  console.log(chalk.bold("  Claude plan use (read from Claude)"))
  console.log()
  if (!reader.enabled) {
    console.log(chalk.dim("  Off (session.planUsage.enabled is false)."))
  } else if (reader.reading) {
    const age = Math.max(0, Math.round((now - reader.reading.readAt) / 60_000))
    for (const w of reader.reading.windows as Array<any>) {
      console.log(`  ${label(w.window).padEnd(18)} ${`${Math.round(w.utilization * 100)}% used`.padEnd(12)} ${resetIn(w.resetsAt, now)}`)
    }
    console.log(chalk.dim(`  Read ${age} min ago.`))
  } else {
    console.log(chalk.dim("  No reading yet."))
  }
  if (reader.enabled && reader.lastError) console.log(chalk.yellow(`  Last read failed: ${reader.lastError.message}`))
  const held = (data.priority?.held ?? []) as Array<any>
  const cfg = data.priority?.config
  if (cfg && !cfg.enabled) console.log(chalk.dim("  Run priority is off (session.planPriority.enabled is false)."))
  else if (held.length) {
    for (const h of held) console.log(chalk.red(`  Holding ${h.priority} runs: ${label(h.window)} at ${h.usedPercent}% (limit ${h.thresholdPercent}%)`))
  } else console.log("  No run class is held. A person writing is never held.")
  console.log()
}

// `agentx usage serve` was removed — the same data now lives on the
// Wall's Cost page (/wall, Cost; /admin/cost sends there), so there's no
// second port to keep running.

// agentx usage report — run Python analyzer
usage
  .command("report")
  .description("run full session analysis (parses Claude Code JSONL files)")
  .option("--days <n>", "analyze last N days", "7")
  .action(async (opts) => {
    const { execSync } = await import("child_process")
    const { existsSync } = await import("fs")
    const { resolve } = await import("path")

    const scriptPath = resolve(process.cwd(), "scripts/token-report.py")
    if (!existsSync(scriptPath)) {
      console.log(chalk.red(`  Script not found: ${scriptPath}`))
      console.log(chalk.dim("  The token analyzer script should be at scripts/token-report.py"))
      return
    }

    console.log(chalk.dim("  Analyzing Claude Code sessions..."))
    try {
      execSync(`SINCE_DAYS=${opts.days} python3 "${scriptPath}"`, { stdio: "inherit" })
    } catch {
      console.log(chalk.red("  Analysis failed. Is Python 3 installed?"))
    }
  })

// agentx usage channels — cost per channel over fixed days, with a saved
// baseline to compare against. Reads the daily usage files; no daemon needed.
usage
  .command("channels")
  .description("cost per channel over a fixed range of days, next to a saved baseline")
  .requiredOption("--from <date>", "first day, YYYY-MM-DD")
  .requiredOption("--to <date>", "last day, YYYY-MM-DD")
  .option("--save <file>", "write this range's figures to a JSON file")
  .option("--baseline <file>", "a file written by --save, shown beside this range")
  .option("--json", "raw JSON output")
  .action(async (opts) => {
    const { readFileSync, writeFileSync, existsSync } = await import("fs")
    const { TokenTracker, usageDir: daemonUsageDir } = await import("@/daemon/token-tracker")
    const { channelCosts, costPerTask, emptyRangeReason } = await import("@/daemon/usage-channels")
    type Report = import("@/daemon/usage-channels").ChannelCostReport

    const isDay = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d))
    if (!isDay(opts.from) || !isDay(opts.to) || opts.from > opts.to) {
      console.log(chalk.red("  --from and --to must be YYYY-MM-DD, with --from not after --to"))
      process.exitCode = 1
      return
    }

    const usageDir = daemonUsageDir()
    const dirExists = existsSync(usageDir)
    const report: Report = dirExists
      ? channelCosts(new TokenTracker(usageDir, { create: false }), opts.from, opts.to)
      : { from: opts.from, to: opts.to, days: 0, channels: {}, total: { tasks: 0, input: 0, output: 0, cacheRead: 0, cacheCreate: 0, cost: 0 } }
    const empty = emptyRangeReason(report, usageDir, dirExists)
    if (empty) {
      // stderr, so --json output stays parseable; exit 1 so a script cannot read "no data" as "no usage".
      console.error(chalk.red(`  ${empty}`))
      process.exitCode = 1
      if (!dirExists) return
    }
    // An empty range is not a baseline: saving it would compare later ranges against zero.
    const save = opts.save && report.days > 0 ? opts.save : undefined
    if (save) writeFileSync(save, JSON.stringify(report, null, 2))
    else if (opts.save) console.error(chalk.yellow(`  Not saved to ${opts.save}: no day in this range has data.`))
    let baseline: typeof report | null = null
    if (opts.baseline) {
      try {
        baseline = JSON.parse(readFileSync(opts.baseline, "utf-8"))
      } catch (e: any) {
        console.log(chalk.red(`  Cannot read baseline ${opts.baseline}: ${e.message}`))
        process.exitCode = 1
        return
      }
    }
    if (opts.json) {
      console.log(JSON.stringify(baseline ? { baseline, current: report } : report, null, 2))
      return
    }

    const usd = (n: number | null) => (n === null ? "-" : `$${n.toFixed(n < 10 ? 3 : 2)}`)
    const mtok = (n: number) => `${(n / 1_000_000).toFixed(1)}M`
    console.log()
    console.log(chalk.bold(`  Cost per channel, ${report.from} to ${report.to} (${report.days} day(s) with data)`))
    if (baseline) console.log(chalk.dim(`  Baseline: ${baseline.from} to ${baseline.to} (${baseline.days} day(s) with data)`))
    console.log()
    const head = `  ${"channel".padEnd(14)} ${"tasks".padStart(6)} ${"cache read".padStart(11)} ${"cache write".padStart(11)} ${"output".padStart(8)} ${"cost".padStart(10)} ${"per task".padStart(9)}`
    console.log(chalk.dim(baseline ? `${head} ${"baseline".padStart(9)} ${"change".padStart(7)}` : head))
    const names = new Set([...Object.keys(report.channels), ...Object.keys(baseline?.channels || {})])
    const rows: Array<[string, typeof report.total | undefined, typeof report.total | undefined]> = [...names]
      .map((n): [string, typeof report.total | undefined, typeof report.total | undefined] => [n, report.channels[n], baseline?.channels[n]])
      .sort((a, b) => (b[1]?.cost || 0) - (a[1]?.cost || 0))
    rows.push(["TOTAL", report.total, baseline?.total])
    for (const [name, now, was] of rows) {
      const per = costPerTask(now)
      let line = `  ${name.padEnd(14)} ${String(now?.tasks || 0).padStart(6)} ${mtok(now?.cacheRead || 0).padStart(11)} ${mtok(now?.cacheCreate || 0).padStart(11)} ${mtok(now?.output || 0).padStart(8)} ${usd(now?.cost || 0).padStart(10)} ${usd(per).padStart(9)}`
      if (baseline) {
        const perWas = costPerTask(was)
        const change = per !== null && perWas ? `${(((per - perWas) / perWas) * 100).toFixed(0)}%` : "-"
        line += ` ${usd(perWas).padStart(9)} ${change.padStart(7)}`
      }
      console.log(line)
    }
    console.log()
    if (baseline) console.log(chalk.dim("  change = cost per task against the baseline; the two ranges do not have the same tasks."))
    if (save) console.log(chalk.dim(`  Saved ${save}`))
    console.log()
  })

// ---------------------------------------------------------------------------
// agentx usage surfaces — which CLI commands and dashboard pages get used
// ---------------------------------------------------------------------------
//
// The evidence side of the surface-reduction work. `usage today` answers
// "what did the agents cost"; this answers "which of the 46 commands and 16
// pages does anyone actually open". Reads straight from SQLite — no daemon
// needed, and it works on a node whose daemon is stopped.
//
// See docs/architecture/surface-reduction.md for the bar a surface must clear.
usage
  .command("surfaces")
  .description("which CLI commands and dashboard pages are actually used")
  .option("--days <n>", "window in days", "30")
  .option("--kind <kind>", "cli | page (default: both)")
  .option("--unused", "list registered surfaces with ZERO recorded use instead")
  .option("--json", "raw JSON output")
  .action(async (opts) => {
    const { listSurfaceUse } = await import("@/observability/surface-usage")
    const kind = opts.kind === "cli" || opts.kind === "page" ? opts.kind : undefined
    const rows = listSurfaceUse({ kind, sinceDays: Number(opts.days) || 30 })

    if (opts.unused) {
      const { buildProgram } = await import("@/program")
      const program = await buildProgram()
      const seen = new Set(rows.filter((r) => r.kind === "cli").map((r) => r.name))
      const registered: string[] = []
      const walk = (cmd: any, prefix: string) => {
        for (const sub of cmd.commands ?? []) {
          const name = prefix ? `${prefix} ${sub.name()}` : sub.name()
          registered.push(name)
          walk(sub, name)
        }
      }
      walk(program, "")
      const unused = registered.filter((c) => !seen.has(c)).sort()

      if (opts.json) {
        console.log(JSON.stringify({ windowDays: Number(opts.days) || 30, unused }, null, 2))
        return
      }
      console.log()
      console.log(chalk.bold(`  Never used in the last ${opts.days} days  (${unused.length}/${registered.length})`))
      console.log()
      for (const c of unused) console.log(`  ${chalk.dim("·")} ${c}`)
      console.log()
      console.log(chalk.dim("  Zero use is necessary but not sufficient to remove a surface —"))
      console.log(chalk.dim("  it must also fail the impact test. See docs/architecture/surface-reduction.md"))
      console.log()
      return
    }

    if (opts.json) {
      console.log(JSON.stringify(rows, null, 2))
      return
    }

    if (rows.length === 0) {
      console.log()
      console.log(chalk.dim(`  No surface usage recorded in the last ${opts.days} days.`))
      console.log(chalk.dim("  Counting starts once this build has been running for a while."))
      console.log()
      return
    }

    console.log()
    console.log(chalk.bold(`  Surface usage — last ${opts.days} days`))
    console.log()
    let lastKind = ""
    for (const r of rows) {
      if (r.kind !== lastKind) {
        console.log(chalk.dim(`  ${r.kind === "cli" ? "CLI commands" : "Dashboard pages"}`))
        lastKind = r.kind
      }
      const count = String(r.count).padStart(6)
      const days = chalk.dim(`${r.days}d`)
      console.log(`  ${chalk.cyan(count)}  ${r.name.padEnd(28)} ${days}`)
    }
    console.log()
    console.log(chalk.dim(`  ${rows.length} surface(s) with recorded use. See --unused for the rest.`))
    console.log()
  })

// agentx usage codex-trial — how the Codex trial's pull requests ended (#2891)
usage
  .command("codex-trial")
  .description("how the pull requests written by the Codex trial ended")
  .option("--list", "show each pull request")
  .option("--json", "raw JSON output")
  .action(async (opts) => {
    const { openDb } = await import("@/storage/sqlite")
    const { listCodexTrialPRs } = await import("@/quality/codex-trial-pr")
    const db = openDb()
    if (!db) {
      console.log(chalk.red("  Could not open .agentx/db.sqlite. Run this from your AgentX folder."))
      process.exitCode = 1
      return
    }
    const rows = listCodexTrialPRs(db)
    if (opts.json) {
      console.log(JSON.stringify(rows, null, 2))
      return
    }
    if (!rows.length) {
      console.log(chalk.dim("  No Codex trial pull requests yet."))
      return
    }
    const count = (o: string | null) => rows.filter((r) => r.outcome === o).length
    console.log(`  Codex trial: ${rows.length} pull request(s)`)
    console.log(`  merged clean ${count("merged-clean")}, fixed ${count("fixed")}, reverted ${count("reverted")}, blocked ${count("blocked")}, no result yet ${count(null)}`)
    if (opts.list) {
      for (const r of rows) console.log(`    ${r.repo}#${r.number}  ${r.agent}  ${r.outcome ?? "no result yet"}`)
    }
  })
