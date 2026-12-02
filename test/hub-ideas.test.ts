import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { createServer, type Server } from "http"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import type { AddressInfo } from "net"
import { IDEA_GONE, IDEA_TEXT_MAX, IDEAS_KEEP_DAYS, IDEAS_OPEN_MAX, IdeaStore, type Idea, type StartWork } from "../src/daemon/hub-ideas"
import { APP_IDEAS_SCOPE, handleAppIdeas, handleHubIdeas, ideaHomeLink, ideaRequestText, ideaStartWork, knownProject, knownProjectKeys, type IdeasDeps } from "../src/daemon/hub-ideas-routes"
import { RequestStore } from "../src/requests/store"
import { createProjectRule } from "../src/daemon/projects-mutate"
import Database from "better-sqlite3"
import { TokenStore, type TokenRecord } from "../src/daemon/token-store"
import { setIdeasAccess } from "../src/commands/app"

const root = mkdtempSync(join(tmpdir(), "agentx-ideas-"))
afterAll(() => rmSync(root, { recursive: true, force: true }))
let n = 0
const T0 = Date.parse("2026-11-30T10:00:00Z")

function setup(now: { t: number } = { t: T0 }) {
  const dir = join(root, `case-${n++}`)
  const path = join(dir, "ideas.json")
  return { dir, path, store: new IdeaStore(path, () => now.t), now }
}

function added(store: IdeaStore, text: string): Idea {
  const r = store.add({ text })
  if (!r.ok) throw new Error(r.error)
  return r.idea
}

/** A Start that counts its calls and makes request wp-<n>. */
let seq = 0
function counting(): { work: StartWork; calls: number[] } {
  const calls: number[] = []
  const made = new Set<string>()
  return { calls, get work(): StartWork {
    return { request: `wp-${++seq}`, make: (_idea, id) => { calls.push(1); made.add(id); return { ok: true, request: id, agent: "coder", project: "example/shop" } } }
  } }
}
const fixed = (make: StartWork["make"]): StartWork => ({ request: "wp-1", make })

describe("the ideas file", () => {
  it("has no file and no ideas until the first one", () => {
    const { store } = setup()
    expect(store.read()).toEqual({ ideas: [], revision: 0, damaged: false })
  })
  it("adds an idea, trimmed, open, private to the owner", () => {
    const { store, path } = setup()
    const idea = added(store, "  Ask the CX agent to sum up the week  ")
    expect(idea).toMatchObject({ text: "Ask the CX agent to sum up the week", state: "open" })
    expect(idea.id).toMatch(/^idea_[a-z0-9]{12}$/)
    expect(statSync(path).mode & 0o777).toBe(0o600)
    expect(JSON.parse(readFileSync(path, "utf-8")).revision).toBe(1)
  })
  it("lists newest first", () => {
    const now = { t: T0 }
    const { store } = setup(now)
    added(store, "first")
    now.t += 1000
    added(store, "second")
    expect(store.read().ideas.map((i) => i.text)).toEqual(["second", "first"])
  })
  it("refuses an empty or too long idea", () => {
    const { store } = setup()
    expect(store.add({ text: "   " })).toMatchObject({ ok: false, status: 400 })
    expect(store.add({ text: "x".repeat(IDEA_TEXT_MAX + 1) })).toMatchObject({ ok: false, status: 400 })
    expect(store.add({ text: "x".repeat(IDEA_TEXT_MAX) }).ok).toBe(true)
  })
  it("stops at the open limit and counts only open ideas", () => {
    const { store, path, dir } = setup()
    mkdirSync(dir, { recursive: true })
    const at = new Date(T0).toISOString()
    const ideas = Array.from({ length: IDEAS_OPEN_MAX }, (_, i) => ({ id: `idea_${String(i).padStart(12, "0")}`, text: `i${i}`, createdAt: at, updatedAt: at, state: "open" }))
    writeFileSync(path, JSON.stringify({ version: 1, revision: 3, ideas }))
    expect(store.add({ text: "one more" })).toMatchObject({ ok: false, status: 409 })
    expect(store.update(ideas[0].id, { state: "dropped" }).ok).toBe(true)
    expect(store.add({ text: "one more" }).ok).toBe(true)
  })
  it("refuses every change to a file it can't read, and leaves it alone", () => {
    const { store, path, dir } = setup()
    mkdirSync(dir, { recursive: true })
    writeFileSync(path, "{ not json")
    expect(store.read()).toMatchObject({ ideas: [], damaged: true })
    expect(store.add({ text: "x" })).toMatchObject({ ok: false, status: 409 })
    expect(readFileSync(path, "utf-8")).toBe("{ not json")
  })
})

describe("changing an idea", () => {
  it("edits the words only at the revision they were read at", () => {
    const { store } = setup()
    const idea = added(store, "draft")
    expect(store.update(idea.id, { text: "better" })).toMatchObject({ ok: false, status: 400 })
    expect(store.update(idea.id, { text: "better", revision: 0 })).toMatchObject({ ok: false, status: 409 })
    expect(store.update(idea.id, { text: "better", revision: 1 })).toMatchObject({ ok: true, revision: 2, idea: { text: "better" } })
  })
  it("marks done, drops and opens again; refuses another state", () => {
    const { store } = setup()
    const idea = added(store, "x")
    expect(store.update(idea.id, { state: "dropped" })).toMatchObject({ ok: true, idea: { state: "dropped" } })
    expect(store.update(idea.id, { state: "open" })).toMatchObject({ ok: true, idea: { state: "open" } })
    expect(store.update(idea.id, { state: "started" })).toMatchObject({ ok: false, status: 400 })
  })
  it("says an unknown idea is no longer in the inbox", () => {
    const { store } = setup()
    expect(store.update("idea_000000000000", { state: "done" })).toEqual({ ok: false, status: 404, error: IDEA_GONE })
  })
})

describe("Start (C4: once)", () => {
  it("makes one request and marks the idea done", () => {
    const { store } = setup()
    const idea = added(store, "Write the onboarding mail")
    const c = counting()
    const work = c.work
    const r = store.start(idea.id, work)
    expect(r).toMatchObject({ ok: true, existing: false, idea: { state: "done", request: work.request, agent: "coder", project: "example/shop" } })
    expect(c.calls.length).toBe(1)
  })
  it("gives a second Start the request it already made, without a new one", () => {
    const { store } = setup()
    const idea = added(store, "x")
    const c = counting()
    const first = c.work
    store.start(idea.id, first)
    const before = store.read().revision
    expect(store.start(idea.id, c.work)).toMatchObject({ ok: true, existing: true, idea: { request: first.request } })
    expect(c.calls.length).toBe(1)
    expect(store.read().revision).toBe(before)
  })
  it("runs the request under the file's lock", () => {
    const { store, path } = setup()
    const idea = added(store, "x")
    let locked = false
    store.start(idea.id, fixed((_i, id) => {
      try { statSync(`${path}.lock`); locked = true } catch { locked = false }
      return { ok: true, request: id, agent: "coder" }
    }))
    expect(locked).toBe(true)
  })
  it("keeps the idea open when the request can't be made", () => {
    const { store } = setup()
    const idea = added(store, "x")
    expect(store.start(idea.id, fixed(() => ({ ok: false, status: 409, error: "Requests are off" })))).toMatchObject({ ok: false, status: 409 })
    expect(store.get(idea.id)).toMatchObject({ state: "open" })
    expect(store.get(idea.id)?.request).toBeUndefined()
  })
  it("won't start a dropped idea, or reopen or reword one that is work", () => {
    const { store } = setup()
    const a = added(store, "a")
    store.update(a.id, { state: "dropped" })
    expect(store.start(a.id, counting().work)).toMatchObject({ ok: false, status: 409 })
    const b = added(store, "b")
    store.start(b.id, counting().work)
    expect(store.update(b.id, { state: "open" })).toMatchObject({ ok: false, status: 409 })
    expect(store.update(b.id, { text: "c", revision: store.read().revision })).toMatchObject({ ok: false, status: 409 })
  })
})

describe("old ideas (C3: links stay valid)", () => {
  it("removes done and dropped ideas after the keep time, but never one that is work", () => {
    const now = { t: T0 }
    const { store } = setup(now)
    const open = added(store, "open")
    const dropped = added(store, "dropped")
    const started = added(store, "started")
    store.update(dropped.id, { state: "dropped" })
    store.start(started.id, counting().work)
    now.t += (IDEAS_KEEP_DAYS + 1) * 86_400_000
    added(store, "a write, so old ones go")
    const ids = store.read().ideas.map((i) => i.id)
    expect(ids).toContain(open.id)
    expect(ids).toContain(started.id)
    expect(ids).not.toContain(dropped.id)
  })
})

describe("the request text", () => {
  it("adds the owner's Done when line last, only when written", () => {
    expect(ideaRequestText("Do it", "")).toBe("Do it")
    expect(ideaRequestText("Do it", "the PR is merged")).toBe("Do it\n\nDone when: the PR is merged")
    expect(ideaHomeLink("idea_abc12345")).toBe("/hub#idea=idea_abc12345")
  })
})

// --- Over HTTP: the Hub's routes and the phone's (C2) ---

const servers: Server[] = []
let hub = ""
let phone = ""
const phoneRec = (scopes: string[]): TokenRecord => ({ id: "tok_phone", name: "Pixel", scopes, createdAt: "2026-11-30T00:00:00Z" } as TokenRecord)
let phoneScopes = ["app"]
let deps: IdeasDeps

async function serve(handler: (req: any, res: any) => Promise<boolean>): Promise<string> {
  const s = createServer((req, res) => {
    const path = new URL(req.url ?? "/", "http://x").pathname
    void handler(req, res).then((done) => { if (!done) { res.writeHead(404); res.end() } })
    void path
  })
  servers.push(s)
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", () => r()))
  return `http://127.0.0.1:${(s.address() as AddressInfo).port}`
}

beforeAll(async () => {
  const { store } = setup()
  const c = counting()
  deps = {
    store,
    start: (body) => (typeof body.agent === "string" && body.agent ? c.work : { error: "Choose the agent that does it." }),
    choices: () => ({ agents: [{ id: "coder", name: "Coder" }], projects: ["example/shop"] }),
  }
  hub = await serve((req, res) => handleHubIdeas(req, res, new URL(req.url, "http://x").pathname, req.method, deps))
  phone = await serve((req, res) => handleAppIdeas(req, res, new URL(req.url, "http://x").pathname, req.method, phoneRec(phoneScopes), deps))
})
afterAll(async () => {
  for (const s of servers) { s.closeAllConnections?.(); await new Promise<void>((r) => s.close(() => r())) }
})

const post = (base: string, path: string, body: unknown, type = "application/json") =>
  fetch(base + path, { method: "POST", headers: { "Content-Type": type }, body: JSON.stringify(body) })

describe("the routes", () => {
  it("adds, lists, reads one and starts on the Hub", async () => {
    const add = await post(hub, "/api/admin/wall/ideas", { text: "Weekly CX summary" })
    expect(add.status).toBe(200)
    const { idea } = await add.json()
    const list = await (await fetch(`${hub}/api/admin/wall/ideas`)).json()
    expect(list.ideas.map((i: Idea) => i.id)).toContain(idea.id)
    expect(list.limits).toMatchObject({ text: IDEA_TEXT_MAX, open: IDEAS_OPEN_MAX })
    expect((await fetch(`${hub}/api/admin/wall/ideas/${idea.id}`)).status).toBe(200)
    expect((await post(hub, `/api/admin/wall/ideas/${idea.id}/start`, {})).status).toBe(400)
    const first = await (await post(hub, `/api/admin/wall/ideas/${idea.id}/start`, { agent: "coder" })).json()
    const again = await (await post(hub, `/api/admin/wall/ideas/${idea.id}/start`, { agent: "coder" })).json()
    expect(first).toMatchObject({ ok: true, existing: false })
    expect(again).toMatchObject({ ok: true, existing: true, request: first.request })
  })
  it("says plainly when an idea is no longer in the inbox (C3)", async () => {
    for (const id of ["idea_000000000000", "not-an-id"]) {
      const r = await fetch(`${hub}/api/admin/wall/ideas/${id}`)
      expect(r.status).toBe(404)
      expect((await r.json()).error).toBe(IDEA_GONE)
    }
  })
  it("lists what Start can pick, for the owner and an allowed phone", async () => {
    expect(await (await fetch(`${hub}/api/admin/wall/ideas/choices`)).json()).toEqual({ agents: [{ id: "coder", name: "Coder" }], projects: ["example/shop"] })
    expect((await post(hub, "/api/admin/wall/ideas/choices", {})).status).toBe(405)
    phoneScopes = ["app"]
    expect((await fetch(`${phone}/api/app/ideas/choices`)).status).toBe(403)
    phoneScopes = ["app", APP_IDEAS_SCOPE]
    expect((await fetch(`${phone}/api/app/ideas/choices`)).status).toBe(200)
  })
  it("takes a JSON body only", async () => {
    expect((await post(hub, "/api/admin/wall/ideas", { text: "x" }, "text/plain")).status).toBe(415)
  })
  it("gives a phone without app:ideas 403 on every verb (C2)", async () => {
    phoneScopes = ["app"]
    const r = await fetch(`${phone}/api/app/ideas`)
    expect(r.status).toBe(403)
    expect((await r.json()).hint).toBe("On the computer, run: agentx app ideas tok_phone on")
    expect((await post(phone, "/api/app/ideas", { text: "x" })).status).toBe(403)
    expect((await post(phone, "/api/app/ideas/idea_000000000000/start", { agent: "coder" })).status).toBe(403)
    phoneScopes = ["app", "app:agents", "app:live"]
    expect((await fetch(`${phone}/api/app/ideas`)).status).toBe(403)
  })
  it("lets a phone with app:ideas use the same inbox", async () => {
    phoneScopes = ["app", APP_IDEAS_SCOPE]
    const add = await post(phone, "/api/app/ideas", { text: "From the phone" })
    expect(add.status).toBe(200)
    const { idea } = await add.json()
    const list = await (await fetch(`${hub}/api/admin/wall/ideas`)).json()
    expect(list.ideas.map((i: Idea) => i.id)).toContain(idea.id)
  })
})

// --- N1 and N2 (#2156 PR 2): a known project only; one request, even when
// the ideas file can't be written ---

function startSetup() {
  const dir = join(root, `start-${n++}`)
  mkdirSync(dir, { recursive: true })
  const configPath = join(dir, "agentx.json")
  writeFileSync(configPath, JSON.stringify({ agents: { coder: { name: "Coder" } }, requests: { enabled: true } }))
  const db = new Database(join(dir, "db.sqlite"))
  const requests = new RequestStore(db)
  const count = () => (db.prepare("SELECT COUNT(*) AS n FROM requests").get() as { n: number }).n
  return { dir, configPath, db, requests, count }
}

describe("Start takes a project this computer knows (N1)", () => {
  it("knows the project rules, the Hub's projects and the open requests' projects", () => {
    const { dir, configPath, db } = startSetup()
    createProjectRule({ projectKey: "example/shop", cwd: dir, kind: "other" })
    const keys = knownProjectKeys(dir, configPath, () => [{ name: "Garden" }, { name: 3 }])
    expect(keys).toEqual(["example/shop", "Garden"].sort((a, b) => a.localeCompare(b)))
    expect(knownProject("EXAMPLE/shop", keys)).toBe("example/shop")
    expect(knownProject("example/other", keys)).toBeNull()
    db.close()
  })
  it("refuses an unknown project key with a clear message, before any request", () => {
    const { dir, configPath, db, requests, count } = startSetup()
    const start = ideaStartWork({ root: dir, configPath, requests }, () => T0, () => ["example/shop"])
    const refused = start({ agent: "coder", project: "example/nope" })
    expect(refused).toEqual({ error: '"example/nope" is not a project on this computer. Pick one from the list, or add it on the Projects page first.' })
    const store = new IdeaStore(join(dir, "ideas.json"), () => T0)
    const idea = added(store, "Price list for the shop")
    const work = start({ agent: "coder", project: "Example/Shop" })
    if ("error" in work) throw new Error(work.error)
    const r = store.start(idea.id, work)
    expect(r).toMatchObject({ ok: true, idea: { project: "example/shop" } })
    expect(requests.get(r.ok ? r.idea.request! : "")?.project).toBe("example/shop")
    expect(count()).toBe(1)
    db.close()
  })
})

describe("Start when the ideas file can't be written (N2)", () => {
  /** A writer that fails on the listed calls (1-based). */
  function flaky(fail: number[]) {
    let calls = 0
    return (path: string, file: unknown) => {
      calls += 1
      if (fail.includes(calls)) throw new Error("disk full")
      writeFileSync(path, JSON.stringify(file))
    }
  }
  it("makes no request when the request's id can't be recorded first", () => {
    const { dir, configPath, db, requests, count } = startSetup()
    const store = new IdeaStore(join(dir, "ideas.json"), () => T0, flaky([2]))
    const idea = added(store, "Write the welcome mail")
    const work = ideaStartWork({ root: dir, configPath, requests }, () => T0, () => [])({ agent: "coder" })
    if ("error" in work) throw new Error(work.error)
    expect(store.start(idea.id, work)).toMatchObject({ ok: false, status: 503 })
    expect(count()).toBe(0)
    expect(store.get(idea.id)).toMatchObject({ state: "open" })
    expect(store.get(idea.id)?.request).toBeUndefined()
    db.close()
  })
  it("leaves no orphan and makes no second request when the last write fails", () => {
    const { dir, configPath, db, requests, count } = startSetup()
    const path = join(dir, "ideas.json")
    const store = new IdeaStore(path, () => T0, flaky([3]))
    const idea = added(store, "Write the welcome mail")
    const start = ideaStartWork({ root: dir, configPath, requests }, () => T0, () => [])
    const first = start({ agent: "coder" })
    if ("error" in first) throw new Error(first.error)
    expect(store.start(idea.id, first)).toMatchObject({ ok: false, status: 503 })
    // The request exists, and the idea names it: not an orphan.
    expect(count()).toBe(1)
    const pending = store.get(idea.id)!
    expect(pending.request).toBe(first.request)
    expect(requests.get(first.request)?.home).toMatchObject({ kind: "idea", link: ideaHomeLink(idea.id) })
    // It can't be edited or dropped half way.
    expect(store.update(idea.id, { state: "dropped" })).toMatchObject({ ok: false, status: 409 })
    // Start again (a new id offered): the same request, done, still one.
    const again = start({ agent: "coder" })
    if ("error" in again) throw new Error(again.error)
    expect(again.request).not.toBe(first.request)
    expect(store.start(idea.id, again)).toMatchObject({ ok: true, idea: { state: "done", request: first.request, agent: "coder" } })
    expect(count()).toBe(1)
    db.close()
  })
})

describe("agentx app ideas <id> on|off", () => {
  it("adds and removes the exact scope", () => {
    const tokens = new TokenStore(join(root, `tokens-${n++}`))
    const { record } = tokens.create({ name: "Pixel", scopes: ["app"] })
    expect(setIdeasAccess(tokens, record.id, "on").ok).toBe(true)
    expect(tokens.list().find((r) => r.id === record.id)?.scopes).toContain("app:ideas")
    expect(setIdeasAccess(tokens, record.id, "off").ok).toBe(true)
    expect(tokens.list().find((r) => r.id === record.id)?.scopes).not.toContain("app:ideas")
    expect(setIdeasAccess(tokens, record.id, "maybe").ok).toBe(false)
    expect(setIdeasAccess(tokens, "tok_nope", "on").ok).toBe(false)
  })
})
