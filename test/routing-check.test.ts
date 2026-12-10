import { describe, it, expect, beforeEach } from "vitest"
import Database from "better-sqlite3"
import { checkRow, onModel, rowWhere, type CheckRow } from "../src/agents/routing-check"

const H = 3_600_000
const NOW = Date.parse("2026-12-10T00:00:00Z")
const SINCE = "2026-12-09T00:00:00Z"
const S = Date.parse(SINCE)
const ROW: CheckRow = { agent: "pm-agent", channel: "requests", job: "wake:job", model: "claude-sonnet-5-5", since: SINCE }

let db: Database.Database
let seq = 0
function run(p: { at: number; model: string; chat?: string; agent?: string; wake?: string | null; status?: string; resumed?: number; tokens?: number; usd?: number; chan?: string }) {
  db.prepare(`INSERT INTO task_traces (task_id, agent_id, channel, chat_id, model, status, started_at, input_tokens, output_tokens, cache_read_tokens, cache_create_tokens, resumed, cost_usd, wake_kind)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, ?, ?, ?)`).run(
    `t${++seq}`, p.agent ?? "pm-agent", p.chan ?? "requests", p.chat ?? `req-${seq}`, p.model, p.status ?? "ok", p.at,
    p.tokens ?? 1000, p.resumed ?? 0, p.usd ?? 0.1, p.wake === undefined ? "job" : p.wake)
}

beforeEach(() => {
  db = new Database(":memory:")
  db.exec(`CREATE TABLE task_traces (task_id TEXT PRIMARY KEY, agent_id TEXT, channel TEXT, chat_id TEXT, workflow_id TEXT, model TEXT, status TEXT,
    started_at INTEGER, input_tokens INTEGER, output_tokens INTEGER, cache_read_tokens INTEGER, cache_create_tokens INTEGER,
    tier2_input_tokens INTEGER, tier2_output_tokens INTEGER, tier2_cache_read_tokens INTEGER, tier2_cache_create_tokens INTEGER,
    resumed INTEGER, cost_usd REAL, wake_kind TEXT)`)
})

describe("routing check (#2891)", () => {
  it("keeps a row that applied, cost less and had no redos, against the span before since", () => {
    for (let i = 0; i < 10; i++) run({ at: S - 20 * H + i, model: "claude-opus-5-5", usd: 0.5, tokens: 2000 })
    for (let i = 0; i < 12; i++) run({ at: S + i * H, model: "claude-sonnet-5-5", usd: 0.2 })
    // Other jobs and agents do not count.
    run({ at: S + H, model: "claude-opus-5-5", wake: "plan-nudge" })
    run({ at: S + H, model: "claude-opus-5-5", agent: "devops-agent" })
    const c = checkRow(db, ROW, NOW)
    expect(c.verdict).toBe("keep")
    expect(c.after).toEqual({ runs: 12, medianTokens: 1000, usdPerRun: 0.2 })
    expect(c.before).toEqual({ runs: 10, medianTokens: 2000, usdPerRun: 0.5 })
    expect(c.appliedShare).toBe(1)
    expect(c.redos).toBe(0)
    expect(c.redoKinds).toEqual({})
  })

  it("flags a row to turn off when the chat gets another run on another model within an hour", () => {
    for (let i = 0; i < 10; i++) {
      run({ at: S + i * H, model: "claude-sonnet-5-5", chat: `req-${i}` })
      if (i < 2) run({ at: S + i * H + 30 * 60_000, model: "claude-opus-5-5", chat: `req-${i}`, wake: "owner-words" })
    }
    // A later run after the hour is not a redo.
    run({ at: S + 9 * H + 2 * H, model: "claude-opus-5-5", chat: "req-9", wake: "owner-words" })
    const c = checkRow(db, ROW, NOW)
    expect(c.redos).toBe(2)
    expect(c.redoKinds).toEqual({ "owner-words on claude-opus-5-5": 2 })
    expect(c.redoRate).toBe(0.2)
    expect(c.verdict).toBe("turn off")
  })

  it("counts a lean wake's hand-over to a full run apart, not as a redo (#2891 cut 2)", () => {
    for (let i = 0; i < 10; i++) {
      run({ at: S + i * H, model: "claude-sonnet-5-5", chat: `req-${i}` })
      if (i < 3) run({ at: S + i * H + 60_000, model: "claude-opus-5-5", chat: `req-${i}`, wake: "job-full" })
    }
    const c = checkRow(db, ROW, NOW)
    expect(c.redos).toBe(0)
    expect(c.handOvers).toBe(3)
    expect(c.handOverRate).toBe(0.3)
    expect(c.verdict).toBe("keep")
  })

  it("counts a lean request wake's <kind>-full hand-over the same way (#2891 cut 2b)", () => {
    const row: CheckRow = { ...ROW, job: "wake:plan-nudge" }
    for (let i = 0; i < 10; i++) {
      run({ at: S + i * H, model: "claude-sonnet-5-5", chat: `req-${i}`, wake: "plan-nudge" })
      if (i < 2) run({ at: S + i * H + 60_000, model: "claude-opus-5-5", chat: `req-${i}`, wake: "plan-nudge-full" })
    }
    // A real redo still counts: another wake on the agent's model.
    run({ at: S + 9 * H + 60_000, model: "claude-opus-5-5", chat: "req-9", wake: "owner-words" })
    const c = checkRow(db, row, NOW)
    expect(c.handOvers).toBe(2)
    expect(c.redos).toBe(1)
    expect(c.redoKinds).toEqual({ "owner-words on claude-opus-5-5": 1 })
  })

  it("says not applied when fresh runs stay on the old model; warm follow-ups do not count", () => {
    for (let i = 0; i < 10; i++) run({ at: S + i * H, model: "claude-sonnet-5-5" })
    for (let i = 0; i < 10; i++) run({ at: S + i * H + 1, model: "claude-opus-5-5" })
    for (let i = 0; i < 20; i++) run({ at: S + i * H + 2, model: "claude-opus-5-5", resumed: 1 })
    const c = checkRow(db, ROW, NOW)
    expect(c.fresh).toBe(20)
    expect(c.appliedShare).toBe(0.5)
    expect(c.verdict).toBe("not applied")
  })

  it("too few runs, an off row, and no since", () => {
    run({ at: S + H, model: "claude-sonnet-5-5" })
    expect(checkRow(db, ROW, NOW).verdict).toBe("too few runs")
    expect(checkRow(db, { ...ROW, off: "redos, 12-10" }, NOW).verdict).toBe("off")
    const c = checkRow(db, { ...ROW, since: undefined }, NOW, 7)
    expect(c.before).toBeNull()
    expect(c.from).toBe(NOW - 7 * 24 * H)
  })

  it("matches a cron or workflow job by id, and a model with a suffix", () => {
    expect(rowWhere({ channel: "cron", job: "bankfeed-daily", model: "m" }).args).toEqual(["cron", "bankfeed-daily", "cron:bankfeed-daily"])
    expect(onModel("claude-sonnet-5-5[1m]", "claude-sonnet-5-5")).toBe(true)
    expect(onModel("claude-sonnet-5-5-20261201", "claude-sonnet-5-5")).toBe(true)
    expect(onModel("claude-opus-5-5", "claude-sonnet-5-5")).toBe(false)
    for (let i = 0; i < 10; i++) run({ at: S + i * H, model: "claude-sonnet-5-5", chan: "cron", chat: "cron:bankfeed-daily", wake: null })
    expect(checkRow(db, { channel: "cron", job: "bankfeed-daily", model: "claude-sonnet-5-5", since: SINCE }, NOW).after.runs).toBe(10)
  })
})
