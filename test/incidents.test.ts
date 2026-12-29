import { describe, expect, it, beforeEach } from "vitest"
import { mkdtempSync, existsSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { senseAll, DEFAULT_LINES, incidentWakeAdmission, type SensorReadings } from "../src/incidents/sensors"
import { IncidentLedger, ownersOf } from "../src/incidents/ledger"
import { SensorLoop } from "../src/incidents/loop"
import { formatIncidents } from "../src/incidents/format"
import { TypedEventBus } from "../src/events/bus"
import { publishNamedEvent } from "../src/events/emit"
import type { WakeRecord } from "../src/events/wake-journal"

const ok: SensorReadings = { diskFreeMB: 50_000, memAvailableMB: 8000, swapUsedMB: 100, sessionShare: 0.2, queue: { waiting: 0, oldestSeconds: 0 } }
const MIN = 60_000

describe("sensors only emit", () => {
  it("sends nothing while every reading is fine", () => {
    expect(senseAll(ok, DEFAULT_LINES, {}, 0).emits).toEqual([])
  })

  it("sends disk_low once, again after repeatMinutes, and disk_ok only past the margin", () => {
    const low = { ...ok, diskFreeMB: 3000 }
    const a = senseAll(low, DEFAULT_LINES, {}, 0)
    expect(a.emits.map((e) => e.name)).toEqual(["machine.disk_low"])
    expect(a.emits[0].urgent).toBe(true)
    expect(senseAll(low, DEFAULT_LINES, a.state, 30 * MIN).emits).toEqual([])
    const again = senseAll(low, DEFAULT_LINES, a.state, 61 * MIN)
    expect(again.emits.map((e) => e.name)).toEqual(["machine.disk_low"])
    // Just over the line but inside the margin: still open, no _ok.
    const edge = senseAll({ ...ok, diskFreeMB: 5200 }, DEFAULT_LINES, again.state, 62 * MIN)
    expect(edge.emits).toEqual([])
    const back = senseAll(ok, DEFAULT_LINES, edge.state, 63 * MIN)
    expect(back.emits.map((e) => e.name)).toEqual(["machine.disk_ok"])
    expect(back.state["machine.disk_low"]).toEqual({ open: false })
  })

  it("covers memory, swap, the session window and the held queue", () => {
    const r: SensorReadings = { diskFreeMB: 50_000, memAvailableMB: 500, swapUsedMB: 9000, sessionShare: 0.95, queue: { waiting: 2, oldestSeconds: 20 * 60, label: "coder-agent: a2a", blockedBy: ["memory"] } }
    const names = senseAll(r, DEFAULT_LINES, {}, 0).emits.map((e) => e.name)
    expect(names).toEqual(["machine.memory_low", "machine.swap_high", "session.limit", "queue.held"])
  })

  it("channel.down for a channel that is down here, skipping ones this node does not run (#3182)", () => {
    const away = { ...ok, channels: { telegram: { up: true }, gitlab: { up: false, reason: "not configured on this node" } } }
    expect(senseAll(away, DEFAULT_LINES, {}, 0).emits).toEqual([])
    const down = { ...away, channels: { ...away.channels, whatsapp: { up: false, reason: "logged out" } } }
    const a = senseAll(down, DEFAULT_LINES, {}, 0)
    expect(a.emits).toEqual([{ name: "channel.down", summary: "whatsapp down (logged out)", urgent: true }])
    // Unreadable: left as it was.
    expect(senseAll({ ...ok, channels: null }, DEFAULT_LINES, a.state, MIN).emits).toEqual([])
    const back = senseAll(away, DEFAULT_LINES, a.state, 2 * MIN)
    expect(back.emits.map((e) => e.name)).toEqual(["channel.down_ok"])
  })

  it("an unreadable reading leaves its line as it was", () => {
    const a = senseAll({ ...ok, diskFreeMB: 1000 }, DEFAULT_LINES, {}, 0)
    const b = senseAll({ ...ok, diskFreeMB: null }, DEFAULT_LINES, a.state, 5 * MIN)
    expect(b.emits).toEqual([])
    expect(b.state["machine.disk_low"]?.open).toBe(true)
  })

  it("off: nothing", () => {
    expect(senseAll({ ...ok, diskFreeMB: 1 }, { ...DEFAULT_LINES, enabled: false }, {}, 0).emits).toEqual([])
  })
})

describe("incident ledger", () => {
  let dir: string
  let bus: TypedEventBus
  let journal: WakeRecord[]
  let agents: Record<string, any>
  const make = () => {
    const l = new IncidentLedger({ file: join(dir, "incidents.json"), agents: () => agents, journal: () => journal, log: () => {} })
    bus.subscribe((e) => l.onEvent(e))
    return l
  }
  const emit = (name: string, summary = name, agentId?: string, ref?: string) =>
    publishNamedEvent(bus, { name, summary, ...(ref ? { ref } : {}) }, new Set(), agentId ? { agentId } : null, Date.now(), { system: !agentId })

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "incidents-test-"))
    bus = new TypedEventBus()
    journal = []
    agents = { "ops-agent": { subscriptions: [{ kinds: ["machine.disk_low", "machine.memory_low"], delivery: "wake" }] }, other: { subscriptions: [{ kinds: ["*"], delivery: "pull" }] } }
  })

  it("an event nobody listens for is kept, as unhandled", () => {
    const l = make()
    emit("machine.swap_high", "swap 9 GiB")
    const v = l.view()
    expect(v.unhandled).toBe(1)
    expect(v.open[0]).toMatchObject({ name: "machine.swap_high", status: "unhandled", owners: [] })
    expect(v.open[0].why).toContain("no agent listens")
  })

  it("the owner is the agent whose wake subscription matches; a pull one is no owner", () => {
    expect(ownersOf("machine.disk_low", "n", agents)).toEqual(["ops-agent"])
    expect(ownersOf("queue.held", "n", agents)).toEqual([])
  })

  it("with owner while the run goes; unhandled when it was dropped or failed", () => {
    const l = make()
    const r = emit("machine.disk_low", "free disk 3 GiB")
    if (!r.ok) throw new Error(r.error)
    expect(l.view().open[0].status).toBe("with-owner")
    journal.push({ agentId: "ops-agent", eventId: r.event.id, eventNode: "local", rootId: r.event.rootId, status: "dropped", reason: "agent_busy (gave up after 5 retries)", decidedAt: 0, attempts: 6 })
    const v = l.view().open[0]
    expect(v.status).toBe("unhandled")
    expect(v.why).toContain("dropped")
  })

  it("says waiting until the owner's run has started (#3901)", () => {
    const l = make()
    const r = emit("machine.disk_low", "free disk 3 GiB")
    if (!r.ok) throw new Error(r.error)
    const rec: any = { agentId: "ops-agent", eventId: r.event.id, eventNode: "local", rootId: r.event.rootId, status: "waiting", decidedAt: 0, attempts: 1 }
    journal.push(rec)
    expect(l.view().open[0]).toMatchObject({ status: "with-owner", waiting: true, why: "ops-agent: waiting" })
    rec.status = "running"
    expect(l.view().open[0].waiting).toBeUndefined()
    rec.status = "ran"
    expect(l.view().open[0].waiting).toBeUndefined()
  })

  it("repeats add to the one open incident; _ok closes it", () => {
    const l = make()
    emit("machine.disk_low", "3 GiB")
    emit("machine.disk_low", "2 GiB")
    expect(l.view().open).toHaveLength(1)
    expect(l.view().open[0]).toMatchObject({ count: 2, summary: "2 GiB" })
    emit("machine.disk_ok", "back to 9 GiB")
    const v = l.view()
    expect(v.open).toEqual([])
    expect(v.closed[0]).toMatchObject({ name: "machine.disk_low", status: "closed", closedBy: "recovered", closeText: "back to 9 GiB" })
    // /api/incidents serves view(): closed ones carry when and how (#3177 review).
    expect(Date.parse(v.closed[0].closedAt!)).not.toBeNaN()
  })

  it("the owner says handled, or that there is no lasting fix (unhandled)", () => {
    const l = make()
    emit("machine.disk_low")
    emit("incident.handled", "cleared caches, 6 GiB free", "ops-agent", "machine.disk_low")
    expect(l.view().open[0]).toMatchObject({ status: "handled" })
    // A new low reading after "handled" means the fix did not hold.
    emit("machine.disk_low")
    expect(l.view().open[0].status).toBe("with-owner")
    emit("incident.no_fix", "the disk is just too small", "ops-agent", "machine.disk_low")
    const v = l.view().open[0]
    expect(v.status).toBe("unhandled")
    expect(v.why).toContain("no lasting fix")
  })

  it("keeps open incidents across a restart; a person can close one", () => {
    const l = make()
    emit("queue.held", "2 waiting")
    expect(existsSync(join(dir, "incidents.json"))).toBe(true)
    const again = new IncidentLedger({ file: join(dir, "incidents.json"), agents: () => agents, journal: () => [], log: () => {} })
    expect(again.view().open.map((i) => i.name)).toEqual(["queue.held"])
    expect(again.close("queue.held", "known, upgrade hold")?.closedBy).toBe("person")
    expect(again.view().open).toEqual([])
    expect(again.view().closed[0]).toMatchObject({ name: "queue.held", closedBy: "person", closedAt: expect.any(String) })
  })

  it("a restart that lost the owner's wake marks it wakeLost; a run that finished before it does not (#3177)", () => {
    const l = make()
    const r = emit("machine.disk_low", "free disk 4.3 GiB")
    if (!r.ok) throw new Error(r.error)
    // The wake was decided and waited for a slot when the daemon stopped.
    l.noteRun({ agentId: "ops-agent", eventId: r.event.id, eventNode: "local", rootId: r.event.rootId, status: "waiting", decidedAt: 0, attempts: 1 })
    const fresh = () => new IncidentLedger({ file: join(dir, "incidents.json"), agents: () => agents, journal: () => [], log: () => {} })
    let v = fresh().view().open[0]
    expect(v).toMatchObject({ name: "machine.disk_low", status: "with-owner", wakeLost: true })
    expect(v.why).toContain("waiting when the daemon restarted")
    // No record at all (the wake never reached the journal): lost too.
    const noRecord = new IncidentLedger({ file: join(dir, "none.json"), agents: () => agents, journal: () => [], log: () => {} })
    bus.subscribe((e) => noRecord.onEvent(e))
    emit("machine.memory_low", "1 GiB")
    expect(noRecord.view().open[0]).toMatchObject({ name: "machine.memory_low", wakeLost: true })
    // It ran to the end before the restart: not lost, and the view says so.
    l.noteRun({ agentId: "ops-agent", eventId: r.event.id, eventNode: "local", rootId: r.event.rootId, status: "ran", decidedAt: 0, attempts: 1 })
    v = fresh().view().open[0]
    expect(v.wakeLost).toBeUndefined()
    expect(v.why).toBe("ops-agent: ran (before the daemon restarted)")
    // It failed before the restart: unhandled, as with a live record.
    l.noteRun({ agentId: "ops-agent", eventId: r.event.id, eventNode: "local", rootId: r.event.rootId, status: "failed", error: "boom", decidedAt: 0, attempts: 1 })
    v = fresh().view().open[0]
    expect(v).toMatchObject({ status: "unhandled", why: "ops-agent's run failed: boom" })
    expect(v.wakeLost).toBeUndefined()
  })

  it("noteRun keeps only the latest event's run", () => {
    const l = make()
    const first = emit("machine.disk_low", "3 GiB")
    emit("machine.disk_low", "2 GiB")
    if (!first.ok) throw new Error(first.error)
    l.noteRun({ agentId: "ops-agent", eventId: first.event.id, eventNode: "local", rootId: first.event.rootId, status: "ran", decidedAt: 0, attempts: 1 })
    expect(l.view().open[0].lastRun).toBeUndefined()
  })

  it("ignores a peer machine's sensor events", () => {
    const l = new IncidentLedger({ file: join(dir, "x.json"), agents: () => agents, journal: () => [], isLocal: () => false, log: () => {} })
    bus.subscribe((e) => l.onEvent(e))
    emit("machine.disk_low")
    expect(l.view().open).toEqual([])
  })

  it("prints unhandled first", () => {
    const l = make()
    emit("machine.disk_low", "3 GiB")
    emit("machine.swap_high", "9 GiB")
    const text = formatIncidents(l.view())
    expect(text.split("\n")[0]).toBe("Incidents: 2 open, 1 unhandled")
    expect(text.split("\n")[1]).toContain("UNHANDLED  machine.swap_high")
  })
})

describe("sensor loop", () => {
  it("emits what the sensors return, and does not re-wake an incident still open at start", async () => {
    const sent: string[] = []
    const now = 10 * MIN
    const loop = new SensorLoop({
      lines: () => ({ ...DEFAULT_LINES, everySeconds: 60 }),
      read: async () => ({ ...ok, diskFreeMB: 1000, memAvailableMB: 100 }),
      emit: (e) => sent.push(e.name),
      openAtStart: () => [{ name: "machine.disk_low", lastAt: new Date(now - 5 * MIN).toISOString() } as any],
      log: () => {},
      now: () => now,
    })
    await loop.tick()
    expect(sent).toEqual(["machine.memory_low"])
  })

  it("sends a wake the restart lost on the first round, if the line is still crossed (#3177)", async () => {
    const sent: string[] = []
    const logs: string[] = []
    const now = 10 * MIN
    const lastAt = new Date(now - 5 * MIN).toISOString()
    const make = (diskFreeMB: number) => new SensorLoop({
      lines: () => ({ ...DEFAULT_LINES, everySeconds: 60 }),
      read: async () => ({ ...ok, diskFreeMB }),
      emit: (e) => sent.push(e.name),
      openAtStart: () => [{ id: `machine.disk_low@${lastAt}`, name: "machine.disk_low", lastAt, wakeLost: true, why: "x" } as any],
      log: (m) => logs.push(m),
      now: () => now,
    })
    await make(1000).tick()
    expect(sent).toEqual(["machine.disk_low"])
    expect(logs.join("\n")).toContain("lost in a restart")
    sent.length = 0
    await make(50_000).tick()
    expect(sent).toEqual(["machine.disk_ok"])
  })
})

describe("incident wake admission (#3177)", () => {
  it("every incident runs critical; a local machine incident goes past the shortage it reports", () => {
    expect(incidentWakeAdmission("machine.disk_low", true)).toEqual({ admissionPriority: "critical", admissionReports: ["disk:"] })
    expect(incidentWakeAdmission("machine.memory_low", true)).toEqual({ admissionPriority: "critical", admissionReports: ["memory:"] })
    expect(incidentWakeAdmission("machine.swap_high", true)).toEqual({ admissionPriority: "critical", admissionReports: ["swap:"] })
    expect(incidentWakeAdmission("session.limit", true)).toEqual({ admissionPriority: "critical" })
    expect(incidentWakeAdmission("queue.held", true)).toEqual({ admissionPriority: "critical" })
    // A peer's shortage is not this machine's: critical only.
    expect(incidentWakeAdmission("machine.disk_low", false)).toEqual({ admissionPriority: "critical" })
    expect(incidentWakeAdmission("pr.merged", true)).toBeUndefined()
  })
})
