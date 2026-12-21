// --- Spoken turns in the agent Chat (#2108 part 2) ---
//
// The agent Chat shows the agent's spoken turns and the "talk to" switches
// between its typed turns, by time (Hakim, #2700 review: the existing agent
// Chat, no Voice group in the side menu). The words come from
// GET /api/hub/voice-thread (part 1, hub-voice-thread-api.ts), newest page
// first, `next` for the page before it.
//
// Taken from a page: voice turns (task_traces, the ⌥Space widget), phone
// turns marked `via: "voice"` and the switch dividers. Typed phone turns are
// left out: they are another conversation, and the Hub chat's own typed turns
// come from its thread. For an agent on another computer this also covers
// the #2700 review's F1: its typed Hub turns are in the thread, its spoken
// ones come from that computer.
//
// Plain data and pure functions, so the tests check them without a browser.

// Types only: the route's module reads SQLite and must stay out of the Hub bundle.
import type { VoiceThreadItem, VoiceThreadPage } from "@/daemon/hub-voice-thread-api"

/** The route's VOICE_THREAD_PATH (a test checks they match). */
export const VOICE_THREAD_URL = "/api/hub/voice-thread"
/** Turns per page. */
export const VOICE_PAGE = 20

export type VoiceItem = VoiceThreadItem
export type VoicePage = VoiceThreadPage

export function voiceThreadUrl(agent: string, before?: string | null): string {
  const q = new URLSearchParams({ agent, limit: String(VOICE_PAGE) })
  if (before) q.set("before", before)
  return VOICE_THREAD_URL + "?" + q.toString()
}

/** What the Chat shows from the pages read so far, oldest first, once each. */
export function spokenItems(pages: readonly VoicePage[]): VoiceItem[] {
  const seen = new Set<string>()
  const out: VoiceItem[] = []
  for (const p of pages) {
    for (const it of p.items) {
      if (it.kind === "chat" && it.via !== "voice") continue
      if (seen.has(it.id)) continue
      seen.add(it.id)
      out.push(it)
    }
  }
  return out.sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
}

export type ChatRow<M> = { kind: "message"; m: M; i: number } | { kind: "spoken"; item: VoiceItem }

/** The thread's messages and the spoken items in one list by time. A message
 *  with no time (one just sent) keeps its place after the one before it, so
 *  the thread's own order never changes. */
export function mergeByTime<M extends { createdAt?: number }>(messages: readonly M[], spoken: readonly VoiceItem[]): ChatRow<M>[] {
  const rows: ChatRow<M>[] = []
  let s = 0
  let at = -Infinity
  messages.forEach((m, i) => {
    if (typeof m.createdAt === "number") at = Math.max(at, m.createdAt)
    while (s < spoken.length && spoken[s].at < at) rows.push({ kind: "spoken", item: spoken[s++] })
    rows.push({ kind: "message", m, i })
  })
  while (s < spoken.length) rows.push({ kind: "spoken", item: spoken[s++] })
  return rows
}

/** A turn's length, "4 s" or "1 min 5 s"; empty when not known. */
export function spokenLength(ms: number | null): string {
  if (ms == null || ms < 0) return ""
  const s = Math.round(ms / 1000)
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min${s % 60 ? ` ${s % 60} s` : ""}`
}

/** The divider's words. `name` turns an agent id into its display name. */
export function switchLine(it: Extract<VoiceItem, { kind: "switch" }>, name: (id: string) => string): string {
  const other = name(it.other)
  if (it.direction === "from") return `From ${other}, by voice`
  return it.peer ? `Now talking to ${other} on ${it.peer}` : `Now talking to ${other}`
}

/** The line for an agent whose computer did not answer (#2700 review F2). */
export function unreachableLine(agentName: string, peer: string): string {
  return `${agentName}'s spoken turns are on ${peer}, which cannot be reached now.`
}
