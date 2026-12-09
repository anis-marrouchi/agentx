import { describe, it, expect, beforeEach, afterEach } from "vitest"
import Database from "better-sqlite3"
import { spawn } from "child_process"
import { existsSync, mkdtempSync, mkdirSync, rmSync, statSync } from "fs"
import { tmpdir } from "os"
import path from "path"
import { openDb, closeDb } from "../src/storage/sqlite"
import { DecisionStore } from "../src/decisions/store"
import {
  countDecisionOrphans,
  requestVacuum,
  runRequestedVacuum,
  vacuumFile,
} from "../src/storage/vacuum"

let tmp: string

beforeEach(() => {
  closeDb()
  tmp = mkdtempSync(path.join(tmpdir(), "agentx-vacuum-"))
})

afterEach(() => {
  closeDb()
  rmSync(tmp, { recursive: true, force: true })
})

/** A file with ~4 MB of rows, then most of them deleted: free pages to reclaim. */
function bloated(file: string): void {
  const db = new Database(file)
  db.pragma("journal_mode = WAL")
  db.exec("CREATE TABLE blob (id INTEGER PRIMARY KEY, body TEXT)")
  const ins = db.prepare("INSERT INTO blob (body) VALUES (?)")
  db.transaction(() => { for (let i = 0; i < 2000; i++) ins.run("x".repeat(2000)) })()
  db.exec("DELETE FROM blob WHERE id > 100")
  db.pragma("wal_checkpoint(TRUNCATE)")
  db.close()
}

describe("vacuumFile", () => {
  it("shrinks the file and switches it to incremental auto_vacuum", () => {
    const file = path.join(tmp, "db.sqlite")
    bloated(file)
    const r = vacuumFile(file)
    expect(r.skipped).toBeUndefined()
    expect(r.bytesAfter).toBeLessThan(r.bytesBefore / 4)
    const db = new Database(file)
    expect(db.pragma("auto_vacuum", { simple: true })).toBe(2)
    expect(db.prepare("SELECT COUNT(*) AS n FROM blob").get()).toEqual({ n: 100 })
    db.close()
  })

  it("lets the existing incremental_vacuum shrink the file after later deletes", () => {
    const file = path.join(tmp, "db.sqlite")
    bloated(file)
    vacuumFile(file)
    const db = new Database(file)
    const ins = db.prepare("INSERT INTO blob (body) VALUES (?)")
    db.transaction(() => { for (let i = 0; i < 2000; i++) ins.run("y".repeat(2000)) })()
    const grown = db.pragma("page_count", { simple: true }) as number
    db.exec("DELETE FROM blob WHERE body LIKE 'y%'")
    db.pragma("incremental_vacuum")
    expect(db.pragma("page_count", { simple: true }) as number).toBeLessThan(grown / 4)
    db.close()
  })

  it("skips a missing file", () => {
    expect(vacuumFile(path.join(tmp, "nope.sqlite")).skipped).toBe("no such file")
  })
})

describe("decision orphans", () => {
  it("deletes child rows whose decision_calls row is gone, and keeps the rest", () => {
    const file = path.join(tmp, "decisions.sqlite")
    const store = new DecisionStore({ path: file })
    const db = store.db
    const call = (id: string) => db.prepare(`
      INSERT INTO decision_calls (id, ts, seat, mode, backend, model, structure_mode, answer_mode, state_hash, questions_json)
      VALUES (?, 0, 's', 'shadow', 'b', 'm', 'x', 'y', 'h', '[]')`).run(id)
    call("live")
    call("gone")
    db.prepare("INSERT INTO decision_links (call_id, ref_kind, ref_id) VALUES (?, 'task', '1')").run("live")
    db.prepare("INSERT INTO decision_links (call_id, ref_kind, ref_id) VALUES (?, 'task', '2')").run("gone")
    db.prepare("INSERT INTO decision_incumbent (call_id, question) VALUES (?, 'q')").run("gone")
    // The way the Mac's orphans were most likely made: a delete with
    // foreign keys off, as the sqlite3 CLI does by default.
    db.pragma("foreign_keys = OFF")
    db.prepare("DELETE FROM decision_calls WHERE id = 'gone'").run()
    expect(countDecisionOrphans(db)).toMatchObject({ decision_links: 1, decision_incumbent: 1 })
    store.close()

    const r = vacuumFile(file)
    expect(r.orphansDeleted).toMatchObject({ decision_links: 1, decision_incumbent: 1, decision_answers: 0, decision_labels: 0 })
    const after = new Database(file)
    expect(countDecisionOrphans(after)).toMatchObject({ decision_links: 0, decision_incumbent: 0 })
    expect(after.prepare("SELECT call_id FROM decision_links").all()).toEqual([{ call_id: "live" }])
    after.close()
  })

  it("leaves a file without decision tables alone", () => {
    const file = path.join(tmp, "db.sqlite")
    bloated(file)
    expect(vacuumFile(file).orphansDeleted).toBeUndefined()
  })
})

describe("vacuum requested while the daemon runs", () => {
  it("runs once at the next boot and removes the request", () => {
    mkdirSync(path.join(tmp, ".agentx"), { recursive: true })
    const file = path.join(tmp, ".agentx", "db.sqlite")
    bloated(file)
    const before = statSync(file).size
    const req = requestVacuum(tmp, [".agentx/db.sqlite", ".agentx/decisions/decisions.sqlite"])
    const lines: string[] = []
    const results = runRequestedVacuum(tmp, (m) => lines.push(m))
    expect(existsSync(req)).toBe(false)
    expect(results[0].bytesAfter).toBeLessThan(before / 4)
    expect(results[1].skipped).toBe("no such file")
    expect(lines.some(l => l.includes("->"))).toBe(true)
    expect(runRequestedVacuum(tmp, () => {})).toEqual([])
  })
})

// better-sqlite3 opens every connection with a 5 s busy timeout, so a short
// lock from another process only delays daemon writes. A VACUUM of a large
// file holds the lock far longer, which is why it runs before the daemon opens.
describe("busy timeout on the daemon connection", () => {
  it("waits out another process's short write lock instead of failing writes", async () => {
    const file = path.join(tmp, "db.sqlite")
    const db = openDb({ path: file })!
    db.exec("CREATE TABLE IF NOT EXISTS w (id INTEGER PRIMARY KEY, at INTEGER)")
    // Another process takes the write lock for 1.5 s, then runs VACUUM:
    // the same window a vacuum beside the daemon would open.
    const child = spawn(process.execPath, ["-e", `
      const D = require("better-sqlite3"); const db = new D(${JSON.stringify(file)});
      db.exec("BEGIN IMMEDIATE"); db.prepare("INSERT INTO w (at) VALUES (0)").run();
      process.stdout.write("locked\\n");
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1500);
      db.exec("COMMIT"); db.exec("VACUUM"); db.close();
    `], { cwd: process.cwd(), stdio: ["ignore", "pipe", "inherit"] })
    await new Promise<void>((res) => child.stdout!.on("data", (d) => { if (String(d).includes("locked")) res() }))
    const failed: string[] = []
    for (let i = 0; i < 10; i++) {
      try { db.prepare("INSERT INTO w (at) VALUES (?)").run(Date.now()) } catch (e: any) { failed.push(e.code) }
    }
    await new Promise((res) => child.on("exit", res))
    expect(failed).toEqual([])
    expect(db.prepare("SELECT COUNT(*) AS n FROM w").get()).toEqual({ n: 11 })
  }, 20_000)
})
