// Apple's on-device language model, behind its own `fm serve` (#3802).

import { execFile, spawn, type ChildProcess } from "child_process"
import { existsSync } from "fs"

const FM = "/usr/bin/fm"

/** Serves the model on a private socket; null when this computer has none. */
export function serveLanguageModel(socketPath: string): ChildProcess | null {
  if (process.platform !== "darwin" || !existsSync(FM)) return null
  return spawn(FM, ["serve", "--socket", socketPath], { stdio: "ignore" })
}

/** True when `fm models` lists the on-device model as ready. */
export const modelReady = (out: string) => /^\s*✓\s+system\b/m.test(out)

let known: { at: number; ready: Promise<boolean> } | null = null

/** Whether this computer has the model ready now. Asked at most once a
 *  minute: Apple Intelligence can be turned on or off meanwhile. */
export function hasLanguageModel(): Promise<boolean> {
  if (process.platform !== "darwin" || !existsSync(FM)) return Promise.resolve(false)
  if (!known || Date.now() - known.at > 60_000) {
    // It exits 1 when Apple's cloud model is missing, so only the list counts.
    known = { at: Date.now(), ready: new Promise((done) => execFile(FM, ["models"], { timeout: 3000 }, (_e, out) => done(modelReady(String(out ?? ""))))) }
  }
  return known.ready
}
