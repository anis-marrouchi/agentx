import { describe, it, expect, beforeEach, afterEach } from "vitest"
import { mkdtempSync, rmSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import type Database from "better-sqlite3"
import { openDb, closeDb } from "../src/storage/sqlite"
import { RequestStore } from "../src/requests/store"
import { JobStore } from "../src/jobs/store"
import { estimateRows } from "../src/requests/estimates"

// #3113: these reads walked the requests table on the daemon's main thread
// every minute. The statements are taken from the real calls, so a changed
// query that loses its index fails here.

let dir: string
let db: Database.Database
let requests: RequestStore
let jobs: JobStore

/** The query plans of every statement on `requests` that `call` runs. */
function plans(call: () => unknown): string[] {
  const out: string[] = []
  const prepare = db.prepare.bind(db)
  const spy = (sql: string) => {
    const st = prepare(sql)
    if (!/\b(FROM|UPDATE) requests\b/.test(sql)) return st
    for (const m of ["run", "all", "get"] as const) {
      const real = (st as any)[m]?.bind(st)
      ;(st as any)[m] = (...args: unknown[]) => {
        out.push((prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...args) as Array<{ detail: string }>).map((r) => r.detail).join(" | "))
        return real(...args)
      }
    }
    return st
  }
  ;(db as any).prepare = spy
  try { call() } finally { delete (db as any).prepare }
  return out
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "agentx-3113-"))
  db = openDb({ path: join(dir, "db.sqlite"), quiet: true })!
  requests = new RequestStore(db)
  jobs = new JobStore(db)
})
afterEach(() => {
  closeDb()
  rmSync(dir, { recursive: true, force: true })
})

describe("the requests check seeks an index (#3113)", () => {
  const cases: Array<[string, () => unknown, RegExp[]]> = [
    ["pick-ups", () => requests.takePickups(), [/idx_requests_pickup/]],
    ["owner checks", () => requests.pendingOwnerChecks(1, 5), [/idx_requests_owner_check \(owner_check=\? AND closed_at>\?\)/]],
    ["due-time gate", () => requests.dueRecordedSince("a", 1), [/idx_requests_agent_due \(agent_id=\? AND due_at>\?\)/, /idx_requests_agent_wake \(agent_id=\? AND wake_at>\?\)/]],
    ["untold stalls", () => jobs.stalledUntold(), [/idx_requests_job_stalled \(job_state=\? AND requester_told_at=\?\)/]],
    ["jobs on peers", () => jobs.openOnPeersPage(0, 30), [/idx_requests_peer_kind/]],
    ["prune", () => jobs.pruneDone(1), [/idx_requests_job_closed \(job_state=\? AND closed_at<\?\).*idx_requests_job_updated \(job_state=\? AND updated_at<\?\)/]],
    ["one agent's estimates", () => estimateRows(db, { now: Date.now(), days: 30, minRows: 1, agentId: "a" } as any), [/idx_requests_agent_closed \(agent_id=\? AND state=\? AND closed_at>\?\)/]],
  ]
  for (const [name, call, want] of cases) {
    it(name, () => {
      const got = plans(call)
      expect(got.length).toBeGreaterThanOrEqual(want.length)
      want.forEach((re, i) => expect(got[i]).toMatch(re))
      for (const p of got) expect(p).not.toMatch(/SCAN (requests|r)\b(?! USING)/)
    })
  }
})
