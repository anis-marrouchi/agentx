import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { mkdtempSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import type Database from "better-sqlite3"
import { RequestStore } from "../src/requests/store"
import { openDb, closeDb } from "../src/storage/sqlite"
import { recordTraceStart } from "../src/storage/traces"
import { handleWallApi, wallFailures, wallFailuresSql, wallListYielding, type WallDeps } from "../src/daemon/wall-api"
import { SnapshotCache } from "../src/daemon/wall-snapshot"

// #2101 R21: the Hub waited 7 to 11 s for the Wall list on every load, and
// the dashboard answered nothing else meanwhile. The list is now kept
// ready and built again in the background a step at a time, and the
// failures read no longer opens every "ok" run of the day.

const M = 60_000
const H = 60 * M
const NOW = 1_700_000_000_000

describe("SnapshotCache", () => {
  const setup = () => {
    let t = 0
    let builds = 0
    const errors: string[] = []
    const cache = new SnapshotCache<number>({ freshMs: 1000, now: () => t, onError: (k, e: any) => errors.push(`${k}:${e.message}`) })
    let fail = false
    let release: (() => void) | null = null
    let hold = false
    const build = () => {
      builds++
      const n = builds
      if (fail) return Promise.reject(new Error("db gone"))
      if (!hold) return Promise.resolve(n)
      return new Promise<number>((resolve) => { release = () => resolve(n) })
    }
    return {
      cache, build, errors,
      at: (ms: number) => { t = ms },
      builds: () => builds,
      failNext: (v: boolean) => { fail = v },
      holdBuilds: (v: boolean) => { hold = v },
      release: () => release?.(),
    }
  }

  it("waits for the first build, then answers from it while it is fresh", async () => {
    const s = setup()
    expect((await s.cache.get("7", s.build)).value).toBe(1)
    s.at(999)
    expect((await s.cache.get("7", s.build)).value).toBe(1)
    expect(s.builds()).toBe(1)
  })

  it("answers a stale read at once with the last list and builds again behind it", async () => {
    const s = setup()
    await s.cache.get("7", s.build)
    s.at(1000)
    s.holdBuilds(true)
    const stale = await s.cache.get("7", s.build)
    expect(stale.value).toBe(1)
    expect(stale.builtAt).toBe(0)
    // A second read while that build runs starts no other one.
    expect((await s.cache.get("7", s.build)).value).toBe(1)
    expect(s.builds()).toBe(2)
    s.release()
    await new Promise((r) => setImmediate(r))
    const fresh = await s.cache.get("7", s.build)
    expect(fresh.value).toBe(2)
    expect(fresh.builtAt).toBe(1000)
  })

  it("shares one first build between reads that come together", async () => {
    const s = setup()
    s.holdBuilds(true)
    const a = s.cache.get("7", s.build)
    const b = s.cache.get("7", s.build)
    s.release()
    expect((await a).value).toBe(1)
    expect((await b).value).toBe(1)
    expect(s.builds()).toBe(1)
  })

  it("keeps the last list when a background build fails, and says so", async () => {
    const s = setup()
    await s.cache.get("7", s.build)
    s.at(5000)
    s.failNext(true)
    expect((await s.cache.get("7", s.build)).value).toBe(1)
    await new Promise((r) => setImmediate(r))
    expect(s.errors).toEqual(["7:db gone"])
    s.failNext(false)
    expect((await s.cache.get("7", s.build)).value).toBe(1)
    await new Promise((r) => setImmediate(r))
    expect((await s.cache.get("7", s.build)).value).toBe(3)
  })

  it("keeps each days value apart", async () => {
    const s = setup()
    expect((await s.cache.get("7", s.build)).value).toBe(1)
    expect((await s.cache.get("30", s.build)).value).toBe(2)
  })
})

describe("Wall list built a step at a time", () => {
  const home = process.cwd()
  let db: Database.Database
  let store: RequestStore
  const deps = (): WallDeps => ({ store, db, now: NOW, staleAfterHours: 24, isAgent: () => true })

  beforeAll(() => {
    closeDb()
    process.chdir(mkdtempSync(join(tmpdir(), "agentx-wall-ready-")))
    db = openDb({ quiet: true })!
    // Made by the daemon's session monitor at start (session-monitor.ts).
    db.exec("CREATE INDEX IF NOT EXISTS session_monitor_trace_scan ON task_traces(finished_at, agent_id, channel, status, chat_id, task_id)")
    store = new RequestStore(db)
    const trace = (taskId: string, agentId: string, channel: string, status: string, startedAt: number, reply: string | null, error: string | null = null) => {
      recordTraceStart(db, { agentId, channel, chatId: `${channel}-chat`, messagePreview: "go" }, taskId)
      db.prepare("UPDATE task_traces SET status = ?, started_at = ?, finished_at = ?, duration_ms = ?, final_response = ?, error = ? WHERE task_id = ?")
        .run(status, startedAt, startedAt + 5 * M, 5 * M, reply, error, taskId)
    }
    for (let i = 0; i < 12; i++) {
      const at = NOW - (i * 3 + 1) * H
      trace(`ok-${i}`, "coder", "telegram", "ok", at, "done")
      trace(`gh-quiet-${i}`, "coder", i % 2 ? "github" : "gitlab", "ok", at + M, i % 3 ? "" : null)
      trace(`gh-said-${i}`, "pm", "github", "ok", at + 2 * M, "replied")
      trace(`hook-${i}`, "ops", "custom-webhook", "ok", at + 3 * M, null)
      trace(`err-${i}`, i % 2 ? "pm" : "ops", "telegram", i % 4 ? "error" : "timeout", at + 4 * M, null, `exit ${i}`)
      store.addCandidate({ id: `r${i}`, runId: `ok-${i}`, channel: "telegram", chatId: "telegram-chat", agentId: "coder", text: `Task ${i}`, now: at })
      store.progress(`r${i}`, at)
    }
  })

  afterAll(() => {
    closeDb()
    process.chdir(home)
  })

  it("gives the same list as the one-go build, with a turn between its reads", async () => {
    let turns = 0
    const yielded = await wallListYielding(deps(), 7, "mac", async () => { turns++ })
    const once = handleWallApi("/api/admin/wall", new URLSearchParams("days=7"), deps(), "mac").body
    expect(yielded).toEqual(once)
    expect((yielded.posts as unknown[]).length).toBe(12)
    expect(turns).toBeGreaterThanOrEqual(5)
  })

  it("lists the same failed and quiet webhook runs as the read it replaces", () => {
    const old = db.prepare(
      `SELECT task_id FROM task_traces
       WHERE started_at >= ? AND (status IN ('error', 'timeout')
         OR (status = 'ok' AND (channel IN ('github', 'gitlab') OR channel LIKE '%webhook%') AND (final_response IS NULL OR final_response = '')))
       ORDER BY started_at DESC LIMIT ?`,
    ).all(NOW - 24 * H, 200).map((r: any) => r.task_id)
    const since = NOW - 24 * H
    const now = db.prepare(wallFailuresSql).all(since, since, since, 200).map((r: any) => r.task_id)
    expect(now).toEqual(old)
    // Errors, quiet forge runs and quiet custom webhooks of the last day.
    expect(now.length).toBe(8 * 3)
    const groups = wallFailures(db, NOW)
    // One group per agent: the quiet forge runs (coder), the quiet hooks (ops).
    const quiet = groups.filter((g) => g.signature === "webhook run ended without a reply")
    expect(quiet.map((g) => [g.agentId, g.count]).sort()).toEqual([["coder", 8], ["ops", 8]])
  })

  it("picks the quiet webhook runs from the narrow index, not every ok run", () => {
    const plan = (db.prepare(`EXPLAIN QUERY PLAN ${wallFailuresSql}`).all(1, 1, 1, 200) as Array<{ detail: string }>).map((r) => r.detail).join(" | ")
    expect(plan).toContain("COVERING INDEX session_monitor_trace_scan")
    expect(plan).toContain("idx_traces_status_started")
  })
})
