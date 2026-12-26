import { afterAll, beforeAll, expect, it } from "vitest"
import { mkdtempSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import type Database from "better-sqlite3"
import { RequestStore } from "../src/requests/store"
import { openDb, closeDb, pruneSqliteTables } from "../src/storage/sqlite"
import { recordTraceStart } from "../src/storage/traces"
import { A2A_CHATS_SQL, TRACE_AGENTS_SQL, concurrentOf, concurrentOfAll, openHandoffsTo, runsOfAll, wallPost, wallPosts, type WallDeps } from "../src/daemon/wall-api"

// #3855: every build of the Wall list read months of finished runs again.
// Finished work is now read once and remembered; live work never is.

const M = 60_000
const H = 60 * M
const NOW = Date.now()
const home = process.cwd()
let db: Database.Database
let store: RequestStore
const deps = (now = NOW): WallDeps => ({ store, db, now, staleAfterHours: 24, isAgent: () => true })
const trace = (id: string, agentId: string, chatId: string, start: number, end: number | null, reply: string | null, usd: number | null = null) => {
  recordTraceStart(db, { agentId, channel: "telegram", chatId, messagePreview: "go" }, id)
  db.prepare("UPDATE task_traces SET status = ?, started_at = ?, finished_at = ?, final_response = ?, cost_usd = ? WHERE task_id = ?")
    .run(end === null ? "in-flight" : "ok", start, end, reply, usd, id)
}
const request = (id: string, runId: string, chatId: string, at: number) => {
  store.addCandidate({ id, runId, channel: "telegram", chatId, agentId: "coder", text: id, now: at })
  store.progress(id, at)
}

beforeAll(() => {
  closeDb()
  process.chdir(mkdtempSync(join(tmpdir(), "agentx-wall-cost-")))
  db = openDb({ quiet: true })!
  store = new RequestStore(db)
  trace("old-1", "coder", "a", NOW - 10 * H, NOW - 9 * H, "first answer", 1)
  trace("old-2", "pm", "a", NOW - 9.5 * H, NOW - 8 * H, "other")
  request("old", "old-1", "a", NOW - 10 * H)
  trace("old-3", "coder", "a", NOW - 7 * H, NOW - 6.5 * H, "  ")
  store.link("old", "run", "old-3", NOW - 7 * H)
  trace("live-1", "coder", "b", NOW - 10 * M, null, null)
  request("live", "live-1", "b", NOW - 10 * M)
})
afterAll(() => { closeDb(); process.chdir(home) })

it("gives each post what reading it alone gives, on the first build and the next", () => {
  for (let i = 0; i < 2; i++) {
    for (const p of wallPosts(deps(), 7)) {
      const { resumedFrom: _a, ...all } = p
      const { resumedFrom: _b, ...one } = wallPost(store.get(p.id)!, deps())
      expect(all).toEqual(one)
    }
  }
  expect(wallPosts(deps(), 7).find((p) => p.id === "old")!.result?.text).toBe("first answer")
})

it("loads only the reply the post shows", () => {
  expect(runsOfAll(db, ["old"]).get("old")!.map((r) => r.reply)).toEqual(["first answer", null])
})

it("reads no span again for a post whose runs are over, and still sees a new overlap on a live one", () => {
  const settled = new Map([["old", runsOfAll(db, ["old"]).get("old")!]])
  const first = concurrentOfAll(settled, deps()).get("old")!
  expect(first.map((o) => o.runs)).toEqual([["old-1", "old-2"]])
  expect(concurrentOfAll(settled, deps()).get("old")).toBe(first)

  const live = () => concurrentOfAll(runsOfAll(db, ["live"]), deps()).get("live")!
  expect(live()).toEqual([])
  trace("live-2", "pm", "b", NOW - 5 * M, null, null)
  expect(live().map((o) => o.runs)).toEqual([["live-1", "live-2"]])
  expect(live()).toEqual(concurrentOf(runsOfAll(db, ["live"]).get("live")!, deps()))
})

it("works a settled post out again when it gets a new run", () => {
  concurrentOfAll(runsOfAll(db, ["old"]), deps())
  trace("old-4", "coder", "a", NOW - 8.5 * H, NOW - 8.2 * H, "more")
  store.link("old", "run", "old-4", NOW - 6 * H)
  expect(concurrentOfAll(runsOfAll(db, ["old"]), deps()).get("old")!.map((o) => o.runs)).toEqual([["old-1", "old-2"], ["old-2", "old-4"]])
})

it("counts a goal's cost the same as goals(), with a price that lands late", () => {
  store.setGoal("old", { id: "g", title: "Goal" })
  store.setGoal("live", { id: "g", title: "Goal" })
  const same = () => expect(store.goalCounts()).toEqual(store.goals().map(({ requests: _, ...g }) => g))
  same()
  db.prepare("UPDATE task_traces SET cost_usd = 2 WHERE task_id = 'live-1'").run()
  same()
  db.prepare("UPDATE task_traces SET cost_usd = 3 WHERE task_id = 'live-1'").run()
  same()
  expect(store.goalCounts()[0].costUsd).toBe(4)
})

it("forgets the cost of a run whose trace was cleaned up", () => {
  const D = 24 * H
  trace("ancient", "coder", "c", NOW - 91 * D, NOW - 91 * D + M, "done", 7)
  request("kept", "ancient", "c", NOW - 91 * D)
  store.setGoal("kept", { id: "g2", title: "Old goal" })
  const goal = () => store.goalCounts().find((g) => g.id === "g2")!
  expect(goal().costUsd).toBe(7)
  pruneSqliteTables(db, 90)
  const { requests: _, ...fresh } = store.goals().find((g) => g.id === "g2")!
  expect(goal()).toEqual(fresh)
  expect(goal().costUsd).not.toBe(7)
})

it("finds every agent and every A2A chat through an index, not a full walk", () => {
  trace("handoff-1", "zoe", "a2a:pm:coder:dlg-1", NOW - 3 * H, NOW - 2 * H, "ok")
  trace("handoff-2", "zoe", "a2a:pm:zoe:dlg-1", NOW - 2 * H, NOW - H, "ok")
  trace("not-a2a", "zoe", "a2b:pm:other:dlg-1", NOW - H, NOW, "ok")
  const agents = (db.prepare(TRACE_AGENTS_SQL).all() as Array<{ a: string }>).map((r) => r.a)
  const distinct = (db.prepare("SELECT DISTINCT agent_id AS a FROM task_traces ORDER BY a").all() as Array<{ a: string }>).map((r) => r.a)
  expect(agents).toEqual(distinct)
  expect(agents.length).toBeGreaterThan(2)
  expect(db.prepare(A2A_CHATS_SQL).all()).toEqual([{ chat_id: "a2a:pm:zoe:dlg-1" }, { chat_id: "a2a:pm:coder:dlg-1" }])

  store.link("live", "delegation", "dlg-1", NOW - 3 * H)
  expect(openHandoffsTo(db, ["live"]).get("live")).toBe("zoe")

  const plan = (sql: string) => (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all() as Array<{ detail: string }>).map((r) => r.detail).join("\n")
  expect(plan(A2A_CHATS_SQL)).toMatch(/SEARCH task_traces USING COVERING INDEX idx_traces_chat_started \(chat_id>\? AND chat_id<\?\)/)
  expect(plan(TRACE_AGENTS_SQL)).not.toMatch(/SCAN task_traces(?! USING COVERING INDEX)/)
})

it("reads no agent when there are no runs", () => {
  db.exec("CREATE TEMP TABLE task_traces (agent_id TEXT)")
  try { expect(db.prepare(TRACE_AGENTS_SQL).all()).toEqual([]) } finally { db.exec("DROP TABLE temp.task_traces") }
})
