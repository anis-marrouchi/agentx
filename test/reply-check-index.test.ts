import { describe, it, expect, beforeEach, afterEach } from "vitest"
import { mkdtempSync, rmSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import type Database from "better-sqlite3"
import { openDb, closeDb } from "../src/storage/sqlite"
import { A2A_SENT_SQL, INBOUND_SQL, traceInbound } from "../src/requests/checkers/reply"

// #3113: the request sweep's reply checks walked every run since each
// check's `after` (950k rows a sweep on the Mac) and blocked the daemon's
// main thread for 2-3 s every minute. Both reads must seek an index.

let dir: string
let db: Database.Database

const plan = (sql: string, args: unknown[]) =>
  (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...args) as Array<{ detail: string }>).map((r) => r.detail).join(" | ")

function insert(agent: string, channel: string, chat: string, startedAt: number, person: string | null, sender: string | null) {
  db.prepare(`INSERT INTO task_traces (task_id, agent_id, channel, chat_id, status, started_at, person, sender)
    VALUES (?, ?, ?, ?, 'ok', ?, ?, ?)`).run(`t${Math.random()}`, agent, channel, chat, startedAt, person, sender)
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "agentx-3113-"))
  db = openDb({ path: join(dir, "db.sqlite"), quiet: true })!
})
afterEach(() => {
  closeDb()
  rmSync(dir, { recursive: true, force: true })
})

describe("reply check reads (#3113)", () => {
  it("the person read seeks idx_traces_chat_started", () => {
    expect(plan(INBOUND_SQL, ["telegram", "telegram@%", "123", 0, "anis", 5])).toMatch(/USING INDEX idx_traces_chat_started \(chat_id=\? AND started_at>\?\)/)
  })

  it("the a2a agent read seeks idx_traces_a2a_agent_started", () => {
    expect(plan(A2A_SENT_SQL, ["devops-agent", "agent:pm-agent", 0, 5])).toMatch(/USING INDEX idx_traces_a2a_agent_started/)
  })

  it("answers stay the same", () => {
    insert("pm-agent", "telegram", "123", 10, "anis", null)
    insert("pm-agent", "telegram@support", "123", 20, "Anis", null)
    insert("pm-agent", "telegram", "999", 30, "anis", null)
    insert("DevOps-Agent", "a2a", "a2a:devops-agent:pm-agent:dlg-1", 40, null, "agent:PM-Agent")
    const log = traceInbound(db)
    expect(log("telegram", "123", 5, "anis")?.map((r) => r.at)).toEqual([10, 20])
    expect(log("telegram", "123", 10, "anis")?.map((r) => r.at)).toEqual([20])
    expect(log("a2a", "a2a:devops-agent:pm-agent:dlg-9", 0, "pm-agent")).toEqual([{ person: "pm-agent", at: 40 }])
  })
})
