// --- The right column's Session tab (#2101 R15) ---
//
// Every file the runs of one session made, with the run that made each.
// The session is the run's canonical one (task-session.ts: the agent's runs
// in the same channel and chat), read through
// GET /api/task/history?task=<newest>&session=1, so it is not cut at the
// chat's last 12 runs as Run artifacts is. Each run's files come from its
// own record (GET /api/task/history?task=<id>, runFilesOf in wall-files.ts),
// read once and shared with Run artifacts' cache. Nothing new is stored.
//
// A file the runs sent with an answer (<agentx-artifact>) opens through the
// node's own GET /app-files (app-files-api.ts), by the dashboard's owner-only
// GET /api/task/artifact: the same checks as the phone's files (inside the
// agent's workspace, a type that is served, under the size cap).

import type { FileOp, RunFile, RunFiles } from "../../daemon/ui/pages/wall-files"

/** One run of the session, in order (n from 1). */
export interface SessionRun { task: string; n: number; ask: string; running: boolean }

/** A run that touched a file: what it did, and its record's own entry. */
export interface FileBy { task: string; n: number; ask: string; op: FileOp; file: RunFile }

/** One path across the session: the strongest thing any run did, and every
 *  run that touched it, newest first (the first is the one that made it as
 *  it is now). */
export interface SessionFile { path: string; op: FileOp; by: FileBy[] }

export interface SessionArtifact { filename: string; mime: string; task: string; n: number; ask: string }

export interface SessionFiles {
  /** Written or edited by a run, newest change first. */
  made: SessionFile[]
  /** Only read, by any run. */
  read: SessionFile[]
  /** Sent with an answer; one per file name, the newest run's. */
  sent: SessionArtifact[]
  /** Runs that were read (their files are in), and those whose record failed. */
  runs: number
  failed: number
}

/** The most runs read for one session: one session page (task-session.ts SESSION_PAGE_MAX). */
export const SESSION_RUNS_MAX = 50

/** GET /api/task/history?session=1: the page's turns as runs, in order. */
export interface SessionPageReply {
  session?: { channel: string; chatId: string; turns: number } | null
  turns?: Array<{ id: string; message?: string; running?: boolean; n?: number }>
  olderBefore?: string | null
  /** Set when the chat was moved to another computer (#3261). */
  runsOn?: { node: string; movedAt: string }
}

/** What was asked, in one short line. */
function askOf(text: string): string {
  const line = String(text || "").split("\n").map((l) => l.trim()).find((l) => l && !/^Attached:/i.test(l)) || ""
  return line.length > 80 ? line.slice(0, 79) + "…" : line
}

/** Session pages, newest first as they were read, to one list of runs in
 *  order, each once, at most SESSION_RUNS_MAX (the newest). */
export function sessionRunsOf(pages: SessionPageReply[]): SessionRun[] {
  const byId = new Map<string, SessionRun>()
  for (const p of pages) {
    for (const t of p.turns ?? []) {
      if (!t || !t.id || byId.has(t.id)) continue
      byId.set(t.id, { task: t.id, n: Number(t.n) || 0, ask: askOf(t.message || ""), running: !!t.running })
    }
  }
  const all = [...byId.values()].sort((a, b) => (a.n && b.n ? a.n - b.n : a.task.localeCompare(b.task)))
  return all.slice(-SESSION_RUNS_MAX)
}

/** The runs' files as one list per kind, each with the runs that touched it.
 *  `runs` in session order; a run with null files (no record) is counted as failed. */
export function sessionFilesOf(runs: Array<{ run: SessionRun; files: RunFiles | null }>): SessionFiles {
  const rank: Record<FileOp, number> = { read: 0, edited: 1, wrote: 2 }
  const byPath = new Map<string, SessionFile>()
  const sent = new Map<string, SessionArtifact>()
  let read = 0, failed = 0
  for (const { run, files } of runs) {
    if (!files) { failed++; continue }
    read++
    for (const f of files.files) {
      let s = byPath.get(f.path)
      if (!s) byPath.set(f.path, s = { path: f.path, op: f.op, by: [] })
      if (rank[f.op] > rank[s.op]) s.op = f.op
      s.by.unshift({ task: run.task, n: run.n, ask: run.ask, op: f.op, file: f })
    }
    for (const a of files.artifacts) sent.set(a.filename, { filename: a.filename, mime: a.mime, task: run.task, n: run.n, ask: run.ask })
  }
  const all = [...byPath.values()]
  // A changed file: the runs that changed it come first, its readers after.
  for (const s of all) s.by.sort((a, b) => Number(b.op !== "read") - Number(a.op !== "read"))
  const newest = (s: SessionFile) => s.by[0]?.n ?? 0
  const made = all.filter((s) => s.op !== "read").sort((a, b) => newest(b) - newest(a) || a.path.localeCompare(b.path))
  const onlyRead = all.filter((s) => s.op === "read").sort((a, b) => a.path.localeCompare(b.path))
  return { made, read: onlyRead, sent: [...sent.values()].sort((a, b) => b.n - a.n), runs: read, failed }
}

/** The dashboard's link to a sent file, served by the node's /app-files. */
export function artifactHref(node: string, agent: string, file: string): string {
  return "/api/task/artifact?" + new URLSearchParams({ node, agent, file }).toString()
}

/** A run by its place in the session: "Run 3". */
export function runName(n: number): string {
  return n ? `Run ${n}` : "A run"
}
