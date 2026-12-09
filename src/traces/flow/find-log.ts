// --- Find the Claude Code log a run wrote (#3138) ---
//
// With the run's session id (task_traces.final_session_id, filled from
// #3138 on) the file is named by it. Older runs have no id: then the
// agent's workspace folder is searched for sessions with requests inside
// the run's time window, and when two overlap the one whose calls add up
// closest to the run row is kept, and the flow says so.

import { existsSync, readdirSync, statSync } from "fs"
import { join, resolve } from "path"
import { readClaudeRun, sumCalls, WINDOW_SLACK_MS, type ClaudeLogRun } from "./claude-log"
import { readLogLines } from "./log-cache"
import type { FlowRun } from "./types"

/** Claude Code's folder for a workspace: every non-alphanumeric is "-"
 *  (the same rule claude-md-chain.ts uses for MEMORY.md). */
export function claudeProjectDir(home: string, workspace: string): string {
  return join(home, ".claude", "projects", resolve(workspace).replace(/[^a-zA-Z0-9]/g, "-"))
}

export interface FoundLog {
  path: string
  matchedBy: "session" | "window"
  /** Sessions with requests in the window; over 1 means the match was by sums. */
  candidates: number
  log: ClaudeLogRun
}

/** How far the calls' sums are from the run row, all four buckets added. */
export function sumsMiss(log: ClaudeLogRun, run: Pick<FlowRun, "tokens">): number {
  const s = sumCalls(log.calls)
  return Math.abs(s.input - run.tokens.input) + Math.abs(s.output - run.tokens.output) +
    Math.abs(s.cacheRead - run.tokens.cacheRead) + Math.abs(s.cacheWrite - run.tokens.cacheWrite)
}

export function findClaudeLog(opts: {
  home: string
  workspace: string | null | undefined
  sessionId: string | null | undefined
  run: FlowRun
}): FoundLog | null {
  const { home, workspace, sessionId, run } = opts
  if (!workspace) return null
  const dir = claudeProjectDir(home, workspace)
  if (!existsSync(dir)) return null
  // Parsed once per file, then only appended bytes (log-cache.ts): the
  // Hub asks again every 4 s while a run works.
  const read = (path: string) => readClaudeRun(readLogLines(path), run)

  if (sessionId && /^[A-Za-z0-9-]+$/.test(sessionId)) {
    const path = join(dir, `${sessionId}.jsonl`)
    if (existsSync(path)) {
      const log = read(path)
      // A resumed run can name the session it came from, not the one it wrote.
      if (log.hasRequests) return { path, matchedBy: "session", candidates: 1, log }
    }
  }

  const from = run.startedAt - WINDOW_SLACK_MS
  let best: FoundLog | null = null
  let bestMiss = Infinity
  let candidates = 0
  for (const name of readdirSync(dir)) {
    if (!name.endsWith(".jsonl")) continue
    const path = join(dir, name)
    // A file last written before the run started holds none of it.
    if (statSync(path).mtimeMs < from) continue
    const log = read(path)
    if (!log.hasRequests) continue
    candidates++
    const miss = sumsMiss(log, run)
    if (miss < bestMiss) { bestMiss = miss; best = { path, matchedBy: "window", candidates: 0, log } }
  }
  if (best) best.candidates = candidates
  return best
}
