// --- Heavy work books room in the admission queue (#3026) ---
//
// A build, install, encode, browser or dev server run by an agent asks the
// same queue as sessions do, with the memory and disk it needs. Room booked
// by heavy work already running counts as used, so two heavy runs that do
// not both fit take turns instead of both starting and failing. Heavy work
// does not take a session seat and does not hold back chat runs: the agent
// running it already holds its seat.

import type { ResourceLimits } from "./queue"
import type { ResourceSample } from "../native/resources"

export interface HeavyReserve {
  /** Memory the work needs, MB. */
  memMB: number
  /** Disk the work needs, MB. */
  diskMB: number
}

export interface Reserved extends HeavyReserve {
  runs: number
}

/** Room booked by the heavy runs going now. */
export function reservedOf(running: Iterable<{ reserve?: HeavyReserve }>): Reserved {
  const out: Reserved = { memMB: 0, diskMB: 0, runs: 0 }
  for (const r of running) {
    if (!r.reserve) continue
    out.memMB += r.reserve.memMB
    out.diskMB += r.reserve.diskMB
    out.runs++
  }
  return out
}

/** Why heavy work that needs `need` does not fit now, in plain words; empty
 *  when it fits. Available room minus what running heavy work booked must
 *  still leave the gate's own floor after this work takes its share. */
export function roomReasons(r: ResourceSample, lim: ResourceLimits, booked: Reserved, need: HeavyReserve): string[] {
  const out: string[] = []
  const by = booked.runs ? ` after ${booked.runs} heavy run(s) booked ${booked.memMB} MB` : ""
  const memLeft = r.memAvailableMB - booked.memMB
  if (need.memMB > 0 && memLeft - need.memMB < lim.minAvailableMemoryMB) {
    out.push(`room: needs ${need.memMB} MB memory, ${Math.max(0, memLeft)} MB available${by} (keeps ${lim.minAvailableMemoryMB} MB free)`)
  }
  if (need.diskMB > 0 && r.diskFreeMB !== null) {
    const diskBy = booked.runs ? ` after ${booked.runs} heavy run(s) booked ${booked.diskMB} MB` : ""
    const diskLeft = r.diskFreeMB - booked.diskMB
    if (diskLeft - need.diskMB < lim.minDiskFreeMB) {
      out.push(`room: needs ${need.diskMB} MB disk, ${Math.max(0, diskLeft)} MB free${diskBy} (keeps ${lim.minDiskFreeMB} MB free)`)
    }
  }
  return out
}

/** A reserve from user input: whole MB, never negative. */
export function parseReserve(v: { memMB?: unknown; diskMB?: unknown }): HeavyReserve | null {
  const n = (x: unknown) => (x === undefined || x === null || x === "" ? 0 : Number(x))
  const memMB = n(v.memMB), diskMB = n(v.diskMB)
  if (!Number.isFinite(memMB) || !Number.isFinite(diskMB) || memMB < 0 || diskMB < 0) return null
  return { memMB: Math.round(memMB), diskMB: Math.round(diskMB) }
}
