// --- What this computer already knows about a subject (#2490) ---
//
// The daemon's own facts answer first and cost no model call: the release
// it runs, the runs and hand-offs on the job's home, other schedules on
// the same work, posts in the chat the job writes to. A person's chat is
// never quoted: a run from one is counted, in the words runView allows.

import type Database from "better-sqlite3"
import { runConcerns, runView, workKey, type TraceRow } from "@/a2a/lookup"
import type { HomeActor } from "@/a2a/home-owner"
import { scanWorkRuns } from "@/daemon/lookup-api"
import type { TuningCall, TuningChange } from "./call"

const SCAN_SLICE = 2000
const SCAN_BUDGET_MS = 2000
const MAX_RUNS_SHOWN = 3

/** The chat of a turn that answers a tuning call. */
export const ASK_CHAT = "tuning:"
const isAsk = (chatId: string | null) => !!chatId?.startsWith(ASK_CHAT)

export interface ReleaseAt { at: number; version?: string | null }

export interface ScheduleView { id: string; agent: string; home?: string; goal?: string; lastSuccess?: number }

export interface FactDeps {
  db: () => Database.Database | null
  /** The boot log: which release started when, oldest first. */
  releases: () => ReleaseAt[]
  homeActors: (home: string, since: number) => HomeActor[]
  /** Every run going on here now. */
  running: () => TraceRow[]
  /** Live lease holders on a home (coord/leases.ts). */
  holders?: (home: string) => string[]
  schedules: () => ScheduleView[]
}

/** The release that ran at `since` and the one that runs now, when they
 *  differ. Undefined when the log does not reach back to a known release. */
export function releaseChange(log: readonly ReleaseAt[], since: number): { from: string; to: string; at: number } | undefined {
  const known = log.filter((e): e is ReleaseAt & { version: string } => !!e.version)
  const now = known.at(-1)
  const before = known.filter((e) => e.at <= since).at(-1)
  if (!now || !before || before.version === now.version) return undefined
  // When the release that runs now first started after the other one.
  let at = now.at
  for (let i = known.length - 1; i >= 0 && known[i].version === now.version; i--) at = known[i].at
  return { from: before.version, to: now.version, at }
}

export interface LocalFacts {
  changes: TuningChange[]
  acting: string[]
  /** Agents other than the caller's that acted on a home since then, the
   *  home's owner first: who may know more. */
  agents: string[]
}

export async function localFacts(call: TuningCall, node: string, deps: FactDeps): Promise<LocalFacts> {
  const since = call.lastRunAt ? Date.parse(call.lastRunAt) : undefined
  const iso = (ms: number) => new Date(ms).toISOString()
  const changes: TuningChange[] = []
  const acting = new Set<string>()
  const took = new Map<string, number>()

  const rel = since === undefined ? undefined : releaseChange(deps.releases(), since)
  if (rel) changes.push({ what: `AgentX on ${node}: release ${rel.from} → ${rel.to}`, since: iso(rel.at) })

  // A turn that answers a tuning call is not work on the subject.
  const running = deps.running().filter((r) => !isAsk(r.chat_id))
  for (const home of call.subject.homes) {
    const key = workKey(home)
    if (!key) continue
    for (const r of running) {
      if (runConcerns(r, key)) acting.add(`${r.agent_id} on ${node} (${home}, since ${iso(r.started_at).slice(11, 16)} UTC)`)
    }
    for (const h of deps.holders?.(home) ?? []) acting.add(`${h} on ${node} holds ${home}`)
    if (since === undefined) continue

    for (const a of deps.homeActors(home, since)) {
      if (a.callee && a.callee !== "?") took.set(a.callee, (took.get(a.callee) ?? 0) + 1)
    }
    const db = deps.db()
    if (!db) continue
    const { runs } = await scanWorkRuns(db, key, since, SCAN_SLICE, SCAN_BUDGET_MS)
    // The job's own runs are not news to it.
    const ended = runs.filter((r) => r.status !== "in-flight" && !isAsk(r.chat_id) && !(r.agent_id === call.agent && r.chat_id === `cron:${call.job}`))
    for (const r of ended) if (!took.has(r.agent_id)) took.set(r.agent_id, 0)
    for (const r of ended.slice(0, MAX_RUNS_SHOWN)) {
      const v = runView(r)
      changes.push({ what: `${v.agentId} worked on ${home} (${v.status})${v.answer ? `: ${v.answer}` : ""}`, since: iso(r.started_at) })
    }
    if (ended.length > MAX_RUNS_SHOWN) changes.push({ what: `${ended.length - MAX_RUNS_SHOWN} more run(s) on ${home}` })
  }

  if (since !== undefined) {
    for (const s of deps.schedules()) {
      if ((s.id === call.job && s.agent === call.agent) || !s.lastSuccess || s.lastSuccess <= since) continue
      const same = s.goal && call.subject.topics.includes(`goal:${s.goal}`) ? `goal ${s.goal}`
        : s.home && call.subject.homes.includes(s.home) ? s.home : undefined
      if (same) changes.push({ what: `schedule ${s.id} (${s.agent}), also on ${same}, ran`, since: iso(s.lastSuccess) })
    }
  }

  const agents = [...took].filter(([a]) => a !== call.agent).sort((a, b) => b[1] - a[1]).map(([a]) => a)
  return { changes, acting: [...acting], agents }
}

/** Runs that ended in a chat since a time, by agents: counts, no words. */
export function chatActivity(db: Database.Database | null, channel: string, chatId: string, since: number): number {
  if (!db) return 0
  const r = db.prepare(
    "SELECT count(*) AS n FROM (SELECT 1 FROM task_traces WHERE status IN ('ok','completed') AND started_at > ? AND channel = ? AND chat_id = ? LIMIT 100)",
  ).get(since, channel, chatId) as { n: number }
  return r.n
}
