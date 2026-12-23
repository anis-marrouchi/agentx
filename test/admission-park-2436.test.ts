import { afterEach, describe, expect, it } from "vitest"
import { mkdtempSync, rmSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { closeDb, openDb } from "../src/storage/sqlite"
import { EXPIRED_KEEP_MS, parkRun, takeParkedRuns, type ParkedRun } from "../src/storage/parked-runs"
import { PARK_FALLBACK_MS, parkableOrigin, parkedAsRun, parkedRow } from "../src/admission/park"
import { RESUME_DELIVERY_FLAG, originToStart, parseOrigin, type DirectOrigin, type RunOrigin } from "../src/agents/resume/origin"

// #2436 — a run still in the node queue at a restart is stored and started
// once by the next daemon, when a resumer can deliver its answer.

const a2a = (extra: Record<string, unknown> = {}): RunOrigin => ({ kind: "direct", context: { channel: "a2a", chatId: "pm-agent", sender: "agent:pm-agent", ...extra } })
const opts = { delegated: false, keepOnClose: false }

describe("which queued runs are parked", () => {
  it("parks agent-to-agent runs that name their caller, and mesh runs", () => {
    expect(parkableOrigin(a2a(), opts)).toBeTruthy()
    expect(parkableOrigin({ kind: "mesh", channel: "gitlab", chatId: "1" }, opts)).toBeTruthy()
  })

  it("does not park chat, delegated helpers, plan steps, sprint lanes, workflow steps, schedules or resume deliveries", () => {
    expect(parkableOrigin({ kind: "router", adapter: "telegram", message: {} }, { ...opts, keepOnClose: true })).toBeNull()
    expect(parkableOrigin(a2a(), { ...opts, delegated: true })).toBeNull()
    for (const channel of ["requests", "sprint", "workflow", "cron", "webhook", "heartbeat"]) {
      expect(parkableOrigin({ kind: "direct", context: { channel, chatId: "x", sender: "agent:pm-agent" } }, opts)).toBeNull()
    }
    expect(parkableOrigin(a2a({ [RESUME_DELIVERY_FLAG]: true }), opts)).toBeNull()
    // The delegation manager sends these again itself: parking would run them twice.
    expect(parkableOrigin(a2a({ initiator: { kind: "agent", id: "pm-agent" } }), opts)).toBeNull()
    expect(parkableOrigin(a2a({ delegation: { taskId: "d1", from: "coder-agent", status: "done" } }), opts)).toBeNull()
  })

  it("expires after the queue's time limit, or 24 h when it has none (C1)", () => {
    const base = { id: "p1", agentId: "b", channel: "a2a", enqueuedAt: 1, now: 1000, message: "hi", origin: a2a() }
    expect(parkedRow({ ...base, maxWaitMinutes: 60 })!.expiresAt).toBe(1000 + 60 * 60_000)
    expect(parkedRow({ ...base, maxWaitMinutes: 0 })!.expiresAt).toBe(1000 + PARK_FALLBACK_MS)
  })

  it("keeps what is left of its wait, for the first start only (#3288)", () => {
    const base = { id: "p1", agentId: "b", channel: "a2a", enqueuedAt: 1, now: 1000, message: "hi", origin: a2a(), maxWaitMinutes: 60 }
    const stored = (dropAt: number | null) => parseOrigin(parkedRow({ ...base, dropAt })!.origin) as DirectOrigin
    expect(originToStart(stored(61_000))).toEqual({ origin: a2a(), slotWaitMs: 60_000 })
    // Past its time already: dropped on the next pass, not given a full wait.
    expect(originToStart(stored(500)).slotWaitMs).toBe(1)
    expect(originToStart(stored(null))).toEqual({ origin: a2a() })
  })

  it("redacts credentials in the message and the context (C3)", () => {
    const row = parkedRow({
      id: "p1", agentId: "b", channel: "a2a", enqueuedAt: 1, now: 2, maxWaitMinutes: 60,
      message: "use password: hunter2hunter2", origin: a2a({ note: "Bearer sk-ant-abcdefghijklmnopqrstuvwxyz" }),
    })!
    expect(row.message).not.toMatch(/hunter2/)
    expect(row.origin).not.toMatch(/sk-ant-abcdef/)
    expect(parkedAsRun(row)).toMatchObject({ taskId: "p1", originalMessage: row.message, resumeOrigin: row.origin, resumeAttempt: 0 })
  })
})

describe("admission_parked table", () => {
  let dir = ""
  afterEach(() => { closeDb(); if (dir) rmSync(dir, { recursive: true, force: true }) })
  const row = (id: string, enqueuedAt: number, expiresAt: number): ParkedRun => ({
    id, agentId: "b", channel: "a2a", chatId: "pm-agent", enqueuedAt, parkedAt: 100, expiresAt, message: `m ${id}`, origin: JSON.stringify(a2a()),
  })

  it("hands each run out once, oldest first; expired rows are kept 7 days, then deleted", () => {
    dir = mkdtempSync(join(tmpdir(), "agentx-park-"))
    const db = openDb({ path: join(dir, "db.sqlite") })!
    parkRun(db, row("late", 20, 10_000))
    parkRun(db, row("early", 10, 10_000))
    parkRun(db, row("old", 5, 500))
    const first = takeParkedRuns(db, 1000)
    expect(first.start.map((r) => r.id)).toEqual(["early", "late"])
    expect(first.expired.map((r) => r.id)).toEqual(["old"])
    // A second boot on the same database gets nothing: nothing runs twice.
    expect(takeParkedRuns(db, 1001)).toEqual({ start: [], expired: [] })
    expect((db.prepare("SELECT COUNT(*) AS n FROM admission_parked").get() as any).n).toBe(1)
    takeParkedRuns(db, 1000 + EXPIRED_KEEP_MS + 1)
    expect((db.prepare("SELECT COUNT(*) AS n FROM admission_parked").get() as any).n).toBe(0)
  })
})
