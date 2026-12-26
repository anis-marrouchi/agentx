// --- A memory limit per AgentX program (#2914, #3855) ---
//
// The machine lines (memory_low, swap_high) say the Mac is short; they do not
// say which program holds it. Here each AgentX program has its own limit, on
// the macOS memory footprint (what the process holds, swapped and compressed
// part included), not RSS: on 2026-12-26 the speech worker read 24 MB RSS
// while `footprint` said 1,705 MB. A program is reported only after it stays
// over its limit for HOLD_READINGS readings in a row, or grows steadily; one
// spike is not a finding. Pure: the caller reads the processes and sends the
// event.

export const PROGRAMS = ["daemon", "board", "speech", "agent session"] as const
export type Program = (typeof PROGRAMS)[number]

/** Starting limits in MB: not measured fair shares, tune them in
 *  selfCare.programLimitsMB. 0 turns one off. */
export const DEFAULT_PROGRAM_LIMITS_MB: Record<Program, number> = { daemon: 1500, board: 800, speech: 1000, "agent session": 1500 }

/** Readings in a row over the limit before it counts. */
export const HOLD_READINGS = 3
/** Readings kept to see steady growth, and how much it must grow. */
export const GROWTH_READINGS = 6
export const GROWTH_MIN_MB = 400

/** Which AgentX program a process is; null for anything else (other apps). */
export function programOf(command: string, pid: number, selfPid: number): Program | null {
  if (pid === selfPid) return "daemon"
  if (/\bboard serve\b/.test(command)) return "board"
  if (/whisper-server|mlx_whisper|mlx\.core/.test(command)) return "speech"
  for (const tok of command.split(/\s+/).slice(0, 2)) {
    const n = tok.split("/").pop()!.replace(/\.(c?js|mjs)$/, "")
    if (n === "claude" || n === "codex") return "agent session"
  }
  return null
}

export interface ProgramProc { pid: number; program: Program; mb: number; name: string }
export interface ProgramFinding { program: Program; pid: number; name: string; mb: number; limitMB: number; why: "over" | "growing" }

export class ProgramWatch {
  private history = new Map<number, number[]>()

  /** One reading of the AgentX processes; the findings that hold. */
  observe(procs: ReadonlyArray<ProgramProc>, limits: Partial<Record<Program, number>> = {}): ProgramFinding[] {
    const l = { ...DEFAULT_PROGRAM_LIMITS_MB, ...limits }
    const next = new Map<number, number[]>()
    const out: ProgramFinding[] = []
    for (const p of procs) {
      const h = [...(this.history.get(p.pid) ?? []), p.mb].slice(-GROWTH_READINGS)
      next.set(p.pid, h)
      const limitMB = l[p.program]
      if (!limitMB) continue
      const tail = h.slice(-HOLD_READINGS)
      if (tail.length === HOLD_READINGS && tail.every((x) => x > limitMB)) {
        out.push({ program: p.program, pid: p.pid, name: p.name, mb: p.mb, limitMB, why: "over" })
      } else if (h.length === GROWTH_READINGS && h.every((x, i) => i === 0 || x >= h[i - 1]) && h[h.length - 1] - h[0] >= GROWTH_MIN_MB) {
        out.push({ program: p.program, pid: p.pid, name: p.name, mb: p.mb, limitMB, why: "growing" })
      }
    }
    this.history = next // a process that ended is forgotten
    return out.sort((a, b) => b.mb - a.mb)
  }
}

/** One line for the log (the snapshot) and the event summary. */
export function findingsText(f: ReadonlyArray<ProgramFinding>): string {
  return f.map((x) => `${x.program} ${x.name}[${x.pid}] ${x.mb} MB ${x.why === "over" ? `over its ${x.limitMB} MB limit` : `growing (limit ${x.limitMB} MB)`}`).join("; ")
}
