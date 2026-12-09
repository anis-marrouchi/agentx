import { mkdirSync, readFileSync, renameSync, writeFileSync } from "fs"
import { resolve } from "path"
import { approvalsDir } from "./cards"

// --- Cards refused for not being plain, per day and agent (#2499 part 3) ---
//
// The number behind the plain-card check: how many cards each agent wrote
// that pointed at something the owner had to look up. More than 20% of an
// agent's cards in its first week means its prompt gets fixed, never that
// the check is loosened. Kept for 30 days in .agentx/approvals/_plain.json.

export type PlainRefusals = Record<string, Record<string, number>>

const KEEP_DAYS = 30

function file(root: string): string {
  return resolve(approvalsDir(root), "_plain.json")
}

const dayOf = (now: number) => new Date(now).toISOString().slice(0, 10)

/** Local-day buckets are not needed: one UTC day per key, newest kept. */
export function readPlainRefusals(root: string): PlainRefusals {
  try {
    const raw = JSON.parse(readFileSync(file(root), "utf-8"))
    return raw && typeof raw === "object" && !Array.isArray(raw) ? raw as PlainRefusals : {}
  } catch {
    // No file yet, or a broken one: counting starts again.
    return {}
  }
}

/** One more refused card for `agent` today. Never throws: a count that
 *  cannot be written must not stop the refusal reaching the agent. */
export function countPlainRefusal(root: string, agent: string, now: number = Date.now()): string | null {
  try {
    const all = readPlainRefusals(root)
    const today = dayOf(now)
    const cutoff = dayOf(now - KEEP_DAYS * 86_400_000)
    const kept: PlainRefusals = {}
    for (const [d, v] of Object.entries(all)) if (d >= cutoff) kept[d] = v
    const day = kept[today] ?? {}
    day[agent || "unknown"] = (day[agent || "unknown"] ?? 0) + 1
    kept[today] = day
    mkdirSync(approvalsDir(root), { recursive: true })
    const path = file(root)
    const tmp = `${path}.${process.pid}.tmp`
    writeFileSync(tmp, JSON.stringify(kept, null, 2) + "\n")
    renameSync(tmp, path)
    return null
  } catch (e: any) {
    return `plain-card count not written: ${e?.message ?? e}`
  }
}
