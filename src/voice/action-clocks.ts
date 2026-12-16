// --- Six clocks for each action of a live lesson (#3382) ---
//
// Where the time of one click or key press went. The six names and their
// meanings follow Freefall (walidboulanouar/freefall, MIT, `clock.py`):
//
//   observation   the screen read starts → the request is sent
//   transport     request sent → response headers. The planner runs as a
//                 command line program, which shows no headers: always null
//   inference     request sent → the first words of the reply
//   dispatch      the step is written → the action is posted, without the
//                 wait for a spoken yes (that is `asked`)
//   app_response  action posted → the screen first looks different
//   feedback      that change → the next planner request
//
// A later step of one reply was planned from the same screen and the same
// request, so it has no observation or inference of its own.
//
// Rows hold no typed text and no control names: the file says how long
// things took, not what was on screen.

import { appendFileSync, mkdirSync } from "fs"
import { homedir } from "os"
import { dirname, join } from "path"

export const CLOCKS = ["observation", "transport", "inference", "dispatch", "app_response", "feedback"] as const
export type Clock = (typeof CLOCKS)[number]

export type ActionClocks = Record<Clock, number | null> & {
  /** ISO time the action was posted. */
  at: string
  lesson: string
  n: number
  action: string
  app: string
  failed: boolean
  /** Waiting for the listener's yes, in ms. */
  asked: number
  /** Screen read start (or the spoken command) → action posted, without `asked`. */
  total: number
}

export function actionLogPath(home = homedir()): string {
  return join(home, ".agentx", "logs", "voice-actions.jsonl")
}

/** Add one row. A full disk or a locked file must not end a lesson. */
export function appendActionClocks(row: ActionClocks, path: string, warn: (msg: string) => void): void {
  try {
    mkdirSync(dirname(path), { recursive: true })
    appendFileSync(path, JSON.stringify(row) + "\n")
  } catch (e: any) {
    warn(`action clocks not written: ${e?.message ?? e}`)
  }
}

/** The rows of the log; a line cut short by a crash is skipped. */
export function readActionClocks(text: string): ActionClocks[] {
  return text.split("\n").flatMap((line) => {
    try {
      const row = JSON.parse(line)
      return row && typeof row.lesson === "string" ? [row as ActionClocks] : []
    } catch {
      return []
    }
  })
}

const HEAD = ["time", "step", "action", "app", "observation", "transport", "inference", "dispatch", "app_response", "feedback", "total"]

/** The table `agentx voice clocks` prints, in ms, with the median of each clock. */
export function formatActionClocks(rows: ActionClocks[]): string {
  const num = (v: number | null) => (v === null ? "-" : String(v))
  const median = (values: Array<number | null>): number | null => {
    const v = values.filter((x): x is number => x !== null).sort((a, b) => a - b)
    if (!v.length) return null
    const mid = v.length >> 1
    return v.length % 2 ? v[mid] : Math.round((v[mid - 1] + v[mid]) / 2)
  }
  const cells = [
    HEAD,
    ...rows.map((r) => [r.at.slice(11, 19), String(r.n), r.failed ? `${r.action} (failed)` : r.action, r.app, ...CLOCKS.map((c) => num(r[c])), num(r.total)]),
    ["median", "", "", "", ...CLOCKS.map((c) => num(median(rows.map((r) => r[c])))), num(median(rows.map((r) => r.total)))],
  ]
  const widths = HEAD.map((_, i) => Math.max(...cells.map((row) => row[i].length)))
  return cells.map((row) => "  " + row.map((c, i) => (i < 4 ? c.padEnd(widths[i]) : c.padStart(widths[i]))).join("  ")).join("\n")
}
