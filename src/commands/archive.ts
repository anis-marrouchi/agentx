import { Command } from "commander"
import chalk from "chalk"
import { homedir } from "os"
import { resolve } from "path"
import { loadDaemonConfig } from "@/daemon/config"
import { listArchives, restoreArchive, runArchive, testDestination, type ArchiveSettings } from "@/daemon/self-care-archive"

// --- agentx archive --- (#2914 PR 2)
//
// Old claude/codex conversations, archived by self-care to the destination
// in selfCare.archive. list, run now, restore a date, test the destination.

function settings(): ArchiveSettings {
  return loadDaemonConfig().selfCare?.archive ?? { mode: "card", olderThanDays: 30 }
}

const dirs = () => ({ home: homedir(), dataDir: resolve(process.cwd(), ".agentx") })

async function guard(fn: () => Promise<void>): Promise<void> {
  try { await fn() } catch (e) {
    console.error(chalk.red(`  ${e instanceof Error ? e.message : String(e)}`))
    process.exitCode = 1
  }
}

export const archiveCmd = new Command()
  .name("archive")
  .description("old agent conversations, archived to the place set in selfCare.archive")

archiveCmd.command("list")
  .description("the archives in the index, oldest first")
  .option("--json", "JSON output")
  .action((o: { json?: boolean }) => guard(async () => {
    const rows = await listArchives(dirs().dataDir)
    if (o.json) { console.log(JSON.stringify(rows, null, 2)); return }
    if (!rows.length) { console.log(chalk.dim("  No archives yet.")); return }
    for (const r of rows) console.log(`  ${r.date}  ${r.name}  ${r.files} files, ${r.sourceMB} MB → ${r.archiveMB} MB  ${chalk.dim(r.destination)}`)
  }))

archiveCmd.command("run")
  .description("archive conversations older than selfCare.archive.olderThanDays now")
  .action(() => guard(async () => {
    const out = await runArchive(settings(), dirs())
    if (!out.length) { console.log(chalk.dim("  Nothing old enough to archive.")); return }
    for (const f of out) console.log(`  ${f.what}, freed ${f.freedMB} MB`)
  }))

archiveCmd.command("restore <date>")
  .description("bring back the archives of a date (YYYY-MM-DD); files that exist are kept")
  .action((date: string) => guard(async () => {
    for (const r of await restoreArchive(date, settings(), dirs())) console.log(`  restored ${r.name} (${r.files} files)`)
  }))

archiveCmd.command("test")
  .description("write, check and remove a small file at the destination")
  .action(() => guard(async () => {
    const d = settings().destination
    if (!d) throw new Error("no archive destination: set selfCare.archive.destination")
    console.log(`  ${await testDestination(d, dirs().dataDir)}`)
  }))
