import { describe, it, expect, beforeEach, afterEach } from "vitest"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { EventEmitter } from "events"
import { ensureDaemon, handleSetupFlowApi, type DaemonState, type SetupApiDeps } from "../src/daemon/setup-flow-api"
import { runWizard, wizardState } from "../src/daemon/setup-wizard"
import { firstAgentPayload, startOpenUrl } from "../src/commands/start-plan"
import { renderSetupPage, FIRST_TASK, SETTINGS_AGENTS_HREF, firstTaskWait, testWait } from "../src/daemon/ui/pages/setup"
import { readDotenv } from "../src/utils/dotenv"
import { isLocalDaemon, sameNode } from "../src/daemon/setup-flow-daemon"
import { HUB_PATH } from "../src/daemon/ui/hub-name"

// The guided first run over HTTP (#2143): model account, first agent,
// first task answered, each error a plain sentence. The daemon and the
// model are fakes; the config and .env writes are real, in a temp folder.

let dir: string
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "agentx-setup-api-")) })
afterEach(() => { rmSync(dir, { recursive: true, force: true }) })

function fakeRes() {
  const res: any = { status: 0, body: null as any }
  res.writeHead = (s: number) => { res.status = s; return res }
  res.end = (b: string) => { res.body = JSON.parse(b) }
  return res
}
function fakeReq(method: string, headers: Record<string, string> = { "x-requested-with": "agentx-board" }): any {
  const r: any = new EventEmitter()
  r.method = method
  r.headers = headers
  return r
}

interface Fake {
  state: DaemonState
  loaded: string[]
  restartRequired: string[]
  calls: string[]
  thread: any[]
  startOk: boolean
}

function makeDeps(f: Fake, body: () => any, over: Partial<SetupApiDeps> = {}): SetupApiDeps {
  return {
    dir, env: {}, hasBinary: (b) => b === "claude", cliLoggedIn: () => true,
    testCall: async () => ({ ok: true }),
    readBody: async () => body(),
    daemon: {
      url: "http://127.0.0.1:18800",
      probe: async () => f.state,
      hasAgent: async (id) => f.loaded.includes(id),
      start: async () => { f.calls.push("start"); if (f.startOk) { f.state = "ours"; f.loaded = Object.keys(JSON.parse(readFileSync(join(dir, "agentx.json"), "utf-8")).agents) } return f.startOk },
      reload: async () => { f.calls.push("reload"); return { restartRequired: f.restartRequired } },
      restart: async () => { f.calls.push("restart"); f.loaded = Object.keys(JSON.parse(readFileSync(join(dir, "agentx.json"), "utf-8")).agents); return true },
    },
    assistant: async (method, path, b) => {
      f.calls.push(`${method} ${path}`)
      if (method === "POST") return { status: 200, body: { threadId: "t1", pending: true, sent: b } }
      return { status: 200, body: { messages: f.thread } }
    },
    ...over,
  }
}

async function call(deps: SetupApiDeps, method: string, path: string, headers?: Record<string, string>) {
  const res = fakeRes()
  const handled = await handleSetupFlowApi(fakeReq(method, headers), res, new URL(path, "http://x"), deps)
  return { handled, ...res }
}

describe("setup API: from nothing to a first answer", () => {
  it("connects, creates the agent, starts the daemon, sends the task and reads the answer", async () => {
    const f: Fake = { state: "down", loaded: [], restartRequired: [], calls: [], thread: [], startOk: true }
    let body: any = {}
    const deps = makeDeps(f, () => body)

    let r = await call(deps, "GET", "/api/setup/state")
    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ model: { ready: true, engine: "claude-code" }, agent: null, daemon: false, hubChat: `${HUB_PATH}#chat=open` })

    body = { name: "Assistant", workspace: "" }
    r = await call(deps, "POST", "/api/setup/agent")
    expect(r.status).toBe(200)
    expect(r.body).toMatchObject({ created: true, agent: { id: "assistant" }, daemon: "started" })
    expect(f.calls).toEqual(["start"])

    body = { message: FIRST_TASK }
    r = await call(deps, "POST", "/api/setup/first-task")
    expect(r.body).toMatchObject({ threadId: "t1", node: "http://127.0.0.1:18800", agent: "assistant" })
    expect(f.calls).toContain("POST /api/assistant")

    f.thread = [{ role: "user", content: FIRST_TASK, status: "done" }, { role: "assistant", status: "pending", taskId: "task-9" }]
    r = await call(deps, "GET", "/api/setup/first-task?thread=t1")
    expect(r.body).toEqual({ status: "pending", taskId: "task-9" })

    f.thread[1] = { role: "assistant", status: "done", content: "Hello! I can help." }
    r = await call(deps, "GET", "/api/setup/first-task?thread=t1")
    expect(r.body).toEqual({ status: "done", answer: "Hello! I can help." })
  })

  it("a fresh install is written with the simple Hub layout; adding an agent later leaves the layout alone (#2466)", () => {
    runWizard(firstAgentPayload("box", true), dir)
    const cfg = JSON.parse(readFileSync(join(dir, "agentx.json"), "utf-8"))
    expect(cfg.dashboard.hub).toEqual({ layout: "simple" })
    // An existing install with no key: the wizard adds an agent, not a layout.
    cfg.dashboard.hub = {}
    writeFileSync(join(dir, "agentx.json"), JSON.stringify(cfg))
    runWizard({ ...firstAgentPayload("box", true), agent: { ...firstAgentPayload("box", true).agent, id: "second", name: "Second" } }, dir)
    expect(JSON.parse(readFileSync(join(dir, "agentx.json"), "utf-8")).dashboard.hub).toEqual({})
  })

  it("shows a failed run as a plain sentence, not the raw error", async () => {
    runWizard(firstAgentPayload("box", true), dir)
    const f: Fake = { state: "ours", loaded: ["assistant"], restartRequired: [], calls: [], thread: [], startOk: true }
    const deps = makeDeps(f, () => ({}))
    f.thread = [{ role: "assistant", status: "error", content: "Error: Credit balance is too low\n    at x (y.js:1:1)" }]
    const r = await call(deps, "GET", "/api/setup/first-task?thread=t1")
    expect(r.body.status).toBe("error")
    expect(r.body.error).toMatch(/no credits left/)
    expect(r.body.error).not.toContain("y.js")
  })

  it("saves a pasted key to .env and the running daemon picks it up", async () => {
    runWizard(firstAgentPayload("box", false), dir)
    const f: Fake = { state: "ours", loaded: ["assistant"], restartRequired: [], calls: [], thread: [], startOk: true }
    const deps = makeDeps(f, () => ({ key: "sk-ant-123" }), { hasBinary: () => false })
    let r = await call(deps, "GET", "/api/setup/state")
    expect(r.body.model).toMatchObject({ ready: false, keyVar: "ANTHROPIC_API_KEY" })
    r = await call(deps, "POST", "/api/setup/model-key")
    expect(r.status).toBe(200)
    expect(r.body.model.ready).toBe(true)
    expect(JSON.stringify(r.body)).not.toContain("sk-ant-123")
    expect(readDotenv(join(dir, ".env")).ANTHROPIC_API_KEY).toBe("sk-ant-123")
    expect(f.calls).toEqual(["reload"])
  })

  it("switches the agent to a ready account and restarts the daemon when the reload can't apply it", async () => {
    runWizard(firstAgentPayload("box", true), dir)
    writeFileSync(join(dir, ".env"), "ANTHROPIC_API_KEY=sk-ant-x\n")
    const f: Fake = { state: "ours", loaded: ["assistant"], restartRequired: ["agents(tier)"], calls: [], thread: [], startOk: true }
    const deps = makeDeps(f, () => ({ engine: "api-key" }), { cliLoggedIn: () => false })
    const r = await call(deps, "POST", "/api/setup/engine")
    expect(r.status).toBe(200)
    expect(r.body.model.ready).toBe(true)
    expect(f.calls).toEqual(["reload", "restart"])
    expect(JSON.parse(readFileSync(join(dir, "agentx.json"), "utf-8")).agents.assistant.tier).toBe("orchestrator")
  })

  it("refuses an engine that is not the one offered", async () => {
    runWizard(firstAgentPayload("box", true), dir)
    const f: Fake = { state: "ours", loaded: ["assistant"], restartRequired: [], calls: [], thread: [], startOk: true }
    const r = await call(makeDeps(f, () => ({ engine: "codex-cli" })), "POST", "/api/setup/engine")
    expect(r.status).toBe(409)
    expect(r.body.error).toMatch(/not ready on this computer/)
  })
})

describe("setup API: guards and errors", () => {
  const fresh = (): Fake => ({ state: "down", loaded: [], restartRequired: [], calls: [], thread: [], startOk: true })

  it("refuses a write without the board's header, so another site can't drive it", async () => {
    const f = fresh()
    const r = await call(makeDeps(f, () => ({ name: "A" })), "POST", "/api/setup/agent", {})
    expect(r.status).toBe(400)
    expect(f.calls).toEqual([])
    expect(wizardState(dir).configExists).toBe(false)
  })

  it("asks for each step in order, in plain words", async () => {
    const f = fresh()
    let r = await call(makeDeps(f, () => ({ message: "hi" })), "POST", "/api/setup/first-task")
    expect(r).toMatchObject({ status: 409, body: { error: "Create your agent first (step 2)." } })
    r = await call(makeDeps(f, () => ({ name: "A" }), { hasBinary: () => false }), "POST", "/api/setup/agent")
    expect(r.status).toBe(409)
    expect(r.body.error).toMatch(/Connect a model account first/)
    runWizard(firstAgentPayload("box", true), dir)
    r = await call(makeDeps({ ...f, state: "ours", loaded: ["assistant"] }, () => ({ message: "  " })), "POST", "/api/setup/first-task")
    expect(r.body.error).toBe("Type a task for your agent first.")
  })

  it("says a port taken by another install before it writes any config", async () => {
    const f = { ...fresh(), state: "other-agentx" as DaemonState }
    const r = await call(makeDeps(f, () => ({ name: "A" })), "POST", "/api/setup/agent")
    expect(r.status).toBe(409)
    expect(r.body.error).toMatch(/Port 18800 is used by another AgentX install/)
    expect(wizardState(dir).configExists).toBe(false)
    expect(f.calls).toEqual([])
  })

  it("says when the daemon would not start, and where its log is", async () => {
    const f = { ...fresh(), startOk: false }
    const r = await call(makeDeps(f, () => ({ name: "A" })), "POST", "/api/setup/agent")
    expect(r.status).toBe(504)
    expect(r.body.error).toContain(join(dir, ".agentx", "daemon.log"))
  })

  it("answers 405 for a known step with the wrong verb, and leaves other paths alone", async () => {
    const deps = makeDeps(fresh(), () => ({}))
    expect((await call(deps, "GET", "/api/setup/agent")).status).toBe(405)
    expect((await call(deps, "POST", "/api/setup/start-daemon")).handled).toBe(false)
  })
})

describe("ensureDaemon", () => {
  const deps = (f: Fake) => makeDeps(f, () => ({}))
  it("names a port held by another install or program", async () => {
    await expect(ensureDaemon(deps({ state: "other-agentx", loaded: [], restartRequired: [], calls: [], thread: [], startOk: true }), { reload: false }))
      .rejects.toThrow(/another AgentX install.*--port 18810/)
    await expect(ensureDaemon(deps({ state: "other", loaded: [], restartRequired: [], calls: [], thread: [], startOk: true }), { reload: false }))
      .rejects.toThrow(/another program/)
  })

  it("restarts a running daemon that has not loaded a new agent (a reload can't add one)", async () => {
    runWizard(firstAgentPayload("box", true), dir)
    const f: Fake = { state: "ours", loaded: [], restartRequired: [], calls: [], thread: [], startOk: true }
    expect(await ensureDaemon(deps(f), { reload: true, agentId: "assistant" })).toBe("restarted")
    expect(f.calls).toEqual(["reload", "restart"])
    expect(await ensureDaemon(deps(f), { reload: false, agentId: "assistant" })).toBe("running")
  })

  it("takes a daemon for this folder's only when both name the same node", () => {
    expect(sameNode({ node: { id: "box" } }, { node: { id: "box" } })).toBe(true)
    // No config yet, or another install on the port: never ours, so it is not reloaded or restarted.
    expect(sameNode({ node: { id: "box" } }, {})).toBe(false)
    expect(sameNode({ node: { id: "box" } }, { node: { id: "other" } })).toBe(false)
    expect(sameNode({ node: {} }, { node: { id: "box" } })).toBe(false)
  })

  it("starts or restarts only a daemon on this machine, never a second one beside Docker's", () => {
    expect(isLocalDaemon("http://127.0.0.1:18800")).toBe(true)
    expect(isLocalDaemon("http://localhost:18800")).toBe(true)
    expect(isLocalDaemon("http://[::1]:18800")).toBe(true)
    expect(isLocalDaemon("http://daemon:18800")).toBe(false)
    expect(isLocalDaemon("not a url")).toBe(false)
  })
})

describe("install leads to the wizard", () => {
  const cfg = { dashboard: { port: 4202 } }
  it("agentx start opens /setup on a first run or with no model, else the chat", () => {
    expect(startOpenUrl(cfg, "assistant", { created: true, ready: true })).toBe("http://127.0.0.1:4202/setup")
    expect(startOpenUrl(cfg, "assistant", { created: false, ready: false })).toBe("http://127.0.0.1:4202/setup")
    expect(startOpenUrl(cfg, "assistant", { created: false, ready: true })).toBe("http://127.0.0.1:4202/hub#page=chat&agent=assistant")
  })

  it("the page shows the four steps, no hand edits, and no skip while there is no agent", () => {
    const html = renderSetupPage({ configExists: false, agentCount: 0, channelCount: 0 })
    for (const s of ["Connect your AI model account", "Create your first agent", "Give it a first task", "Open the chat in the Hub"]) expect(html).toContain(s)
    expect(html).toContain("Nothing to edit by hand")
    expect(html).not.toContain("Skip, open the Hub")
    expect(html).toContain("/api/setup/state")
    expect(renderSetupPage({ configExists: true, agentCount: 1, channelCount: 0 })).toContain("Skip, open the Hub")
  })
})

describe("step 1 is tested for real before the ✓ (CX first-run test, #2640)", () => {
  const fresh = (state: DaemonState = "down"): Fake => ({ state, loaded: [], restartRequired: [], calls: [], thread: [], startOk: true })

  it("/state makes no model call; /test sends one and names the account", async () => {
    const tested: string[] = []
    const deps = makeDeps(fresh(), () => ({}), { testCall: async (e) => { tested.push(e); return { ok: true, account: "signed in as a@b.c, max plan" } } })
    let r = await call(deps, "GET", "/api/setup/state")
    expect(r.body.model.tested).toBeUndefined()
    expect(tested).toEqual([])
    r = await call(deps, "POST", "/api/setup/test")
    expect(r.body.model).toMatchObject({ ready: true, tested: true, engine: "claude-code", account: "signed in as a@b.c, max plan" })
    expect(r.body.model.message).toMatch(/Claude Code \(signed in as a@b\.c, max plan\) answered a test request/)
    expect(tested).toEqual(["claude-code"])
  })

  it("a refused test reopens the step with sign-in and a key field, and creates no agent", async () => {
    const deps = makeDeps(fresh(), () => ({ name: "A" }), { testCall: async () => ({ ok: false, error: "API Error: 401 Invalid bearer token" }) })
    let r = await call(deps, "POST", "/api/setup/test")
    expect(r.body.model).toMatchObject({ ready: false, tested: false, command: "claude", keyVar: "ANTHROPIC_API_KEY" })
    expect(r.body.model.message).toMatch(/did not answer a test request: it is not signed in/)
    r = await call(deps, "POST", "/api/setup/agent")
    expect(r.status).toBe(409)
    expect(r.body.error).toMatch(/Connect a model account first/)
    expect(wizardState(dir).configExists).toBe(false)
  })

  it("offers another account only when its own test answers too", async () => {
    runWizard(firstAgentPayload("box", true), dir)
    // The agent is on Claude Code, which refuses; Codex is installed.
    const has = (b: string) => b === "claude" || b === "codex"
    let deps = makeDeps(fresh("ours"), () => ({ engine: "codex-cli" }), { hasBinary: has, cliLoggedIn: () => null, testCall: async () => ({ ok: false, error: "401" }) })
    let r = await call(deps, "POST", "/api/setup/test")
    expect(r.body.model.switchTo).toBeUndefined()
    // Codex not signed in: never offered, never switched to.
    deps = makeDeps(fresh("ours"), () => ({ engine: "codex-cli" }), { hasBinary: has, cliLoggedIn: (b) => b === "codex" ? false : null, testCall: async () => ({ ok: false, error: "401" }) })
    r = await call(deps, "POST", "/api/setup/engine")
    expect(r.status).toBe(409)
    expect(JSON.parse(readFileSync(join(dir, "agentx.json"), "utf-8")).agents.assistant.tier).toBe("claude-code")
  })

  it("a first task the account refuses comes back with reconnect, a plain sentence and no [object Object]", async () => {
    runWizard(firstAgentPayload("box", true), dir)
    let forgot = 0
    const deps = makeDeps(fresh("ours"), () => ({}), { forgetTests: () => { forgot++ } })
    ;(deps as any).assistant = async () => ({ status: 200, body: { messages: [{ role: "assistant", status: "error", content: "Authentication failed talking to Anthropic. — Check ANTHROPIC_API_KEY" }] } })
    const r = await call(deps, "GET", "/api/setup/first-task?thread=t1")
    expect(r.body).toMatchObject({ status: "error", reconnect: true })
    expect(r.body.error).toMatch(/Step 1 is open again/)
    expect(r.body.error).not.toContain("object Object")
    expect(forgot).toBe(1)
  })

  it("a key pasted for an agent on a CLI that is not signed in moves it to the key", async () => {
    runWizard(firstAgentPayload("box", true), dir)
    const deps = makeDeps(fresh("down"), () => ({ key: "sk-ant-abc" }), { cliLoggedIn: () => false })
    let r = await call(deps, "GET", "/api/setup/state")
    expect(r.body.model).toMatchObject({ ready: false, keyVar: "ANTHROPIC_API_KEY", command: "claude" })
    r = await call(deps, "POST", "/api/setup/model-key")
    expect(r.status).toBe(200)
    expect(r.body.model).toMatchObject({ ready: true, tested: true, engine: "api-key" })
    expect(JSON.parse(readFileSync(join(dir, "agentx.json"), "utf-8")).agents.assistant).toMatchObject({ tier: "orchestrator", provider: "claude" })
  })

  // #2681 B1: Claude Code reads as signed in (or unknown) but its token
  // has expired, so its test gets a 401. A pasted key must take over.
  const expiredClaude = (tested: string[] = [], keyOk = true) => async (e: string) => {
    tested.push(e)
    if (e === "claude-code") return { ok: false, error: "API Error: 401 OAuth token has expired" }
    if (e === "api-key") return keyOk ? { ok: true, account: "Anthropic API key" } : { ok: false, error: "HTTP 401 authentication_error invalid x-api-key" }
    return { ok: false, error: "not here" }
  }

  it("expired Claude Code login, no agent yet: a pasted key answers, and step 2 creates the agent on it", async () => {
    for (const loggedIn of [true, null]) {
      rmSync(dir, { recursive: true, force: true }); dir = mkdtempSync(join(tmpdir(), "agentx-setup-api-"))
      const f = fresh()
      let body: any = {}
      const tested: string[] = []
      const deps = makeDeps(f, () => body, { cliLoggedIn: () => loggedIn, testCall: expiredClaude(tested) })
      let r = await call(deps, "POST", "/api/setup/test")
      expect(r.body.model).toMatchObject({ ready: false, tested: false, keyVar: "ANTHROPIC_API_KEY" })
      body = { key: "sk-ant-abc" }
      r = await call(deps, "POST", "/api/setup/model-key")
      expect(r.status).toBe(200)
      expect(r.body.model).toMatchObject({ ready: true, tested: true, engine: "api-key", account: "Anthropic API key" })
      body = { name: "Helper" }
      r = await call(deps, "POST", "/api/setup/agent")
      expect(r.status).toBe(200)
      expect(r.body.created).toBe(true)
      expect(JSON.parse(readFileSync(join(dir, "agentx.json"), "utf-8")).agents.helper).toMatchObject({ tier: "orchestrator", provider: "claude" })
    }
  })

  it("expired Claude Code login on an existing agent: a pasted key that answers moves the agent to it", async () => {
    runWizard(firstAgentPayload("box", true), dir)
    const deps = makeDeps(fresh("down"), () => ({ key: "sk-ant-abc" }), { testCall: expiredClaude() })
    const r = await call(deps, "POST", "/api/setup/model-key")
    expect(r.status).toBe(200)
    expect(r.body.model).toMatchObject({ ready: true, tested: true, engine: "api-key" })
    expect(JSON.parse(readFileSync(join(dir, "agentx.json"), "utf-8")).agents.assistant).toMatchObject({ tier: "orchestrator", provider: "claude" })
  })

  it("a pasted key that does not answer either leaves the agent where it was", async () => {
    runWizard(firstAgentPayload("box", true), dir)
    const deps = makeDeps(fresh("down"), () => ({ key: "sk-ant-bad" }), { testCall: expiredClaude([], false) })
    const r = await call(deps, "POST", "/api/setup/model-key")
    expect(r.body.model).toMatchObject({ ready: false, tested: false, engine: "claude-code" })
    expect(r.body.model.switchTo).toBeUndefined()
    expect(JSON.parse(readFileSync(join(dir, "agentx.json"), "utf-8")).agents.assistant.tier).toBe("claude-code")
  })

  it("the alternative search skips the engine that failed, and its offer can be taken", async () => {
    runWizard(firstAgentPayload("box", true), dir)
    const tested: string[] = []
    const has = (b: string) => b === "claude" || b === "codex"
    const deps = makeDeps(fresh("down"), () => ({ engine: "codex-cli" }), {
      hasBinary: has, cliLoggedIn: () => true,
      testCall: async (e) => { tested.push(e); return e === "codex-cli" ? { ok: true } : { ok: false, error: "401" } },
    })
    let r = await call(deps, "POST", "/api/setup/test")
    expect(r.body.model).toMatchObject({ ready: false, switchTo: "codex-cli" })
    expect(tested).toEqual(["claude-code", "codex-cli"])
    r = await call(deps, "POST", "/api/setup/engine")
    expect(r.status).toBe(200)
    expect(JSON.parse(readFileSync(join(dir, "agentx.json"), "utf-8")).agents.assistant.tier).toBe("codex-cli")
  })

  it("the page waits for the test before the ✓ and says three steps", () => {
    const html = renderSetupPage({ configExists: false, agentCount: 0, channelCount: 0 })
    expect(html).toContain("/api/setup/test")
    expect(html).toContain("Three steps")
    expect(html).toContain("m.tested")
    expect(html).toContain("d.reconnect")
  })
})

// Live check of v0.400.0 (Hakim, 2026-12-09, #2106 comment 7549269021):
// three gaps in the first run, one test group each.
describe("live check 2026-12-09: the three first-run gaps (#2143)", () => {
  const fresh = (state: DaemonState = "down"): Fake => ({ state, loaded: [], restartRequired: [], calls: [], thread: [], startOk: true })
  const scriptOf = (html: string) => [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]).join("\n")

  it("1. step 1: /state shows a test that passed while the page waited, the page checks it, counts up and stops at 150 s", async () => {
    const deps = makeDeps(fresh(), () => ({}), { passedTest: (e) => e === "claude-code" ? { ok: true, account: "signed in, max plan" } : undefined })
    const r = await call(deps, "GET", "/api/setup/state")
    expect(r.body.model).toMatchObject({ ready: true, tested: true, engine: "claude-code", account: "signed in, max plan" })
    expect(r.body.model.message).toMatch(/answered a test request\. It is connected\./)
    expect(r.body.model.accounts.find((a: any) => a.engine === "claude-code")).toMatchObject({ state: "answered" })
    // No pass kept: /state still makes no claim and no call.
    const none = await call(makeDeps(fresh(), () => ({}), { passedTest: () => undefined }), "GET", "/api/setup/state")
    expect(none.body.model.tested).toBeUndefined()

    expect(testWait(0)).toEqual({ line: "Found an account. Sending it a short test request… (0 s, up to 90 seconds)", stop: false })
    expect(testWait(42_300).line).toContain("(42 s, up to 90 seconds)")
    expect(testWait(149_999).stop).toBe(false)
    const end = testWait(150_000)
    expect(end.stop).toBe(true)
    expect(end.line).toMatch(/not come back after 150 seconds\. Press Check again/)

    const script = scriptOf(renderSetupPage({ configExists: false, agentCount: 0, channelCount: 0 }))
    expect(() => new Function(script)).not.toThrow()
    const testFn = script.slice(script.indexOf("function test(fresh)"), script.indexOf("function reopenModel"))
    expect(testFn).toContain("'/api/setup/state'")
    expect(testFn).toContain("testWait(")
  })

  it("2. step 2's Settings link opens the new Settings' agents list, not the Hub feed", () => {
    expect(SETTINGS_AGENTS_HREF).toBe(`${HUB_PATH}#page=settings-preview&section=general&row=agents`)
    const html = renderSetupPage({ configExists: false, agentCount: 0, channelCount: 0 })
    expect(html).toContain(`href="${HUB_PATH}#page=settings-preview&amp;section=general&amp;row=agents"`)
    expect(html).not.toContain("page=settings&amp;section=agents")
  })

  it("3. step 3 says why the answer has not come: the queue line, the step, then the Hub chat, then a stop", async () => {
    runWizard(firstAgentPayload("box", true), dir)
    const f = fresh("ours")
    f.thread = [{ role: "user", status: "done", content: "hi" },
      { role: "assistant", status: "pending", taskId: null, notice: "Not started yet: I am working on another request. It starts on its own when there is room." }]
    const deps = makeDeps(f, () => ({}))
    let r = await call(deps, "GET", "/api/setup/first-task?thread=t1")
    expect(r.body).toEqual({ status: "pending", taskId: null, notice: "Not started yet: I am working on another request. It starts on its own when there is room." })
    f.thread[1] = { role: "assistant", status: "pending", taskId: "tk1", doing: "Reading README.md" }
    r = await call(deps, "GET", "/api/setup/first-task?thread=t1")
    expect(r.body).toEqual({ status: "pending", taskId: "tk1", doing: "Reading README.md" })

    expect(firstTaskWait({ taskId: null }, 5_000)).toEqual({ line: "Sent. Waiting for your agent to start… (5 s)", late: false, stop: false })
    expect(firstTaskWait({ taskId: null }, 30_000).line).toMatch(/^Not started yet: your agent is still on earlier work\..*\(30 s so far\)$/)
    const queued = firstTaskWait({ taskId: null, notice: "Not started yet: I am working on another request." }, 125_000)
    expect(queued).toEqual({ line: "Not started yet: I am working on another request. (2 min 5 s so far)", late: true, stop: false })
    expect(firstTaskWait({ taskId: "tk1", doing: "Reading README.md" }, 400_000)).toEqual({ line: "Working: Reading README.md (6 min 40 s)", late: false, stop: false })
    const gaveUp = firstTaskWait({ taskId: null, notice: "x" }, 15 * 60_000)
    expect(gaveUp.stop).toBe(true)
    expect(gaveUp.line).toMatch(/has not started this task after 15 min 0 s.*answer will be in the Hub's chat/)

    const html = renderSetupPage({ configExists: true, agentCount: 1, channelCount: 0 })
    expect(html).toContain('id="t-wait"')
    expect(html).toContain(`<a href="${HUB_PATH}#chat=open" id="t-late-chat">`)
    expect(scriptOf(html)).toContain("firstTaskWait(d, Date.now() - sentAt)")
  })
})
