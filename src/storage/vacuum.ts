import Database from "better-sqlite3"
import { existsSync, readFileSync, statSync, statfsSync, unlinkSync, writeFileSync } from "fs"
import { dirname, resolve } from "path"

// --- agentx db vacuum (#3033) ---
//
// VACUUM rewrites the whole file and holds the write lock while it runs, so
// it must never run beside the daemon's own connections: every daemon write
// in that window would fail with SQLITE_BUSY. It runs in one of two places:
//   - straight from the CLI, when no daemon holds the files;
//   - at daemon boot, before the daemon opens them, when the CLI left a
//     request file because a daemon was running.
//
// It also switches each file to auto_vacuum=INCREMENTAL. That setting only
// takes effect through a VACUUM, and without it the `incremental_vacuum` in
// pruneSqliteTables does nothing, which is why db.sqlite never shrank.

export const DEFAULT_MAIN_DB = ".agentx/db.sqlite"
export const DEFAULT_DECISIONS_DB = ".agentx/decisions/decisions.sqlite"
const REQUEST_FILE = ".agentx/db-vacuum.request.json"

/** Child tables of decision_calls. Rows here whose call is gone are orphans. */
const DECISION_CHILD_TABLES = ["decision_answers", "decision_incumbent", "decision_labels", "decision_links"] as const

export interface VacuumRequest {
  files: string[]
  requestedAt: string
}

export interface VacuumResult {
  path: string
  bytesBefore: number
  bytesAfter: number
  /** Orphan rows deleted per decision child table (decisions file only). */
  orphansDeleted?: Record<string, number>
  skipped?: string
}

/** Size of the database plus its WAL, which is what the disk actually holds. */
function onDiskBytes(path: string): number {
  let total = 0
  for (const p of [path, `${path}-wal`]) {
    try { total += statSync(p).size } catch { /* no such file */ }
  }
  return total
}

function tableExists(db: Database.Database, name: string): boolean {
  return !!db.prepare(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`).get(name)
}

/** Count child rows of decision_calls whose call no longer exists. Empty when
 *  the file has no decision tables. */
export function countDecisionOrphans(db: Database.Database): Record<string, number> {
  const out: Record<string, number> = {}
  if (!tableExists(db, "decision_calls")) return out
  for (const t of DECISION_CHILD_TABLES) {
    if (!tableExists(db, t)) continue
    const row = db.prepare(
      `SELECT COUNT(*) AS n FROM ${t} WHERE call_id NOT IN (SELECT id FROM decision_calls)`,
    ).get() as { n: number }
    out[t] = row.n
  }
  return out
}

/** Delete child rows of decision_calls whose call no longer exists. */
export function deleteDecisionOrphans(db: Database.Database): Record<string, number> {
  const out: Record<string, number> = {}
  if (!tableExists(db, "decision_calls")) return out
  db.transaction(() => {
    for (const t of DECISION_CHILD_TABLES) {
      if (!tableExists(db, t)) continue
      out[t] = db.prepare(
        `DELETE FROM ${t} WHERE call_id NOT IN (SELECT id FROM decision_calls)`,
      ).run().changes
    }
  })()
  return out
}

/**
 * Vacuum one file: delete decision orphans (when it has decision tables),
 * set auto_vacuum=INCREMENTAL, checkpoint the WAL, VACUUM. Refuses when the
 * disk has less free space than the file, since VACUUM writes a full copy.
 */
export function vacuumFile(path: string): VacuumResult {
  const bytesBefore = onDiskBytes(path)
  if (!existsSync(path)) return { path, bytesBefore, bytesAfter: bytesBefore, skipped: "no such file" }
  const free = (() => {
    try { const s = statfsSync(dirname(path)); return s.bavail * s.bsize } catch { return Infinity }
  })()
  if (free < bytesBefore) {
    return { path, bytesBefore, bytesAfter: bytesBefore, skipped: `needs ${bytesBefore} bytes free, disk has ${free}` }
  }
  const db = new Database(path)
  try {
    // Another reader (a CLI, the Hub) may hold a short lock; wait for it.
    db.pragma("busy_timeout = 30000")
    const orphans = deleteDecisionOrphans(db)
    db.pragma("auto_vacuum = INCREMENTAL")
    db.pragma("wal_checkpoint(TRUNCATE)")
    db.exec("VACUUM")
    db.pragma("wal_checkpoint(TRUNCATE)")
    const result: VacuumResult = { path, bytesBefore, bytesAfter: 0 }
    if (Object.keys(orphans).length > 0) result.orphansDeleted = orphans
    db.close()
    result.bytesAfter = onDiskBytes(path)
    return result
  } catch (e) {
    if (db.open) db.close()
    throw e
  }
}

/** True when a live process holds the daemon pid file in `cwd`. */
export function daemonHoldsDb(cwd: string): number | null {
  const pidPath = resolve(cwd, ".agentx/daemon.pid")
  if (!existsSync(pidPath)) return null
  const pid = parseInt(readFileSync(pidPath, "utf-8").trim(), 10)
  if (!pid || pid === process.pid) return null
  try {
    process.kill(pid, 0)
    return pid
  } catch {
    return null
  }
}

/** Ask the next daemon start to vacuum these files before it opens them. */
export function requestVacuum(cwd: string, files: string[]): string {
  const path = resolve(cwd, REQUEST_FILE)
  const req: VacuumRequest = { files: files.map(f => resolve(cwd, f)), requestedAt: new Date().toISOString() }
  writeFileSync(path, JSON.stringify(req, null, 2))
  return path
}

/**
 * Run a vacuum the CLI asked for, if any. Called by `agentx daemon` before
 * the daemon opens any database. The request file is removed first, so a
 * vacuum that crashes the boot is not retried on every restart.
 */
export function runRequestedVacuum(cwd: string, log: (m: string) => void): VacuumResult[] {
  const path = resolve(cwd, REQUEST_FILE)
  if (!existsSync(path)) return []
  let req: VacuumRequest
  try {
    req = JSON.parse(readFileSync(path, "utf-8"))
  } catch (e: any) {
    log(`  DB vacuum: unreadable request ${path} (${e?.message ?? e}), skipped`)
    unlinkSync(path)
    return []
  }
  unlinkSync(path)
  log(`  DB vacuum: requested ${req.requestedAt}, running before the daemon opens its files`)
  const results: VacuumResult[] = []
  for (const file of req.files ?? []) {
    try {
      const started = Date.now()
      const r = vacuumFile(file)
      results.push(r)
      log(`  DB vacuum: ${formatResult(r)} in ${Date.now() - started} ms`)
    } catch (e: any) {
      log(`  DB vacuum: ${file} failed: ${e?.message ?? e}`)
    }
  }
  return results
}

export function formatResult(r: VacuumResult): string {
  if (r.skipped) return `${r.path} skipped (${r.skipped})`
  const mb = (n: number) => `${(n / 1024 / 1024).toFixed(1)} MiB`
  const orphans = r.orphansDeleted
    ? `, orphan rows deleted: ${Object.entries(r.orphansDeleted).map(([t, n]) => `${t}=${n}`).join(" ")}`
    : ""
  return `${r.path} ${mb(r.bytesBefore)} -> ${mb(r.bytesAfter)}${orphans}`
}
