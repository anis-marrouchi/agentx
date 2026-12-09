// --- `agentx heavy` runner: wait for room, run, clean up (#3026) ---
//
// 1. Books memory and disk with the daemon (POST /api/queue/heavy) and waits
//    its turn, printing why it waits and its place in the queue.
// 2. Runs the command in its own process group, with its own temp folder
//    (TMPDIR, TMP, TEMP).
// 3. When the command ends, or the runner is stopped, it stops every process
//    left in that group, deletes the temp folder and closes the booking.
// No daemon reachable: the command runs at once, with a warning, so a build
// of the daemon itself is never blocked by it.

import { spawn as nodeSpawn, type ChildProcess, type SpawnOptions } from "node:child_process"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

export interface HeavyRunOptions {
  command: string[]
  memMB: number
  diskMB: number
  agentId: string
  label?: string
  baseUrl: string
  token?: string
  /** Where wait and clean-up lines go (stderr in the CLI). */
  say: (line: string) => void
  /** Ms between SIGTERM and SIGKILL for what is left. */
  graceMs?: number
  spawn?: (cmd: string, args: string[], opts: SpawnOptions) => ChildProcess
  /** Signals the runner forwards and cleans up on. */
  signals?: NodeJS.Signals[]
}

type Event = { type: "waiting"; position: number; of: number; blockedBy: string[] }
  | { type: "started"; id: string }
  | { type: "refused"; reason: string; blockedBy: string[] }
  | { type: "alive" }

/** Exit code when the queue refused the work (EX_TEMPFAIL). */
export const REFUSED_EXIT = 75

/** Reads JSON lines from the response until `stop` returns true for one. */
async function readUntil(body: ReadableStream<Uint8Array>, onEvent: (e: Event) => boolean): Promise<{ reader: ReadableStreamDefaultReader<Uint8Array>; done: boolean }> {
  const reader = body.getReader()
  const dec = new TextDecoder()
  let buf = ""
  for (;;) {
    const { value, done } = await reader.read()
    if (done) return { reader, done: true }
    buf += dec.decode(value, { stream: true })
    let i: number
    while ((i = buf.indexOf("\n")) !== -1) {
      const line = buf.slice(0, i).trim()
      buf = buf.slice(i + 1)
      if (!line) continue
      let e: Event
      try { e = JSON.parse(line) as Event } catch { continue }
      if (onEvent(e)) return { reader, done: false }
    }
  }
}

/** Reads the rest of the stream ("alive" lines) until it closes. */
async function drain(reader: ReadableStreamDefaultReader<Uint8Array>): Promise<void> {
  for (;;) if ((await reader.read()).done) return
}

function alive(pgid: number): boolean {
  try { process.kill(-pgid, 0); return true } catch { return false }
}

/** Stops every process left in the group: TERM, then KILL after graceMs. */
export async function stopGroup(pgid: number, graceMs: number): Promise<boolean> {
  if (!alive(pgid)) return false
  try { process.kill(-pgid, "SIGTERM") } catch { return false }
  const until = Date.now() + graceMs
  while (Date.now() < until) {
    if (!alive(pgid)) return true
    await new Promise((r) => setTimeout(r, 100))
  }
  try { process.kill(-pgid, "SIGKILL") } catch { /* gone between the check and the kill */ }
  return true
}

function isLocalUrl(u: string): boolean {
  try { return ["localhost", "127.0.0.1", "[::1]", "::1"].includes(new URL(u).hostname) } catch { return false }
}

async function claim(o: HeavyRunOptions, body: { claim: string; pgid: number; tmp: string }): Promise<void> {
  try {
    const res = await fetch(`${o.baseUrl}/api/queue/heavy`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(o.token ? { Authorization: `Bearer ${o.token}` } : {}) },
      body: JSON.stringify(body),
    })
    if (!res.ok) o.say(`agentx heavy: the daemon did not take the clean-up claim (HTTP ${res.status}); this runner still cleans up itself`)
    await res.body?.cancel()
  } catch (e) {
    o.say(`agentx heavy: could not send the clean-up claim (${(e as Error)?.message ?? e}); this runner still cleans up itself`)
  }
}

export async function runHeavy(o: HeavyRunOptions): Promise<number> {
  const ctl = new AbortController()
  let reader: ReadableStreamDefaultReader<Uint8Array> | null = null
  let booked = false
  let bookingId = ""
  try {
    const res = await fetch(`${o.baseUrl}/api/queue/heavy`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(o.token ? { Authorization: `Bearer ${o.token}` } : {}) },
      body: JSON.stringify({ agentId: o.agentId, memMB: o.memMB, diskMB: o.diskMB, label: o.label ?? o.command.join(" ") }),
      signal: ctl.signal,
    })
    if (!res.ok || !res.body) {
      o.say(`agentx heavy: the daemon answered HTTP ${res.status}${res.status === 404 ? " (older than this command)" : ""}; running without a booking`)
    } else {
      let refused: Extract<Event, { type: "refused" }> | null = null
      const r = await readUntil(res.body, (e) => {
        if (e.type === "waiting") o.say(`agentx heavy: waiting, place ${e.position} of ${e.of}: ${e.blockedBy.join("; ") || "no room"}`)
        if (e.type === "refused") refused = e
        if (e.type === "started") { booked = true; bookingId = e.id }
        return e.type === "started" || e.type === "refused"
      })
      reader = r.reader
      if (refused) {
        const x = refused as Extract<Event, { type: "refused" }>
        o.say(`agentx heavy: not started (${x.reason}): ${x.blockedBy.join("; ") || "no room"}`)
        return REFUSED_EXIT
      }
      if (!booked) o.say("agentx heavy: the daemon closed the booking before a start; running without a booking")
    }
  } catch (e) {
    o.say(`agentx heavy: could not reach the daemon at ${o.baseUrl} (${(e as Error)?.message ?? e}); running without a booking`)
  }
  if (booked) o.say(`agentx heavy: room booked (${o.memMB} MB memory, ${o.diskMB} MB disk), starting`)
  // A daemon restart closes the stream: the work keeps running, unbooked.
  if (reader) void drain(reader).then(() => {
    if (booked && !ctl.signal.aborted) o.say("agentx heavy: the daemon closed the booking; the work goes on unbooked")
  }, () => { /* aborted by our own clean-up */ })

  const tmp = mkdtempSync(join(tmpdir(), "agentx-heavy-"))
  const env = { ...process.env, TMPDIR: tmp, TMP: tmp, TEMP: tmp, AGENTX_HEAVY: "1" }
  const spawn = o.spawn ?? nodeSpawn
  const [cmd, ...args] = o.command
  const child = spawn(cmd, args, { stdio: "inherit", env, detached: true })
  const pgid = child.pid
  // Name the group and temp folder to a daemon on this machine, so it cleans
  // them up if this runner is killed before it can (SIGKILL, crash).
  if (booked && bookingId && pgid && isLocalUrl(o.baseUrl)) void claim(o, { claim: bookingId, pgid, tmp })
  const signals = o.signals ?? ["SIGINT", "SIGTERM", "SIGHUP"]
  let stoppedBy: NodeJS.Signals | null = null
  const onSignal = (sig: NodeJS.Signals) => {
    stoppedBy = sig
    if (pgid) try { process.kill(-pgid, sig) } catch { /* already gone */ }
  }
  for (const s of signals) process.on(s, onSignal)
  const code = await new Promise<number>((resolve) => {
    child.once("error", (e) => { o.say(`agentx heavy: could not start ${cmd}: ${e.message}`); resolve(127) })
    child.once("exit", (c: number | null, sig: NodeJS.Signals | null) => resolve(c ?? (sig ? 128 + (({ SIGINT: 2, SIGTERM: 15, SIGHUP: 1, SIGKILL: 9 } as Record<string, number>)[sig] ?? 1) : 1)))
  })
  for (const s of signals) process.off(s, onSignal)

  // Clean up: what is left of the group, the temp folder, the booking.
  const graceMs = o.graceMs ?? 3_000
  if (pgid && await stopGroup(pgid, graceMs)) o.say(`agentx heavy: stopped processes the command left running (group ${pgid})`)
  try { rmSync(tmp, { recursive: true, force: true }) } catch (e) { o.say(`agentx heavy: could not delete ${tmp}: ${(e as Error).message}`) }
  ctl.abort()
  if (booked) o.say("agentx heavy: booking freed")
  return stoppedBy ? 128 + ({ SIGINT: 2, SIGTERM: 15, SIGHUP: 1 } as Record<string, number>)[stoppedBy] : code
}
