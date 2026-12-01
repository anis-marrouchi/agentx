// --- Phone app: live talk (/api/app/voice/live, #2823 PR A) ---
//
// The phone's Talk call opens a WebSocket here, on the dashboard, because
// that is the only place it can reach: `tailscale serve` shares /app and
// /api/app and nothing else. The dashboard checks the phone's key, then
// relays every frame to the daemon's own live talk (/voice/live,
// voice-live-route.ts), which it reaches on this machine. The daemon route
// is not opened to the tailnet: every `tailscale serve` request arrives as
// 127.0.0.1, so its "this machine only" check would let any tailnet device
// in.
//
// The frames are the orb's (src/voice/live/session.ts), passed untouched.
// The relay adds only:
//   - the phone's key check, through the same appAuth and reject log as the
//     /api/app/* requests (C3);
//   - an Origin check: none (the Android app) or the app's own address. A
//     browser does not apply CORS to WebSockets;
//   - nothing from the phone goes on to the daemon: no Origin, Cookie or
//     Authorization. The relay sends its own daemon token, or no header (C1);
//   - one talk per phone: a second one ends the first with end{reason:
//     "replaced"} (C2);
//   - an end after PHONE_LIVE_IDLE_MS with no speech from the phone, no
//     voice from the computer and no task running, so a call left open in a
//     pocket does not spend Qwen minutes all night (C2);
//   - agents of this computer only: a mesh peer's agent gets a note and
//     end{fallback:true}, and the phone goes on turn by turn.
// Audio is never logged; one line per talk says who, which agent and how it ended.

import type { IncomingMessage, Server } from "http"
import type { Duplex } from "stream"
import { WebSocket, WebSocketServer, type RawData } from "ws"
import { appAuth } from "./app-routes"
import type { RejectLog } from "./app-auth-log"
import type { DaemonTarget } from "./app-chat-relay"
import type { TokenStore } from "./token-store"

export const APP_VOICE_LIVE_PATH = "/api/app/voice/live"
/** A talk with no speech, no voice and no task this long is ended. */
export const PHONE_LIVE_IDLE_MS = 120_000
/** A PCM16 sample louder than this counts as the person speaking (about -30 dBFS). */
const SPEECH_PEAK = 1000
const MAX_FRAME = 1 << 20

export const PHONE_LIVE_NOTES = {
  peer: "Live talk works with this computer's agents only, so we'll go turn by turn.",
  unreachable: "The computer's live voice did not answer, so we'll go turn by turn.",
} as const

/** Why an upgrade is refused before the phone's key is read, or null. */
export function phoneLiveOriginRefusal(req: Pick<IncomingMessage, "headers">): string | null {
  const origin = req.headers.origin
  if (origin === undefined) return null
  const hosts = [req.headers.host, req.headers["x-forwarded-host"]].flat().filter(Boolean).map((h) => String(h).toLowerCase())
  let host = ""
  try { host = new URL(origin).host.toLowerCase() } catch { return "Live talk does not open from this page." }
  return hosts.includes(host) ? null : "Live talk does not open from this page."
}

/** The daemon's live talk address for this phone talk. */
export function daemonLiveUrl(daemonUrl: string, agent: string, call?: string | null): string {
  const u = new URL(daemonUrl.replace(/\/+$/, "") + "/voice/live")
  u.protocol = u.protocol === "https:" ? "wss:" : "ws:"
  if (agent) u.searchParams.set("agent", agent)
  // An agent's call answered on the phone: the daemon opens the talk on its opener.
  if (call) u.searchParams.set("call", call)
  u.searchParams.set("via", "phone")
  return u.toString()
}

/** The loudest sample of a PCM16LE frame. */
export function peakOf(frame: Buffer): number {
  let peak = 0
  for (let i = 0; i + 1 < frame.length; i += 2) {
    const v = Math.abs(frame.readInt16LE(i))
    if (v > peak) peak = v
  }
  return peak
}

export interface AppVoiceLive {
  closeAll(reason: string): number
  readonly open: number
}

export function attachAppVoiceLive(server: Server, deps: {
  tokens: () => TokenStore
  daemon: () => DaemonTarget
  /** This computer's node name: a talk asked for another node is refused. */
  nodeName?: () => string | undefined
  rejectLog?: RejectLog
  log: (line: string) => void
  idleMs?: number
  now?: () => number
}): AppVoiceLive {
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME })
  const talks = new Map<string, PhoneTalk>()
  const idleMs = deps.idleMs ?? PHONE_LIVE_IDLE_MS
  const now = deps.now ?? Date.now

  server.on("upgrade", (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const url = new URL(req.url ?? "/", "http://x")
    if (url.pathname !== APP_VOICE_LIVE_PATH) return
    const refuse = (status: 401 | 403, message: string) => {
      deps.log(`[app] live talk refused (${status})${req.headers.origin ? ` origin ${req.headers.origin}` : ""}`)
      socket.end(`HTTP/1.1 ${status} ${status === 401 ? "Unauthorized" : "Forbidden"}\r\nContent-Type: text/plain\r\nConnection: close\r\n\r\n${message}`)
    }
    const originRefusal = phoneLiveOriginRefusal(req)
    if (originRefusal) return refuse(403, originRefusal)
    const device = appAuth(req, APP_VOICE_LIVE_PATH, deps.tokens(), deps.rejectLog)
    if (!device) return refuse(401, "This device is not paired. Run: agentx app pair")

    const agent = url.searchParams.get("agent") ?? ""
    const node = url.searchParams.get("node") ?? ""
    const callParam = url.searchParams.get("call") ?? ""
    const call = /^[A-Za-z0-9_-]{4,64}$/.test(callParam) ? callParam : null
    wss.handleUpgrade(req, socket, head, (phone) => {
      const tag = `${device.name} agent=${agent || "default"}${call ? ` call=${call}` : ""}`
      if (node && node !== "local" && node !== deps.nodeName?.()) {
        deps.log(`[app] live talk ${tag} node=${node}: not this computer, back to turn by turn`)
        sendEnd(phone, "peer", true, PHONE_LIVE_NOTES.peer)
        return
      }
      talks.get(device.id)?.end("replaced", false)
      const talk = new PhoneTalk(phone, deps.daemon(), { agent, call }, tag, idleMs, now, deps.log, () => {
        if (talks.get(device.id) === talk) talks.delete(device.id)
      })
      talks.set(device.id, talk)
    })
  })

  return {
    closeAll(reason) {
      const n = talks.size
      for (const t of talks.values()) t.end(reason, false)
      talks.clear()
      return n
    },
    get open() { return talks.size },
  }
}

function sendEnd(phone: WebSocket, reason: string, fallback: boolean, note?: string): void {
  try {
    if (note) phone.send(JSON.stringify({ type: "note", text: note }))
    phone.send(JSON.stringify({ type: "end", reason, fallback }))
  } catch { /* the phone is gone */ }
  try { phone.close(1000) } catch { /* already closed */ }
}

/** One phone talk: the phone's socket on one side, the daemon's on the other. */
class PhoneTalk {
  private upstream: WebSocket
  private opened = false
  private ended = false
  private lastActive: number
  private tasks = 0
  private timer: ReturnType<typeof setInterval>

  constructor(
    private phone: WebSocket,
    daemon: DaemonTarget,
    talk: { agent: string; call: string | null },
    private tag: string,
    private idleMs: number,
    private now: () => number,
    private log: (line: string) => void,
    private onDone: () => void,
  ) {
    this.lastActive = now()
    // C1: only the relay's own token goes on, never anything the phone sent.
    const headers: Record<string, string> = daemon.token ? { Authorization: `Bearer ${daemon.token}` } : {}
    this.upstream = new WebSocket(daemonLiveUrl(daemon.url, talk.agent, talk.call), { headers, maxPayload: MAX_FRAME })
    this.upstream.on("open", () => { this.opened = true })
    this.upstream.on("unexpected-response", (_req, res) => this.unreachable(`daemon answered ${res.statusCode}`))
    this.upstream.on("error", (e) => this.unreachable(e.message))
    this.upstream.on("message", (data: RawData, isBinary: boolean) => {
      this.lastActive = this.now()
      if (!isBinary) this.watchText(data)
      try { this.phone.send(data, { binary: isBinary }) } catch { /* the phone is gone */ }
    })
    this.upstream.on("close", () => this.end("daemon_closed", false, true))

    phone.on("message", (data: RawData, isBinary: boolean) => {
      if (isBinary && peakOf(asBuffer(data)) >= SPEECH_PEAK) this.lastActive = this.now()
      if (this.upstream.readyState === WebSocket.OPEN) this.upstream.send(data, { binary: isBinary })
      // Before the daemon answers, mic frames are dropped: the voice says
      // "ready" when it listens, and the phone may speak from then on.
    })
    phone.on("close", () => this.end("phone_closed", false))
    phone.on("error", () => this.end("phone_error", false))

    this.timer = setInterval(() => {
      if (this.tasks === 0 && this.now() - this.lastActive >= this.idleMs) this.end("idle", false)
    }, Math.min(5_000, idleMs))
    this.timer.unref?.()
  }

  /** Keeps the talk open while a task runs, however quiet it is. */
  private watchText(data: RawData): void {
    try {
      const ev = JSON.parse(asBuffer(data).toString("utf8"))
      if (ev?.type === "working") this.tasks = Number(ev.tasks) || 0
    } catch { /* not ours to read */ }
  }

  private unreachable(why: string): void {
    if (this.opened || this.ended) return
    this.log(`[app] live talk ${this.tag}: ${why}, back to turn by turn`)
    this.end("not_reachable", true)
  }

  /** Ends the talk once. `fallback` tells the phone to go on turn by turn.
   *  When the daemon closed first, its own end event has reached the phone. */
  end(reason: string, fallback: boolean, fromDaemon = false): void {
    if (this.ended) return
    this.ended = true
    clearInterval(this.timer)
    if (!fromDaemon) {
      sendEnd(this.phone, reason, fallback, reason === "not_reachable" ? PHONE_LIVE_NOTES.unreachable : undefined)
      if (this.upstream.readyState === WebSocket.OPEN) {
        try { this.upstream.send(JSON.stringify({ type: "stop" })) } catch { /* gone */ }
      }
    }
    try { this.upstream.close(1000) } catch { /* never opened */ }
    try { this.phone.close(1000) } catch { /* already closed */ }
    this.log(`[app] live talk ${this.tag} ended: ${reason}`)
    this.onDone()
  }
}

function asBuffer(data: RawData): Buffer {
  return Array.isArray(data) ? Buffer.concat(data) : Buffer.isBuffer(data) ? data : Buffer.from(data as ArrayBuffer)
}
