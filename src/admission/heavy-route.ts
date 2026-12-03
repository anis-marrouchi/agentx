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

import type { ServerResponse } from "node:http"
import type { AdmissionQueue, HeldWait } from "./queue"
import { parseReserve } from "./heavy"

export interface HeavyBody { agentId?: unknown; memMB?: unknown; diskMB?: unknown; label?: unknown }

const ALIVE_MS = 30_000

export async function handleHeavy(
  queue: AdmissionQueue, body: HeavyBody, res: ServerResponse, log: (m: string) => void,
): Promise<void> {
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
  let lastWait = ""
  const onHeld = (w: HeldWait) => {
    const line = JSON.stringify({ type: "waiting", position: w.position, of: w.of, blockedBy: w.blockedBy })
    if (line !== lastWait && !res.writableEnded) { lastWait = line; res.write(line + "\n") }
  }
  const alive = setInterval(() => send({ type: "alive" }), ALIVE_MS)
  const stop = () => {
    clearInterval(alive)
    if (ticket) { log(`[admission] heavy work of ${agentId} ended, booking freed (${reserve.memMB} MB mem, ${reserve.diskMB} MB disk)`); ticket.release(); ticket = null }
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
  log(`[admission] heavy work of ${agentId} started (${reserve.memMB} MB mem, ${reserve.diskMB} MB disk)${label ? `: ${label}` : ""}`)
  send({ type: "started", id: out.ticket.id })
}
