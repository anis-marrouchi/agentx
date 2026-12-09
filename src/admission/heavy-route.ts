// --- POST /api/queue/heavy: book room for heavy work and hold it (#3026) ---
//
// The caller (`agentx heavy`) keeps this response open for as long as its
// command runs. The daemon answers with one JSON line per event:
//   {"type":"waiting","position":2,"of":3,"blockedBy":[...]}   on each change
//   {"type":"started","id":"adm-7","waitedMs":1200}
//   {"type":"refused","reason":"timeout","blockedBy":[...]}
//   {"type":"alive"}                                            every 30 s
// The booking ends when the connection closes, so a wrapper that dies,
// is killed or loses the daemon never leaves its room booked.
//
// Once started, a runner on this machine tells the daemon its process group
// and temp folder: {"claim":"adm-7","pgid":4321,"tmp":"/tmp/agentx-heavy-x"}.
// When the booking's connection closes, the daemon stops what is left of
// that group and deletes the folder. A runner that ended normally has done
// both already; one that was killed (SIGKILL, crash) has not, so its room is
// freed for real, not only in the books.

import type { ServerResponse } from "node:http"
import { rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { basename, dirname, resolve } from "node:path"
import type { AdmissionQueue, HeldWait } from "./queue"
import { parseReserve } from "./heavy"
import { stopGroup } from "./heavy-run"

export interface HeavyBody {
  agentId?: unknown; memMB?: unknown; diskMB?: unknown; label?: unknown
  /** A started booking's id: the runner names its group and temp folder. */
  claim?: unknown; pgid?: unknown; tmp?: unknown
}

export interface HeavyOptions {
  /** The caller is on this machine. Only then are its pgid and tmp claims
   *  taken: a pid from another machine means nothing here. */
  local?: boolean
  /** Ms between SIGTERM and SIGKILL when the daemon cleans up. */
  graceMs?: number
}

interface Leftover { pgid: number; tmp: string | null }

const ALIVE_MS = 30_000
/** Open bookings that may be claimed, by ticket id. */
const open = new Map<string, (l: Leftover) => void>()

/** A temp folder the runner made: `agentx-heavy-*` right under the temp dir. */
function ownTmp(p: unknown): string | null {
  if (typeof p !== "string" || !p) return null
  const abs = resolve(p)
  return dirname(abs) === resolve(tmpdir()) && basename(abs).startsWith("agentx-heavy-") ? abs : null
}

function handleClaim(body: HeavyBody, res: ServerResponse, o: HeavyOptions): void {
  const pgid = Number(body.pgid)
  const take = typeof body.claim === "string" ? open.get(body.claim) : undefined
  const reply = (code: number, out: unknown) => { res.writeHead(code, { "Content-Type": "application/json" }); res.end(JSON.stringify(out)) }
  if (!o.local) return reply(403, { error: "only a runner on this machine can claim a booking" })
  if (!Number.isInteger(pgid) || pgid <= 1) return reply(400, { error: "pgid must be a process group id above 1" })
  if (!take) return reply(404, { error: "no open booking with that id" })
  take({ pgid, tmp: ownTmp(body.tmp) })
  reply(200, { ok: true })
}

export async function handleHeavy(
  queue: AdmissionQueue, body: HeavyBody, res: ServerResponse, log: (m: string) => void, o: HeavyOptions = {},
): Promise<void> {
  if (body.claim !== undefined) return handleClaim(body, res, o)
  const reserve = parseReserve(body)
  const agentId = typeof body.agentId === "string" && body.agentId.trim() ? body.agentId.trim() : "unknown"
  const label = typeof body.label === "string" ? body.label : ""
  if (!reserve) {
    res.writeHead(400, { "Content-Type": "application/json" })
    res.end(JSON.stringify({ error: "memMB and diskMB must be numbers of 0 or more" }))
    return
  }
  res.writeHead(200, { "Content-Type": "application/x-ndjson", "Cache-Control": "no-store" })
  const send = (o: unknown) => { if (!res.writableEnded) res.write(JSON.stringify(o) + "\n") }
  const gone = new AbortController()
  let ticket: { id: string; release(): void } | null = null
  let left: Leftover | null = null
  let lastWait = ""
  const onHeld = (w: HeldWait) => {
    const line = JSON.stringify({ type: "waiting", position: w.position, of: w.of, blockedBy: w.blockedBy })
    if (line !== lastWait && !res.writableEnded) { lastWait = line; res.write(line + "\n") }
  }
  const alive = setInterval(() => send({ type: "alive" }), ALIVE_MS)
  const stop = () => {
    clearInterval(alive)
    if (ticket) {
      open.delete(ticket.id)
      if (left) void freeLeftover(left, agentId, log, o.graceMs ?? 3_000)
      log(`[admission] heavy work of ${agentId} ended, booking freed (${reserve.memMB} MB mem, ${reserve.diskMB} MB disk)`)
      ticket.release(); ticket = null
    }
    gone.abort()
  }
  res.on("close", stop)
  const out = await queue.admit({ agentId, channel: "heavy", label, reserve, onHeld, signal: gone.signal })
  if (!out.ok) {
    send({ type: "refused", reason: out.reason, waitedMs: out.waitedMs, blockedBy: out.blockedBy })
    clearInterval(alive)
    res.end()
    return
  }
  if (gone.signal.aborted) { out.ticket.release(); return }
  ticket = out.ticket
  open.set(out.ticket.id, (l) => { left = l })
  log(`[admission] heavy work of ${agentId} started (${reserve.memMB} MB mem, ${reserve.diskMB} MB disk)${label ? `: ${label}` : ""}`)
  send({ type: "started", id: out.ticket.id })
}

/** Stops what a runner left in its group and deletes its temp folder. Both
 *  are no-ops when the runner cleaned up itself. */
async function freeLeftover(l: Leftover, agentId: string, log: (m: string) => void, graceMs: number): Promise<void> {
  if (await stopGroup(l.pgid, graceMs)) log(`[admission] heavy work of ${agentId}: its runner went away, stopped process group ${l.pgid}`)
  if (l.tmp) try { rmSync(l.tmp, { recursive: true, force: true }) } catch (e) { log(`[admission] heavy work of ${agentId}: could not delete ${l.tmp}: ${(e as Error).message}`) }
}
