// --- /voice/live: the orb's full-duplex talk, as a local WebSocket (#2796 PR 2) ---
//
// An HTTP upgrade does not pass through the daemon's request handler, so
// its auth is checked here, before the upgrade is accepted (Hakim's C3):
//   - the caller is on this machine (loopback), since the daemon listens
//     on 0.0.0.0 and a peer must never open a talk with the owner's key;
//   - when dashboard.token is set, it sends it as `Authorization: Bearer …`.
//     A token in the address is not read: addresses end up in logs. With
//     no token set, loopback is enough, as for the daemon's other owner calls.
// Anything else gets a plain HTTP 401 or 403 and the socket is closed.
//
// Open sessions are kept so a change to voice.live (engine, key, region)
// closes them at once (C5): the next talk opens with the new settings.

import { timingSafeEqual } from "crypto"
import type { IncomingMessage, Server } from "http"
import type { Duplex } from "stream"
import { WebSocketServer } from "ws"
import type { LiveSession } from "@/voice/live/session"

export const VOICE_LIVE_PATH = "/voice/live"
const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"])

/** Why an upgrade is refused, or null when it may go on. */
export function liveUpgradeRefusal(req: Pick<IncomingMessage, "headers" | "url"> & { socket: { remoteAddress?: string } }, ownerToken: string | undefined): { status: 401 | 403; message: string } | null {
  if (!LOOPBACK.has(req.socket.remoteAddress ?? "")) return { status: 403, message: "Live voice is only open to this machine." }
  // No dashboard.token: the daemon trusts this machine for every owner call
  // (ownerRequest in board-dashboard.ts), so the live talk does too.
  if (!ownerToken) return null
  const m = String(req.headers.authorization ?? "").match(/^Bearer\s+(\S+)$/i)
  if (!m || !same(m[1], ownerToken)) return { status: 401, message: "Send the owner's token as Authorization: Bearer." }
  return null
}

function same(a: string, b: string): boolean {
  const x = Buffer.from(a), y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}

export interface VoiceLiveRoute {
  /** Ends every open talk, e.g. when voice.live changed (C5). */
  closeAll(reason: string): number
  readonly open: number
}

export function attachVoiceLive(server: Server, deps: {
  ownerToken: () => string | undefined
  /** A new session for an accepted socket, or a reason it cannot start (engine is classic, no key). */
  session: (socket: import("ws").WebSocket, req: IncomingMessage) => LiveSession | { refuse: string }
  log: (line: string) => void
}): VoiceLiveRoute {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 1 << 20 })
  const sessions = new Set<LiveSession>()
  server.on("upgrade", (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    if ((req.url ?? "").split("?")[0] !== VOICE_LIVE_PATH) return
    const refusal = liveUpgradeRefusal(req as any, deps.ownerToken())
    if (refusal) {
      deps.log(`[voice-live] upgrade refused (${refusal.status}) from ${req.socket.remoteAddress}`)
      socket.end(`HTTP/1.1 ${refusal.status} ${refusal.status === 401 ? "Unauthorized" : "Forbidden"}\r\nContent-Type: text/plain\r\nConnection: close\r\n\r\n${refusal.message}`)
      return
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      const s = deps.session(ws, req)
      if ("refuse" in s) {
        deps.log(`[voice-live] not started, back to turn by turn: ${s.refuse}`)
        ws.send(JSON.stringify({ type: "note", text: s.refuse }))
        ws.send(JSON.stringify({ type: "end", reason: "not_set_up", fallback: true }))
        ws.close(1000)
        return
      }
      sessions.add(s)
      ws.on("close", () => sessions.delete(s))
      void s.start().then((ok) => { if (!ok) sessions.delete(s) })
    })
  })
  return {
    closeAll(reason) {
      const n = sessions.size
      for (const s of sessions) s.stop(reason)
      sessions.clear()
      return n
    },
    get open() { return sessions.size },
  }
}
