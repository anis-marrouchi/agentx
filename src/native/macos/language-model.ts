// Apple's on-device language model, behind its own `fm serve` (#3802).

import { spawn, type ChildProcess } from "child_process"
import { existsSync } from "fs"

const FM = "/usr/bin/fm"

/** Serves the model on a private socket; null when this computer has none. */
export function serveLanguageModel(socketPath: string): ChildProcess | null {
  if (process.platform !== "darwin" || !existsSync(FM)) return null
  return spawn(FM, ["serve", "--socket", socketPath], { stdio: "ignore" })
}
