import type { Fact } from "@/jobs/outbox"
import type { BatteryFact } from "./levels"

// --- Battery facts as event log rows (#3194 B7) ---

/** `machine.on_battery` and the rest, with the sensor's id as the ref. */
export function batteryFact(sensor: string, f: BatteryFact): Fact {
  return {
    family: "machine",
    type: f.name,
    ref: sensor,
    data: { summary: f.summary, percent: f.percent, ...(f.below !== undefined ? { below: f.below } : {}) },
  }
}
