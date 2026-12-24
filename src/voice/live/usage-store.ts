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
  /** close_requested, expired, connection_lost, rate_limited, no_balance, settings_changed … */
  reason: string
  /** Where the talk came from (#2823): the phone's Talk call through the
   *  dashboard, else the desktop orb. Rows written before it count as orb. */
  via?: "orb" | "phone"
  /** Each answered turn of a Claude voice talk (#2902): ms from the end of
   *  speech to the agent's first words, and the tokens its run read. */
  turns?: LiveTurnSpeed[]
}

export interface LiveTurnSpeed {
  firstWordsMs: number
  tokens?: number
}

/** How fast the voice answered in a window (#2902: first words in 2-3 s). */
export interface LiveSpeed {
  turns: number
  firstWordsMedianMs: number | null
  firstWordsP90Ms: number | null
  /** Share of turns whose first words came within 3 s, 0-100. */
  within3sPercent: number | null
  readTokensMedian: number | null
}

export const FAST_ANSWER_MS = 3000

/** The value at quantile q (0-1) of sorted numbers, nearest rank. */
const rank = (sorted: number[], q: number): number | null =>
  sorted.length ? sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1))] : null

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

  /** Answer speed over the talks that ended in [fromMs, toMs). */
  speed(fromMs: number, toMs: number): LiveSpeed {
    const turns = this.read()
      .filter((r) => { const at = Date.parse(r.endedAt); return at >= fromMs && at < toMs })
      .flatMap((r) => r.turns ?? [])
    const ms = turns.map((t) => t.firstWordsMs).sort((a, b) => a - b)
    const tokens = turns.flatMap((t) => (t.tokens ? [t.tokens] : [])).sort((a, b) => a - b)
    return {
      turns: ms.length,
      firstWordsMedianMs: rank(ms, 0.5),
      firstWordsP90Ms: rank(ms, 0.9),
      within3sPercent: ms.length ? Math.round((ms.filter((m) => m <= FAST_ANSWER_MS).length / ms.length) * 100) : null,
      readTokensMedian: rank(tokens, 0.5),
    }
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
