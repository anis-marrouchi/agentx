import type Database from "better-sqlite3"

/** Tokens one bare model call used, as the provider reported them (#3139).
 *  `usd` is null when the provider gave no price (the API path). */
export interface SideCallUsage {
  input: number
  output: number
  cacheRead: number
  cacheCreate: number
  usd: number | null
}

/** One side call: a small daemon-side judgment, not an agent turn. */
export interface SideCallRecord {
  site: string
  model: string
  ms: number
  ok: boolean
  usage?: SideCallUsage
}

/** Reads the usage block Anthropic returns (API and `claude -p --output-format json`). */
export function usageFrom(raw: any, usd?: unknown): SideCallUsage | undefined {
  if (!raw || typeof raw !== "object") return undefined
  const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0)
  return {
    input: n(raw.input_tokens),
    output: n(raw.output_tokens),
    cacheRead: n(raw.cache_read_input_tokens),
    cacheCreate: n(raw.cache_creation_input_tokens),
    usd: typeof usd === "number" && Number.isFinite(usd) ? usd : null,
  }
}

let sink: ((r: SideCallRecord) => void) | null = null

/** The daemon sets this once its database is open; until then, and in the
 *  CLI, side calls are not recorded. */
export function setSideCallSink(fn: ((r: SideCallRecord) => void) | null): void {
  sink = fn
}

/** Records one call. A failing sink never fails the call it measures. */
export function recordSideCall(r: SideCallRecord): void {
  try { sink?.(r) } catch { /* the log is best effort; the call already returned */ }
}

/** Runs one side call, timing it and recording its usage, or ok=0 when it throws. */
export async function sideCall<T extends { usage?: SideCallUsage }>(site: string, model: string, call: () => Promise<T>): Promise<T> {
  const started = Date.now()
  try {
    const res = await call()
    recordSideCall({ site, model, ms: Date.now() - started, ok: true, usage: res.usage })
    return res
  } catch (e) {
    recordSideCall({ site, model, ms: Date.now() - started, ok: false })
    throw e
  }
}

const DAY = 24 * 60 * 60 * 1000

export interface SideCallSummaryRow {
  day: string
  site: string
  calls: number
  failed: number
  avgMs: number
  input: number
  output: number
  cacheRead: number
  cacheCreate: number
  usd: number
}

/** Append-only table in the daemon database; rows older than 30 days go. */
export class SideCallLog {
  constructor(private db: Database.Database) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS side_call_usage (
        at INTEGER NOT NULL,
        site TEXT NOT NULL,
        model TEXT NOT NULL,
        ms INTEGER NOT NULL,
        ok INTEGER NOT NULL,
        input INTEGER,
        output INTEGER,
        cache_read INTEGER,
        cache_create INTEGER,
        usd REAL
      );
      CREATE INDEX IF NOT EXISTS idx_side_call_usage_at ON side_call_usage(at);
    `)
  }

  add(r: SideCallRecord, now = Date.now()): void {
    const u = r.usage
    this.db.prepare(
      "INSERT INTO side_call_usage (at, site, model, ms, ok, input, output, cache_read, cache_create, usd) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    ).run(now, r.site, r.model, Math.round(r.ms), r.ok ? 1 : 0, u?.input ?? null, u?.output ?? null, u?.cacheRead ?? null, u?.cacheCreate ?? null, u?.usd ?? null)
  }

  prune(now = Date.now()): void {
    this.db.prepare("DELETE FROM side_call_usage WHERE at < ?").run(now - 30 * DAY)
  }

  /** Per day (UTC) and site, newest day first. Token columns are totals. */
  summary(days: number, now = Date.now()): SideCallSummaryRow[] {
    return this.db.prepare(`
      SELECT date(at / 1000, 'unixepoch') AS day, site,
        COUNT(*) AS calls, SUM(1 - ok) AS failed, CAST(AVG(ms) AS INTEGER) AS avgMs,
        COALESCE(SUM(input), 0) AS input, COALESCE(SUM(output), 0) AS output,
        COALESCE(SUM(cache_read), 0) AS cacheRead, COALESCE(SUM(cache_create), 0) AS cacheCreate,
        COALESCE(SUM(usd), 0) AS usd
      FROM side_call_usage WHERE at >= ?
      GROUP BY day, site ORDER BY day DESC, calls DESC
    `).all(now - days * DAY) as SideCallSummaryRow[]
  }
}
