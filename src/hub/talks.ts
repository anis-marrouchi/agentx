// --- The shell's saved talks, as data (#2979) ---
//
// Each live talk is saved when it ends (src/voice/live/talk-records.ts) and
// read here through the Hub's owner-only route (daemon/hub-talks-routes.ts).
// The pane is pages/ShellTalks.tsx; this file holds its addresses and the
// pure parts, so the tests check them without a browser.
import { buildHash } from "./router"

export const TALKS_URL = "/api/admin/wall/talks"
export const TALKS_QUERY_KEY = ["hub-talks"] as const

export interface TalkMember { id: string; name: string }

export interface TalkSummary {
  id: string
  agent: string
  members: TalkMember[]
  via: "orb" | "phone"
  startedAt: string
  endedAt: string
  reason: string
  lines: number
}

export interface TalkLine { at: string; speaker: string; name: string; text: string }

export interface TalkRecord extends Omit<TalkSummary, "lines"> { lines: TalkLine[] }

/** The pane's address, on one talk when it is named. Daemon log lines
 *  and docs link `/hub#page=home&pane=talks&open=<id>`. */
export function talksHref(open?: string | null): string {
  return buildHash({ page: "home", pane: "talks", ...(open ? { open } : {}) })
}

/** "Hakim", "Hakim and Nadia", "Hakim, Nadia and Yasmin". */
export function memberNames(members: TalkMember[]): string {
  const n = members.map((m) => m.name || m.id)
  return n.length <= 1 ? n.join("") : `${n.slice(0, -1).join(", ")} and ${n[n.length - 1]}`
}

/** The row's headline: who the talk was with. */
export function talkHeadline(t: Pick<TalkSummary, "members" | "agent">): string {
  return `Talk with ${memberNames(t.members.length ? t.members : [{ id: t.agent, name: t.agent }])}`
}

/** How long it lasted, in words: "40 s", "12 min", "1 h 5 min". */
export function talkLength(startedAt: string, endedAt: string): string {
  const s = Math.max(0, Math.round((Date.parse(endedAt) - Date.parse(startedAt)) / 1000))
  if (!Number.isFinite(s)) return ""
  if (s < 60) return `${s} s`
  const m = Math.round(s / 60)
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ""}`
}

const ENDS: Record<string, string> = {
  close_requested: "You ended it",
  agent_ended: "The agent ended it and kept working",
  connection_lost: "The connection dropped",
  expired: "It reached its time limit",
  settings_changed: "Voice settings changed",
  no_balance: "The voice provider's account has no balance",
}

/** Why the talk ended, in plain words. */
export function talkEnd(reason: string): string {
  return ENDS[reason] ?? "It ended"
}
