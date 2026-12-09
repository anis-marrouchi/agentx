// --- "On this Mac": the coding sessions open on this machine (#2109 S1, S2) ---
//
// The data side of the side menu's "On this Mac" group (shell/LocalSessions.tsx)
// and of its read-only thread in the centre (pages/ShellLocalSession.tsx).
// Read from the dashboard's /api/admin/hub/local-sessions, which asks the
// daemon (attach/local-sessions.ts). View only: nothing here sends to a
// session.

export const LOCAL_SESSIONS_URL = "/api/admin/hub/local-sessions"
export const LOCAL_SESSIONS_KEY = ["hub-local-sessions"] as const
/** The centre pane that shows one session: `#page=home&pane=mac&open=<id>`. */
export const LOCAL_PANE = "mac"

export type LocalState = "working" | "done" | "idle"
/** Claude Code since S1; Codex and Gemini CLI once their status hooks are in (S2). */
export type LocalTool = "claude" | "codex" | "gemini"

export interface LocalRow {
  sessionId: string
  tool: LocalTool
  folder: string
  model?: string
  state: LocalState
  startedAt: number
  lastEventAt: number
  turns: number
}

export interface LocalTurn { prompt: string; answer?: string; at: number; answeredAt?: number }

export interface LocalThread extends LocalRow {
  cwd: string
  turns_: LocalTurn[]
}

export interface LocalReply { sessions?: LocalRow[] }

/** The rows of a reply; a broken one reads as none. */
export function localRows(reply: LocalReply | null | undefined): LocalRow[] {
  const list = reply?.sessions
  return Array.isArray(list) ? list.filter((r) => r && typeof r.sessionId === "string") : []
}

export function localThreadUrl(id: string): string {
  return LOCAL_SESSIONS_URL + "/" + encodeURIComponent(id)
}

export function localHref(id: string): string {
  return "#page=home&pane=" + LOCAL_PANE + "&open=" + encodeURIComponent(id)
}

/** A state in words, as the agent rows say theirs. */
export function localStateWord(s: LocalState): string {
  return s === "working" ? "Working" : s === "done" ? "Answered" : "Open"
}

/** What the row says under its name: the state and the tool. */
export function localLine(r: Pick<LocalRow, "state" | "tool" | "model">): string {
  return localStateWord(r.state) + " · " + toolName(r.tool) + (r.model ? " · " + shortModel(r.model) : "")
}

/** The tool's own name, as people know it. An unknown one reads as Claude Code, the S1 default. */
export function toolName(t: LocalTool | undefined): string {
  return t === "codex" ? "Codex" : t === "gemini" ? "Gemini CLI" : "Claude Code"
}

/** The row's name: its folder, or the tool when the hook gave no folder (no ids, orca-design W6). */
export function localName(r: Pick<LocalRow, "folder"> & { tool?: LocalTool }): string {
  return r.folder || toolName(r.tool) + " session"
}

/** "claude-opus-4-5-20251101" → "opus-4-5"; anything else as it is. */
export function shortModel(m: string): string {
  const x = m.match(/^claude-([a-z]+-[\d-]+?)(?:-\d{8})?(?:\[.*\])?$/)
  return x ? x[1] : m
}

/** The group's count line: how many work and how many are open. */
export function localCount(rows: LocalRow[]): { total: number; working: number } {
  return { total: rows.length, working: rows.filter((r) => r.state === "working").length }
}
