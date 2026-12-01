import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { createServer, type IncomingMessage, type Server } from "http"
import { mkdtempSync, rmSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import type { AddressInfo } from "net"
import { WebSocket, WebSocketServer } from "ws"
import { TokenStore } from "../src/daemon/token-store"
import { RejectLog } from "../src/daemon/app-auth-log"
import { APP_VOICE_LIVE_PATH, PHONE_LIVE_NOTES, attachAppVoiceLive, daemonLiveUrl, peakOf, phoneLiveOriginRefusal, type AppVoiceLive } from "../src/daemon/app-voice-live"
import { liveViaOf } from "../src/daemon/voice-live-wiring"
import { LiveUsageStore } from "../src/voice/live/usage-store"

// The phone's live talk relay (#2823 PR A): a fake daemon /voice/live on
// one side, a phone WebSocket on the other, the dashboard's upgrade between.

let dir: string
let tokens: TokenStore
let phoneKey: string
let fakeDaemon: Server
let daemonWss: WebSocketServer
let daemonUrl: string
let daemonSeen: IncomingMessage[]
let daemonSockets: WebSocket[]
let dash: Server
let dashUrl: string
let relay: AppVoiceLive
let logs: string[]
let rejects: string[]

async function listen(s: Server): Promise<string> {
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r))
  return `127.0.0.1:${(s.address() as AddressInfo).port}`
}

async function start(o: { daemonToken?: string; idleMs?: number } = {}) {
  dir = mkdtempSync(join(tmpdir(), "agentx-phone-live-"))
  tokens = new TokenStore(dir)
  phoneKey = tokens.create({ name: "Test phone", scopes: ["app"] }).token
  daemonSeen = []
  daemonSockets = []
  logs = []
  rejects = []
  fakeDaemon = createServer()
  daemonWss = new WebSocketServer({ server: fakeDaemon })
  daemonWss.on("connection", (ws, req) => {
    daemonSeen.push(req)
    daemonSockets.push(ws)
    ws.send(JSON.stringify({ type: "ready" }))
    // Echo audio back, so a test sees frames pass both ways.
    ws.on("message", (data, isBinary) => { if (isBinary) ws.send(data, { binary: true }) })
  })
  daemonUrl = `http://${await listen(fakeDaemon)}`
  dash = createServer((_req, res) => { res.writeHead(404); res.end() })
  relay = attachAppVoiceLive(dash, {
    tokens: () => tokens,
    daemon: () => ({ url: daemonUrl, token: o.daemonToken }),
    nodeName: () => "mac",
    rejectLog: new RejectLog((l) => rejects.push(l)),
    log: (l) => logs.push(l),
    idleMs: o.idleMs,
  })
  dashUrl = `ws://${await listen(dash)}${APP_VOICE_LIVE_PATH}`
}

afterEach(async () => {
  relay?.closeAll("test_end")
  for (const ws of daemonSockets ?? []) ws.terminate()
  await new Promise<void>((r) => dash?.close(() => r()))
  daemonWss?.close()
  await new Promise<void>((r) => fakeDaemon?.close(() => r()))
  if (dir) rmSync(dir, { recursive: true, force: true })
})

/** Opens a phone socket and gathers what it receives. */
function phone(query = "?agent=coder", headers: Record<string, string> = { Authorization: `Bearer ${phoneKey}` }) {
  const ws = new WebSocket(dashUrl + query, { headers })
  const texts: any[] = []
  const audio: Buffer[] = []
  ws.on("message", (d, bin) => { if (bin) audio.push(d as Buffer); else texts.push(JSON.parse(String(d))) })
  const closed = new Promise<void>((r) => ws.on("close", () => r()))
  const status = new Promise<number>((r) => {
    ws.on("unexpected-response", (_q, res) => { r(res.statusCode ?? 0); ws.terminate() })
    ws.on("open", () => r(101))
    ws.on("error", () => { /* surfaced through status or close */ })
  })
  return { ws, texts, audio, closed, status }
}

const until = async (ok: () => boolean, ms = 2000) => {
  const end = Date.now() + ms
  while (!ok()) {
    if (Date.now() > end) throw new Error("timed out")
    await new Promise((r) => setTimeout(r, 10))
  }
}

const loud = () => { const b = Buffer.alloc(1280); for (let i = 0; i < b.length; i += 2) b.writeInt16LE(8000, i); return b }

describe("phone live talk relay: refusals", () => {
  beforeEach(() => start())

  it("refuses a socket with no key, 401, in the same reject log as /api/app", async () => {
    const p = phone("?agent=coder", {})
    expect(await p.status).toBe(401)
    expect(rejects.join("\n")).toContain(`[app] unauthenticated ${APP_VOICE_LIVE_PATH}`)
    expect(daemonSeen).toHaveLength(0)
  })

  it("refuses a revoked key", async () => {
    const rec = tokens.list().find((r) => r.name === "Test phone")!
    tokens.revoke(rec.id)
    expect(await phone().status).toBe(401)
    expect(rejects.join("\n")).toContain("revoked")
  })

  it("does not read a key from the address", async () => {
    expect(await phone(`?agent=coder&token=${phoneKey}`, {}).status).toBe(401)
  })

  it("refuses a key without the app scope", async () => {
    const other = tokens.create({ name: "dash", scopes: ["dashboard:read"] }).token
    expect(await phone("?agent=coder", { Authorization: `Bearer ${other}` }).status).toBe(401)
  })

  it("refuses a page from another site, 403, even with a good key", async () => {
    const p = phone("?agent=coder", { Authorization: `Bearer ${phoneKey}`, Origin: "https://evil.example" })
    expect(await p.status).toBe(403)
    expect(daemonSeen).toHaveLength(0)
  })

  it("reads the phone's key from the app cookie too", async () => {
    const p = phone("?agent=coder", { Cookie: `agentx_app=${phoneKey}` })
    expect(await p.status).toBe(101)
    await until(() => p.texts.some((t) => t.type === "ready"))
  })

  it("sends a mesh peer's agent back to turn by turn", async () => {
    const p = phone("?agent=coder&node=office")
    await p.closed
    expect(p.texts).toEqual([{ type: "note", text: PHONE_LIVE_NOTES.peer }, { type: "end", reason: "peer", fallback: true }])
    expect(daemonSeen).toHaveLength(0)
  })
})

describe("phone live talk relay: the talk", () => {
  it("passes frames both ways and asks the daemon for a phone talk", async () => {
    await start()
    const p = phone("?agent=coder&node=local")
    await until(() => p.texts.some((t) => t.type === "ready"))
    p.ws.send(loud())
    await until(() => p.audio.length === 1)
    expect(p.audio[0].length).toBe(1280)
    const url = new URL(daemonSeen[0].url!, "http://x")
    expect(url.pathname).toBe("/voice/live")
    expect(url.searchParams.get("agent")).toBe("coder")
    expect(url.searchParams.get("via")).toBe("phone")
  })

  it("C1: forwards no cookie, key or Origin from the phone; no token means no header", async () => {
    await start()
    const p = phone("?agent=coder", { Cookie: `agentx_app=${phoneKey}`, Origin: `http://${new URL(dashUrl).host}` })
    expect(await p.status).toBe(101)
    await until(() => daemonSeen.length === 1)
    const h = daemonSeen[0].headers
    expect(h.cookie).toBeUndefined()
    expect(h.authorization).toBeUndefined()
    expect(h.origin).toBeUndefined()
  })

  it("C1: sends only the relay's own daemon token", async () => {
    await start({ daemonToken: "daemon-secret" })
    const p = phone()
    expect(await p.status).toBe(101)
    await until(() => daemonSeen.length === 1)
    expect(daemonSeen[0].headers.authorization).toBe("Bearer daemon-secret")
    expect(JSON.stringify(daemonSeen[0].headers)).not.toContain(phoneKey)
  })

  it("C2: a second talk from the same phone ends the first with replaced", async () => {
    await start()
    const a = phone()
    await until(() => a.texts.some((t) => t.type === "ready"))
    const b = phone()
    await a.closed
    expect(a.texts.at(-1)).toEqual({ type: "end", reason: "replaced", fallback: false })
    await until(() => b.texts.some((t) => t.type === "ready"))
    expect(relay.open).toBe(1)
  })

  it("C2: ends a talk with no speech, no voice and no task", async () => {
    await start({ idleMs: 150 })
    const p = phone()
    await until(() => p.texts.some((t) => t.type === "ready"))
    p.ws.send(Buffer.alloc(1280)) // silence does not count
    await p.closed
    expect(p.texts.at(-1)).toEqual({ type: "end", reason: "idle", fallback: false })
    expect(logs.join("\n")).toContain("ended: idle")
  })

  it("C2: a running task keeps a quiet talk open", async () => {
    await start({ idleMs: 150 })
    const p = phone()
    await until(() => p.texts.some((t) => t.type === "ready"))
    daemonSockets[0].send(JSON.stringify({ type: "working", tasks: 1 }))
    await new Promise((r) => setTimeout(r, 400))
    expect(p.ws.readyState).toBe(WebSocket.OPEN)
    daemonSockets[0].send(JSON.stringify({ type: "working", tasks: 0 }))
    await p.closed
    expect(p.texts.at(-1)).toMatchObject({ type: "end", reason: "idle" })
  })

  it("the phone hanging up closes the daemon side with a stop", async () => {
    await start()
    const p = phone()
    await until(() => p.texts.some((t) => t.type === "ready"))
    const got: string[] = []
    daemonSockets[0].on("message", (d, bin) => { if (!bin) got.push(String(d)) })
    const daemonClosed = new Promise<void>((r) => daemonSockets[0].on("close", () => r()))
    p.ws.close()
    await daemonClosed
    expect(got).toContain(JSON.stringify({ type: "stop" }))
    expect(relay.open).toBe(0)
  })

  it("the daemon ending passes its end on and closes the phone", async () => {
    await start()
    const p = phone()
    await until(() => p.texts.some((t) => t.type === "ready"))
    daemonSockets[0].send(JSON.stringify({ type: "end", reason: "expired", fallback: true }))
    daemonSockets[0].close(1000)
    await p.closed
    expect(p.texts.at(-1)).toEqual({ type: "end", reason: "expired", fallback: true })
  })

  it("a daemon that does not answer sends the phone back to turn by turn", async () => {
    await start()
    daemonUrl = "http://127.0.0.1:1"
    const p = phone()
    await p.closed
    expect(p.texts).toEqual([{ type: "note", text: PHONE_LIVE_NOTES.unreachable }, { type: "end", reason: "not_reachable", fallback: true }])
  })

  it("a daemon that refuses the relay sends the phone back to turn by turn", async () => {
    await start()
    daemonWss.close()
    fakeDaemon.removeAllListeners("upgrade")
    fakeDaemon.on("upgrade", (_r, s) => s.end("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n"))
    const p = phone()
    await p.closed
    expect(p.texts.at(-1)).toEqual({ type: "end", reason: "not_reachable", fallback: true })
    expect(logs.join("\n")).toContain("daemon answered 401")
  })
})

describe("phone live talk relay: helpers", () => {
  it("builds the daemon address with agent and via", () => {
    expect(daemonLiveUrl("http://127.0.0.1:4200/", "pm agent")).toBe("ws://127.0.0.1:4200/voice/live?agent=pm+agent&via=phone")
    expect(daemonLiveUrl("https://mac:4200", "")).toBe("wss://mac:4200/voice/live?via=phone")
    // An agent's call answered on the phone opens on that call.
    expect(daemonLiveUrl("http://127.0.0.1:4200", "coder", "call-1234")).toBe("ws://127.0.0.1:4200/voice/live?agent=coder&call=call-1234&via=phone")
  })

  it("lets no Origin or the app's own address through", () => {
    expect(phoneLiveOriginRefusal({ headers: {} })).toBeNull()
    expect(phoneLiveOriginRefusal({ headers: { host: "mac.tail.ts.net", origin: "https://mac.tail.ts.net" } })).toBeNull()
    expect(phoneLiveOriginRefusal({ headers: { host: "127.0.0.1:4202", "x-forwarded-host": "mac.tail.ts.net", origin: "https://mac.tail.ts.net" } })).toBeNull()
    expect(phoneLiveOriginRefusal({ headers: { host: "mac.tail.ts.net", origin: "null" } })).not.toBeNull()
    expect(phoneLiveOriginRefusal({ headers: { host: "mac.tail.ts.net", origin: "https://evil.example" } })).not.toBeNull()
  })

  it("measures a frame's loudest sample", () => {
    expect(peakOf(Buffer.alloc(640))).toBe(0)
    const b = Buffer.alloc(4); b.writeInt16LE(-3000, 2)
    expect(peakOf(b)).toBe(3000)
  })

  it("counts phone seconds apart, old rows as the orb", () => {
    const d = mkdtempSync(join(tmpdir(), "agentx-live-usage-"))
    try {
      const store = new LiveUsageStore(join(d, "u.jsonl"))
      const at = new Date().toISOString()
      const row = { id: "a", startedAt: at, endedAt: at, seconds: 10, model: "m", agent: "coder", reason: "close_requested" }
      store.record(row)
      store.record({ ...row, id: "b", seconds: 5, via: "phone" })
      expect(store.total()).toBe(15)
      expect(store.total(undefined, "phone")).toBe(5)
      expect(store.total(undefined, "orb")).toBe(10)
    } finally { rmSync(d, { recursive: true, force: true }) }
  })

  it("marks a talk the relay opened as a phone talk", () => {
    expect(liveViaOf("/voice/live?agent=coder&via=phone")).toBe("phone")
    expect(liveViaOf("/voice/live?agent=coder")).toBe("orb")
    expect(liveViaOf(undefined)).toBe("orb")
  })
})
