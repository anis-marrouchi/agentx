// When the person types and where the text cursor is (#3941), so the orb can
// step aside. AgentX Helper watches (`typing`, apps/mac-helper) and says only
// this: never a key, never a text. macOS only; elsewhere nothing is watched.
//
// The helper is started through its .app, so macOS uses the Accessibility
// access AgentX Helper already has. `open` gives no pipe, so it writes to a
// socket in a folder only this user can read. Closing the socket ends it.

import { execFile } from "node:child_process"
import { mkdtemp, rm } from "node:fs/promises"
import { createServer, type Server, type Socket } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { helperApp } from "./welcome.js"

export interface Writing {
  /** Keys are going down, and did until a moment ago. */
  typing: boolean
  /** The text cursor's box on the screens, in points from the top left of the
   *  main one; null when there is none or its app does not say. */
  caret: { x: number; y: number; width: number; height: number } | null
}

export const STILL: Writing = { typing: false, caret: null }

/** One line of the helper, or null when it is not one. */
export function parseWriting(line: string): Writing | null {
  try {
    const d = JSON.parse(line) as { typing?: unknown; caret?: Record<string, unknown> | null } | null
    if (!d || typeof d.typing !== "boolean") return null
    const { x, y, width, height } = d.caret ?? {}
    const box = [x, y, width, height].every((n) => Number.isFinite(n)) ? ({ x, y, width, height } as Writing["caret"]) : null
    return { typing: d.typing, caret: box }
  } catch {
    return null
  }
}

interface Options {
  /** The helper's binary. */
  binary: string
  onChange: (w: Writing) => void
  log: (line: string, err?: unknown) => void
  /** Starts a program; for tests. */
  run?: (file: string, args: string[], failed: (err: Error) => void) => void
  /** How long a helper that stopped is left alone before it is started again. */
  againMs?: number
}

const start: NonNullable<Options["run"]> = (file, args, failed) => void execFile(file, args, (err) => err && failed(err))

/** Watches from now until `stop()`. A helper without `typing` (an older one)
 *  never connects: it is started once, and the orb works as before. */
export function watchWriting({ binary, onChange, log, run = start, againMs = 30_000 }: Options): { stop: () => void } {
  let stopped = false
  let server: Server | null = null
  let live: Socket | null = null
  let again: ReturnType<typeof setTimeout> | undefined
  let dir = ""

  const launch = (path: string): void => {
    const args = ["typing", "--socket", path]
    const bundle = helperApp(binary)
    const failed = (err: Error): void => {
      if (!stopped && !live) log("typing: the helper did not start", err)
    }
    if (bundle) run("/usr/bin/open", ["-n", "-g", "-a", bundle, "--args", ...args], failed)
    else run(binary, args, failed)
  }

  const clean = (): void => {
    if (dir) void rm(dir, { recursive: true, force: true }).catch((err) => log("typing: could not remove a temp folder", err))
  }

  void (async () => {
    dir = await mkdtemp(join(tmpdir(), "agentx-typing-"))
    if (stopped) return clean()
    const path = join(dir, "s")
    server = createServer((socket) => {
      if (stopped || live) return void socket.destroy()
      live = socket
      let rest = ""
      socket.setEncoding("utf8")
      socket.on("data", (text: string) => {
        const lines = (rest + text).split("\n")
        rest = lines.pop() ?? ""
        for (const line of lines) {
          const w = parseWriting(line)
          if (w && !stopped) onChange(w)
        }
      })
      socket.on("error", (err) => log("typing: the helper's line broke", err))
      socket.on("close", () => {
        live = null
        if (stopped) return
        onChange(STILL)
        again = setTimeout(() => launch(path), againMs)
      })
    })
    server.on("error", (err) => log("typing: cannot listen for the helper", err))
    server.listen(path, () => !stopped && launch(path))
  })().catch((err) => log("typing: could not start", err))

  return {
    stop() {
      if (stopped) return
      stopped = true
      clearTimeout(again)
      live?.destroy()
      server?.close()
      clean()
      onChange(STILL)
    },
  }
}
