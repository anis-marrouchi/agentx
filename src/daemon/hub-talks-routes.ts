// --- Saved talk records over HTTP (#2979) ---
//
// Read only, owner only (the caller checks isDashboardOwner):
//
//   GET /api/admin/wall/talks        { talks: TalkSummary[] }  newest first, no words
//   GET /api/admin/wall/talks/<id>   { talk: TalkRecord }, or 404
//
// The Hub's Talks pane reads them (src/hub/pages/ShellTalks.tsx). Talks are
// saved by the live voice engines (src/voice/live/talk-records.ts).

import { isTalkId, type TalkRecordStore } from "@/voice/live/talk-records"

export const HUB_TALKS_PATH = "/api/admin/wall/talks"
export const TALK_GONE = "This talk is not saved, or it is older than 90 days."

export function isHubTalksPath(path: string): boolean {
  return path === HUB_TALKS_PATH || path.startsWith(`${HUB_TALKS_PATH}/`)
}

export function hubTalksReply(method: string, path: string, store: TalkRecordStore): { status: number; body: Record<string, unknown> } {
  if (method !== "GET") return { status: 405, body: { error: "method not allowed" } }
  const parts = path.slice(HUB_TALKS_PATH.length).split("/").filter(Boolean)
  if (!parts.length) return { status: 200, body: { talks: store.list() } }
  if (parts.length > 1 || !isTalkId(parts[0])) return { status: 404, body: { error: TALK_GONE } }
  const talk = store.get(parts[0])
  return talk ? { status: 200, body: { talk } } : { status: 404, body: { error: TALK_GONE } }
}
