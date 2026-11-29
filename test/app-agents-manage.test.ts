import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "http"
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { Readable } from "stream"
import { TokenStore } from "../src/daemon/token-store"
import { handleAppRequest } from "../src/daemon/app-routes"
import { agentFormState, handleAdminApi, setRunningOfForTest } from "../src/daemon/admin-panel"
import { APP_AGENT_WRITES, APP_AGENTS_MANAGE_PATH, appAgentTarget, type AppAgentsManageDeps } from "../src/daemon/app-agents-manage"
import { wallSettingsTarget, WALL_SETTINGS_PREFIX } from "../src/daemon/wall-actions"
import { setAgentsControl } from "../src/commands/app"

// #2144 PR 2: the phone manages agents with the Hub's own handlers, only
// with the exact scope `app:agents` (C3).

const M = APP_AGENTS_MANAGE_PATH
/** Every verb and path the route knows, plus one it does not. */
const ALL: Array<[string, string]> = [
  ["GET", "/agents"], ...[...APP_AGENT_WRITES].map((k) => k.split(" ") as [string, string]), ["POST", "/restart"], ["POST", "/config/raw"], ["GET", ""],
]

let dir: string
let tokens: TokenStore
let server: Server
let base: string
const prevCwd = process.cwd()
const restart = vi.fn(async () => ({ status: 200, body: { ok: true, restart: "when idle" } }))

beforeAll(async () => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "agentx-app-agents-")))
  tokens = new TokenStore(join(dir, "tokens"))
  const manage: AppAgentsManageDeps = {
    admin: (req, res, target) => handleAdminApi(req, res, target, { owner: true }),
    state: () => agentFormState(),
    restart,
  }
  server = createServer(async (req, res) => {
    const path = new URL(req.url || "/", "http://x").pathname
    const handled = await handleAppRequest(req, res, path, req.method || "GET", { tokens, manage })
    if (!handled) { res.writeHead(418); res.end() }
  })
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r))
  base = `http://127.0.0.1:${(server.address() as any).port}`
})
afterAll(() => { server.close(); rmSync(dir, { recursive: true, force: true }) })

const CONFIG = { agents: { lead: { name: "Lead", workspace: "", mentions: ["@lead"] } }, channels: { slack: { agentBinding: "lead", botToken: "${SLACK_BOT}" } } }
beforeEach(() => {
  const cfg = JSON.parse(JSON.stringify(CONFIG))
  cfg.agents.lead.workspace = join(dir, "agents", "lead")
  writeFileSync(join(dir, "agentx.json"), JSON.stringify(cfg))
  process.chdir(dir)
})
afterEach(() => { process.chdir(prevCwd); restart.mockClear() })
const saved = () => readFileSync(join(dir, "agentx.json"), "utf-8")

function phone(scopes: string[]) {
  const { token, record } = tokens.create({ name: "Anis phone", scopes })
  const call = async (method: string, path: string, body?: unknown, type = "application/json") => {
    const r = await fetch(`${base}${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(method !== "GET" ? { "Content-Type": type } : {}) },
      body: method !== "GET" ? JSON.stringify(body ?? {}) : undefined,
    })
    return { status: r.status, json: await r.json().catch(() => null) }
  }
  return { record, call }
}

/** The Hub's call of the same write: /api/admin/wall/settings<rest>, as board-dashboard routes it. */
async function hub(method: string, rest: string, body: unknown): Promise<{ status: number; json: any }> {
  const req = Object.assign(Readable.from([JSON.stringify(body)]), { method }) as unknown as IncomingMessage
  let status = 200, out = ""
  const res = { writeHead: (s: number) => { status = s; return res }, end: (b: string) => { out = b } } as unknown as ServerResponse
  await handleAdminApi(req, res, wallSettingsTarget(method, WALL_SETTINGS_PREFIX + rest)!, { owner: true })
  return { status, json: JSON.parse(out) }
}

describe("app:agents gate (exact scope)", () => {
  it("a phone with `app` only gets 403 on every verb, with the command, and nothing is written", async () => {
    const p = phone(["app", "app:live"])
    const before = saved()
    for (const [method, rest] of ALL) {
      const r = await p.call(method, M + rest, { id: "x", name: "X" })
      expect(r.status, `${method} ${rest}`).toBe(403)
      expect(r.json).toEqual({ error: "Anis phone may not manage agents.", hint: `On the computer, run: agentx app agents ${p.record.id} on` })
    }
    expect(saved()).toBe(before)
    expect(restart).not.toHaveBeenCalled()
    expect((await p.call("GET", "/api/app/me")).json.agents).toBe(false)
  })

  it("`app:agents` alone, without `app`, does not log in", async () => {
    const p = phone(["app:agents"])
    expect((await p.call("POST", M + "/agents", { id: "x", name: "X" })).status).toBe(401)
    expect(saved()).not.toContain('"x"')
  })

  it("is a valid scope, and app:agentsX is not", () => {
    expect(() => tokens.create({ name: "x", scopes: ["app", "app:agentsx"] })).toThrow(/Invalid scope/)
  })
})

describe("with app:agents: the Hub's handlers, the Hub's refusals", () => {
  it("says on /api/app/me that it may manage agents", async () => {
    expect((await phone(["app", "app:agents"]).call("GET", "/api/app/me")).json.agents).toBe(true)
  })

  it("reads the form's agents, bots and roles, and no secret refs", async () => {
    const r = await phone(["app", "app:agents"]).call("GET", M + "/agents")
    expect(r.status).toBe(200)
    expect(r.json.agents).toEqual([{ id: "lead", name: "Lead", tier: undefined, model: undefined, mentions: ["@lead"], workspace: join(dir, "agents", "lead"), access: "private", systemPrompt: "" }].map((a) => JSON.parse(JSON.stringify(a))))
    expect(r.json.slack).toEqual({ agentBinding: "lead" })
    expect(JSON.stringify(r.json)).not.toContain("SLACK_BOT")
  })

  it("creates, edits, pauses, resumes and removes as the Hub does", async () => {
    const p = phone(["app", "app:agents"])
    expect((await p.call("POST", M + "/agents", { id: "sales", name: "Sales", triggerWords: "@sales", workspace: join(dir, "agents", "sales") })).status).toBe(200)
    expect(JSON.parse(saved()).agents.sales).toMatchObject({ name: "Sales", mentions: ["@sales"] })
    expect((await p.call("PATCH", M + "/agents", { id: "sales", patch: { model: "model-b" } })).status).toBe(200)
    expect(JSON.parse(saved()).agents.sales.model).toBe("model-b")
    setRunningOfForTest(async () => ({ sales: 2 }))
    try {
      // Busy: the Hub's 409, word for word; force removes it.
      expect(await p.call("DELETE", M + "/agents", { id: "sales" })).toEqual({ status: 409, json: { running: 2, error: "@sales has 2 tasks running." } })
      expect((await p.call("DELETE", M + "/agents", { id: "sales", force: true })).status).toBe(200)
    } finally { setRunningOfForTest(null) }
    expect(JSON.parse(saved()).agents.sales).toBeUndefined()
  })

  it("refuses what the Hub refuses, with the same status and words", async () => {
    const p = phone(["app", "app:agents"])
    const cases: Array<[string, string, unknown]> = [
      ["POST", "/agents", { id: "lead", name: "Lead", triggerWords: "@lead" }],
      ["POST", "/agents", { id: "w", name: "W", triggerWords: "@w", personality: "a".repeat(4001) }],
      ["PATCH", "/agents", { id: "nobody", patch: { model: "m" } }],
      ["DELETE", "/agents", { id: "nobody" }],
    ]
    for (const [method, rest, body] of cases) {
      const before = saved()
      const fromPhone = await p.call(method, M + rest, body)
      writeFileSync(join(dir, "agentx.json"), before)
      const fromHub = await hub(method, rest, body)
      expect(fromPhone.status, `${method} ${rest}`).toBeGreaterThanOrEqual(400)
      expect(fromPhone).toEqual(fromHub)
      expect(saved()).toBe(before)
    }
  })

  it("asks this daemon to restart when idle", async () => {
    const r = await phone(["app", "app:agents"]).call("POST", M + "/restart", {})
    expect(r).toEqual({ status: 200, json: { ok: true, restart: "when idle" } })
    expect(restart).toHaveBeenCalledTimes(1)
  })

  it("takes a write as JSON only, and knows no other write", async () => {
    const p = phone(["app", "app:agents"])
    expect((await p.call("POST", M + "/agents", { id: "x", name: "X" }, "text/plain")).status).toBe(415)
    expect((await p.call("POST", M + "/config/raw", { raw: "{}" })).status).toBe(404)
    expect(saved()).not.toContain('"x"')
  })
})

describe("the phone's writes are the Hub's", () => {
  it("each maps to the Wall settings write of the same rest", () => {
    for (const k of APP_AGENT_WRITES) {
      const [method, rest] = k.split(" ")
      expect(appAgentTarget(method, M + rest), k).toBe(wallSettingsTarget(method, WALL_SETTINGS_PREFIX + rest))
      expect(appAgentTarget(method, M + rest), k).not.toBeNull()
    }
    expect(appAgentTarget("POST", M + "/tokens")).toBeNull()
  })
})

describe("agentx app agents <id> on|off", () => {
  it("adds and removes app:agents on a paired phone only", () => {
    const store = new TokenStore(join(dir, "tokens-cli"))
    const { record } = store.create({ name: "Phone", scopes: ["app"] })
    expect(setAgentsControl(store, record.id, "on")).toMatchObject({ ok: true })
    expect(store.list()[0].scopes).toEqual(["app", "app:agents"])
    expect(setAgentsControl(store, record.id, "off")).toMatchObject({ ok: true })
    expect(store.list()[0].scopes).toEqual(["app"])
    expect(setAgentsControl(store, record.id, "maybe")).toMatchObject({ ok: false })
    const { record: other } = store.create({ name: "CI", scopes: ["dashboard:read"] })
    expect(setAgentsControl(store, other.id, "on")).toMatchObject({ ok: false })
  })
})
