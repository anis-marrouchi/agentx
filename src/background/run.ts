// --- A long command in the background, watched by the daemon (#3881) ---
//
// The command runs under a small `sh` in a session of its own, so the end of
// the agent's run and a daemon restart leave it alone. That `sh` writes three
// files in the command's folder, and they are all the daemon needs:
//   pid          the wrapper's process id, also its process group
//   output.log   what the command printed
//   exit         the exit code, moved in place once the command ended
// Nothing calls back: the daemon looks at the files (background/commands.ts),
// so an end that happens while the daemon is down is found when it is back.

import { execFileSync, spawn } from "node:child_process"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"

export const SHELL = "/bin/sh"
const HAS_PROC = existsSync("/proc/self/stat")

export const PID_FILE = "pid"
export const OUTPUT_FILE = "output.log"
export const EXIT_FILE = "exit"

const WRAPPER = [
  "d=$1; shift",
  `echo $$ >"$d/${PID_FILE}"`,
  `"$@" >"$d/${OUTPUT_FILE}" 2>&1 </dev/null`,
  "c=$?",
  `echo $c >"$d/${EXIT_FILE}.tmp" && mv "$d/${EXIT_FILE}.tmp" "$d/${EXIT_FILE}"`,
].join("\n")

/** Start `command` detached, its files in `dir`. Resolves once it started. */
export function startDetached(command: string[], dir: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(SHELL, ["-c", WRAPPER, "agentx-background", dir, ...command], { detached: true, stdio: "ignore" })
    child.once("error", reject)
    child.once("spawn", () => { child.unref(); resolve() })
  })
}

function readInt(path: string): number | null {
  try {
    const s = readFileSync(path, "utf8").trim()
    return /^\d+$/.test(s) ? Number(s) : null
  } catch { return null }
}

export const readExit = (dir: string) => readInt(join(dir, EXIT_FILE))
export const readPid = (dir: string) => readInt(join(dir, PID_FILE))

/** Linux: a process's state, group and start time (clock ticks since boot),
 *  from /proc, so a container without `ps` works too. */
function linuxProc(pid: number | string): { ended: boolean; pgid: number; start: string } | null {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8")
    // The name, in brackets, may hold spaces: the fields count from after it.
    const f = stat.slice(stat.lastIndexOf(")") + 2).split(" ")
    return { ended: f[0] === "Z" || f[0] === "X", pgid: Number(f[2]), start: f[19] }
  } catch { return null }
}

/** Is anything of the command's process group still running? The group, not
 *  the wrapper: with only the wrapper killed the command still runs. */
export function groupAlive(pgid: number): boolean {
  try { process.kill(-pgid, 0) } catch (e: any) { return e?.code === "EPERM" }
  if (!HAS_PROC) return true
  // A container without an init keeps ended processes as zombies, and the
  // signal above still reaches those.
  const leader = linuxProc(pgid)
  if (leader && !leader.ended) return true
  return readdirSync("/proc").some((name) => {
    const p = /^\d+$/.test(name) ? linuxProc(name) : null
    return !!p && p.pgid === pgid && !p.ended
  })
}

/** When this process started, in words that do not change with the time
 *  zone or language; null when it is gone. A pid used again by another
 *  process has another start time. */
export function processStart(pid: number): string | null {
  if (HAS_PROC) return linuxProc(pid)?.start ?? null
  try {
    return execFileSync("ps", ["-o", "lstart=", "-p", String(pid)], {
      encoding: "utf8", timeout: 3_000, stdio: ["ignore", "pipe", "ignore"], env: { ...process.env, TZ: "UTC", LC_ALL: "C" },
    }).trim() || null
  } catch { return null }
}
