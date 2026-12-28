// --- Sensors only emit (the owner 2026-12-09, follow-up to #2914) ---
//
// A sensor reads one thing (free disk, available memory, swap, the Claude
// session window, the admission queue) and, when it crosses its line,
// publishes a named event on the bus. It fixes nothing. The agent that owns
// the event type listens for it with a `wake` (or `notice`) subscription
// and acts; the incident record (ledger.ts) keeps it in view until the
// reading recovers, so an event nobody owns is never dropped.
//
// Each line has a way back: the sensor sends `<name>_ok` once the reading
// is past the line again by the margin, and only then can the same line
// fire again. While a line stays crossed, the event is sent again every
// `repeatMinutes`, so an owner whose first run did not fix it is woken
// again (its subscription's `maxPerHour` still bounds the runs).
//
// Pure: `senseAll` takes the readings and the last state and returns the
// events to send and the new state. sensor-loop.ts reads and publishes.

/** The incident event names a sensor sends, and the name it sends when the
 *  reading is back. Shared words: owners subscribe to these. */
export const INCIDENT_EVENTS = [
  { name: "machine.disk_low", ok: "machine.disk_ok", when: "free disk on the daemon's volume is under its line" },
  { name: "machine.memory_low", ok: "machine.memory_ok", when: "available memory is under its line" },
  { name: "machine.swap_high", ok: "machine.swap_ok", when: "swap in use is over its line" },
  { name: "program.memory_high", ok: "program.memory_ok", when: "an AgentX program holds more memory than its own limit, or keeps growing" },
  { name: "session.limit", ok: "session.limit_ok", when: "the Claude plan's 5-hour window is nearly used up" },
  { name: "queue.held", ok: "queue.held_ok", when: "a run has waited in the admission queue longer than its line" },
  { name: "channel.down", ok: "channel.down_ok", when: "a channel this node runs is down or switched off" },
] as const

export type IncidentName = (typeof INCIDENT_EVENTS)[number]["name"]

/** The incident an `_ok` name closes, or undefined. */
export function incidentForOk(name: string): IncidentName | undefined {
  return INCIDENT_EVENTS.find((e) => e.ok === name)?.name
}

export function isIncidentName(name: string): name is IncidentName {
  return INCIDENT_EVENTS.some((e) => e.name === name)
}

/** The admission gate reason each machine incident reports: its owner's
 *  wake is not held by it (admission/queue.ts reportsThrough, #3177). */
const REPORTS: Partial<Record<IncidentName, string>> = {
  "machine.disk_low": "disk:",
  "machine.memory_low": "memory:",
  "machine.swap_high": "swap:",
}

/** How the owner's wake for an incident event is admitted: every incident
 *  runs critical, so it is not held behind normal work or by swap and
 *  load; a machine incident raised on this machine also goes past the
 *  shortage it reports. Undefined for any other event. */
export function incidentWakeAdmission(name: string, local: boolean): { admissionPriority: "critical"; admissionReports?: string[] } | undefined {
  if (!isIncidentName(name)) return undefined
  const r = local ? REPORTS[name] : undefined
  return { admissionPriority: "critical", ...(r ? { admissionReports: [r] } : {}) }
}

/** Senders of machine alerts to an owner agent (the Mac watchdog, the disk
 *  watch): a critical /send/agent from one of them runs in the agent's alert
 *  lane (#3901). Any other critical sender keeps waiting its turn. */
const MACHINE_ALERT_SENDER = /^(watchdog|disk-watch)(-[a-z0-9]+)*$/i

/** The merge key of a machine alert, or undefined when the send is none:
 *  one waiting alert per sender and agent, the newest replaces the older. */
export function machineAlertKey(sender: string | undefined, priority: string | undefined, agentId: string): string | undefined {
  if (priority !== "critical" || !sender) return undefined
  const name = sender.replace(/^script:/, "")
  return MACHINE_ALERT_SENDER.test(name) ? `alert:${name.toLowerCase()}:${agentId}` : undefined
}

export interface SensorLines {
  enabled: boolean
  /** Free disk under this many MB. */
  diskLowMB: number
  /** Available memory under this many MB. */
  memoryLowMB: number
  /** Swap in use over this many MB. */
  swapHighMB: number
  /** The 5-hour window's use, 0..1, at or over this. */
  sessionLimitShare: number
  /** A queued run waiting this many minutes or more. */
  queueHeldMinutes: number
  /** While a line stays crossed, send the event again this often. */
  repeatMinutes: number
  /** How far past the line a reading must come back before `_ok` (share of the line). */
  margin: number
}

export const DEFAULT_LINES: SensorLines = {
  enabled: true,
  diskLowMB: 5120,
  memoryLowMB: 1024,
  swapHighMB: 8192,
  sessionLimitShare: 0.9,
  queueHeldMinutes: 15,
  repeatMinutes: 60,
  margin: 0.1,
}

/** What the sensors read this round. A null part was not readable: its
 *  line is left as it was (no event, no recovery). */
export interface SensorReadings {
  diskFreeMB: number | null
  memAvailableMB: number | null
  swapUsedMB: number | null
  /** The 5-hour window's use, 0..1, from a fresh plan-usage reading. */
  sessionShare: number | null
  /** AgentX programs over their own memory limit now (program-memory.ts); null when unreadable. */
  programs?: { text: string; count: number } | null
  /** The oldest queued run, or null when the queue could not be read. */
  queue: { waiting: number; oldestSeconds: number; label?: string; blockedBy?: string[] } | null
  /** Each channel's health by name (router.channelsHealth); null or left
   *  out when it could not be read. */
  channels?: Record<string, { up: boolean; reason?: string }> | null
}

/** A channel this node does not run is not down here (#3182). */
const NOT_HERE = "not configured on this node"

export interface LineState {
  /** The line is crossed (an event was sent and no `_ok` since). */
  open: boolean
  /** When the event was last sent (ms). */
  sentAt?: number
}

export type SensorState = Partial<Record<IncidentName, LineState>>

export interface SensorEmit {
  name: string
  summary: string
  /** Incident events ask for a run now (a `notice` subscription wakes on them). */
  urgent: boolean
}

interface LineCheck {
  name: IncidentName
  ok: string
  /** null: unreadable this round. */
  crossed: boolean | null
  /** Back past the line by the margin. */
  recovered: boolean
  summary: string
  okSummary: string
}

const mbText = (mb: number) => (mb >= 1024 ? `${(mb / 1024).toFixed(1)} GiB` : `${mb} MB`)

function checks(r: SensorReadings, l: SensorLines): LineCheck[] {
  const m = 1 + l.margin
  const out: LineCheck[] = []
  const d = r.diskFreeMB
  out.push({
    name: "machine.disk_low", ok: "machine.disk_ok",
    crossed: d === null ? null : d < l.diskLowMB, recovered: d !== null && d >= l.diskLowMB * m,
    summary: `free disk ${d === null ? "?" : mbText(d)}, under the ${mbText(l.diskLowMB)} line`,
    okSummary: `free disk back to ${d === null ? "?" : mbText(d)}`,
  })
  const mem = r.memAvailableMB
  out.push({
    name: "machine.memory_low", ok: "machine.memory_ok",
    crossed: mem === null ? null : mem < l.memoryLowMB, recovered: mem !== null && mem >= l.memoryLowMB * m,
    summary: `available memory ${mem === null ? "?" : mbText(mem)}, under the ${mbText(l.memoryLowMB)} line`,
    okSummary: `available memory back to ${mem === null ? "?" : mbText(mem)}`,
  })
  const sw = r.swapUsedMB
  out.push({
    name: "machine.swap_high", ok: "machine.swap_ok",
    crossed: sw === null ? null : sw > l.swapHighMB, recovered: sw !== null && sw <= l.swapHighMB / m,
    summary: `swap in use ${sw === null ? "?" : mbText(sw)}, over the ${mbText(l.swapHighMB)} line`,
    okSummary: `swap in use down to ${sw === null ? "?" : mbText(sw)}`,
  })
  const pr = r.programs ?? null
  out.push({
    name: "program.memory_high", ok: "program.memory_ok",
    // The reading already held for several rounds: no margin.
    crossed: pr === null ? null : pr.count > 0, recovered: pr !== null && pr.count === 0,
    summary: pr?.text ?? "", okSummary: "no AgentX program is over its memory limit",
  })
  const s = r.sessionShare
  const pct = (x: number) => `${Math.round(x * 100)}%`
  out.push({
    name: "session.limit", ok: "session.limit_ok",
    crossed: s === null ? null : s >= l.sessionLimitShare, recovered: s !== null && s < l.sessionLimitShare - l.margin,
    summary: `Claude 5-hour window ${s === null ? "?" : pct(s)} used, at or over the ${pct(l.sessionLimitShare)} line`,
    okSummary: `Claude 5-hour window down to ${s === null ? "?" : pct(s)} used`,
  })
  const q = r.queue
  const heldS = l.queueHeldMinutes * 60
  out.push({
    name: "queue.held", ok: "queue.held_ok",
    crossed: q === null ? null : q.waiting > 0 && q.oldestSeconds >= heldS,
    // The queue recovers once nothing waits past the line: no margin.
    recovered: q !== null && (q.waiting === 0 || q.oldestSeconds < heldS),
    summary: q === null ? "queue unreadable"
      : `${q.waiting} run(s) waiting, oldest ${Math.round(q.oldestSeconds / 60)} min${q.label ? ` (${q.label})` : ""}${q.blockedBy?.length ? `, held by ${q.blockedBy.join(", ")}` : ""}`,
    okSummary: "no run waits past the line",
  })
  const ch = r.channels ?? null
  const down = ch === null ? [] : Object.entries(ch).filter(([, h]) => !h.up && h.reason !== NOT_HERE)
  out.push({
    name: "channel.down", ok: "channel.down_ok",
    // Up or down, no margin.
    crossed: ch === null ? null : down.length > 0, recovered: ch !== null && down.length === 0,
    summary: down.map(([n, h]) => `${n} down${h.reason ? ` (${h.reason})` : ""}`).join(", "),
    okSummary: "every channel is back up",
  })
  return out
}

/** The queue line's reading: only runs this machine holds. A run behind its
 *  own busy agent, home, request or rate limit waits its turn as it should
 *  (#3288), however long that takes. */
export function queueReading(waiting: ReadonlyArray<{ agentId: string; label: string; waitingSeconds: number; heldSeconds?: number; waits?: readonly unknown[]; blockedBy: string[] }>): NonNullable<SensorReadings["queue"]> {
  const held = waiting.filter((w) => !w.waits?.length).map((w) => ({ ...w, seconds: w.heldSeconds ?? w.waitingSeconds })).sort((a, b) => b.seconds - a.seconds)
  const oldest = held[0]
  return { waiting: held.length, oldestSeconds: oldest?.seconds ?? 0, ...(oldest ? { label: `${oldest.agentId}: ${oldest.label}`, blockedBy: oldest.blockedBy } : {}) }
}

/** One round of every line: the events to send and the new state. */
export function senseAll(r: SensorReadings, lines: SensorLines, prev: SensorState, now: number): { emits: SensorEmit[]; state: SensorState } {
  const state: SensorState = { ...prev }
  const emits: SensorEmit[] = []
  if (!lines.enabled) return { emits, state }
  const repeatMs = Math.max(1, lines.repeatMinutes) * 60_000
  for (const c of checks(r, lines)) {
    const was = prev[c.name] ?? { open: false }
    if (c.crossed === null) continue
    if (c.crossed) {
      if (!was.open || now - (was.sentAt ?? 0) >= repeatMs) {
        emits.push({ name: c.name, summary: c.summary, urgent: true })
        state[c.name] = { open: true, sentAt: now }
      }
    } else if (was.open && c.recovered) {
      emits.push({ name: c.ok, summary: c.okSummary, urgent: false })
      state[c.name] = { open: false }
    }
  }
  return { emits, state }
}
