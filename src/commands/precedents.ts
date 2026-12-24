import { Command } from "commander"
import chalk from "chalk"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "fs"
import { join, resolve } from "path"
import { findConfigPath } from "@/daemon/config-mutator"
import { loadDaemonConfig } from "@/daemon/config"
import { attachFor, formatAttached } from "@/precedents/brief"
import { countsSince, exportFiles } from "@/precedents/export"
import { createPrecedentGitHub } from "@/precedents/github"
import { PrecedentService } from "@/precedents/service"
import { PrecedentStore } from "@/precedents/store"
import { compareVersions } from "@/publish-stop/compare"
import { publishStopCounts } from "@/publish-stop/counts"
import { RequestStore } from "@/requests/store"
import { openDb } from "@/storage/sqlite"

// --- agentx precedents (#2619) ---
//
// The precedent cards the daemon writes on each PR merge and request close.
// Short by default; each subcommand says only what it was asked.

export const precedents = new Command("precedents")
  .description("decisions already taken (merged PRs, closed requests, founding rules) and what new briefs are shown")

function store(): PrecedentStore | null {
  // openDb creates the file: only in a node's folder, the one with agentx.json.
  if (!existsSync(findConfigPath())) { console.error(chalk.red("  no agentx.json here: run this from the install folder, the one that holds agentx.json")); process.exitCode = 1; return null }
  const db = openDb({ quiet: true })
  if (!db) { console.error(chalk.red("  could not open the DB (.agentx/db.sqlite): run it with the Node version the daemon uses")); process.exitCode = 1; return null }
  return new PrecedentStore(db)
}

/** A token for reading GitHub from the command line: GITHUB_TOKEN or GH_TOKEN. */
const cliToken = async () => process.env.GITHUB_TOKEN || process.env.GH_TOKEN || undefined

const day = (ms: number) => new Date(ms).toISOString().slice(0, 10)

precedents
  .command("list")
  .description("the newest cards")
  .option("-n, --limit <n>", "how many", "10")
  .action((opts: { limit: string }) => {
    const s = store()
    if (!s) return
    const cards = s.all()
    console.log(chalk.dim(`  ${cards.length} card(s)`))
    for (const c of cards.slice(0, Number(opts.limit) || 10)) console.log(`  ${chalk.dim(day(c.at))} ${c.decision} ${chalk.dim(c.link)}`)
  })

precedents
  .command("replay <ref>")
  .description("show the block a brief would be given, without starting a run (ref: owner/repo#12)")
  .option("--text <text>", "the brief's words, instead of reading the issue from GitHub")
  .option("--before <date>", "use only the cards written before this date (YYYY-MM-DD or ISO time), as when the issue was opened")
  .action(async (ref: string, opts: { text?: string; before?: string }) => {
    const s = store()
    if (!s) return
    const m = /^([\w.-]+\/[\w.-]+)#(\d+)$/.exec(ref)
    if (!m) { console.error(chalk.red("  ref must look like owner/repo#12")); process.exitCode = 1; return }
    const [, repo, n] = m
    const before = opts.before ? Date.parse(opts.before) : undefined
    if (before !== undefined && Number.isNaN(before)) { console.error(chalk.red("  --before must be a date like 2026-11-19")); process.exitCode = 1; return }
    let text = opts.text
    if (!text) {
      try {
        const issue = await createPrecedentGitHub(cliToken).issue(repo, Number(n))
        text = `${issue.title}\n${issue.body}`
      } catch (e: any) {
        console.error(chalk.red(`  could not read ${ref} (${e?.message ?? e}); set GITHUB_TOKEN or pass --text`))
        process.exitCode = 1
        return
      }
    }
    const a = attachFor(s, { ref, text, project: repo, self: ref, before })
    console.log(`  ${ref}: areas ${a.areas.join(", ") || "none"}; ${a.cards.length} card(s), ${a.issues.length} open issue(s) linked`)
    console.log(formatAttached(a) || chalk.dim("  nothing attached"))
  })

precedents
  .command("counts")
  .description("the weekly counts (approximate)")
  .option("--since <date>", "from this date (YYYY-MM-DD)", day(Date.now() - 7 * 86_400_000))
  .option("--until <date>", "up to this date, not included (YYYY-MM-DD); default now")
  .option("--json", "as JSON")
  .action((opts: { since: string; until?: string; json?: boolean }) => {
    const since = Date.parse(`${opts.since}T00:00:00Z`)
    if (!Number.isFinite(since)) { console.error(chalk.red("  --since must be a date, YYYY-MM-DD")); process.exitCode = 1; return }
    const until = opts.until ? Date.parse(`${opts.until}T00:00:00Z`) : Date.now()
    if (!Number.isFinite(until) || until <= since) { console.error(chalk.red("  --until must be a date, YYYY-MM-DD, after --since")); process.exitCode = 1; return }
    const s = store()
    if (!s) return
    const c = { ...countsSince(s, since, until), publishStops: publishStopCounts(openDb({ quiet: true })!, process.cwd(), since, until) }
    if (opts.json) { console.log(JSON.stringify({ ...c, approximate: true }, null, 2)); return }
    console.log(`  From ${opts.since}${opts.until ? ` to ${opts.until}` : ""} (approximate counts):`)
    console.log(`  Regressions (approximate): ${c.regressions}`)
    console.log(`  Reminders about closed items (approximate): ${c.closedReminders}`)
    console.log(`  Rule violations caught in review (approximate): ${c.ruleViolations}`)
    console.log(`  Publishes stopped: ${c.publishStops.stopped}, for nothing by the owner's word: ${c.publishStops.forNothing}`)
  })

/** The source of a page: a web address or a file. */
async function pageSource(at: string): Promise<string> {
  if (!/^https?:\/\//i.test(at)) return readFileSync(resolve(at), "utf8")
  const res = await fetch(at, { signal: AbortSignal.timeout(20_000) })
  if (!res.ok) throw new Error(`the address answered ${res.status}`)
  return res.text()
}

precedents
  .command("compare <approved> <other>")
  .description("list what differs between two versions of a page: headings, words, images, animations, prices, links (each a file or a web address)")
  .action(async (approved: string, other: string) => {
    const read = (at: string) => pageSource(at).catch((e) => { throw new Error(`could not read ${at} (${e?.message ?? e})`) })
    try {
      const lines = compareVersions(...await Promise.all([read(approved), read(other)]))
      console.log(lines.map((l) => `  ${l}`).join("\n") || "  No difference in headings, words, images, animations, prices or links. Look at both all the same.")
    } catch (e: any) {
      console.error(chalk.red(`  ${e.message}`))
      process.exitCode = 1
    }
  })

precedents
  .command("export")
  .description("write merged-PR and rule cards to docs/precedents/ in a repo checkout (request cards stay in the daemon)")
  .option("--dir <dir>", "the folder to write", "docs/precedents")
  .action((opts: { dir: string }) => {
    const s = store()
    if (!s) return
    const dir = resolve(opts.dir)
    mkdirSync(dir, { recursive: true })
    const files = exportFiles(s.all())
    for (const [name, text] of files) writeFileSync(join(dir, name), text)
    console.log(`  ${files.size} file(s) written to ${dir}`)
  })

precedents
  .command("sweep")
  .description("write the cards the daemon missed now, as its daily sweep does (reads GitHub with GITHUB_TOKEN)")
  .action(async () => {
    const s = store()
    if (!s) return
    const config = loadDaemonConfig(findConfigPath())
    const db = openDb({ quiet: true })!
    const requests = new RequestStore(db)
    const service = new PrecedentService({
      store: s,
      github: createPrecedentGitHub(cliToken),
      closedRequests: (since, limit) => requests.listClosedSince(since, limit),
      settings: () => config.precedents,
      log: (msg) => console.log(`  ${msg}`),
    })
    const done = await service.sweep()
    console.log(`  ${done.prs} PR, ${done.requests} request and ${done.rules} rule card(s) written; ${done.issues} open issue(s) kept; ${s.count()} card(s) in all`)
  })
