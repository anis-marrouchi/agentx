// --- Codex plan usage, from Codex's own session files (#2101 R28b) ---
//
// Codex has no usage endpoint we can ask. Each time it answers, it writes a
// `token_count` event into its session file under
// $CODEX_HOME/sessions/YYYY/MM/DD/rollout-*.jsonl, and that event carries the
// plan's limits as the server sent them:
//
//   {"timestamp":"…","type":"event_msg","payload":{"type":"token_count",…,
//    "rate_limits":{"primary":{"used_percent":9.0,"window_minutes":300,"resets_at":1795665462},
//                   "secondary":{"used_percent":19.0,"window_minutes":10080,"resets_at":…},
//                   "plan_type":"plus",…}}}
//
// So a reading is only as fresh as the last Codex run on this machine: the
// Hub shows its age. Only the newest few files are opened, and only their
// tail is read. AgentX only reads these files, never writes them.
//
// An account that has not run yet has no such file (#2113 F2: codex-3 showed
// no limits). So Codex is also asked directly: `codex app-server` answers
// `account/rateLimits/read` with the same windows for the login in its
// CODEX_HOME. That starts a process and calls OpenAI, so it is asked at most
// every 5 minutes per account; between asks a run's newer file reading wins.

import { open, readdir, stat } from "node:fs/promises"
import { join } from "node:path"
import type { PlanWindowReading } from "./claude-plan-usage"
import { codexAppServerCall } from "./cli-account-who"
import { CLI_PROVIDERS } from "./cli-accounts"
import { findBinary } from "@/voice/transcribe"
import { withToolPath } from "@/utils/workspace-env"

export interface CodexPlanUsage {
  windows: PlanWindowReading[]
  /** When Codex wrote the event (ms). */
  readAt: number
  /** "plus", "pro", … as Codex names the plan, when it does. */
  plan?: string
  /** Where it came from: a run's session file, or Codex asked directly. */
  source?: "session" | "asked"
}

/** How much of the end of a session file is read. */
const TAIL_BYTES = 256 * 1024
/** How many of the newest session files are tried. */
const MAX_FILES = 6
/** How many of the newest day folders are walked: a home full of empty or
 *  reading-less days (API-key runs) stops here instead of walking them all. */
const MAX_DAYS = 14
/** How long one reading is kept before the files are read again. */
export const CODEX_USAGE_CACHE_MS = 60_000

function windowName(minutes: unknown, fallback: string): string {
  if (minutes === 300) return "five_hour"
  if (minutes === 10080) return "seven_day"
  return typeof minutes === "number" && minutes > 0 ? `window_${minutes}m` : fallback
}

function epochMs(v: unknown): number | undefined {
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? (v > 1e10 ? v : v * 1000) : undefined
}

function codexWindow(raw: unknown, fallback: string, at: number): PlanWindowReading | null {
  if (!raw || typeof raw !== "object") return null
  const o = raw as Record<string, unknown>
  const pct = o.used_percent
  if (typeof pct !== "number" || !Number.isFinite(pct)) return null
  // Older Codex builds wrote how long until the reset, not when.
  const resetsAt = epochMs(o.resets_at) ?? (typeof o.resets_in_seconds === "number" && o.resets_in_seconds >= 0 ? at + o.resets_in_seconds * 1000 : undefined)
  return { window: windowName(o.window_minutes, fallback), utilization: Math.max(0, pct) / 100, ...(resetsAt && { resetsAt }) }
}

/** The plan limits in one session-file line, or null when it has none. */
export function codexRateLimitsFromLine(line: string, fallbackAt = 0): CodexPlanUsage | null {
  if (!line.includes('"rate_limits"')) return null
  let e: any
  try { e = JSON.parse(line) } catch { return null }
  const p = e?.payload
  const rl = p?.type === "token_count" ? p.rate_limits : e?.type === "token_count" ? e.rate_limits : null
  if (!rl || typeof rl !== "object") return null
  const at = Date.parse(e.timestamp) || fallbackAt
  const windows = [codexWindow(rl.primary, "five_hour", at), codexWindow(rl.secondary, "seven_day", at)].filter((w): w is PlanWindowReading => !!w)
  if (!windows.length) return null
  return { windows, readAt: at, source: "session", ...(typeof rl.plan_type === "string" && rl.plan_type && { plan: rl.plan_type }) }
}

/** The last reading in a file's text: the bottom-most line that has one. */
export function codexRateLimitsFromText(text: string, fallbackAt = 0): CodexPlanUsage | null {
  const lines = text.split("\n")
  for (let i = lines.length - 1; i >= 0; i--) {
    const r = codexRateLimitsFromLine(lines[i], fallbackAt)
    if (r) return r
  }
  return null
}

async function names(dir: string): Promise<string[]> {
  try { return (await readdir(dir)).sort().reverse() } catch { return [] }
}

/** The newest session files, newest first: walks YYYY/MM/DD from the end. */
async function newestSessionFiles(sessions: string, max: number, maxDays = MAX_DAYS): Promise<string[]> {
  const out: string[] = []
  let days = 0
  for (const y of await names(sessions)) {
    if (!/^\d{4}$/.test(y)) continue
    for (const m of await names(join(sessions, y))) {
      if (!/^\d{2}$/.test(m)) continue
      for (const d of await names(join(sessions, y, m))) {
        if (!/^\d{2}$/.test(d)) continue
        if (++days > maxDays) return out
        const dir = join(sessions, y, m, d)
        const files = (await names(dir)).filter((f) => f.endsWith(".jsonl"))
        const timed = await Promise.all(files.map(async (f) => ({ f: join(dir, f), t: (await stat(join(dir, f)).catch(() => null))?.mtimeMs ?? 0 })))
        out.push(...timed.sort((a, b) => b.t - a.t).map((x) => x.f))
        if (out.length >= max) return out.slice(0, max)
      }
    }
  }
  return out
}

async function tail(file: string): Promise<{ text: string; mtime: number }> {
  const fh = await open(file, "r")
  try {
    const st = await fh.stat()
    const len = Math.min(st.size, TAIL_BYTES)
    const buf = Buffer.alloc(len)
    await fh.read(buf, 0, len, st.size - len)
    return { text: buf.toString("utf8"), mtime: st.mtimeMs }
  } finally {
    await fh.close()
  }
}

/**
 * The newest plan reading Codex wrote under `codexHome`, or null when no
 * recent session file has one (no Codex run yet, or an API-key login, which
 * has no plan limits).
 */
export async function readCodexPlanUsage(codexHome: string, maxFiles = MAX_FILES, maxDays = MAX_DAYS): Promise<CodexPlanUsage | null> {
  const files = await newestSessionFiles(join(codexHome, "sessions"), maxFiles, maxDays)
  // The newest reading wins, not the first file that has one: a long
  // session filed under an older day can have written after today's files.
  let best: CodexPlanUsage | null = null
  for (const f of files) {
    const t = await tail(f).catch(() => null)
    const r = t && codexRateLimitsFromText(t.text, t.mtime)
    if (r && (!best || r.readAt > best.readAt)) best = r
  }
  return best
}

/** The plan limits in an app-server `account/rateLimits/read` result, or null. */
export function codexRateLimitsFromResult(result: unknown, at: number): CodexPlanUsage | null {
  const r = result as any
  const snap = r?.rateLimitsByLimitId?.codex ?? r?.rateLimits
  if (!snap || typeof snap !== "object") return null
  const w = (x: any, fallback: string) => x && typeof x === "object"
    ? codexWindow({ used_percent: x.usedPercent, window_minutes: x.windowDurationMins, resets_at: x.resetsAt }, fallback, at)
    : null
  const windows = [w(snap.primary, "five_hour"), w(snap.secondary, "seven_day")].filter((x): x is PlanWindowReading => !!x)
  if (!windows.length) return null
  return { windows, readAt: at, source: "asked", ...(typeof snap.planType === "string" && snap.planType && { plan: snap.planType }) }
}

export interface CodexAskDeps {
  bin?: (name: string) => string | null
  call?: typeof codexAppServerCall
  now?: () => number
}

/**
 * Ask the Codex CLI for the plan limits of the login in `codexHome`. Null
 * when Codex is not installed, the folder is signed out or an API-key login
 * (no plan), or it does not answer in time.
 */
export async function askCodexPlanUsage(codexHome: string, deps: CodexAskDeps = {}): Promise<CodexPlanUsage | null> {
  const bin = (deps.bin ?? findBinary)(CLI_PROVIDERS.codex.command)
  if (!bin) return null
  const env = withToolPath({ ...process.env, [CLI_PROVIDERS.codex.envVar]: codexHome })
  const result = await (deps.call ?? codexAppServerCall)(bin, env, "account/rateLimits/read", { excludeResetCreditDetails: true })
  return result ? codexRateLimitsFromResult(result, (deps.now ?? Date.now)()) : null
}

/** How long an asked reading is kept before Codex is asked again. */
export const CODEX_ASK_CACHE_MS = 5 * 60_000
/** How long a caller waits for an ask under way; a slower one lands on the next poll. */
const ASK_WAIT_MS = 2_000

const cache = new Map<string, { at: number; value: Promise<CodexPlanUsage | null> }>()
const asks = new Map<string, { at: number; value: CodexPlanUsage | null; pending?: Promise<void> }>()

function asked(codexHome: string, now: number, ask: (home: string) => Promise<CodexPlanUsage | null>): Promise<CodexPlanUsage | null> {
  let e = asks.get(codexHome)
  if (!e) { e = { at: -Infinity, value: null }; asks.set(codexHome, e) }
  const entry = e
  if (now - entry.at >= CODEX_ASK_CACHE_MS && !entry.pending) {
    entry.at = now
    // A failed ask keeps the last good reading: the Hub shows its age.
    entry.pending = ask(codexHome).catch(() => null).then((v) => { if (v) entry.value = v }).finally(() => { entry.pending = undefined })
  }
  if (!entry.pending) return Promise.resolve(entry.value)
  let timer: NodeJS.Timeout | undefined
  return Promise.race([
    entry.pending,
    new Promise<void>((r) => { timer = setTimeout(r, ASK_WAIT_MS); timer.unref?.() }),
  ]).then(() => { clearTimeout(timer); return entry.value })
}

/**
 * The newest plan reading for `codexHome`: its session files (kept
 * CODEX_USAGE_CACHE_MS, as the Hub's footer polls GET /usage/plan) or what
 * Codex answered when asked (kept CODEX_ASK_CACHE_MS). Calls that come while
 * a read runs share it.
 */
export function readCodexPlanUsageCached(
  codexHome: string,
  now = Date.now(),
  ask: (home: string) => Promise<CodexPlanUsage | null> = askCodexPlanUsage,
): Promise<CodexPlanUsage | null> {
  let hit = cache.get(codexHome)
  if (!hit || now - hit.at >= CODEX_USAGE_CACHE_MS) {
    hit = { at: now, value: readCodexPlanUsage(codexHome).catch(() => null) }
    cache.set(codexHome, hit)
  }
  return Promise.all([hit.value, asked(codexHome, now, ask)]).then(([files, direct]) =>
    files && direct ? (files.readAt >= direct.readAt ? files : direct) : files ?? direct)
}

/** For tests. */
export function clearCodexPlanUsageCache(): void { cache.clear(); asks.clear() }
