import { senseAll, type SensorEmit, type SensorLines, type SensorReadings, type SensorState } from "./sensors"
import type { IncidentView } from "./ledger"

// --- The sensor loop: read, then emit (Anis 2026-12-09) ---
//
// Every `everySeconds` it takes the readings and sends what senseAll
// returns on the bus. It starts from the incidents still open, so a
// restart neither drops an open line nor sends a fresh wake at once.

export interface SensorLoopDeps {
  lines: () => SensorLines & { everySeconds: number }
  read: () => Promise<SensorReadings>
  emit: (e: SensorEmit) => void
  /** Open incidents at start (the ledger's). */
  openAtStart: () => IncidentView[]
  log: (msg: string) => void
  now?: () => number
}

export class SensorLoop {
  private state: SensorState = {}
  private timer?: ReturnType<typeof setTimeout>
  private running = false
  private readonly now: () => number

  constructor(private deps: SensorLoopDeps) {
    this.now = deps.now ?? Date.now
    for (const i of deps.openAtStart()) this.state[i.name] = { open: true, sentAt: Date.parse(i.lastAt) || this.now() }
  }

  start(firstInMs = 30_000): void {
    const next = (ms: number) => {
      this.timer = setTimeout(async () => {
        await this.tick()
        next(Math.max(20, this.deps.lines().everySeconds) * 1000)
      }, ms)
      this.timer.unref?.()
    }
    next(firstInMs)
  }

  stop(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = undefined
  }

  /** One round. Never throws, never runs twice at once. */
  async tick(): Promise<SensorEmit[]> {
    const lines = this.deps.lines()
    if (this.running || !lines.enabled) return []
    this.running = true
    try {
      const r = await this.deps.read()
      const { emits, state } = senseAll(r, lines, this.state, this.now())
      this.state = state
      for (const e of emits) {
        this.deps.log(`[sensors] ${e.name}: ${e.summary}`)
        this.deps.emit(e)
      }
      return emits
    } catch (e: any) {
      this.deps.log(`[sensors] reading failed: ${e?.message ?? e}`)
      return []
    } finally {
      this.running = false
    }
  }
}
