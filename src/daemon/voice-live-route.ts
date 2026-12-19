// --- /voice/live: the orb's full-duplex talk, as a local WebSocket (#2796 PR 2) ---
//
// An HTTP upgrade does not pass through the daemon's request handler, so
// its auth is checked here, before the upgrade is accepted (Hakim's C3):
//   - the caller is on this machine (loopback), since the daemon listens
//     on 0.0.0.0 and a peer must never open a talk with the owner's key;
//   - when dashboard.token is set, it sends it as `Authorization: Bearer …`.
//     A token in the address is not read: addresses end up in logs. With
//     no token set, loopback is enough, as for the daemon's other owner calls,
//     except that a browser page must come from the daemon or its dashboard:
//     a browser does not apply CORS to WebSockets, so without this any web
//     page open on the Mac could open ws://127.0.0.1:<port>/voice/live.
//     The desktop app opens the socket from its main process, which sends no
//     Origin. "null" and file:// are refused: a sandboxed iframe, a data:
//     page or a downloaded .html file would send them.
// Anything else gets a plain HTTP 401 or 403 and the socket is closed.
//
// Open sessions are kept so a change to voice.live (engine, key, region)
// closes them at once (C5): the next talk opens with the new settings.

import { timingSafeEqual } from "crypto"
import type { IncomingMessage, Server } from "http"
import type { Duplex } from "stream"
import { WebSocketServer } from "ws"
import type { VoiceGuest } from "@/voice/live/guests"
/** One open talk, whichever engine runs it (Qwen Live or Claude voice). */
interface LiveSession {
  start(): Promise<boolean>
  stop(reason: string): void
  /** The agent the talk is with, and a way to say another run's call in it (#2854). */
  readonly agent?: string
  readonly open?: boolean
  relay?(message: string, done?: (said: boolean) => void): boolean
  /** Claude voice only (#3437): an action's line said now, with no model turn. */
  sayNow?(line: string): boolean
  /** Claude voice only (#3075): another agent joins or leaves the talk. */
  addGuest?(guest: VoiceGuest): boolean
  removeGuest?(agent: string): boolean
  readonly guestIds?: string[]
}

/** An open talk that takes guests (#3075). */
export interface GuestTalk {
  agentId: string
  guests: string[]
  add: (guest: VoiceGuest) => boolean
  remove: (agent: string) => boolean
}

/** An open talk, as the call service sees it (#2854). */
export interface OpenTalk {
  agentId: string
  /** True when the talk takes it; `done` then says whether it was said. */
  relay: (message: string, done: (said: boolean) => void) => boolean
  /** Says an action's line now, word for word (#3437); absent: relay only. */
  sayNow?: (line: string) => boolean
}

export const VOICE_LIVE_PATH = "/voice/live"
const LOOPBACK = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"])

/** The browser origins that may open a talk without a token: the daemon's own and its dashboard's, on loopback names. */
export function liveAllowedOrigins(ports: Array<number | undefined>): Set<string> {
  const out = new Set<string>()
  for (const p of ports) if (p) for (const h of ["127.0.0.1", "localhost", "[::1]"]) out.add(`http://${h}:${p}`)
  return out
}

/** Why an upgrade is refused, or null when it may go on. */
export function liveUpgradeRefusal(req: Pick<IncomingMessage, "headers" | "url"> & { socket: { remoteAddress?: string } }, ownerToken: string | undefined, allowedOrigins: ReadonlySet<string> = new Set()): { status: 401 | 403; message: string } | null {
  if (!LOOPBACK.has(req.socket.remoteAddress ?? "")) return { status: 403, message: "Live voice is only open to this machine." }
  // No dashboard.token: the daemon trusts this machine for every owner call
  // (ownerRequest in board-dashboard.ts), so the live talk does too, but a
  // browser page from another site is not "this machine" (no CORS on WS).
  if (!ownerToken) {
    const origin = req.headers.origin
    if (origin === undefined || allowedOrigins.has(origin.replace(/\/+$/, "").toLowerCase())) return null
    return { status: 403, message: "Live voice does not open from a web page." }
  }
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
  /** The talks open now, with their agent: a call checks them before it rings (#2854). */
  talks(): OpenTalk[]
  /** When the last talk that started ended, or null: a call-back waits a
   *  pause after it (#3079). */
  endedAt(): number | null
  /** The open talks a guest can join (#3075). */
  guestTalks(): GuestTalk[]
}

export function attachVoiceLive(server: Server, deps: {
  ownerToken: () => string | undefined
  /** Browser origins allowed with no token (see liveAllowedOrigins). */
  allowedOrigins?: () => ReadonlySet<string>
  /** A new session for an accepted socket, or a reason it cannot start (engine is classic, no key). */
  session: (socket: import("ws").WebSocket, req: IncomingMessage) => LiveSession | { refuse: string }
  log: (line: string) => void
}): VoiceLiveRoute {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 1 << 20 })
  const sessions = new Set<LiveSession>()
  let endedAt: number | null = null
  server.on("upgrade", (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    if ((req.url ?? "").split("?")[0] !== VOICE_LIVE_PATH) return
    const refusal = liveUpgradeRefusal(req as any, deps.ownerToken(), deps.allowedOrigins?.())
    if (refusal) {
      deps.log(`[voice-live] upgrade refused (${refusal.status}) from ${req.socket.remoteAddress}${req.headers.origin ? ` origin ${req.headers.origin}` : ""}`)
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
      let started = false
      ws.on("close", () => {
        sessions.delete(s)
        if (started) endedAt = Date.now()
      })
      void s.start().then((ok) => { if (ok) started = true; else sessions.delete(s) })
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
    endedAt() { return endedAt },
    talks() {
      const out: OpenTalk[] = []
      for (const s of sessions) {
        if (s.open === false || !s.agent || !s.relay) continue
        out.push({ agentId: s.agent, relay: (m, done) => s.relay!(m, done), ...(s.sayNow ? { sayNow: (l: string) => s.sayNow!(l) } : {}) })
      }
      return out
    },
    guestTalks() {
      const out: GuestTalk[] = []
      for (const s of sessions) {
        if (s.open === false || !s.agent || !s.addGuest || !s.removeGuest) continue
        out.push({ agentId: s.agent, guests: s.guestIds ?? [], add: (g) => s.addGuest!(g), remove: (a) => s.removeGuest!(a) })
      }
      return out
    },
  }
}
