import { describe, expect, it } from "vitest"
import Database from "better-sqlite3"
import type { BatteryReading } from "../src/sensors/battery"
import { sensorSchema } from "../src/sensors/config"
import { batteryFact } from "../src/sensors/facts"
import { BATTERY_EVENTS, emptyState, step, type SensorState } from "../src/sensors/levels"
import { JobEventLog } from "../src/jobs/outbox"
import { JobEventPublisher } from "../src/jobs/publisher"
import { TypedEventBus } from "../src/events/bus"
import { matchesFilters } from "../src/events/subscriptions"
import { isReservedEventName } from "../src/events/reserved"
import { EVENT_CATALOG } from "../src/events/catalog"
import { SCRIPT_LEVELS } from "./fixtures/sensor-levels"

// #3194 B7 (PR 5): the battery sensor says what happened as machine.*
// facts, through the event log.

const T0 = Date.parse("2030-05-01T10:00:00Z")
const cfg = sensorSchema.parse(SCRIPT_LEVELS)
const onBattery = (percent: number): BatteryReading => ({ ok: true, percent, onBattery: true, onAC: false })
const onAC = (percent: number): BatteryReading => ({ ok: true, percent, onBattery: false, onAC: true })

/** Feed readings a minute apart; the facts each one gives. */
function run(readings: BatteryReading[], start: SensorState = emptyState()) {
  let state = start
  return readings.map((r, i) => {
    const res = step(cfg, state, r, T0 + i * 60_000)
    state = res.state
    return res.actions.flatMap((a) => (a.kind === "fact" ? [a.below ? `${a.name}:${a.below}` : a.name] : []))
  })
}

describe("battery facts", () => {
  it("says on battery once, each line once going down, and ok once back on power", () => {
    expect(run([onAC(80), onBattery(70), onBattery(49), onBattery(48), onBattery(24), onBattery(14), onBattery(13), onAC(13), onAC(20)])).toEqual([
      [],
      ["machine.on_battery"],
      ["machine.battery_low:50"],
      [],
      ["machine.battery_low:25"],
      ["machine.battery_low:15"],
      [],
      ["machine.battery_ok"],
      [],
    ])
  })

  it("a first reading under several lines reports the lowest only; the next stretch starts over", () => {
    expect(run([onBattery(14), onBattery(14), onAC(40), onBattery(45)])).toEqual([
      ["machine.on_battery", "machine.battery_low:15"],
      [],
      ["machine.battery_ok"],
      ["machine.on_battery", "machine.battery_low:50"],
    ])
  })

  it("a reading that failed says nothing", () => {
    expect(run([{ ok: false, why: "pmset failed" }])).toEqual([[]])
  })

  it("goes through the event log to the bus as a named event a subscription matches", () => {
    const db = new Database(":memory:")
    db.exec("CREATE TABLE requests (id TEXT PRIMARY KEY, agent_id TEXT, home_link TEXT, job_state TEXT, job_note TEXT, requester TEXT, closed_by TEXT, declared_at INTEGER, declared_run TEXT)")
    const bus = new TypedEventBus()
    const seen: any[] = []
    bus.subscribe((e) => seen.push(e))
    const publisher = new JobEventPublisher(db, bus, () => {})
    publisher.record(batteryFact("battery", { name: "machine.battery_low", summary: "on battery at 24%, under the 25% line", percent: 24, below: 25 }))
    publisher.drain()
    expect(seen).toHaveLength(1)
    expect(seen[0]).toMatchObject({ kind: "custom", type: "machine.battery_low", ref: "battery", summary: "on battery at 24%, under the 25% line" })
    expect(matchesFilters({ kinds: ["machine.battery_low"] }, seen[0])).toBe(true)
    expect(new JobEventLog(db).unpublished()).toEqual([])
  })

  it("the names are the daemon's own and are in the Events catalog", () => {
    const listed = EVENT_CATALOG.find((k) => k.kind === "custom")!.names!.map((n) => n.name)
    for (const e of BATTERY_EVENTS) {
      expect(isReservedEventName(e.name)).toBe(true)
      expect(listed).toContain(e.name)
    }
  })
})
