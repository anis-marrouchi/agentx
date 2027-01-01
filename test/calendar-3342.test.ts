import { describe, it, expect, beforeEach, afterEach } from "vitest"
import Database from "better-sqlite3"
import { RequestStore } from "../src/requests/store"
import { JobStore } from "../src/jobs/store"
import { SlotStore } from "../src/requests/slot-store"
import { RequestTracker, type RequestSettings } from "../src/requests/tracker"
import { handleRequestsApi, type RequestsApiDeps } from "../src/requests/daemon-api"
import { DEFAULT_DUE_TIME_SETTINGS, describeDue, dueTimesCtx, type DueTimeMode, type DueTimeSettings } from "../src/requests/due-times"
import { ensureLabelTables } from "../src/requests/label-store"
import { schedule, type QueueItem } from "../src/requests/slots"
import { giveFreedSlots, replanSlips } from "../src/requests/replan"
import { calendarOf, calendarText } from "../src/requests/calendar"
import { busyHoursOf, shareAt, type BusyHours } from "../src/requests/busy"

// The calendar an agent promises from (#3342): slots, the cap, late work,
// and the time kept for the owner. A fake clock throughout.

const MIN = 60_000
const HOUR = 60 * MIN
const T0 = Date.UTC(2030, 0, 14, 8, 0, 0)

let db: Database.Database
let store: RequestStore
let slots: SlotStore
let tracker: RequestTracker
let told: Array<{ to: string; text: string; id: string }>

const settings: RequestSettings = { enabled: true, channels: [], from: ["telegram:4242"], staleAfterHours: 24, retentionDays: 90 }

beforeEach(() => {
  db = new Database(":memory:")
  store = new RequestStore(db)
  new JobStore(db)
  slots = new SlotStore(db)
  tracker = new RequestTracker(store, () => settings, () => {}, () => T0)
  told = []
})
afterEach(() => { db.close() })

const ctxOf = (now: number, over: Partial<DueTimeSettings> = {}, mode: DueTimeMode = "on") =>
  dueTimesCtx(db, { ...DEFAULT_DUE_TIME_SETTINGS, mode, ...over }, { capacity: 4, lanes: () => 1, now: () => now, tell: (to, text, id) => told.push({ to, text, id }) }, slots)

const deps = (now: number, over: Partial<DueTimeSettings> = {}, mode: DueTimeMode = "on"): RequestsApiDeps => ({
  store, tracker, enabled: true, now, hasAgent: (id) => ["writer", "pm"].includes(id),
  runningTurn: (agentId) => ({ channel: "telegram", chatId: `chat-${agentId}` }),
  dueTimes: ctxOf(now, over, mode),
})

let n = 0
function promise(body: Record<string, unknown>, now = T0, over: Partial<DueTimeSettings> = {}, mode: DueTimeMode = "on") {
  const res = handleRequestsApi("POST", "/requests", { agentId: "writer", action: "promise", owedTo: "pm", text: `Write the summary ${++n}`, ...body }, deps(now, over, mode))
  expect(res.status, JSON.stringify(res.body)).toBe(200)
  return res.body as any
}

/** Finished work of the writer, each `active` minutes long and `elapsed` from the ask. */
function finished(count: number, active: number, elapsed: number, labels: Record<string, string> = { kind: "content" }) {
  ensureLabelTables(db)
  const cols = (db.prepare("PRAGMA table_info(job_durations)").all() as Array<{ name: string; notnull: number; type: string }>)
  for (let i = 0; i < count; i++) {
    const row: Record<string, unknown> = {}
    for (const c of cols) if (c.notnull) row[c.name] = c.type === "INTEGER" || c.type === "REAL" ? 0 : ""
    Object.assign(row, { request_id: `old-${active}-${i}`, agent_id: "writer", labels: JSON.stringify(labels), runs: 1, active_minutes: active, elapsed_minutes: elapsed, closed_at: T0 - HOUR })
    row.by_day = "{}"
    const keys = Object.keys(row)
    db.prepare(`INSERT INTO job_durations (${keys.join(", ")}) VALUES (${keys.map(() => "?").join(", ")})`).run(...Object.values(row))
  }
}

const item = (id: string, over: Partial<QueueItem> = {}): QueueItem => ({ id, agentId: "writer", priority: "normal", estimateMinutes: 60, createdAt: T0, ...over })
const opts = { now: T0, capacity: 4, lanes: () => 1, factor: () => 2, defaultMinutes: () => 30 }

describe("slots from finished work (#3342)", () => {
  it("counts measured minutes as they are, and ends no earlier than the usual time from the ask to done", () => {
    const plan = schedule([item("a", { measured: true, elapsedMinutes: 600 }), item("b", { createdAt: T0 + 1 })], opts)
    expect(plan.get("a")).toMatchObject({ minutes: 60, endAt: T0 + 600 * MIN })
    // The agent is free again after the work itself, not after the wait.
    expect(plan.get("b")).toMatchObject({ startAt: T0 + HOUR, minutes: 120 })
  })

  it("a promise with no estimate is placed with the history of its labels, and says which", () => {
    finished(6, 40, 200)
    const due = promise({}).due
    expect(due.inputs).toMatchObject({ estimateFrom: "history", estimateMinutes: 40, factor: 1, sample: 6, elapsedMinutes: 200 })
    expect(due.dueAt).toBeGreaterThanOrEqual(T0 + 200 * MIN)
    expect(describeDue(due)).toContain("40 min of work (from 6 finished jobs: ")
  })

  it("with too little history it says so", () => {
    finished(4, 40, 200)
    const due = promise({}).due
    expect(due.inputs.estimateFrom).toBe("default")
    expect(describeDue(due)).toContain("no estimate yet: counted as 30 min")
  })

  it("names the work a new slot moves, and tells its requester once", () => {
    const first = promise({ estimateMinutes: 60 })
    const due = promise({ estimateMinutes: 60, priority: "high" }, T0 + MIN).due
    expect(due.moves).toHaveLength(1)
    expect(due.moves[0]).toMatchObject({ id: first.request.id, requester: "pm", from: T0 + HOUR })
    expect(describeDue(due)).toContain(first.request.id)
    expect(told).toHaveLength(1)
    expect(told[0]).toMatchObject({ to: "pm", id: first.request.id })
  })
})

describe("work that runs late (#3342)", () => {
  it("moves the daemon's due times behind it and tells each requester once", () => {
    // Made one after the other: the order of the queue.
    const late = promise({ estimateMinutes: 60 }, T0 - MIN)
    const behind = promise({ estimateMinutes: 60 })
    const own = promise({ due: new Date(T0 + 150 * MIN).toISOString() }, T0 + MIN)
    const now = T0 + 100 * MIN
    expect(replanSlips(ctxOf(now), now)).toBe(1)
    expect(store.get(late.request.id)!.dueAt).toBe(T0 + 59 * MIN)
    expect(store.get(behind.request.id)!.dueAt).toBe(now + 120 * MIN)
    expect(store.get(own.request.id)!.dueAt).toBe(T0 + 150 * MIN)
    expect(told).toHaveLength(1)
    expect(told[0]).toMatchObject({ to: "pm", id: behind.request.id })
    expect(told[0].text).toContain(`(${late.request.id}, @writer) is running late`)
    expect(replanSlips(ctxOf(now + MIN), now + MIN)).toBe(0)
    expect(told).toHaveLength(1)
  })

  it("does nothing in shadow", () => {
    promise({ estimateMinutes: 60 }); promise({ estimateMinutes: 60 })
    expect(replanSlips(ctxOf(T0 + 100 * MIN, {}, "shadow"), T0 + 100 * MIN)).toBe(0)
  })
})

describe("the cap on open promises (#3342)", () => {
  const cap = { maxOpenPromises: 2 }

  it("queues the next promise with no due time, and gives it a slot when one is free", () => {
    const a = promise({ estimateMinutes: 30 }, T0, cap)
    promise({ estimateMinutes: 30 }, T0, cap)
    const c = promise({ estimateMinutes: 30 }, T0, cap)
    expect(c.due).toMatchObject({ dueAt: null, queued: { open: 2, cap: 2 } })
    expect(describeDue(c.due)).toMatch(/^Queued, with no due time yet: you have 2 open promises/)
    expect(store.get(c.request.id)!.dueAt).toBeNull()
    // The requests check does not ask its agent for a due time.
    expect(store.noDueUnasked(T0 + HOUR, 10).map((r) => r.id)).not.toContain(c.request.id)
    const now = T0 + 10 * MIN
    expect(giveFreedSlots(ctxOf(now, cap), store, now)).toBe(0)
    db.prepare("UPDATE requests SET state = 'done', closed_at = ? WHERE id = ?").run(now, a.request.id)
    expect(giveFreedSlots(ctxOf(now, cap), store, now)).toBe(1)
    expect(store.get(c.request.id)!.dueAt).toBe(now + HOUR)
    expect(told.map((t) => t.to).sort()).toEqual(["pm", "writer"])
    expect(giveFreedSlots(ctxOf(now, cap), store, now)).toBe(0)
  })

  it("keeps the time the agent gave for when the slot is free", () => {
    const a = promise({ estimateMinutes: 30 }, T0, { maxOpenPromises: 1 })
    const b = promise({ due: new Date(T0 + 5 * HOUR).toISOString() }, T0, { maxOpenPromises: 1 })
    expect(b.due.dueAt).toBeNull()
    db.prepare("UPDATE requests SET state = 'done', closed_at = ? WHERE id = ?").run(T0, a.request.id)
    giveFreedSlots(ctxOf(T0 + MIN, { maxOpenPromises: 1 }), store, T0 + MIN)
    expect(store.get(b.request.id)).toMatchObject({ dueAt: T0 + 5 * HOUR, dueBy: "writer" })
  })

  it("does not hold back a time the requester set, nor anything in shadow", () => {
    promise({ estimateMinutes: 30 }, T0, { maxOpenPromises: 1 })
    const b = promise({ estimateMinutes: 30, due: new Date(T0 + 5 * HOUR).toISOString(), dueSource: { kind: "requester", text: "by one" } }, T0, { maxOpenPromises: 1 })
    expect(b.due.dueAt).toBe(T0 + 5 * HOUR)
    promise({ estimateMinutes: 30, due: new Date(T0 + 6 * HOUR).toISOString() }, T0, { maxOpenPromises: 1 }, "shadow")
    expect(slots.capped()).toEqual([])
  })
})

describe("busy hours and the owner's part (#3342)", () => {
  const flat: BusyHours = { hours: Array(24).fill(0), weekdays: Array(7).fill(0), total: 0 }

  it("keeps the owner's part of each hour free, for this agent only", () => {
    const share = (agentId: string) => (agentId === "writer" ? shareAt(flat, 0.5, T0) : 1)
    const plan = schedule([item("a", { measured: true }), item("b", { agentId: "pm", measured: true })], { ...opts, share })
    expect(plan.get("a")!.endAt).toBe(T0 + 2 * HOUR)
    expect(plan.get("b")!.endAt).toBe(T0 + HOUR)
  })

  it("is used in a promise's due time", () => {
    expect(promise({ estimateMinutes: 48 }, T0, { ownerBuffer: 0.2 }).due.dueAt).toBe(T0 + HOUR)
  })

  it("learns the busy hours from when work came in and keeps more free then", () => {
    for (let i = 0; i < 70; i++) {
      // Every day of the week, all in the same hour.
      store["db"].prepare("INSERT INTO requests (id, channel, chat_id, agent_id, text, state, created_at, updated_at) VALUES (?, 'a2a', 'c', 'writer', 't', 'done', ?, ?)")
        .run(`in-${i}`, T0 - (1 + (i % 7)) * 24 * HOUR, T0)
    }
    const busy = busyHoursOf(db, "writer", T0)
    expect(busy.total).toBe(70)
    expect(shareAt(busy, 0.02, T0)).toBeLessThan(shareAt(busy, 0.02, T0 + 3 * HOUR))
    expect(shareAt(busy, 0.02, T0 + 3 * HOUR)).toBe(1)
    expect(shareAt(busy, 0.8, T0)).toBe(0.2)
  })
})

describe("the calendar (#3342)", () => {
  it("lists the agent's work in order with its slots, then what is queued without one", () => {
    const a = promise({ estimateMinutes: 30 }, T0, { maxOpenPromises: 2 })
    const b = promise({ estimateMinutes: 30 }, T0, { maxOpenPromises: 2 })
    const c = promise({ estimateMinutes: 30 }, T0, { maxOpenPromises: 2 })
    const cal = calendarOf(ctxOf(T0, { maxOpenPromises: 2 }), db, T0, { agentId: "writer" })
    expect(cal.lines.map((l) => [l.id, l.queued])).toEqual([[a.request.id, false], [b.request.id, false], [c.request.id, true]])
    // The slot and the promise are one: the same end and due time.
    expect(cal.lines[1]).toMatchObject({ startAt: T0 + 30 * MIN, endAt: T0 + HOUR, dueAt: T0 + HOUR, own: false, estimate: "30 min of work, as its agent said", estimated: true })
    const text = calendarText(cal, T0)
    expect(text).toContain("It is 2030-01-14 08:00 UTC.")
    expect(text).toContain("queued, no slot yet")
    expect(calendarOf(ctxOf(T0), db, T0, { agentId: "pm" }).total).toBe(0)
  })
})
