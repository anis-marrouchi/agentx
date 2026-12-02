// --- Sessions in the simple shell, as data (#2457) ---
//
// The old Hub's Live page (#page=live, wall-live.client.ts) read the live
// snapshot (/api/live?quick=1, board-dashboard.ts buildLiveSnapshot) and
// drew what runs on every machine. These are its reads, said the same
// way, for pages/ShellSessions.tsx:
//   - Spaces and lessons going now, then the runs and jobs at work
//   - tasks a stop paused, with their resume plan
//   - each machine: up or down, restart when idle, the Claude Code
//     sessions attached to it, and Connect a CLI session
//   - the next scheduled jobs
// Writes are the old page's, to /api/admin/wall/live/* (board-dashboard.ts),
// under the Wall's owner guard. Pure: no DOM, no React.
import { plainMarkerText } from "../daemon/ui/marker-text"

export interface LiveRun {
  id: string
  traceId?: string
  messagePreview?: string
  channel?: string
  chatId?: string
  sender?: string
  startedAt?: string
  lastActivity?: string
  step?: string
  workflow?: { runId?: string; workflowId?: string; title?: string; step?: string }
}
export interface LivePaused {
  id: string
  agentId: string
  channel?: string
  state: string
  stoppedAt?: string
  stoppedBy?: string
  reason?: string
  request?: string
  plan?: { author: string; text: string; note?: string }
  resumable: boolean
  workflow?: { runId: string; workflowId: string; nodeId: string }
}
export interface LiveAttached {
  session: string
  project: string
  agentIds: string[]
  mode: string
  lastSeenAt: number
  startedAt?: number
  pending: number
  waiting?: boolean
}
export interface LiveCron { id: string; enabled: boolean; agent: string; nextRun?: string }
export interface LiveMachine {
  name: string
  url: string
  reachable: boolean
  error?: string
  stale?: boolean
  staleSince?: string
  uptimeSec?: number
  inflight?: number
  restart?: { state: "none" | "pending" | "restarting"; deadline?: string }
  space?: { topic?: string; startedAt?: string; agents?: string[] }
  lesson?: { goal?: string; startedAt?: string; agentId?: string }
  attachSessions?: LiveAttached[]
  stoppedTasks?: LivePaused[]
  crons?: LiveCron[]
  agents?: { id: string; name?: string; runningTasks?: LiveRun[] }[]
}
export interface SessionsSnapshot { nodes?: LiveMachine[] }

const up = (n: LiveMachine) => n.reachable && !n.error

/** "42 s", "12 min", "3 h 5 min". */
export function dur(ms: number): string {
  const m = Math.floor(Math.max(0, ms) / 60000)
  return m < 1 ? Math.floor(Math.max(0, ms) / 1000) + " s" : m < 60 ? m + " min" : Math.floor(m / 60) + " h " + (m % 60) + " min"
}

/** The last line a run wrote, in words (the old page's activityText). */
export function activityText(t: LiveRun): string {
  const l = t.lastActivity || ""
  const say = plainMarkerText
  if (!l) return t.workflow?.step ? "Workflow step: " + t.workflow.step : t.step ? "Step: " + t.step : "Starting…"
  if (l.startsWith("→ ")) return "Using " + l.slice(2).split("(")[0]
  if (l.startsWith("← [error] ")) return "Tool error: " + say(l.slice(10))
  if (l.startsWith("← ")) return "Tool result: " + say(l.slice(2))
  if (l.startsWith("💭 ")) return "Thinking: " + say(l.slice(2).trim())
  if (l.startsWith("· ")) return say(l.slice(2))
  if (l.startsWith("[error] ")) return "Error: " + say(l.slice(8))
  return "Writing: " + say(l)
}

/** A run's Task page (the old page's wallTaskHref, React form). */
export function runPageHref(t: LiveRun, agentId: string, nodeUrl: string, done = false): string {
  const q = new URLSearchParams({ page: "task", task: t.id, agent: agentId, run: t.id })
  if (nodeUrl) q.set("node", nodeUrl)
  if (t.traceId) q.set("trace", t.traceId)
  if (t.channel) q.set("ch", t.channel)
  const ask = plainMarkerText(t.messagePreview || "").slice(0, 400)
  if (ask) q.set("ask", ask)
  if (t.startedAt) q.set("at", t.startedAt)
  if (done) q.set("done", "1")
  return "#" + q.toString()
}

export interface WorkItem { key: string; node: LiveMachine; agent: string; run: LiveRun; title: string; at: number; job: string }
export interface StageItem { key: string; kind: "space" | "lesson"; node: LiveMachine; here: boolean; agents: string[]; title: string; at: number }

/** Spaces and lessons going now, newest first. */
export function stageItems(s: SessionsSnapshot | undefined): StageItem[] {
  const out: StageItem[] = []
  ;(s?.nodes ?? []).forEach((n, i) => {
    if (!up(n)) return
    if (n.space) out.push({ key: "space|" + n.url, kind: "space", node: n, here: i === 0, agents: n.space.agents ?? [], title: n.space.topic || "A Space", at: Date.parse(n.space.startedAt ?? "") || 0 })
    if (n.lesson) out.push({ key: "lesson|" + n.url, kind: "lesson", node: n, here: i === 0, agents: n.lesson.agentId ? [n.lesson.agentId] : [], title: n.lesson.goal || "A lesson", at: Date.parse(n.lesson.startedAt ?? "") || 0 })
  })
  return out.sort((a, b) => (a.kind === b.kind ? b.at - a.at : a.kind === "space" ? -1 : 1))
}

/** The runs and jobs at work on the machines that answer, newest first. */
export function workItems(s: SessionsSnapshot | undefined): WorkItem[] {
  const out: WorkItem[] = []
  for (const n of s?.nodes ?? []) {
    if (!up(n)) continue
    for (const a of n.agents ?? []) for (const t of a.runningTasks ?? []) {
      const job = t.channel === "cron" ? String(t.sender || t.chatId || "").replace(/^cron:/, "") : ""
      out.push({ key: n.url + "|" + t.id, node: n, agent: a.id, run: t, title: plainMarkerText(t.messagePreview) || "Working", at: Date.parse(t.startedAt ?? "") || 0, job })
    }
  }
  return out.sort((a, b) => b.at - a.at)
}

/** Tasks a stop paused, newest first. */
export function pausedItems(s: SessionsSnapshot | undefined): { t: LivePaused; n: LiveMachine }[] {
  const out: { t: LivePaused; n: LiveMachine }[] = []
  for (const n of s?.nodes ?? []) if (up(n)) for (const t of n.stoppedTasks ?? []) out.push({ t, n })
  return out.sort((a, b) => (Date.parse(b.t.stoppedAt ?? "") || 0) - (Date.parse(a.t.stoppedAt ?? "") || 0))
}

/** The next five scheduled jobs on every machine. */
export function comingUp(s: SessionsSnapshot | undefined, now = Date.now()): { id: string; agent: string; machine: string; at: number }[] {
  const out: { id: string; agent: string; machine: string; at: number }[] = []
  for (const n of s?.nodes ?? []) for (const j of n.crons ?? []) {
    const at = Date.parse(j.nextRun ?? "")
    if (j.enabled && at > now) out.push({ id: j.id, agent: j.agent, machine: n.name, at })
  }
  return out.sort((a, b) => a.at - b.at).slice(0, 5)
}

/** Who paused it: "you" for the owner. */
export function stopperName(s?: string): string {
  return !s || /^owner\b/.test(s) ? "you" : s
}

export const ATTACH_MODE: Record<string, string> = { manual: "you read its inbox", notify: "tells you about new messages", auto: "answers new messages" }

/** A machine's state word: "up 3 h 5 min", "not responding", "unreachable". */
export function machineState(n: LiveMachine): { down: boolean; text: string } {
  if (!up(n)) return { down: true, text: n.stale ? "not responding" : "unreachable" }
  return { down: false, text: "up" + (n.uptimeSec ? " " + dur(n.uptimeSec * 1000) : "") }
}

/** What Connect a CLI session found, as rows to connect (the old page's cliItems). */
export interface CliItem { name: string; meta: string; title: string; body: Record<string, unknown> }
export function cliItems(d: { sessions?: { id: string; runtime?: string; label?: string }[]; processes?: { runtime: string; pid: number; started: string }[] }): CliItem[] {
  const base = (p?: string) => String(p || "").replace(/\/+$/, "").split("/").pop() || "A folder"
  return (d.sessions ?? []).map((s): CliItem => ({
    name: "Claude Code in " + base(s.label), meta: "reports its turns itself", title: "Review this session's turns",
    body: { id: s.id, runtime: s.runtime || "claude", label: s.label || s.id },
  })).concat((d.processes ?? []).map((p): CliItem => ({
    name: p.runtime, meta: "running since " + p.started, title: "Register this process; add a stop hook or send its transcript to review it",
    body: { id: p.runtime + ":" + p.pid + ":" + p.started, label: p.runtime + " " + p.pid, runtime: p.runtime, pid: p.pid, started: p.started },
  })))
}

export type LiveAct = "resume" | "drop" | "restart" | "cancel" | "lesson"
/** Each write: its path, its body, and what it says once done. */
export const LIVE_ACTS: Record<LiveAct, { path: string; done: string; body: (id: string) => Record<string, string> }> = {
  resume: { path: "resume", done: "Resumed: it goes on from its plan.", body: (id) => ({ id }) },
  drop: { path: "drop", done: "Dropped. It can no longer be resumed.", body: (id) => ({ id }) },
  restart: { path: "restart", done: "Restart waiting: it restarts once no task runs.", body: () => ({}) },
  cancel: { path: "restart-cancel", done: "Restart cancelled.", body: () => ({}) },
  lesson: { path: "lesson-stop", done: "Lesson stopped.", body: () => ({}) },
}
export const liveActUrl = (path: string, node: string) => "/api/admin/wall/live/" + path + "?" + new URLSearchParams({ node }).toString()
