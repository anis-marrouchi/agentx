import { Command } from "commander"
import { open } from "fs/promises"
import { ZodError } from "zod"
import { registrationSchema, stopSchema } from "@/daemon/session-monitor"
import { configuredDaemonPort } from "@/attach/install"

export const monitor = new Command("monitor").description("register external CLI sessions and report ended runs to the briefing")
const defaultUrl = process.env.AGENTX_DAEMON_URL || `http://127.0.0.1:${configuredDaemonPort()}`
async function post(url: string, path: string, body: unknown) {
  const token = process.env.MESH_TOKEN
  const res = await fetch(url.replace(/\/$/, "") + "/monitor/" + path, {
    method: "POST", headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body), signal: AbortSignal.timeout(8000),
  })
  if (!res.ok) throw new Error(`Monitor HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`)
}

/** The error in plain words: one short line per schema issue, never zod's raw JSON (#2764). */
export function errorText(e: unknown): string {
  if (e instanceof ZodError) {
    return e.issues.map((i) => {
      const empty = i.code === "too_small" && i.type === "string" && Number(i.minimum) === 1
      return `${i.path.join(".") || "input"}: ${empty ? "must not be empty" : i.message}`
    }).join("\n")
  }
  return e instanceof Error ? e.message : String(e)
}

/** The last 90 KB of a transcript file; a missing or empty file is said in plain words (#2764). */
export async function readTranscript(path: string): Promise<string> {
  const file = await open(path, "r").catch((e: NodeJS.ErrnoException) => {
    throw e.code === "ENOENT" ? new Error(`Transcript file not found: ${path}`) : e
  })
  try {
    const stat = await file.stat()
    if (!stat.isFile()) throw new Error(`Transcript is not a regular file: ${path}`)
    if (stat.size === 0) throw new Error(`Transcript file is empty: ${path}`)
    const bytes = Math.min(stat.size, 90000)
    const buffer = Buffer.alloc(bytes)
    const { bytesRead } = await file.read(buffer, 0, bytes, Math.max(0, stat.size - bytes))
    return (stat.size > bytes ? "[Transcript truncated: last 90 KB only]\n" : "") + buffer.subarray(0, bytesRead).toString("utf8")
  } finally { await file.close() }
}

monitor.command("register").description("Register an external CLI session with the daemon so its runs can be reviewed")
  .requiredOption("--session <id>", "Native session ID")
  .requiredOption("--runtime <name>", "claude, codex, gemini, opencode, or another CLI")
  .requiredOption("--label <label>", "Human-readable task label").option("--url <url>", "Daemon URL", defaultUrl)
  .action(async opts => {
    try {
      await post(opts.url, "register", registrationSchema.parse({ id: opts.session, runtime: opts.runtime, label: opts.label }))
      console.log("Session registered. Report each stopped run with agentx monitor ended.")
    } catch (e) { console.error(errorText(e)); process.exitCode = 1 }
  })
monitor.command("ended").description("Report one finished run of a registered session; sends the last 90 KB of its transcript for review")
  .requiredOption("--session <id>", "Registered session ID")
  .requiredOption("--run <id>", "Stable unique turn ID; reuse this ID when retrying delivery")
  .requiredOption("--transcript <file>", "Local transcript file; only the last 90 KB is submitted")
  .option("--url <url>", "Daemon URL", defaultUrl)
  .action(async opts => {
    try {
      const transcript = await readTranscript(opts.transcript)
      await post(opts.url, "ended", stopSchema.parse({ sessionId: opts.session, runId: opts.run, transcript }))
      console.log("Run queued for review.")
    } catch (e) { console.error(errorText(e)); process.exitCode = 1 }
  })
