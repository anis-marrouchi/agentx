import { afterEach, describe, expect, it } from "vitest"
import { createServer, type Server } from "http"
import { mkdtempSync, rmSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import type { AddressInfo } from "net"
import { QwenLive, QwenLiveError, qwenLiveUrl, type WsLike } from "../src/voice/live/qwen-live"
import { LiveSession, RESULT_MAX_CHARS, type OrbSocket } from "../src/voice/live/session"
import { LiveUsageStore } from "../src/voice/live/usage-store"
import { attachVoiceLive, liveAllowedOrigins, liveUpgradeRefusal } from "../src/daemon/voice-live-route"
import { liveAgentOf, liveConfigOf, liveSettingsChanged, testLive } from "../src/daemon/voice-live-wiring"
import { daemonConfigSchema } from "../src/daemon/config"
import { isControlPost } from "../src/daemon/mesh-auth"

// #2796 PR 2: the daemon's Qwen Live session, against a fake Qwen socket.

const KEY = "sk-live-secret-2796-abcdef"
const QCFG = { apiKey: KEY, workspace: "ws-abc123", region: "ap-southeast-1" as const, model: "qwen-audio-3.1-live" }

/** A Qwen Live socket the test drives. */
class FakeQwen implements WsLike {
  readyState = 0
  sent: any[] = []
  onopen: WsLike["onopen"] = null
  onmessage: WsLike["onmessage"] = null
  onerror: WsLike["onerror"] = null
  onclose: WsLike["onclose"] = null
  constructor(readonly url: string, readonly headers: Record<string, string>, private auto: "ok" | "refuse-key" | "rate" | "silent" = "ok") {
    queueMicrotask(() => {
      if (auto === "refuse-key") { this.onclose?.({ code: 1008, reason: `401 Unauthorized: bad key ${KEY}` }); return }
      this.readyState = 1
      this.onopen?.({})
    })
  }
  send(data: string) {
    const ev = JSON.parse(data)
    this.sent.push(ev)
    if (ev.type === "session.update") {
      if (this.auto === "ok") this.emit({ type: "session.updated", session: ev.session })
      if (this.auto === "rate") this.emit({ type: "error", error: { type: "invalid_request_error", code: "Throttling.RateQuota", message: "Requests rate limit exceeded" } })
    }
  }
  close() { if (this.readyState === 3) return; this.readyState = 3; queueMicrotask(() => this.onclose?.({ code: 1000, reason: "" })) }
  emit(ev: unknown) { this.onmessage?.({ data: JSON.stringify(ev) }) }
  drop() { this.readyState = 3; this.onclose?.({ code: 1006, reason: "" }) }
}

/** The orb's end of the local socket. */
class FakeOrb implements OrbSocket {
  out: Array<string | Buffer> = []
  closed = false
  private handlers: Record<string, Function[]> = {}
  send(d: string | Buffer) { this.out.push(d) }
  close() { this.closed = true }
  on(event: string, fn: Function) { (this.handlers[event] ??= []).push(fn) }
  say(data: Buffer, isBinary: boolean) { for (const f of this.handlers.message ?? []) f(data, isBinary) }
  get events(): any[] { return this.out.filter((x) => typeof x === "string").map((x) => JSON.parse(x as string)) }
  get audio(): Buffer[] { return this.out.filter((x) => Buffer.isBuffer(x)) as Buffer[] }
}

const tick = () => new Promise((r) => setTimeout(r, 0))
const dirs: string[] = []
function usage() { const d = mkdtempSync(join(tmpdir(), "live-usage-")); dirs.push(d); return new LiveUsageStore(join(d, "u.jsonl")) }
afterEach(() => { while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true }) })

function session(opts: { auto?: ConstructorParameters<typeof FakeQwen>[2]; ask?: (a: string, m: string, s: AbortSignal) => Promise<string>; taskLimitMs?: number } = {}) {
  const orb = new FakeOrb()
  const logs: string[] = []
  let qwen!: FakeQwen
  const store = usage()
  const s = new LiveSession(orb, {
    qwen: QCFG, agent: "coder", usage: store, log: (l) => logs.push(l),
    ask: opts.ask ?? (async () => "Three issues are open."),
    taskLimitMs: opts.taskLimitMs,
    ws: (url, headers) => (qwen = new FakeQwen(url, headers, opts.auto ?? "ok")),
  })
  return { s, orb, logs, store, get qwen() { return qwen } }
}

describe("Qwen Live client (Live reference, client mode)", () => {
  it("opens the workspace's Live address with the key in the header only, and asks for 3.1 flash, server VAD + client mode", async () => {
    let made!: FakeQwen
    const q = new QwenLive(QCFG, {}, (url, h) => (made = new FakeQwen(url, h)))
    await q.open()
    expect(made.url).toBe("wss://ws-abc123.ap-southeast-1.maas.aliyuncs.com/api-ws/v1/live?model=qwen-audio-3.1-live")
    expect(made.url).not.toContain(KEY)
    expect(made.headers).toEqual({ Authorization: `Bearer ${KEY}` })
    expect(made.sent[0]).toMatchObject({ type: "session.update", session: { model: "qwen-audio-3.1-realtime-flash", turn_detection: { type: "server_vad" }, input_audio_format: "pcm", output_audio_format: "pcm", delegation: { type: "client" } } })
    // Live refuses a session.update or session.close without an event_id ("Invalid client event").
    expect(made.sent[0].event_id).toMatch(/^evt_\S{1,120}$/)
    q.close()
    const close = made.sent.find((e: any) => e.type === "session.close")
    expect(close?.event_id).toMatch(/^evt_/)
    expect(close.event_id).not.toBe(made.sent[0].event_id)
    expect(qwenLiveUrl({ ...QCFG, region: "cn-beijing" })).toContain(".cn-beijing.maas.aliyuncs.com/")
  })

  it("a refused key is said in words, without the key", async () => {
    const q = new QwenLive(QCFG, {}, (u, h) => new FakeQwen(u, h, "refuse-key"))
    const e = await q.open().catch((x) => x)
    expect(e).toBeInstanceOf(QwenLiveError)
    expect(e.kind).toBe("auth")
    expect(e.message).not.toContain(KEY)
  })

  it("a rate limit at open is recognised (C6)", async () => {
    const e = await new QwenLive(QCFG, {}, (u, h) => new FakeQwen(u, h, "rate")).open().catch((x) => x)
    expect(e.kind).toBe("rate")
    expect(e.message).toMatch(/request limit/)
  })
})

describe("a live talk", () => {
  it("relays audio both ways as the Live reference names it", async () => {
    const t = session()
    expect(await t.s.start()).toBe(true)
    expect(t.orb.events).toContainEqual({ type: "ready" })
    t.orb.say(Buffer.from([1, 2, 3, 4]), true)
    expect(t.qwen.sent.at(-1)).toMatchObject({ type: "session.input_audio.append", audio: Buffer.from([1, 2, 3, 4]).toString("base64") })
    t.qwen.emit({ type: "session.output_audio.delta", delta: Buffer.from([9, 8]).toString("base64") })
    expect(t.orb.audio.at(-1)).toEqual(Buffer.from([9, 8]))
  })

  it("cutting in while the voice talks tells the orb to drop its queued audio, once", async () => {
    const t = session()
    await t.s.start()
    t.qwen.emit({ type: "session.input_transcript.delta", delta: "hello" })
    expect(t.orb.events.filter((e) => e.type === "flush")).toHaveLength(0)
    t.qwen.emit({ type: "session.output_audio.delta", delta: "AAAA" })
    t.qwen.emit({ type: "session.input_transcript.delta", delta: "wait" })
    t.qwen.emit({ type: "session.input_transcript.delta", delta: " stop" })
    expect(t.orb.events.filter((e) => e.type === "flush")).toHaveLength(1)
  })

  it("a handed-over task runs as an agent run and its answer goes back for the voice to tell", async () => {
    const asked: string[] = []
    const t = session({ ask: async (agent, m) => { asked.push(`${agent}: ${m}`); return "Three issues are open." } })
    await t.s.start()
    t.qwen.emit({ type: "session.delegation.created", delegation_id: "d1", summary: "Count open issues", context: "on agentx" })
    await tick(); await tick()
    expect(asked).toEqual(["coder: Count open issues\n\non agentx"])
    expect(t.qwen.sent.at(-1)).toMatchObject({ type: "session.commentary.append", delegation_id: "d1", content: "Three issues are open." })
    expect(t.orb.events.filter((e) => e.type === "working").map((e) => e.tasks)).toEqual([1, 0])
  })

  it("a long answer is cut for the voice", async () => {
    const t = session({ ask: async () => "x".repeat(RESULT_MAX_CHARS + 500) })
    await t.s.start()
    t.qwen.emit({ type: "session.delegation.created", delegation_id: "d2", summary: "s" })
    await tick(); await tick()
    expect(t.qwen.sent.at(-1).content).toMatch(/the rest is on the Hub\)$/)
  })

  it("a failed run is told by the voice (C6)", async () => {
    const t = session({ ask: async () => { throw new Error("agent busy") } })
    await t.s.start()
    t.qwen.emit({ type: "session.delegation.created", delegation_id: "d3", summary: "s" })
    await tick(); await tick()
    expect(t.qwen.sent.at(-1)).toMatchObject({ type: "session.commentary.append", delegation_id: "d3" })
    expect(t.qwen.sent.at(-1).content).toMatch(/run failed \(agent busy\)\. Tell the user it did not work/)
  })

  it("a run past its limit is stopped and told (C6)", async () => {
    let aborted = false
    const t = session({ taskLimitMs: 20, ask: (_a, _m, signal) => new Promise((_, rej) => signal.addEventListener("abort", () => { aborted = true; rej(new Error("aborted")) })) })
    await t.s.start()
    t.qwen.emit({ type: "session.delegation.created", delegation_id: "d4", summary: "s" })
    await new Promise((r) => setTimeout(r, 60))
    expect(aborted).toBe(true)
    expect(t.qwen.sent.at(-1).content).toMatch(/did not finish in time/)
  })

  it("a dropped connection is said and the orb goes on turn by turn; the seconds are kept (C6, C4)", async () => {
    const t = session()
    await t.s.start()
    t.qwen.emit({ type: "session.usage.updated", usage: { seconds: 42 } })
    t.qwen.drop()
    expect(t.orb.events).toContainEqual({ type: "note", text: expect.stringMatching(/dropped the connection/) })
    expect(t.orb.events.at(-1)).toEqual({ type: "end", reason: "connection_lost", fallback: true })
    expect(t.orb.closed).toBe(true)
    expect(t.store.list()[0]).toMatchObject({ seconds: 42, reason: "connection_lost", agent: "coder", model: "qwen-audio-3.1-live" })
  })

  it("a rate limit mid-talk is said (C6)", async () => {
    const t = session()
    await t.s.start()
    t.qwen.emit({ type: "error", error: { type: "server_error", code: "Throttling", message: "rate limit" } })
    await tick()
    expect(t.orb.events).toContainEqual({ type: "note", text: expect.stringMatching(/request limit/) })
    expect(t.orb.events.at(-1)).toMatchObject({ type: "end", reason: "rate_limited", fallback: true })
  })

  it("an open that fails is said and falls back to classic (C6)", async () => {
    const t = session({ auto: "refuse-key" })
    expect(await t.s.start()).toBe(false)
    expect(t.orb.events[0]).toEqual({ type: "note", text: expect.stringMatching(/refused the key.*turn by turn/) })
    expect(t.orb.events.at(-1)).toMatchObject({ type: "end", reason: "open_failed", fallback: true })
    expect(t.store.list()[0].reason).toBe("open_failed")
  })

  it("stop from the person ends it with no fallback and closes Qwen", async () => {
    const t = session()
    await t.s.start()
    t.orb.say(Buffer.from(JSON.stringify({ type: "stop" })), false)
    expect(t.qwen.sent.at(-1)).toMatchObject({ type: "session.close" })
    expect(t.orb.events.at(-1)).toEqual({ type: "end", reason: "close_requested", fallback: false })
  })

  it("never logs or sends the key on any path", async () => {
    const all: string[] = []
    for (const auto of ["ok", "refuse-key", "rate"] as const) {
      const t = session({ auto, ask: async () => { throw new Error("x") } })
      await t.s.start()
      if (auto === "ok") { t.qwen.emit({ type: "session.delegation.created", delegation_id: "d", summary: "s" }); await tick(); await tick(); t.qwen.drop() }
      all.push(...t.logs, ...t.orb.out.map(String), JSON.stringify(t.store.list()))
    }
    expect(all.join("\n")).not.toContain(KEY)
  })
})

describe("usage survives a restart (C4)", () => {
  it("is read back by a new store, newest first, and drops rows past 90 days", () => {
    const d = mkdtempSync(join(tmpdir(), "live-usage-")); dirs.push(d)
    const file = join(d, "u.jsonl")
    const now = Date.parse("2026-12-01T12:00:00Z")
    const row = (id: string, endedAt: string, seconds: number) => ({ id, startedAt: endedAt, endedAt, seconds, model: "m", agent: "a", reason: "close_requested" })
    const a = new LiveUsageStore(file, () => now)
    a.record(row("old", "2026-08-01T00:00:00Z", 5))
    a.record(row("s1", "2026-11-30T10:00:00Z", 30))
    a.record(row("s2", "2026-12-01T10:00:00Z", 12))
    const b = new LiveUsageStore(file, () => now)
    expect(b.list().map((r) => r.id)).toEqual(["s2", "s1"])
    expect(b.total()).toBe(42)
  })
})

describe("/voice/live upgrade (C3)", () => {
  const req = (remoteAddress: string, authorization?: string, url = "/voice/live") => ({ socket: { remoteAddress }, headers: authorization ? { authorization } : {}, url })
  it("refuses a peer, a missing or wrong token, and a token in the address", () => {
    expect(liveUpgradeRefusal(req("10.0.0.5", "Bearer owner"), "owner")?.status).toBe(403)
    expect(liveUpgradeRefusal(req("127.0.0.1"), "owner")?.status).toBe(401)
    expect(liveUpgradeRefusal(req("127.0.0.1", "Bearer nope"), "owner")?.status).toBe(401)
    expect(liveUpgradeRefusal(req("127.0.0.1", undefined, "/voice/live?token=owner"), "owner")?.status).toBe(401)
    expect(liveUpgradeRefusal(req("::1", "Bearer owner"), "owner")).toBeNull()
  })
  it("with no dashboard.token, this machine may open a talk without a header; a peer still may not", () => {
    expect(liveUpgradeRefusal(req("127.0.0.1"), undefined)).toBeNull()
    expect(liveUpgradeRefusal(req("10.0.0.5"), undefined)?.status).toBe(403)
  })
  it("with no dashboard.token, a web page from another site may not open a talk (no CORS on WebSockets)", () => {
    const allowed = liveAllowedOrigins([18800, 4202])
    const withOrigin = (origin: string) => ({ ...req("127.0.0.1"), headers: { origin } })
    expect(liveUpgradeRefusal(withOrigin("https://evil.example"), undefined, allowed)?.status).toBe(403)
    expect(liveUpgradeRefusal(withOrigin("http://127.0.0.1:9999"), undefined, allowed)?.status).toBe(403)
    for (const o of ["null", "file://", "file:///Users/me/Downloads/page.html"])
      expect(liveUpgradeRefusal(withOrigin(o), undefined, allowed)?.status).toBe(403)
    expect(liveUpgradeRefusal(req("127.0.0.1"), undefined, allowed)).toBeNull()
    for (const o of ["http://127.0.0.1:4202", "http://localhost:4202", "http://127.0.0.1:18800"])
      expect(liveUpgradeRefusal(withOrigin(o), undefined, allowed)).toBeNull()
  })
  it("the Test route is a control post (loopback or mesh token)", () => {
    expect(isControlPost("/voice/live/test")).toBe(true)
  })

  let server: Server | null = null
  afterEach(() => new Promise<void>((r) => (server ? server.close(() => r()) : r())))

  async function serve(engine: "classic" | "qwen") {
    server = createServer((_q, s) => s.end())
    const fakes: FakeQwen[] = []
    const store = usage()
    const route = attachVoiceLive(server, {
      ownerToken: () => "owner",
      session: (ws, req) => engine === "classic" ? { refuse: "Live voice is off." } : new LiveSession(ws, {
        qwen: QCFG, agent: liveAgentOf(cfg(), req.url), usage: store, log: () => {}, ask: async () => "",
        ws: (u, h) => { const f = new FakeQwen(u, h); fakes.push(f); return f },
      }),
      log: () => {},
    })
    await new Promise<void>((r) => server!.listen(0, "127.0.0.1", () => r()))
    return { route, fakes, url: `ws://127.0.0.1:${(server!.address() as AddressInfo).port}/voice/live` }
  }
  const connect = (url: string, headers: Record<string, string> = {}) => {
    const ws = new (globalThis as any).WebSocket(url, { headers })
    const got: any[] = []
    const ended = new Promise<number | "error">((r) => { ws.onclose = (e: any) => r(e.code); ws.onerror = () => r("error") })
    ws.onmessage = (m: any) => { if (typeof m.data === "string") got.push(JSON.parse(m.data)) }
    const opened = new Promise<boolean>((r) => { ws.onopen = () => r(true); setTimeout(() => r(false), 1500) })
    return { ws, got, ended, opened }
  }

  it("a caller without the token never gets a socket", async () => {
    const { url } = await serve("qwen")
    const c = connect(url)
    expect(await c.opened).toBe(false)
  })

  it("with the classic engine the orb is told and falls back", async () => {
    const { url } = await serve("classic")
    const c = connect(url, { Authorization: "Bearer owner" })
    await c.ended
    expect(c.got).toEqual([{ type: "note", text: "Live voice is off." }, { type: "end", reason: "not_set_up", fallback: true }])
  })

  it("saving new settings closes an open talk at once (C5)", async () => {
    const { url, route } = await serve("qwen")
    const c = connect(url, { Authorization: "Bearer owner" })
    expect(await c.opened).toBe(true)
    for (let i = 0; i < 50 && !c.got.some((e) => e.type === "ready"); i++) await new Promise((r) => setTimeout(r, 10))
    expect(route.open).toBe(1)
    expect(route.closeAll("settings_changed")).toBe(1)
    await c.ended
    expect(c.got.at(-1)).toEqual({ type: "end", reason: "settings_changed", fallback: false })
    expect(route.open).toBe(0)
  })
})

const cfg = (live?: unknown) => daemonConfigSchema.parse({
  node: { id: "n", name: "n", defaultAgent: "coder" },
  agents: { coder: { name: "Coder", tier: "claude-code", workspace: "/tmp" }, pm: { name: "PM", tier: "claude-code", workspace: "/tmp" } },
  ...(live ? { voice: { live } } : {}),
})

describe("which settings and agent a talk opens with", () => {
  it("opens only with engine qwen, a key and a workspace", () => {
    expect(liveConfigOf(cfg())).toEqual({ refuse: expect.stringMatching(/classic engine/) })
    expect(liveConfigOf(cfg({ engine: "qwen", qwen: { apiKey: KEY } }))).toEqual({ refuse: expect.stringMatching(/key and workspace/) })
    expect(liveConfigOf(cfg({ engine: "qwen", qwen: { apiKey: KEY, workspace: "ws-abc123" } }))).toEqual(QCFG)
  })
  it("a reload with a new key in .env ends open talks; an unrelated reload does not (N1)", () => {
    const before = cfg({ engine: "qwen", qwen: { apiKey: KEY, workspace: "llm-abc123" } })
    expect(liveSettingsChanged(before, cfg({ engine: "qwen", qwen: { apiKey: "sk-new-key", workspace: "llm-abc123" } }))).toBe(true)
    expect(liveSettingsChanged(before, cfg({ engine: "classic", qwen: { apiKey: KEY, workspace: "llm-abc123" } }))).toBe(true)
    expect(liveSettingsChanged(before, cfg({ engine: "qwen", qwen: { apiKey: KEY, workspace: "llm-abc123" } }))).toBe(false)
  })
  it("tasks go to the orb's chosen agent when it is ours, else the default", () => {
    expect(liveAgentOf(cfg(), "/voice/live?agent=pm")).toBe("pm")
    expect(liveAgentOf(cfg(), "/voice/live?agent=intruder")).toBe("coder")
    expect(liveAgentOf(cfg(), "/voice/live")).toBe("coder")
  })
  it("Test opens and closes a session, and says why it failed", async () => {
    const c = cfg({ engine: "classic", qwen: { apiKey: KEY, workspace: "ws-abc123" } })
    expect(await testLive(c, (u, h) => new FakeQwen(u, h))).toEqual({ ok: true })
    const bad = await testLive(c, (u, h) => new FakeQwen(u, h, "refuse-key"))
    expect(bad).toEqual({ ok: false, error: expect.stringMatching(/refused the key/) })
    expect(JSON.stringify(bad)).not.toContain(KEY)
    expect(await testLive(cfg())).toEqual({ ok: false, error: "Save the key and the workspace first." })
  })
})
