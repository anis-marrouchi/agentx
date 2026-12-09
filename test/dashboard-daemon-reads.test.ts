// #3192 review: the desktop app loads the Hub from the dashboard (port
// 4202), so a daemon route the Hub reads on its own origin must be passed
// on by the dashboard. GET /api/queue was not, and the Queue page said
// "Could not read the queue: not found". Both reads go to the daemon with
// the dashboard's token and come back as the daemon answered.
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { createServer, request, type Server } from "http"
import { mkdtempSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import type { AddressInfo } from "net"
import { DAEMON_READS, handleBoardRequest, type Ctx } from "../src/daemon/board-dashboard"
import { daemonConfigSchema } from "../src/daemon/config"
import { closeDb } from "../src/storage/sqlite"
import { QUEUE_URL, INCIDENTS_URL } from "../src/hub/queue"

const home = process.cwd()
let daemon: Server
let board: Server
let base = ""
const seen: { path: string; auth: string }[] = []

function get(path: string, headers: Record<string, string> = {}): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const r = request(base + path, { headers }, (res) => {
      let body = ""
      res.on("data", (c) => { body += c })
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body }))
    })
    r.setTimeout(15_000, () => r.destroy(new Error(`timeout: ${path}`)))
    r.on("error", reject)
    r.end()
  })
}
const auth = { Authorization: "Bearer tok-123" }

beforeAll(async () => {
  process.chdir(mkdtempSync(join(tmpdir(), "agentx-daemon-reads-")))
  daemon = createServer((req, res) => {
    seen.push({ path: req.url ?? "", auth: String(req.headers.authorization ?? "") })
    res.writeHead(200, { "Content-Type": "application/json" })
    res.end(JSON.stringify({ from: "daemon", path: req.url }))
  })
  await new Promise<void>((r) => daemon.listen(0, "127.0.0.1", () => r()))
  const daemonUrl = `http://127.0.0.1:${(daemon.address() as AddressInfo).port}`
  const config = daemonConfigSchema.parse({ node: { id: "node-a", name: "node-a" }, dashboard: { token: "tok-123", daemonUrl } })
  board = createServer((req, res) => {
    void handleBoardRequest(req, res, { boards: [], sources: new Map(), token: "tok-123", config } as unknown as Ctx)
  })
  await new Promise<void>((r) => board.listen(0, "127.0.0.1", () => r()))
  base = `http://127.0.0.1:${(board.address() as AddressInfo).port}`
})

afterAll(async () => {
  for (const s of [board, daemon]) {
    s.closeAllConnections?.()
    await new Promise<void>((r) => s.close(() => r()))
  }
  closeDb()
  process.chdir(home)
})

describe("daemon reads the Hub makes through the dashboard", () => {
  it("covers every daemon route the Queue page reads", () => {
    expect(DAEMON_READS.has(QUEUE_URL)).toBe(true)
    expect(DAEMON_READS.has(INCIDENTS_URL)).toBe(true)
  })

  for (const path of ["/api/queue", "/api/incidents"]) {
    it(`GET ${path} reaches the daemon with the dashboard's token`, async () => {
      seen.length = 0
      const r = await get(path, auth)
      expect(r.status).toBe(200)
      expect(JSON.parse(r.body)).toEqual({ from: "daemon", path })
      expect(seen).toEqual([{ path, auth: "Bearer tok-123" }])
    })
  }

  it("a caller that is not the owner gets 401 and the daemon is not asked", async () => {
    seen.length = 0
    const r = await get("/api/queue", { Authorization: "Bearer wrong", "X-Forwarded-For": "203.0.113.9" })
    expect([401, 403]).toContain(r.status)
    expect(seen).toEqual([])
  })
})
