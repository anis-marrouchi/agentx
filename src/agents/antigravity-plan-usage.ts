// --- Antigravity plan usage, from `agy -p /usage` (Anis, 2026-12-05) ---
//
// agy 1.5.25 answers the `/usage` command in print mode without calling a
// model (0 tokens). With --output-format stream-json the first line is
//
//   {"event":"command_result","command":{"name":"usage","data":{"groups":[
//     {"name":"Gemini Models","buckets":[
//       {"id":"gemini-weekly","window":"weekly","remaining_fraction":0.248,"reset_time":"2026-12-08T12:45:36Z"},
//       {"id":"gemini-5h","window":"5h","remaining_fraction":1,"reset_time":"…"}]},
//     {"name":"Claude and GPT models","buckets":[
//       {"id":"3p-weekly",…,"remaining_fraction":0,…},
//       {"id":"3p-5h","window":"5h","disabled":true,"remaining_fraction":1}]}]}}}
//
// Each group (Gemini; Claude and GPT) has its own weekly and five-hour limit.
// Window names carry the group: gemini_five_hour, gemini_seven_day,
// other_five_hour, other_seven_day. A disabled bucket (the five-hour one while
// that group's week is used up) is left out. agy is asked at most every
// AGY_ASK_CACHE_MS per account folder.

import { execFile } from "node:child_process"
import { tmpdir } from "node:os"
import type { PlanWindowReading } from "./claude-plan-usage"
import { AGY_COMMAND, AGY_HOME_VAR, agyAccountEnv } from "./antigravity-cli"
import { findBinary } from "@/voice/transcribe"
import { withToolPath } from "@/utils/workspace-env"

export interface AgyPlanUsage {
  windows: PlanWindowReading[]
  readAt: number
  source: "asked"
}

/** The model group a window belongs to: "gemini" or "other" (Claude and GPT). */
export type AgyGroup = "gemini" | "other"

/** The group an Antigravity model id draws on. */
export function agyGroupOf(model: string | undefined | null): AgyGroup {
  return /^gemini-/.test(String(model ?? "").trim()) ? "gemini" : "other"
}

function groupOfBucket(id: string, groupName: string): AgyGroup {
  return id.startsWith("gemini-") || /gemini/i.test(groupName) ? "gemini" : "other"
}

function windowOf(w: unknown): "five_hour" | "seven_day" | null {
  return w === "5h" ? "five_hour" : w === "weekly" ? "seven_day" : null
}

/** The plan limits in agy's stream-json output, or null when it has none. */
export function agyUsageFromOutput(out: string, at: number): AgyPlanUsage | null {
  for (const line of out.split("\n")) {
    if (!line.includes('"usage"')) continue
    let e: any
    try { e = JSON.parse(line) } catch { continue }
    const groups = e?.command?.name === "usage" ? e.command.data?.groups : null
    if (!Array.isArray(groups)) continue
    const windows: PlanWindowReading[] = []
    for (const g of groups) {
      for (const b of Array.isArray(g?.buckets) ? g.buckets : []) {
        const w = windowOf(b?.window)
        const left = b?.remaining_fraction
        if (!w || b?.disabled || typeof left !== "number" || !Number.isFinite(left)) continue
        const resetsAt = Date.parse(b.reset_time)
        windows.push({
          window: `${groupOfBucket(String(b.id ?? ""), String(g.name ?? ""))}_${w}`,
          utilization: Math.min(1, Math.max(0, 1 - left)),
          ...(Number.isFinite(resetsAt) && { resetsAt }),
        })
      }
    }
    if (windows.length) return { windows, readAt: at, source: "asked" }
  }
  return null
}

export const AGY_USAGE_TIMEOUT_MS = 30_000

export interface AgyAskDeps {
  bin?: (name: string) => string | null
  run?: (bin: string, args: string[], env: NodeJS.ProcessEnv) => Promise<string>
  now?: () => number
}

const runAgy = (bin: string, args: string[], env: NodeJS.ProcessEnv): Promise<string> => new Promise((ok, fail) => {
  // From a neutral folder: agy loads no workspace AGENTS.md or skills for it.
  const child = execFile(bin, args, { env, cwd: tmpdir(), timeout: AGY_USAGE_TIMEOUT_MS, maxBuffer: 1024 * 1024, encoding: "utf-8" }, (err, stdout) => {
    if (err) fail(err)
    else ok(stdout)
  })
  child.stdin?.end()
})

/**
 * Ask agy for the plan limits of the Google account whose folder is `agyHome`
. Null when agy is not installed, signed out,
 * or does not answer in time.
 */
export async function askAgyPlanUsage(agyHome: string, deps: AgyAskDeps = {}): Promise<AgyPlanUsage | null> {
  const bin = (deps.bin ?? findBinary)(AGY_COMMAND)
  if (!bin) return null
  const env = agyAccountEnv(withToolPath({ ...process.env, [AGY_HOME_VAR]: agyHome }))
  const out = await (deps.run ?? runAgy)(bin, ["-p", "/usage", "--output-format", "stream-json"], env)
  return agyUsageFromOutput(out, (deps.now ?? Date.now)())
}

/** How long a reading is kept before agy is asked again. */
export const AGY_ASK_CACHE_MS = 5 * 60_000

const asks = new Map<string, { at: number; value: AgyPlanUsage | null; pending?: Promise<void> }>()

/**
 * The newest reading for `agyHome`, asking agy when the last ask is older than
 * AGY_ASK_CACHE_MS. A failed ask keeps the last good reading (its age shows).
 */
export async function readAgyPlanUsageCached(
  agyHome: string,
  now = Date.now(),
  ask: (home: string) => Promise<AgyPlanUsage | null> = askAgyPlanUsage,
): Promise<AgyPlanUsage | null> {
  let e = asks.get(agyHome)
  if (!e) { e = { at: -Infinity, value: null }; asks.set(agyHome, e) }
  const entry = e
  if (now - entry.at >= AGY_ASK_CACHE_MS && !entry.pending) {
    entry.at = now
    entry.pending = ask(agyHome).catch(() => null).then((v) => { if (v) entry.value = v }).finally(() => { entry.pending = undefined })
  }
  if (entry.pending) await entry.pending
  return entry.value
}

/** For tests. */
export function clearAgyPlanUsageCache(): void { asks.clear() }
