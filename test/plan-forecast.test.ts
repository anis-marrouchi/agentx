import { describe, it, expect, beforeEach, afterEach } from "vitest"
import Database from "better-sqlite3"
import { planRunway, type PlanSample } from "../src/agents/plan-runway"
import { RESERVE_POINTS, forecastSweep, pickFallback, roomOf, type AccountForecast } from "../src/agents/plan-forecast"

const NOW = Date.parse("2026-12-09T20:00:00Z")
const MIN = 60_000
const HOUR = 60 * MIN

/** A window read an hour ago and now, from `from` to `to` percent, resetting in `resetH` hours. */
function win(from: number, to: number, resetH: number, now = NOW) {
  const k = { node: "mac", cli: "x", account: "x", window: "five_hour" }
  const samples: PlanSample[] = [
    { ...k, readAt: now - HOUR, utilization: from / 100, resetsAt: NOW + resetH * HOUR },
    { ...k, readAt: now, utilization: to / 100, resetsAt: NOW + resetH * HOUR },
  ]
  return planRunway(samples, now)
}
const acct = (cli: string, account: string, five: ReturnType<typeof win>, extra: Partial<AccountForecast> = {}): AccountForecast =>
  ({ cli, account, windows: { five_hour: five }, ...extra })

describe("pickFallback", () => {
  it("picks the eligible account with the most room that covers the need", () => {
    const reserved = new Map<string, number>()
    const pick = pickFallback({ cli: "claude-code", account: "default" }, [
      acct("claude-code", "default", win(40, 70, 2)),
      acct("claude-code", "second", win(20, 20, 3)),
      acct("codex-cli", "default", win(5, 5, 3)),
    ], 60, reserved)
    expect(pick).toMatchObject({ cli: "codex-cli", account: "default", room: 95 - RESERVE_POINTS })
    expect(reserved.get("codex-cli/default")).toBe(60)
  })

  it("keeps a reserve: an account with room only inside its reserve is not picked", () => {
    const pick = pickFallback({ cli: "claude-code", account: "default" }, [acct("codex-cli", "default", win(30, 30, 3))], 60, new Map())
    expect(roomOf(acct("codex-cli", "default", win(30, 30, 3)))).toBe(70 - RESERVE_POINTS)
    expect(pick).toBeNull() // 55 points of room for a 60 point need
  })

  it("counts what earlier recommendations reserved", () => {
    const reserved = new Map([["codex-cli/default", 40]])
    expect(pickFallback({ cli: "claude-code", account: "default" }, [acct("codex-cli", "default", win(0, 0, 3))], 50, reserved)).toBeNull()
  })

  it("never picks a held, unread, stale or at-risk account", () => {
    const stale = planRunway([{ node: "m", cli: "c", account: "a", window: "five_hour", readAt: NOW - 2 * HOUR, utilization: 0, resetsAt: NOW + HOUR }], NOW)
    const pick = pickFallback({ cli: "claude-code", account: "default" }, [
      acct("antigravity-cli", "default", win(0, 0, 3), { held: "Gemini floor (#3128)" }),
      acct("codex-cli", "unread", planRunway([], NOW)),
      acct("codex-cli", "stale", stale),
      acct("claude-code", "second", win(10, 60, 4)), // 50/h, runs out before its reset
    ], 10, new Map())
    expect(pick).toBeNull()
  })
})

describe("forecastSweep: a simulated pre-reset crossing", () => {
  let db: Database.Database
  const told: { to: string; text: string }[] = []
  const notify = (to: string, text: string) => { told.push({ to, text }) }
  beforeEach(() => { db = new Database(":memory:"); told.length = 0 })
  afterEach(() => db.close())

  const running = [{ agent: "coder-agent", cli: "claude-code", account: "default" }]

  it("tells the agent and the lead once per risk episode, naming the fallback", () => {
    const accounts = [acct("claude-code", "default", win(40, 70, 2)), acct("codex-cli", "default", win(10, 10, 3))]
    const first = forecastSweep(running, accounts, { db, notify, lead: "pm-agent", now: NOW })
    expect(first).toHaveLength(1)
    expect(told.map((t) => t.to)).toEqual(["coder-agent", "pm-agent"])
    expect(told[0].text).toContain('Recommended fallback: codex-cli account "default"')

    // The same window, read again later and still at risk: no second notice.
    const later = [acct("claude-code", "default", win(55, 85, 2)), accounts[1]]
    expect(forecastSweep(running, later, { db, notify, lead: "pm-agent", now: NOW + 30 * MIN })).toHaveLength(0)
    expect(told).toHaveLength(2)
  })

  it("a new reset window is a new episode", () => {
    forecastSweep(running, [acct("claude-code", "default", win(40, 70, 2))], { db, notify, lead: "pm-agent", now: NOW })
    forecastSweep(running, [acct("claude-code", "default", win(40, 70, 5))], { db, notify, lead: "pm-agent", now: NOW })
    expect(told.filter((t) => t.to === "coder-agent")).toHaveLength(2)
  })

  it("says plainly when no safe fallback is available", () => {
    const sent = forecastSweep(running, [acct("claude-code", "default", win(40, 70, 2)), acct("codex-cli", "default", win(80, 80, 3))], { db, notify, lead: "pm-agent", now: NOW })
    expect(sent[0].fallback).toBeNull()
    expect(told[0].text).toContain("No safe fallback")
  })

  it("sends nothing when the account lasts to its reset", () => {
    expect(forecastSweep(running, [acct("claude-code", "default", win(40, 45, 2))], { db, notify, lead: "pm-agent", now: NOW })).toHaveLength(0)
    expect(told).toHaveLength(0)
  })

  it("shares room across concurrent recommendations", () => {
    const two = [...running, { agent: "cx-agent", cli: "claude-code", account: "second" }]
    const accounts = [
      acct("claude-code", "default", win(40, 70, 2)), // needs 60
      acct("claude-code", "second", win(40, 70, 2)), // needs 60
      acct("codex-cli", "default", win(0, 0, 3)), // 85 after reserve: room for one
    ]
    const sent = forecastSweep(two, accounts, { db, notify, lead: "pm-agent", now: NOW })
    expect(sent.map((s) => s.fallback?.account ?? null)).toEqual(["default", null])
  })

  it("with no lead set, tells only the agent", () => {
    forecastSweep(running, [acct("claude-code", "default", win(40, 70, 2))], { db, notify, now: NOW })
    expect(told.map((t) => t.to)).toEqual(["coder-agent"])
  })

  it("a lead at risk is told once, not twice", () => {
    forecastSweep([{ agent: "pm-agent", cli: "claude-code", account: "default" }], [acct("claude-code", "default", win(40, 70, 2))], { db, notify, lead: "pm-agent", now: NOW })
    expect(told.map((t) => t.to)).toEqual(["pm-agent"])
  })
})
