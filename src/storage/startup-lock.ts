import type Database from "better-sqlite3"

// --- A locked database at daemon start (#3800) ---
//
// The daemon attaches its stores once, while it starts. Another process
// holding the write lock at that moment (the Hub, a CLI, a slow disk after
// a macOS upgrade) made each store give up after the driver's 5 s and stay
// off until the next restart. So the start waits for the lock first, and
// every store then waits longer than usual while it attaches.
//
// The wait blocks the main thread. That is fine only before the HTTP server
// and the channels are up: endStartupLockWait puts the normal wait back.

/** How long the start waits for the write lock. Under the 4 minutes after
 *  which the Mac watchdog reports a daemon that does not answer. */
export const STARTUP_LOCK_WAIT_MS = 180_000
/** How long one statement waits while the stores attach. */
const ATTACH_BUSY_MS = 60_000
/** better-sqlite3's own default, for the running daemon. */
const NORMAL_BUSY_MS = 5_000

function isBusy(e: any): boolean {
  return String(e?.code ?? "").startsWith("SQLITE_BUSY")
}

/**
 * Wait until this connection can take the write lock, at most `limitMs`.
 * True when it could; its statements then wait up to a minute each, until
 * endStartupLockWait. False when the lock was never free; nothing changes.
 */
export function waitForWriteLock(db: Database.Database, limitMs: number, log: (msg: string) => void): boolean {
  const start = Date.now()
  let told = false
  for (;;) {
    const left = limitMs - (Date.now() - start)
    // The first try is short, so the log says at once why the start is slow.
    db.pragma(`busy_timeout = ${Math.max(1, Math.min(told ? NORMAL_BUSY_MS : 250, left))}`)
    try {
      db.exec("BEGIN IMMEDIATE")
      db.exec("ROLLBACK")
      db.pragma(`busy_timeout = ${ATTACH_BUSY_MS}`)
      if (told) log(`  SQLite: lock released after ${Math.round((Date.now() - start) / 1000)}s`)
      return true
    } catch (e) {
      if (!isBusy(e)) throw e
    }
    if (Date.now() - start >= limitMs) {
      db.pragma(`busy_timeout = ${NORMAL_BUSY_MS}`)
      log(`  SQLite: still locked by another process after ${Math.round(limitMs / 1000)}s, starting anyway`)
      return false
    }
    if (!told) {
      told = true
      log(`  SQLite: locked by another process, waiting up to ${Math.round(limitMs / 1000)}s`)
    }
  }
}

/** Back to the normal wait, once the stores are attached. */
export function endStartupLockWait(db: Database.Database): void {
  db.pragma(`busy_timeout = ${NORMAL_BUSY_MS}`)
}

/** `database` in GET /health. "degraded": the stores named did not start.
 *  "off": the database did not open, or the start stopped part-way. */
export interface DatabaseHealth {
  state: "ok" | "degraded" | "off"
  storesOff: string[]
  error?: string
}

export function databaseHealth(opened: boolean, storesOff: string[], error?: string): DatabaseHealth {
  const state = !opened || error ? "off" : storesOff.length ? "degraded" : "ok"
  return { state, storesOff, ...(error ? { error } : {}) }
}
