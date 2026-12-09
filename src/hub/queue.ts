// --- The Queue page's model (#3177 PR B) ---
//
// What GET /api/queue (src/admission/queue.ts snapshot) says, in the
// reader's words: why new work is held on this computer, each waiting run
// with its agent, how long it has waited and what holds it, then what runs
// now. Pure, so the page (pages/ShellQueue.tsx) and its tests share it.
import type { AdmissionSnapshot } from "../admission/queue"

export const QUEUE_URL = "/api/queue"
export const queueHref = () => "#page=home&pane=queue"

export type QueueReply = AdmissionSnapshot
export type QueueWaiting = AdmissionSnapshot["waiting"][number]
export type QueueRunning = AdmissionSnapshot["running"][number]

/** One reason a run waits, as a sentence. The queue writes them as
 *  `memory: 900 MB available, needs 1024 MB`; an unknown one is kept. */
export function heldWords(reason: string): string {
  const i = reason.indexOf(":")
  const key = i > 0 ? reason.slice(0, i).trim() : ""
  const rest = i > 0 ? reason.slice(i + 1).trim() : ""
  switch (key) {
    case "memory": return `Not enough free memory (${rest})`
    case "disk": return `Not enough free disk (${rest})`
    case "swap": return `Swap is high (${rest})`
    case "load": return `The computer is busy (load ${rest})`
    case "start hold": return `New work waits for an update (held by ${rest})`
  }
  if (/agent busy/i.test(reason)) return "Its agent is already working"
  return reason ? reason[0].toUpperCase() + reason.slice(1) : "Waiting its turn"
}

/** How long a run has waited: "under a minute", "12 min", "1 h 5 min", "2 d 3 h". */
export function waitedWords(seconds: number): string {
  const m = Math.floor(Math.max(0, seconds) / 60)
  if (m < 1) return "under a minute"
  if (m < 60) return `${m} min`
  const h = Math.floor(m / 60)
  if (h < 24) return m % 60 ? `${h} h ${m % 60} min` : `${h} h`
  return h % 24 ? `${Math.floor(h / 24)} d ${h % 24} h` : `${Math.floor(h / 24)} d`
}

/** What holds all new work on this computer, first on the page: the
 *  resource gate's reasons and a start hold. Empty when nothing does. */
export function queueHolds(q: QueueReply): string[] {
  const out = q.gate.open ? [] : q.gate.reasons.map(heldWords)
  if (q.hold) out.push(`New work waits for an update (held by ${q.hold.by})`)
  return out
}

/** A run's headline: its label, else where it came from. */
export function runTitle(r: { label: string; channel: string }): string {
  return r.label?.trim() || `A ${r.channel} run`
}
