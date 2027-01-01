// --- The Queue page's model (#3177 PR B) ---
//
// What GET /api/queue (src/admission/queue.ts snapshot) says, in the
// reader's words: why new work is held on this computer, each waiting run
// with its agent, how long it has waited and what holds it, then what runs
// now. Pure, so the page (pages/ShellQueue.tsx) and its tests share it.
import type { AdmissionSnapshot } from "../admission/queue"
import type { AgentStatus } from "../admission/status"
import type { Calendar, CalendarLine } from "../requests/calendar"
import { startWords } from "../admission/format"
import { chatHref, runHref } from "./shell/latest"
import { taskHash } from "./task/old-links"

export const QUEUE_URL = "/api/queue"
export const queueHref = () => "#page=home&pane=queue"

/** `calendar` is missing while due times are off (`requests.dueTimes`). */
export type QueueReply = AdmissionSnapshot & { calendar?: Calendar }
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
  if (reason === "another run is on the same request") return "Another run works on the same request"
  const home = /^home (.+) busy$/.exec(reason)
  if (home) return `Another run works on ${home[1]}`
  return reason ? reason[0].toUpperCase() + reason.slice(1) : "Waiting its turn"
}

/** Why a run waits, about when it starts and when it gives up. */
export function waitingWords(w: QueueWaiting, now: number): string {
  const why = w.blockedBy.length ? w.blockedBy.map(heldWords).join("; ") : "Waiting its turn"
  const start = startWords(w, now)
  return start ? `${why} · ${start}` : why
}

/** The agents that work or wait first; the idle ones apart. */
export function agentLines(q: QueueReply): { active: AgentStatus[]; idle: AgentStatus[] } {
  const all = q.agents ?? []
  const active = all.filter((a) => a.state !== "idle" || a.waiting > 0)
  return { active, idle: all.filter((a) => !active.includes(a)) }
}

/** Chat messages held in one chat: "2 messages wait for the turn running in this chat". */
export const heldMessagesWords = (n: number) => `${n === 1 ? "1 message waits" : `${n} messages wait`} for the turn running in this chat`

/** How long a run has waited:"under a minute", "12 min", "1 h 5 min", "2 d 3 h". */
export function waitedWords(seconds: number): string {
  const m = Math.floor(Math.max(0, seconds) / 60)
  if (m < 1) return "under a minute"
  if (m < 60) return `${m} min`
  const h = Math.floor(m / 60)
  if (h < 24) return m % 60 ? `${h} h ${m % 60} min` : `${h} h`
  return h % 24 ? `${Math.floor(h / 24)} d ${h % 24} h` : `${Math.floor(h / 24)} d`
}

/** "14:05" today, "3 Jan 14:05" on another day; in the reader's time zone. */
function clock(at: number, now: number): string {
  const d = new Date(at)
  const time = d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })
  return d.toDateString() === new Date(now).toDateString() ? time : `${d.toLocaleDateString("en-GB", { day: "numeric", month: "short" })} ${time}`
}

/** Work that waits for its turn; what runs is listed above it. */
export const upNext = (q: QueueReply): CalendarLine[] => (q.calendar?.lines ?? []).filter((l) => !l.running)

/** The one thing a planned job says by itself: its slot, or that there is none. */
export function slotWords(l: CalendarLine, now: number): string {
  if (l.queued || l.startAt === null || l.endAt === null) return "No slot yet: its agent has all the promises it may take"
  if (!l.estimated) return "No estimate yet"
  return `About ${clock(l.startAt, now)} to ${clock(l.endAt, now)}`
}

/** What a planned job says when it is opened. */
export function planFacts(l: CalendarLine, now: number): Array<[string, string]> {
  const sentence = (s: string) => s[0].toUpperCase() + s.slice(1)
  return [
    ["Estimate", sentence(l.estimate)],
    ...(!l.estimated && l.startAt !== null && l.endAt !== null ? [["Planned", `About ${clock(l.startAt, now)} to ${clock(l.endAt, now)}, by the default length`] as [string, string]] : []),
    ...(l.dueAt !== null ? [["Due", `${clock(l.dueAt, now)}, ${l.own ? "the time that was promised" : "worked out from the queue"}`] as [string, string]] : []),
    ...(l.labels ? [["Labels", sentence(l.labels)] as [string, string]] : []),
  ]
}

/** What holds all new work on this computer, first on the page: the
 *  resource gate's reasons and a start hold. Empty when nothing does. */
export function queueHolds(q: QueueReply): string[] {
  const out = q.gate.open ? [] : q.gate.reasons.map(heldWords)
  if (q.hold) out.push(`New work waits for an update (held by ${q.hold.by})`)
  return out
}

// --- Incidents (GET /api/incidents, #3177 PR A: src/incidents/ledger.ts) ---

export const INCIDENTS_URL = "/api/incidents"

/** The fields of an open incident the page reads (IncidentView in PR A). */
export interface QueueIncident {
  id: string
  name: string
  summary: string
  openedAt: string
  status: "with-owner" | "handled" | "unhandled" | "closed"
  /** The agents that listen for it. */
  owners: string[]
  /** Why it is unhandled, or where the owner's run is. */
  why: string
  /** No run on it has started yet (#3901). */
  waiting?: boolean
  owner?: { kind: "handled" | "no_fix"; agentId: string }
}
export interface IncidentsReply { open: QueueIncident[]; closed: QueueIncident[]; unhandled: number }

const STATUS_ORDER: Record<QueueIncident["status"], number> = { unhandled: 0, "with-owner": 1, handled: 2, closed: 3 }

/** Open incidents, unhandled ones first, then the oldest first. */
export function incidentsInOrder(open: readonly QueueIncident[]): QueueIncident[] {
  return open
    .filter((i) => i.status !== "closed")
    .sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status] || Date.parse(a.openedAt) - Date.parse(b.openedAt))
}

/** The open incidents, the Queue menu item's count. */
export function openIncidentCount(r?: { open?: readonly Pick<QueueIncident, "status">[] }): number {
  return (r?.open ?? []).filter((i) => i.status !== "closed").length
}

/** Who has the incident and where it stands, in one line. */
export function incidentOwnerWords(i: QueueIncident, nameOf: (id: string) => string): string {
  if (i.status === "unhandled") return i.why ? `No agent has it: ${i.why}` : "No agent has it"
  const who = i.owner?.agentId ?? i.owners[0]
  if (!who) return i.why || "No agent has it"
  if (i.status === "handled") return `${nameOf(who)} fixed it. Waiting for the next reading to confirm`
  const owners = i.owners.map(nameOf).join(", ")
  return i.waiting ? `Waiting for ${owners} to start` : `${owners} is handling it`
}

const CHANNEL_WORDS: Record<string, string> = {
  gitlab: "A GitLab issue or merge request", github: "A GitHub issue or pull request", voice: "A voice conversation",
  telegram: "A Telegram message", whatsapp: "A WhatsApp message", discord: "A Discord message", slack: "A Slack message",
  cron: "A scheduled job", a2a: "A hand-off from another agent", heavy: "A heavy job", api: "A request from the API", app: "An app chat",
}

/** A run's headline: its label (written where it entered the queue, see
 *  admission/card), else what it is about: an issue or merge
 *  request by its number (chat ids read `group/project:issue:123`), else
 *  where it came from in plain words. */
export function runTitle(r: { label: string; channel: string; chatId?: string | null }): string {
  const label = r.label?.trim()
  if (label) return label
  const m = /^(.+):(issue|merge_request|pull_request|pull|pr):(\d+)$/.exec(r.chatId || "")
  if (m) {
    const what = m[2] === "issue" ? "issue" : m[2] === "merge_request" ? "merge request" : "pull request"
    return `${what[0].toUpperCase()}${what.slice(1)} ${m[3]} in ${m[1]}`
  }
  return CHANNEL_WORDS[r.channel] || `A run from ${r.channel}`
}

/** What a row opens: the run itself once it has started (the Working menu's
 *  target, #3118); before that, the request it works on; else the agent's
 *  chat. */
export function rowHref(r: { agentId: string; runId?: string; requestId?: string }): string {
  if (r.runId) return runHref({ id: r.agentId, taskId: r.runId, nodeUrl: "" })
  return r.requestId ? taskHash({ id: r.requestId }) : chatHref(r.agentId)
}

/** An issue or PR in short: "shop#12" for "acme/shop#12". */
export const shortHome = (ref: string) => ref.slice(ref.lastIndexOf("/") + 1)

/** The start, in the reader's own time: "since 09:12", with the day when it
 *  was not today. */
export function sinceWords(at: number, now: number): string {
  const d = new Date(at)
  const time = d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })
  if (d.toDateString() === new Date(now).toDateString()) return `since ${time}`
  return `since ${d.toLocaleDateString("en-GB", { day: "numeric", month: "short" })} ${time}`
}
