import { Command } from "commander"
import chalk from "chalk"
import { daemonBase } from "./daemon-http"
import { COORD_ACTIONS, type Explanation } from "@/coord/explain"

// --- agentx coord — coordination on request homes (#2150) ---
//
// `explain` asks the running daemon why an agent or a guest may or may not
// read, post, claim or complete on a home, rule by rule.

/** The explanation as lines for a terminal. */
export function explainLines(e: Explanation): string[] {
  const mark = (ok: boolean | null) => (ok === true ? chalk.green("yes ") : ok === false ? chalk.red("no  ") : chalk.dim("--  "))
  const lines = [
    `${e.allowed ? chalk.green("allowed") : chalk.red("not allowed")}: ${e.who} ${e.action} on ${e.home}`,
    ...e.because.map((r) => `  ${mark(r.ok)}${r.rule}${r.detail ? chalk.dim(`  ${r.detail}`) : ""}`),
  ]
  if (e.holder) lines.push(`  home held by ${e.holder.holderId}${e.holder.taskId ? ` (run ${e.holder.taskId})` : ""} since ${e.holder.since}`)
  return lines
}

const explain = new Command("explain")
  .description("why an agent or a guest may or may not act on a home, rule by rule")
  .argument("<who>", "an agent id, or guest:<grantId>")
  .argument("<home>", "the request home, e.g. group/project#12")
  .option("--action <verb>", `one of ${COORD_ACTIONS.join(", ")}`, "read")
  .option("--json", "print the daemon's answer as JSON")
  .option("--config <path>", "the agentx.json to read the daemon address from")
  .action(async (who: string, home: string, opts: { action: string; json?: boolean; config?: string }) => {
    const q = new URLSearchParams({ who, home, action: opts.action })
    let r: Response
    try {
      r = await fetch(`${daemonBase(opts.config)}/api/coord/explain?${q}`, { signal: AbortSignal.timeout(5000) })
    } catch (err) {
      console.error(chalk.red(`The daemon did not answer: ${(err as Error).message}`))
      process.exitCode = 1
      return
    }
    const body = await r.json().catch(() => null) as (Explanation & { error?: string }) | null
    if (!r.ok || !body) {
      console.error(chalk.red(body?.error ?? `The daemon answered ${r.status}`))
      process.exitCode = 1
      return
    }
    console.log(opts.json ? JSON.stringify(body, null, 2) : explainLines(body).join("\n"))
    if (!body.allowed) process.exitCode = 2
  })

export const coord = new Command("coord")
  .description("coordination on request homes: who may read, post, claim or complete")
  .addCommand(explain)
