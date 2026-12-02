import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { createServer, type Server } from "http"
import { mkdtempSync, rmSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { TokenStore } from "../src/daemon/token-store"
import { handleAppRequest } from "../src/daemon/app-routes"

// #2906: the Android app says which version it runs, for `agentx app devices`.

let dir: string
let tokens: TokenStore
let server: Server
let base: string
let phone: { token: string; id: string }
let other: string

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), "agentx-app-device-"))
  tokens = new TokenStore(dir)
  const p = tokens.create({ name: "Pixel", scopes: ["app"] })
  phone = { token: p.token, id: p.record.id }
  other = tokens.create({ name: "dash", scopes: ["dashboard:read"] }).token
  server = createServer(async (req, res) => {
    const path = new URL(req.url || "/", "http://x").pathname
    const handled = await handleAppRequest(req, res, path, req.method || "GET", { tokens })
    if (!handled) { res.writeHead(418); res.end() }
  })
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r))
  base = `http://127.0.0.1:${(server.address() as any).port}`
})

afterAll(() => {
  server.close()
  rmSync(dir, { recursive: true, force: true })
})

function post(token: string, body: string) {
  return fetch(`${base}/api/app/device`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body,
  })
}

const record = () => tokens.list().find((r) => r.id === phone.id)!

describe("POST /api/app/device", () => {
  it("records the app version on the phone's token", async () => {
    const r = await post(phone.token, JSON.stringify({ appVersion: "0.367.0" }))
    expect(r.status).toBe(200)
    expect(record().appVersion).toBe("0.367.0")
    expect(record().appVersionAt).toBeTruthy()
  })

  it("refuses anything that is not a release version", async () => {
    for (const v of ["", "0.367", "0.367.0-beta", "<b>x</b>", 367]) {
      const r = await post(phone.token, JSON.stringify({ appVersion: v }))
      expect(r.status).toBe(400)
    }
    expect((await post(phone.token, "not json")).status).toBe(400)
    expect((await post(phone.token, JSON.stringify({ appVersion: "1".repeat(2000) }))).status).toBe(400)
    expect(record().appVersion).toBe("0.367.0")
  })

  it("needs a paired phone", async () => {
    expect((await post(other, JSON.stringify({ appVersion: "9.9.9" }))).status).toBe(401)
    expect((await post("agx_live_nope", JSON.stringify({ appVersion: "9.9.9" }))).status).toBe(401)
    expect(record().appVersion).toBe("0.367.0")
  })
})

describe("TokenStore.setAppVersion", () => {
  it("writes on a change, and at most daily for the same version", () => {
    const t0 = Date.parse("2026-12-02T08:00:00Z")
    tokens.setAppVersion(phone.id, "0.368.0", t0)
    expect(record().appVersionAt).toBe("2026-12-02T08:00:00.000Z")
    tokens.setAppVersion(phone.id, "0.368.0", t0 + 3_600_000)
    expect(record().appVersionAt).toBe("2026-12-02T08:00:00.000Z")
    tokens.setAppVersion(phone.id, "0.368.0", t0 + 86_400_000)
    expect(record().appVersionAt).toBe("2026-12-03T08:00:00.000Z")
    expect(tokens.setAppVersion("tok_missing", "0.1.0")).toBeNull()
  })
})
