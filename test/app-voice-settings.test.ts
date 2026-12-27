import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest"
import { createServer, type Server } from "http"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import type { AddressInfo } from "net"
import { TokenStore } from "../src/daemon/token-store"
import { handleAppRequest } from "../src/daemon/app-routes"
import { daemonConfigSchema } from "../src/daemon/config"
import { saveVoiceSettings, voiceSettingsView } from "../src/daemon/voice-settings-api"

// #3269: the phone reads and changes the settings desktop Settings › Voice
// uses. The daemon here is a small server around the real check, save and
// view, over a real agentx.json in a temp folder.

const DAEMON_TOKEN = "daemon-secret"
let dir: string
let file: string
let tokens: TokenStore
let daemon: Server
let app: Server
let base: string
let daemonUrl: string
let phone: string
let hits: Array<{ method?: string; auth?: string }> = []
let old = false

const raw = () => JSON.parse(readFileSync(file, "utf8"))
const config = () => daemonConfigSchema.parse(raw())
const view = () => voiceSettingsView(config(), [])
const listen = async (s: Server) => { await new Promise<void>((r) => s.listen(0, "127.0.0.1", r)); return `http://127.0.0.1:${(s.address() as AddressInfo).port}` }

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "agentx-app-voice-settings-"))
  file = join(dir, "agentx.json")
  tokens = new TokenStore(dir)
  phone = tokens.create({ name: "Test phone", scopes: ["app"] }).token
  daemon = createServer(async (req, res) => {
    hits.push({ method: req.method, auth: req.headers.authorization })
    const answer = (status: number, body: unknown) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(body)) }
    if (old) { const v: any = view(); delete v.general.phoneMode; return answer(200, v) }
    if (req.method === "GET") return answer(200, view())
    const chunks: Buffer[] = []
    for await (const c of req) chunks.push(c as Buffer)
    const saved = await saveVoiceSettings(JSON.parse(Buffer.concat(chunks).toString()), config(), file, async () => { throw new Error("no list") })
    if (!saved.ok) return answer(saved.status, { error: saved.error, errors: saved.errors })
    answer(200, { ok: true, applied: ["voice"], restartRequired: [], settings: view() })
  })
  daemonUrl = await listen(daemon)
  app = createServer(async (req, res) => {
    const path = new URL(req.url || "/", "http://x").pathname
    await handleAppRequest(req, res, path, req.method || "GET", { tokens, voice: { store: () => null, daemon: { url: daemonUrl, token: DAEMON_TOKEN } } })
  })
  base = await listen(app)
})

afterAll(() => { app.close(); daemon.close(); rmSync(dir, { recursive: true, force: true }) })

beforeEach(() => {
  hits = []
  old = false
  writeFileSync(file, JSON.stringify({ node: { id: "n", name: "n" }, agents: { writer: { name: "Writer", tier: "claude-code", workspace: "/tmp" } }, voice: { stt: "local" } }, null, 2))
})

const call = async (method: string, body?: unknown, token: string | null = phone, type = "application/json") => {
  const r = await fetch(base + "/api/app/voice/settings", {
    method,
    headers: { ...(body === undefined ? {} : { "Content-Type": type }), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  return { status: r.status, body: await r.json() as any }
}
const save = (general: unknown) => call("POST", { general })

describe("/api/app/voice/settings", () => {
  it("needs the phone's key, and never passes it on", async () => {
    const admin = tokens.create({ name: "admin", scopes: ["dashboard:write", "agent:*"] }).token
    const gone = tokens.create({ name: "Gone phone", scopes: ["app"] })
    tokens.revoke(gone.record.id)
    for (const t of [null, "nonsense", admin, gone.token]) {
      expect((await call("GET", undefined, t)).status).toBe(401)
      expect((await call("POST", { general: { phoneMode: "conversation" } }, t)).status).toBe(401)
    }
    expect(hits).toEqual([])
    await call("GET")
    expect(hits).toEqual([{ method: "GET", auth: `Bearer ${DAEMON_TOKEN}` }])
  })

  it("shows only the phone's part", async () => {
    const { status, body } = await call("GET")
    expect(status).toBe(200)
    expect(body.general).toEqual({ phoneMode: "hold", engine: "classic", talkModel: "", jobs: { live: { provider: "system", model: "classic", set: false } } })
    expect(Object.keys(body)).toEqual(["general", "providers"])
    expect(body.providers.map((p: any) => p.id)).toEqual(view().providers.filter((p) => p.jobs.includes("live")).map((p) => p.id))
    for (const p of body.providers) expect(Object.keys(p).filter((k) => !["id", "label", "keySet"].includes(k))).toEqual([])
  })

  it("round trip: a change on the phone shows on the desktop, and the reverse", async () => {
    const r = await save({ phoneMode: "conversation", talkModel: "sonnet", jobs: { live: { provider: "claude", model: "haiku" } } })
    expect(r.status).toBe(200)
    expect(r.body.general).toEqual({ phoneMode: "conversation", engine: "claude", talkModel: "sonnet", jobs: { live: { provider: "claude", model: "haiku", set: true } } })
    // What desktop Settings › Voice reads.
    expect(view().general).toMatchObject({ phoneMode: "conversation", liveEngine: "claude", talkModel: "sonnet", stt: "local", jobs: { live: { provider: "claude", model: "haiku" } } })
    expect(raw().voice).toMatchObject({ stt: "local", phone: { mode: "conversation" }, talk: { model: "sonnet" } })

    // Saved on the desktop, by the daemon's own route.
    await fetch(daemonUrl, { method: "POST", body: JSON.stringify({ general: { phoneMode: "hold", engine: "caption", talkModel: null } }) })
    expect((await call("GET")).body.general).toMatchObject({ phoneMode: "hold", engine: "caption", talkModel: "" })

    // The engine is read and saved under one name.
    expect((await save({ engine: "gemini" })).body.general.engine).toBe("gemini")
    expect(view().general).toMatchObject({ liveEngine: "gemini", jobs: { live: { provider: "gemini" } } })
  })

  it("refuses every other setting and saves nothing", async () => {
    const before = readFileSync(file, "utf8")
    for (const body of [
      {}, { general: {} }, { general: [] }, { agents: { writer: { rate: 1.2 } } },
      { general: { phoneMode: "conversation" }, agents: { writer: { rate: 1.2 } } },
      { general: { phoneMode: "conversation", stt: "openai" } },
      { general: { jobs: { stt: { provider: "elevenlabs" } } } }, { general: { jobs: null } },
    ]) expect((await call("POST", body)).status, JSON.stringify(body)).toBe(400)
    expect((await call("POST", { general: { phoneMode: "conversation" } }, phone, "text/plain")).status).toBe(415)
    expect((await call("DELETE")).status).toBe(405)
    expect(hits).toEqual([])
    expect(readFileSync(file, "utf8")).toBe(before)
  })

  it("passes on the daemon's reason when a value is wrong", async () => {
    const before = readFileSync(file, "utf8")
    const r = await save({ phoneMode: "loud" })
    expect(r).toEqual({ status: 400, body: { error: "Voice in the phone's Chat must be conversation or hold", errors: [{ path: "general.phoneMode", message: "Voice in the phone's Chat must be conversation or hold" }] } })
    expect((await save({ engine: "robot" })).body.errors[0].path).toBe("general.engine")
    expect(readFileSync(file, "utf8")).toBe(before)
  })

  it("says so when the daemon is from before this setting", async () => {
    old = true
    expect(await call("GET")).toMatchObject({ status: 503, body: { error: expect.stringContaining("too old") } })
  })
})
