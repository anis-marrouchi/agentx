// --- Audio seconds used by live voice sessions (#2796 C4) ---
//
// One JSON line per finished session in ~/.agentx/voice-live-usage.jsonl,
// so the count survives a restart. Kept 90 days and at most 1000 lines;
// older lines are dropped when a new one is written. Settings › Voice
// reads it for "audio seconds used per session". No words, audio or key
// are stored: only times, seconds, the model and why the session ended.

import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "fs"
import { homedir } from "os"
import { dirname, join } from "path"

export const LIVE_USAGE_FILE = join(homedir(), ".agentx", "voice-live-usage.jsonl")
export const LIVE_USAGE_KEEP_DAYS = 90
const MAX_LINES = 1000

export interface LiveUsageRow {
  id: string
  startedAt: string
  endedAt: string
  /** Seconds of audio Qwen reported (session.usage.updated). */
  seconds: number
  model: string
  agent: string
  /** close_requested, expired, connection_lost, rate_limited, settings_changed … */
  reason: string
  /** Where the talk came from (#2823): the phone's Talk call through the
   *  dashboard, else the desktop orb. Rows written before it count as orb. */
  via?: "orb" | "phone"
}

export class LiveUsageStore {
  constructor(private file = LIVE_USAGE_FILE, private now = () => Date.now()) {}

  record(row: LiveUsageRow): void {
    mkdirSync(dirname(this.file), { recursive: true })
    const kept = this.read()
    if (kept.length + 1 > MAX_LINES || kept.some((r) => this.old(r))) {
      const fresh = kept.filter((r) => !this.old(r)).slice(-(MAX_LINES - 1))
      writeFileSync(this.file, [...fresh, row].map((r) => JSON.stringify(r)).join("\n") + "\n")
      return
    }
    appendFileSync(this.file, JSON.stringify(row) + "\n")
  }

  /** The newest sessions first. */
  list(limit = 20): LiveUsageRow[] {
    return this.read().filter((r) => !this.old(r)).reverse().slice(0, limit)
  }

  /** Seconds used since `sinceMs` (default: the last 30 days). */
  total(sinceMs = this.now() - 30 * 86_400_000, via?: "orb" | "phone"): number {
    return this.read()
      .filter((r) => Date.parse(r.endedAt) >= sinceMs && (!via || (r.via ?? "orb") === via))
      .reduce((n, r) => n + r.seconds, 0)
  }

  private old(r: LiveUsageRow): boolean {
    return Date.parse(r.endedAt) < this.now() - LIVE_USAGE_KEEP_DAYS * 86_400_000
  }

  private read(): LiveUsageRow[] {
    if (!existsSync(this.file)) return []
    const out: LiveUsageRow[] = []
    for (const line of readFileSync(this.file, "utf8").split("\n")) {
      if (!line.trim()) continue
      try { out.push(JSON.parse(line)) } catch { /* a cut-off line from a crash: skipped */ }
    }
    return out
  }
}
