import { describe, it, expect, beforeEach, afterEach } from "vitest"
import { mkdtempSync, rmSync } from "fs"
import { tmpdir } from "os"
import path from "path"
import Database from "better-sqlite3"
import { RequestStore } from "../src/requests/store"
import { RequestTracker, type RequestSettings } from "../src/requests/tracker"
import { handleRequestsApi } from "../src/requests/daemon-api"
import { normalizeProject, projectOf, projectsNamed, setKnownProjects } from "../src/requests/project"
import { handleRequestsPanel, REQUESTS_PANEL_PREFIX } from "../src/daemon/requests-panel"
import { runRequestTool } from "../src/requests/tool"

// Each request names its project, or none (#2587).

const settings: RequestSettings = { enabled: true, channels: [], from: ["telegram:4242"], staleAfterHours: 24, retentionDays: 90 }
const KNOWN = [{ project: "acme/shop", displayName: "Acme Shop" }, { project: "example-org/storefront" }, { project: "ops" }]

let tmp: string
let db: Database.Database
let store: RequestStore
let tracker: RequestTracker
let now: number

beforeEach(() => {
  tmp = mkdtempSync(path.join(tmpdir(), "agentx-requests-project-"))
  db = new Database(path.join(tmp, "db.sqlite"))
  store = new RequestStore(db)
  tracker = new RequestTracker(store, () => settings, () => {}, () => 5_000)
  now = 6_000
  setKnownProjects(() => KNOWN)
})
afterEach(() => {
  setKnownProjects(() => [])
  db.close()
  rmSync(tmp, { recursive: true, force: true })
})

const api = (method: string, p: string, body?: Record<string, unknown>, taskId = "t1", query?: string) =>
  handleRequestsApi(method, p, body, {
    store, tracker, enabled: true, hasAgent: (id) => id === "coder" || id === "ops", now,
    query: new URLSearchParams(query ?? ""),
    runningTurn: (agentId, pr) => ((agentId === "coder" || agentId === "ops") && pr.taskId === taskId ? { channel: "telegram", chatId: `chat-${taskId}` } : null),
  }, { taskId })

function turn(taskId: string, text: string, channel = "telegram", chatId = `chat-${taskId}`) {
  tracker.taskStarted({
    agentId: "coder", channel, chatId, taskId, messagePreview: text, fullMessage: text,
    at: "", humanRoot: true, operator: true, sender: { id: "4242" },
  } as any)
  // Open it, as an accept would.
  db.prepare("UPDATE requests SET state = 'in_progress' WHERE id = ?").run(`req-${taskId}`)
  return `req-${taskId}`
}

describe("projectOf", () => {
  const of = (text: string, channel = "telegram", chatId = "c") => projectOf({ channel, chatId, text }, KNOWN)

  it("is No project (null) when nothing names one", () => {
    expect(of("please fix the login page")).toBeNull()
  })
  it("takes the forge chat a request came from", () => {
    expect(of("anything", "gitlab", "acme/portal:issue:12")).toBe("acme/portal")
    expect(of("anything", "github", "anis-marrouchi/agentx:pull:7")).toBe("anis-marrouchi/agentx")
  })
  it("takes one forge reference or address in the words", () => {
    expect(of("look at acme/shop#24 today")).toBe("acme/shop")
    expect(of("see https://gitlab.example.com/group/sub/proj/-/merge_requests/3")).toBe("group/sub/proj")
    expect(of("see https://github.com/anis-marrouchi/agentx/issues/2587")).toBe("anis-marrouchi/agentx")
    // A known key in another case is that project.
    expect(of("ACME/SHOP#1")).toBe("acme/shop")
  })
  it("is not clear with two different references", () => {
    expect(of("acme/shop#1 and acme/portal#2")).toBeNull()
  })
  it("takes one known project's key or name in the words", () => {
    expect(of("the storefront hero is off")).toBe("example-org/storefront")
    expect(of("something for Acme Shop")).toBe("acme/shop")
    expect(of("call ops about it")).toBe("ops")
    expect(of("shop and storefront both")).toBeNull()
  })
})

describe("normalizeProject", () => {
  it("reads none, empty and No project as null, and refuses spaces", () => {
    expect(normalizeProject("none")).toBeNull()
    expect(normalizeProject("")).toBeNull()
    expect(normalizeProject("No project")).toBeNull()
    expect(normalizeProject(" acme/portal ")).toBe("acme/portal")
    expect(normalizeProject("two words")).toEqual({ error: expect.any(String) })
    expect(normalizeProject(3)).toEqual({ error: expect.any(String) })
  })
})

describe("requests and their project", () => {
  it("default: a new request with no project named has none", () => {
    const id = turn("t1", "fix the login page")
    expect(store.get(id)!.project).toBeNull()
  })

  it("is filled at creation when the words name one", () => {
    const id = turn("t1", "acme/shop#24: the swimlane is cut")
    expect(store.get(id)!.project).toBe("acme/shop")
  })

  it("a promise takes its project from its home address", () => {
    store.addPromise({
      id: "p1", channel: "telegram", chatId: "c", agentId: "coder", text: "draft MR", owedTo: "owner",
      home: { kind: "issue", link: "https://gitlab.example.com/acme/portal/-/issues/697" }, now,
    })
    expect(store.get("p1")!.project).toBe("acme/portal")
  })

  it("an agent moves it with the project action, and back to none", () => {
    const id = turn("t1", "fix the login page")
    let r = api("POST", "/requests", { action: "project", agentId: "coder", project: "ops" })
    expect(r.status).toBe(200)
    expect(store.get(id)!.project).toBe("ops")
    // Another agent may move it too, given the id.
    r = api("POST", "/requests", { action: "project", agentId: "ops", id, project: "none" }, "t1")
    expect(r.status).toBe(200)
    expect(store.get(id)!.project).toBeNull()
  })

  it("the project action needs project and refuses a bad key", () => {
    turn("t1", "x")
    expect(api("POST", "/requests", { action: "project", agentId: "coder" }).status).toBe(400)
    expect(api("POST", "/requests", { action: "project", agentId: "coder", project: "two words" }).status).toBe(400)
  })

  it("through agentx_request, a missing project gets the 400 and leaves the project as it was", async () => {
    const id = turn("t1", "acme/shop#3 fix the cart")
    const sent: any[] = []
    const fetch = (async (_url: string, init: any) => {
      const body = JSON.parse(init.body)
      sent.push(body)
      const r = api("POST", "/requests", body)
      return new Response(JSON.stringify(r.body), { status: r.status })
    }) as any
    const text = await runRequestTool({ action: "project", callerAgentId: "coder" }, { daemonUrl: "http://daemon.test", fetch })
    expect("project" in sent[0]).toBe(false)
    expect(text).toMatch(/^Error: project needs project/)
    expect(store.get(id)!.project).toBe("acme/shop")
    // Given, it is sent as is, "none" included.
    await runRequestTool({ action: "project", callerAgentId: "coder", project: "none" }, { daemonUrl: "http://daemon.test", fetch })
    expect(sent[1].project).toBe("none")
    expect(store.get(id)!.project).toBeNull()
  })

  it("a job row is not a request: the project action gives 404 and changes nothing", () => {
    db.prepare(
      `INSERT INTO requests (id, state, channel, chat_id, agent_id, text, created_at, updated_at)
       VALUES ('job-1', 'job', 'schedule', 'c', 'coder', 'nightly sweep', 1, 1)`,
    ).run()
    const r = api("POST", "/requests", { action: "project", agentId: "coder", id: "job-1", project: "ops" })
    expect(r.status).toBe(404)
    expect((r.body as any).error).toBe('no request "job-1"')
    expect((db.prepare("SELECT project FROM requests WHERE id = 'job-1'").get() as any).project).toBeNull()
  })

  it("the owner moves it from the dashboard", async () => {
    const id = turn("t1", "fix the login page")
    const ctx = { root: tmp, requests: store } as any
    let r = await handleRequestsPanel("POST", `${REQUESTS_PANEL_PREFIX}/project`, { id, project: "acme/portal" }, ctx)
    expect(r.status).toBe(200)
    expect(store.get(id)!.project).toBe("acme/portal")
    r = await handleRequestsPanel("POST", `${REQUESTS_PANEL_PREFIX}/project`, { id, project: null }, ctx)
    expect(r.status).toBe(200)
    expect(store.get(id)!.project).toBeNull()
    r = await handleRequestsPanel("POST", `${REQUESTS_PANEL_PREFIX}/project`, { id: "nope", project: "x" }, ctx)
    expect(r.status).toBe(404)
  })

  it("filters by project and counts each, none included", () => {
    turn("t1", "acme/shop#1 a")
    turn("t2", "acme/shop#2 b")
    turn("t3", "ops c")
    turn("t4", "plain d")
    const byShop = api("GET", "/requests", undefined, "t1", "project=acme/shop").body as any
    expect(byShop.items.map((r: any) => r.id)).toEqual(["req-t1", "req-t2"])
    const none = api("GET", "/requests", undefined, "t1", "project=none").body as any
    expect(none.items.map((r: any) => r.id)).toEqual(["req-t4"])
    const counts = (api("GET", "/requests/projects").body as any).projects
    expect(counts).toEqual([
      { project: "acme/shop", count: 2 },
      { project: null, count: 1 },
      { project: "ops", count: 1 },
    ])
  })
})

describe("every project a text names (#3727)", () => {
  it("counts one project written in two letter cases once", () => {
    expect(projectsNamed("Acme/Shop#4 then acme/shop#5")).toHaveLength(1)
  })

  it("gives both when the text names two, and none when it names none", () => {
    expect(projectsNamed("acme/shop#4 and example-org/storefront#5").sort()).toEqual(["acme/shop", "example-org/storefront"])
    expect(projectsNamed("nothing to see")).toEqual([])
  })
})
