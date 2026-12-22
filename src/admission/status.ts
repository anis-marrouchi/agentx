// --- One line per agent: what it does now (#3288) ---

import type { WaitReason } from "./queue"

export interface AgentStatus {
  agentId: string
  state: "working" | "waiting" | "idle"
  /** Its runs and chat messages that wait. */
  waiting: number
  /** `working on X (+N waiting)`, `waiting for Y, position N` or `idle`. */
  line: string
}

export interface StatusRun { agentId: string; label: string; channel: string }
export interface StatusWaiting extends StatusRun { position: number; blockedBy: string[]; waits?: readonly WaitReason[] }

/** What a waiting run waits for, as it reads after "waiting for". */
function waitsFor(w: StatusWaiting): string {
  const first = w.waits?.[0]
  switch (first?.kind) {
    case "slot": case "chat": return "its running work"
    case "request": return "another run on the same request"
    case "home": return first.text.replace(/ busy$/, "")
    case "rate-limit": return "its rate limit"
  }
  return w.blockedBy[0] || "its turn"
}

/** `running` and `waiting` in the order the queue shows them; `messages` are
 *  the chat messages held behind a running turn. */
export function agentStatuses(agentIds: readonly string[], running: readonly StatusRun[], waiting: readonly StatusWaiting[], messages: ReadonlyArray<{ agentId: string; pending: number }> = []): AgentStatus[] {
  const ids = new Set([...agentIds, ...running.map((r) => r.agentId), ...waiting.map((w) => w.agentId), ...messages.map((m) => m.agentId)])
  return [...ids].map((agentId) => {
    const runs = running.filter((r) => r.agentId === agentId)
    const line = waiting.filter((w) => w.agentId === agentId)
    const n = line.length + messages.reduce((sum, m) => sum + (m.agentId === agentId ? m.pending : 0), 0)
    if (runs.length) {
      const what = runs[0].label || `a run from ${runs[0].channel}`
      const more = runs.length > 1 ? ` and ${runs.length - 1} more` : ""
      return { agentId, state: "working", waiting: n, line: `working on ${what}${more}${n ? ` (+${n} waiting)` : ""}` }
    }
    if (line.length) return { agentId, state: "waiting", waiting: n, line: `waiting for ${waitsFor(line[0])}, position ${line[0].position}` }
    return { agentId, state: "idle", waiting: n, line: n ? `idle (+${n} waiting)` : "idle" }
  })
}
