// --- Plain-text view of the admission queue, for `agentx queue` (#1521) ---

import type { AdmissionSnapshot } from "./queue"

function ago(seconds: number): string {
  if (seconds < 60) return `${seconds}s`
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ${seconds % 60}s`
  return `${Math.floor(seconds / 3600)}h ${Math.floor((seconds % 3600) / 60)}m`
}

function heavy(x: { reserve?: { memMB: number; diskMB: number } }): string {
  return x.reserve ? ` [heavy ${x.reserve.memMB} MB mem, ${x.reserve.diskMB} MB disk]` : ""
}

function where(x: { channel: string; chatId: string | null }): string {
  return x.chatId ? `${x.channel}:${x.chatId}` : x.channel
}

/** A time in the reader's own zone: "14:05", with the day when not today. */
function clock(iso: string, now: number): string {
  const d = new Date(iso)
  const time = d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })
  return d.toDateString() === new Date(now).toDateString() ? time : `${d.toLocaleDateString("en-GB", { day: "numeric", month: "short" })} ${time}`
}

/** When a waiting run may start and when it gives up (#3288). "~" marks a
 *  guess. Empty from a daemon too old to say. */
export function startWords(w: { estimate?: string | null; dropAt?: string | null }, now: number): string {
  const parts: string[] = []
  if (w.estimate !== undefined) parts.push(w.estimate ? `starts ~${clock(w.estimate, now)}` : "no estimate yet")
  if (w.dropAt) parts.push(`dropped if not started by ${clock(w.dropAt, now)}`)
  return parts.join("; ")
}

export function formatQueue(s: AdmissionSnapshot, now = Date.now()): string {
  const out: string[] = []
  const mode = !s.enabled ? "off (nothing is held)" : s.mode === "observe" ? "observe (logs only, nothing is held)" : "on"
  out.push(`Admission queue: ${mode}${s.checkedAt ? ` — checked ${s.checkedAt}` : ""}`)
  const r = s.resources, l = s.limits
  if (r && l) {
    out.push("")
    out.push("Resources")
    out.push(`  memory  ${r.memAvailableMB} MB available of ${r.memTotalMB} MB (needs ${l.minAvailableMemoryMB} MB)`)
    out.push(`  swap    ${r.swapTotalMB > 0 ? `${r.swapUsedMB} MB used (limit ${l.maxSwapUsedMB} MB)` : "none"}`)
    out.push(`  disk    ${r.diskFreeMB === null ? "unknown" : `${r.diskFreeMB} MB free`}${l.minDiskFreeMB > 0 ? ` (needs ${l.minDiskFreeMB} MB)` : ""}`)
    out.push(`  load    ${r.load1} on ${r.cpuCount} CPUs${l.maxLoad1 > 0 ? ` (limit ${l.maxLoad1})` : ""}`)
  }
  out.push("")
  out.push(s.gate.open ? "Gate: open" : `Gate: closed — ${s.gate.reasons.join("; ")}`)
  if (s.hold) out.push(`Starts held: ${s.hold.by}, since ${s.hold.since}, until ${s.hold.until} (waiting runs stay queued)`)
  const classes = Object.entries(s.caps.classes).map(([n, c]) => `${n} ${c.running}/${c.max}`)
  const seats = s.running.filter((x) => !x.reserve).length
  out.push(`Caps: ${seats}/${s.caps.maxSessions ?? "?"} sessions (owner +${s.caps.ownerExtraSessions}, helpers +${s.caps.delegationHeadroom})${classes.length ? `; ${classes.join(", ")}` : ""}`)
  if (s.reserved?.runs) out.push(`Booked by heavy work: ${s.reserved.memMB} MB memory, ${s.reserved.diskMB} MB disk (${s.reserved.runs} run(s))`)
  if (s.warmUp.active) {
    const left = Math.max(0, Math.round((Date.parse(s.warmUp.until) - now) / 1000))
    out.push(`Warm-up: ${s.warmUp.startsPerInterval} starts per ${s.warmUp.intervalSeconds}s for ${ago(left)} more`)
  }
  out.push("")
  out.push(`Running (${s.running.length})`)
  if (!s.running.length) out.push("  none")
  for (const x of s.running) {
    const ran = Math.max(0, Math.round((now - Date.parse(x.startedAt)) / 1000))
    out.push(`  ${x.agentId}  ${x.priority}${x.class ? ` [${x.class}]` : ""}${heavy(x)}  ${where(x)}  for ${ago(ran)}${x.reserve && x.label ? `  ${x.label}` : ""}`)
  }
  out.push("")
  out.push(`Waiting (${s.waiting.length})`)
  if (!s.waiting.length) out.push("  none")
  for (const w of s.waiting) {
    out.push(`  ${w.position}. ${w.agentId}  ${w.priority}${w.class ? ` [${w.class}]` : ""}${heavy(w)}  ${where(w)}  waiting ${ago(w.waitingSeconds)}${w.reserve && w.label ? `  ${w.label}` : ""}`)
    if (w.blockedBy.length) out.push(`     held by: ${w.blockedBy.join("; ")}`)
    const start = startWords(w, now)
    if (start) out.push(`     ${start}`)
  }
  if (s.messages?.length) {
    out.push("")
    out.push(`Chat messages held for the running turn (${s.messages.reduce((n, m) => n + m.pending, 0)})`)
    for (const m of s.messages) out.push(`  ${m.agentId}  ${m.pending} in ${where(m)}  waiting ${ago(m.waitingSeconds)}`)
  }
  out.push("")
  out.push(s.next ? `Next: ${s.next.agentId} (${s.next.priority}, ${where(s.next)})` : "Next: nothing waiting")
  if (s.agents?.length) {
    out.push("")
    out.push("Agents")
    for (const a of s.agents) out.push(`  ${a.agentId}: ${a.line}`)
  }
  return out.join("\n")
}
