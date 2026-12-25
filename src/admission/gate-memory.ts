// The node gate must not open on one good reading (#3846). Swap that falls
// under the limit for one sample, then climbs again, is still a node in
// trouble: the gate opened 7 s after a 6,906 MB reading and the held backlog
// started into the hang. So a swap hold lasts until several readings in a
// row, spread over some seconds, are under the limit; and a fast fall of
// free disk closes the gate before the floor is reached.

import type { ResourceSample } from "../native/resources"

export interface GateMemorySettings {
  /** Readings in a row under the swap limit before a swap hold ends. */
  swapReopenReadings: number
  /** And at least this long between the first and the last of them. */
  swapReopenSeconds: number
  /** Hold when free disk fell by more than this many MB inside the window; 0 = off. */
  diskDropMB: number
  diskDropWindowSeconds: number
}

export const DEFAULT_GATE_MEMORY: GateMemorySettings = {
  swapReopenReadings: 3,
  swapReopenSeconds: 120,
  diskDropMB: 3072,
  diskDropWindowSeconds: 300,
}

export class GateMemory {
  private swapLatched = false
  private calmReadings = 0
  private calmSince: number | null = null
  private disk: Array<{ at: number; mb: number }> = []
  private lastAt = -1

  /** `reasons` is the plain gateReasons list for this reading. Returns the
   *  list with the swap hold kept and the disk-fall hold added. A repeated
   *  reading (same `at`) does not count twice. */
  apply(reasons: string[], r: ResourceSample, over?: Partial<GateMemorySettings>): string[] {
    const s = { ...DEFAULT_GATE_MEMORY, ...over }
    const fresh = r.at !== this.lastAt
    this.lastAt = r.at
    const out = [...reasons]
    const swapReason = reasons.find((x) => x.startsWith("swap:"))
    if (swapReason) {
      this.swapLatched = true
      this.calmReadings = 0
      this.calmSince = null
    } else if (this.swapLatched) {
      if (fresh) {
        this.calmReadings += 1
        this.calmSince ??= r.at
      }
      const calm = this.calmReadings >= s.swapReopenReadings && r.at - (this.calmSince ?? r.at) >= s.swapReopenSeconds * 1000
      if (calm) this.swapLatched = false
      else out.push(`swap: ${r.swapUsedMB} MB used, under the limit for ${this.calmReadings}/${s.swapReopenReadings} readings, held until calm`)
    }
    if (r.diskFreeMB !== null && s.diskDropMB > 0) {
      if (fresh) {
        this.disk.push({ at: r.at, mb: r.diskFreeMB })
        const cut = r.at - s.diskDropWindowSeconds * 1000
        this.disk = this.disk.filter((d) => d.at >= cut)
      }
      const high = Math.max(...this.disk.map((d) => d.mb))
      if (high - r.diskFreeMB > s.diskDropMB && !out.some((x) => x.startsWith("disk:"))) {
        out.push(`disk: ${r.diskFreeMB} MB free, fell ${high - r.diskFreeMB} MB in ${s.diskDropWindowSeconds} s`)
      }
    }
    return out
  }
}
