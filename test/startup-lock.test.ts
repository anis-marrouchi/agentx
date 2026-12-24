import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { spawn, type ChildProcess } from "child_process"
import { mkdtempSync, rmSync } from "fs"
import { createRequire } from "module"
import { tmpdir } from "os"
import { join } from "path"
import { CoordLeaseStore } from "../src/coord/leases"
import { statusBlock } from "../src/commands/daemon-status"
import { closeDb, openDb } from "../src/storage/sqlite"
import { databaseHealth, endStartupLockWait } from "../src/storage/startup-lock"

let dir: string
let path: string
let holder: ChildProcess | undefined

beforeEach(() => {
  closeDb()
  dir = mkdtempSync(join(tmpdir(), "agentx-lock-"))
  path = join(dir, "db.sqlite")
})
afterEach(() => {
  holder?.kill()
  holder = undefined
  closeDb()
  rmSync(dir, { recursive: true, force: true })
})

/** Another process takes the write lock and keeps it for `ms`. */
async function holdLock(ms: number): Promise<void> {
  const driver = createRequire(import.meta.url).resolve("better-sqlite3")
  const code = `const db = new (require(${JSON.stringify(driver)}))(${JSON.stringify(path)});
    db.pragma("journal_mode = WAL"); db.exec("BEGIN IMMEDIATE"); process.stdout.write("held");
    setTimeout(() => { db.exec("ROLLBACK"); db.close() }, ${ms})`
  const child = spawn(process.execPath, ["-e", code], { stdio: ["ignore", "pipe", "inherit"] })
  holder = child
  await new Promise<void>((ok, fail) => {
    child.stdout!.once("data", () => ok())
    child.once("exit", (c) => fail(new Error(`lock holder exited (${c})`)))
  })
}

const busyTimeout = (db: NonNullable<ReturnType<typeof openDb>>) => db.pragma("busy_timeout", { simple: true })

describe("a locked database at daemon start (#3800)", () => {
  it("waits for the lock, past the driver's 5 s, and the stores attach", async () => {
    openDb({ path })
    closeDb()
    await holdLock(6_500)
    const logs: string[] = []
    const started = Date.now()
    const db = openDb({ path, lockWait: { ms: 30_000, log: (m) => logs.push(m) } })!
    expect(Date.now() - started).toBeGreaterThan(5_000)
    expect(db).not.toBeNull()
    expect(() => new CoordLeaseStore(db).clearLocal("node")).not.toThrow()
    expect(logs[0]).toContain("locked by another process, waiting up to 30s")
    expect(logs[1]).toContain("lock released after")

    // A second lock while the stores attach is waited for as well.
    expect(busyTimeout(db)).toBe(60_000)
    endStartupLockWait(db)
    expect(busyTimeout(db)).toBe(5_000)
  }, 40_000)

  it("gives up at the limit, with the normal wait back", async () => {
    openDb({ path })
    await holdLock(20_000)
    const logs: string[] = []
    const started = Date.now()
    const db = openDb({ path, lockWait: { ms: 300, log: (m) => logs.push(m) } })!
    expect(Date.now() - started).toBeLessThan(4_000)
    expect(logs.at(-1)).toContain("still locked")
    expect(busyTimeout(db)).toBe(5_000)
  }, 30_000)

  it("says in /health and daemon status what did not start", () => {
    expect(databaseHealth(true, [])).toEqual({ state: "ok", storesOff: [] })
    expect(databaseHealth(true, ["requests"]).state).toBe("degraded")
    expect(databaseHealth(true, [], "database is locked").state).toBe("off")
    expect(databaseHealth(false, []).state).toBe("off")

    const lines = (database: ReturnType<typeof databaseHealth>) => statusBlock({ database }, {}, 0, "UTC").join("\n")
    expect(lines(databaseHealth(true, ["requests", "home leases"]))).toContain("degraded (not started: requests, home leases), restart to bring it back")
    expect(lines(databaseHealth(false, []))).toContain("off, see the daemon log")
    expect(lines(databaseHealth(true, []))).not.toContain("Database")
  })
})
