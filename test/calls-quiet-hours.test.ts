import { machineTimeZone } from "../src/utils/time-zone"
import { describe, it, expect, beforeEach } from "vitest"
import Database from "better-sqlite3"
import { CallStore } from "../src/calls/store"
import { CallService, QUIET_NOTE, type CallDeps } from "../src/calls/service"
import { quietUntil, quietText } from "../src/calls/quiet-hours"
import { callsSchema, type CallsConfig } from "../src/daemon/config"

// Quiet hours (#3256, Anis 2026-12-10): no agent rings the owner between
// 23:00 and 07:00 Tunis. Tunis is UTC+1 all year.

const at = (iso: string) => Date.parse(iso)
/** 23:30 Tunis on 2026-12-09. */
const NIGHT = at("2026-12-09T22:30:00Z")
/** 07:00 Tunis on 2026-12-10. */
const SEVEN = at("2026-12-10T06:00:00Z")

let now: number
let cfg: CallsConfig
let critical: Set<string>
let logs: string[]
let notices: Array<{ title: string }>
let calls: CallService
let store: CallStore

beforeEach(() => {
  now = NIGHT
  cfg = callsSchema.parse({ allow: ["writer"], quietHours: { timeZone: "Africa/Tunis" } })
  critical = new Set()
  logs = []
  notices = []
  store = new CallStore(new Database(":memory:"))
  const deps: CallDeps = {
    store,
    config: () => cfg,
    agentName: (id) => ({ writer: "Writer" } as Record<string, string>)[id] ?? null,
    isRunningTurn: (id, p) => p.taskId === `task-${id}`,
    alert: async (n) => { notices.push(n) },
    focus: () => ({ active: false, mode: null, reason: "off" }),
    callbackCritical: (ref) => critical.has(ref.id),
    now: () => now,
    log: (m) => logs.push(m),
  }
  calls = new CallService(deps)
  // The desk is up, so a call that is let through rings there.
  calls.ringing({ client: "orb", idleSeconds: 0 })
})

const ask = (input: Record<string, unknown> = {}) =>
  calls.request({ agentId: "writer", reason: "Need your yes on the deploy", ...input }, { taskId: "task-writer" })

describe("quiet hours window", () => {
  const q = callsSchema.parse({ quietHours: { timeZone: "Africa/Tunis" } }).quietHours
  it("defaults to 23:00–07:00 in the machine's own time zone, on", () => {
    expect(callsSchema.parse({}).quietHours).toEqual({ enabled: true, start: "23:00", end: "07:00", timeZone: machineTimeZone() })
  })
  it("is quiet from 23:00 to 06:59 Tunis and ends at 07:00", () => {
    expect(quietUntil(at("2026-12-09T21:59:00Z"), q)).toBeNull() // 22:59
    expect(quietUntil(at("2026-12-09T22:00:00Z"), q)).toBe(SEVEN) // 23:00
    expect(quietUntil(NIGHT + 17_000, q)).toBe(SEVEN) // 23:30:17
    expect(quietUntil(at("2026-12-10T02:18:20Z"), q)).toBe(SEVEN) // 03:18
    expect(quietUntil(at("2026-12-10T05:59:59Z"), q)).toBe(SEVEN) // 06:59:59
    expect(quietUntil(SEVEN, q)).toBeNull() // 07:00
  })
  it("handles a window that does not cross midnight, and off", () => {
    const day = { ...q, start: "13:00", end: "14:00" }
    expect(quietUntil(at("2026-12-10T12:30:00Z"), day)).toBe(at("2026-12-10T13:00:00Z"))
    expect(quietUntil(at("2026-12-10T13:00:00Z"), day)).toBeNull()
    expect(quietUntil(NIGHT, { ...q, enabled: false })).toBeNull()
  })
  it("rejects a bad time or zone", () => {
    expect(() => callsSchema.parse({ quietHours: { start: "25:00" } })).toThrow()
    expect(() => callsSchema.parse({ quietHours: { timeZone: "Mars/Base" } })).toThrow()
  })
})

describe("a call in quiet hours", () => {
  it("at 23:30 Tunis is held, and the caller is told until when", async () => {
    const r = await ask()
    expect(r.ok && r.rang).toBe(false)
    const call = r.ok ? r.call : null
    expect(call).toMatchObject({ status: "later", ringAgainAt: SEVEN, note: QUIET_NOTE, ringWhy: "held until 07:00, quiet hours" })
    expect(quietText(cfg.quietHours)).toBe("held until 07:00, quiet hours")
    expect(notices).toEqual([])
    // `agentx call list` shows it held.
    expect(calls.list({}).map((c) => c.note)).toEqual([QUIET_NOTE])
  })

  it("rings at 07:00", async () => {
    const r = await ask()
    now = SEVEN - 1000
    await calls.sweep()
    expect(store.get(r.ok ? r.call.id : "")!.status).toBe("later")
    now = SEVEN
    await calls.sweep()
    expect(store.get(r.ok ? r.call.id : "")).toMatchObject({ status: "ringing", ringingSince: SEVEN, note: null })
  })

  it("is held even when urgent", async () => {
    const r = await ask({ urgency: "urgent" })
    expect(r.ok && r.call.status).toBe("later")
  })

  it("a second call from the same agent is refused and points at the held one", async () => {
    await ask()
    const r = await ask({ reason: "again" })
    expect(r.ok).toBe(false)
    expect(!r.ok && r.error).toContain("held until 07:00, quiet hours")
  })

  it("critical needs a reason, then rings and is logged", async () => {
    const bare = await ask({ urgency: "critical" })
    expect(!bare.ok && bare.status).toBe(400)
    const r = await ask({ urgency: "critical", criticalReason: "the production database is down" })
    expect(r.ok && r.call.status).toBe("ringing")
    expect(logs.some((l) => l.includes("rings in quiet hours: critical: the production database is down"))).toBe(true)
  })

  it("rings by day", async () => {
    now = at("2026-12-10T09:00:00Z")
    const r = await ask()
    expect(r.ok && r.call.status).toBe("ringing")
  })

  it("off in config: rings", async () => {
    cfg.quietHours.enabled = false
    const r = await ask()
    expect(r.ok && r.call.status).toBe("ringing")
  })

  it("a call the owner places is not held", async () => {
    const r = await calls.ownerCall({ agentId: "writer", reason: "Talk to me" })
    expect(r.ok && r.call.status).toBe("ringing")
  })
})

describe("call-backs in quiet hours (last night's six rings)", () => {
  it("are held, join one call, and ring once at 07:00", async () => {
    const a = await calls.callback({ agentId: "writer", ref: { id: "req-a", state: "waiting_owner" }, headline: "Proof check fix" })
    expect(a.placed).toBe("held")
    now += 3 * 3_600_000
    const b = await calls.callback({ agentId: "writer", ref: { id: "req-b", state: "waiting_owner" }, headline: "Token use" })
    expect(b.placed).toBe("joined")
    expect(store.list({ limit: 10 })).toHaveLength(1)
    expect(notices).toEqual([])
    now = SEVEN
    await calls.sweep()
    const [call] = store.list({ limit: 10 })
    expect(call.status).toBe("ringing")
    expect(call.about?.map((r) => r.id)).toEqual(["req-a", "req-b"])
  })

  it("a call-back for a critical request rings and is logged", async () => {
    critical.add("req-c")
    const r = await calls.callback({ agentId: "writer", ref: { id: "req-c", state: "waiting_owner" }, headline: "Site down" })
    expect(r.placed).toBe("rang")
    expect(logs.some((l) => l.includes("rings in quiet hours: critical request req-c"))).toBe(true)
  })
})
