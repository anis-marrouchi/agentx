// The app's log (#2731). launchd starts the app with stderr going nowhere,
// so the log also goes to a file: desktop.log in the system's log folder for
// apps (macOS: ~/Library/Logs/AgentX). Past LOG_MAX_BYTES it moves to
// desktop.log.1 (one older copy is kept) and a new file starts. Writing it
// never stops the app: a failed write is dropped. No Electron here, so the
// test runs it in plain Node (test/app-log.test.mjs).

import { appendFileSync, mkdirSync, renameSync, statSync } from "fs"
import { join } from "path"

export const LOG_FILE = "desktop.log"
/** One file stays under about this size; with its older copy, the log is at most twice it. */
export const LOG_MAX_BYTES = 1024 * 1024

/** The log file in `dir` (Electron: app.getPath("logs")). */
export function logPath(dir: string): string {
  return join(dir, LOG_FILE)
}

/** One line: time, the message, and the error when there is one. */
export function logLine(message: string, err?: unknown, at = new Date()): string {
  const why = err === undefined ? "" : `: ${err instanceof Error ? err.message + (err.cause ? ` (${String((err.cause as { code?: unknown }).code ?? err.cause)})` : "") : String(err)}`
  return `${at.toISOString()} ${message}${why}\n`
}

/** A writer for `file`: appends each line, moving the file to `.1` once it is past `maxBytes`. */
export function fileLog(file: string, maxBytes = LOG_MAX_BYTES): (line: string) => void {
  let size = -1
  return (line) => {
    try {
      if (size < 0) {
        mkdirSync(join(file, ".."), { recursive: true })
        try {
          size = statSync(file).size
        } catch {
          size = 0
        }
      }
      if (size > 0 && size + Buffer.byteLength(line) > maxBytes) {
        renameSync(file, `${file}.1`)
        size = 0
      }
      appendFileSync(file, line)
      size += Buffer.byteLength(line)
    } catch {
      size = -1 // the folder went away or is not writable: try again next line
    }
  }
}
