import { describe, expect, it } from "vitest"
import { GateMemory } from "../src/admission/gate-memory"
import { gateReasons, DEFAULT_ADMISSION_SETTINGS } from "../src/admission/queue"
import type { ResourceSample } from "../src/native/resources"

// 12-25 hang (#3846): swap 6,906 MB, then one reading under the limit opened
// the gate 7 s later. Replay it: the gate must stay closed.
const base: ResourceSample = {
  at: 0, memTotalMB: 8192, memAvailableMB: 4000, swapTotalMB: 8192, swapUsedMB: 100, swapGrows: true,
  diskFreeMB: 50_000, load1: 1, cpuCount: 8,
}
const at = (sec: number, over: Partial<ResourceSample>): ResourceSample => ({ ...base, at: sec * 1000, ...over })
const run = (g: GateMemory, r: ResourceSample) => g.apply(gateReasons(r, DEFAULT_ADMISSION_SETTINGS), r)

describe("gate memory (#3846)", () => {
  it("stays closed after swap 6906, 6100, 6900", () => {
    const g = new GateMemory()
    expect(run(g, at(0, { swapUsedMB: 6906 })).some((x) => x.startsWith("swap:"))).toBe(true)
    expect(run(g, at(7, { swapUsedMB: 6100 })).some((x) => x.startsWith("swap:"))).toBe(true)
    expect(run(g, at(14, { swapUsedMB: 6900 })).some((x) => x.startsWith("swap:"))).toBe(true)
  })
  it("reopens after 3 readings spread over 120 s", () => {
    const g = new GateMemory()
    run(g, at(0, { swapUsedMB: 6906 }))
    expect(run(g, at(10, { swapUsedMB: 3000 })).length).toBe(1)
    expect(run(g, at(70, { swapUsedMB: 3000 })).length).toBe(1)
    expect(run(g, at(140, { swapUsedMB: 3000 }))).toEqual([])
  })
  it("a bounce resets the count", () => {
    const g = new GateMemory()
    run(g, at(0, { swapUsedMB: 6906 }))
    run(g, at(10, { swapUsedMB: 3000 }))
    run(g, at(20, { swapUsedMB: 6906 }))
    expect(run(g, at(200, { swapUsedMB: 3000 })).length).toBe(1)
  })
  it("a repeated reading does not count twice", () => {
    const g = new GateMemory()
    run(g, at(0, { swapUsedMB: 6906 }))
    for (let i = 0; i < 5; i++) run(g, at(10, { swapUsedMB: 3000 }))
    expect(run(g, at(10, { swapUsedMB: 3000 })).length).toBe(1)
  })
  it("closes on a fast disk fall above the floor, then clears", () => {
    const g = new GateMemory()
    expect(run(g, at(0, { diskFreeMB: 14_278 }))).toEqual([])
    const out = run(g, at(420 - 360, { diskFreeMB: 9_612 }))
    expect(out.some((x) => x.startsWith("disk:"))).toBe(true)
    expect(run(g, at(400, { diskFreeMB: 9_600 }))).toEqual([])
  })
})
