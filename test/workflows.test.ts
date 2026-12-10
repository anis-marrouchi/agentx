import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { mkdirSync, rmSync, writeFileSync } from "fs"
import { resolve } from "path"
import {
  RunStore,
  WorkflowStore,
  WorkflowDispatcher,
  evaluateBranch,
  idempotencyKey,
  initialPendingFromTrigger,
  lintWorkflow,
  nextNodes,
  resolveHandler,
  workflowSchema,
  type Workflow,
  type AgentExecuteRequest,
  type AgentExecuteResponse,
} from "../src/workflows"
import { render, renderParams } from "../src/workflows/template"
import { TimerService } from "../src/workflows/timers"

const TEST_DIR = resolve(__dirname, "../.test-workflows")

function baseWorkflow(overrides: Partial<Workflow> = {}): Workflow {
  return workflowSchema.parse({
    id: "test-wf",
    version: 2,
    title: "Test WF",
    priority: 0,
    fanOut: false,
    nodes: [
      { id: "trigger", type: "trigger.channel", config: { source: "manual" } },
      { id: "classify", type: "agent", config: { agentId: "classifier", prompt: "hi {{trigger.text}}" } },
      { id: "route",   type: "branch", config: {
        cases: [
          { when: { kind: "equals", params: { path: "classify.result", value: "ok" } }, to: "ok" },
        ],
        default: "fallback",
      } },
      { id: "reply_ok",   type: "action.send", config: { channel: "fake", chatId: "c1", text: "ok branch" } },
      { id: "reply_fail", type: "action.send", config: { channel: "fake", chatId: "c1", text: "fallback" } },
      { id: "done", type: "end", config: {} },
    ],
    edges: [
      { from: "trigger", to: "classify" },
      { from: "classify", to: "route" },
      { from: "route", fromPort: "ok",       to: "reply_ok" },
      { from: "route", fromPort: "fallback", to: "reply_fail" },
      { from: "reply_ok", to: "done" },
      { from: "reply_fail", to: "done" },
    ],
    envAllow: [],
    retention: { maxRuns: 500, maxDays: 90 },
    ...overrides,
  })
}

describe("workflowSchema", () => {
  it("parses a valid V2 workflow", () => {
    const wf = baseWorkflow()
    expect(wf.nodes).toHaveLength(6)
    expect(wf.edges).toHaveLength(6)
  })

  // Regression: a YAML parser turns an unquoted `created: 2026-05-10` into a
  // JS Date. The schema wanted a string, so the workflow was rejected — and
  // WorkflowStore.list() swallows parse failures, so a production workflow
  // silently vanished from the engine with no error anywhere. Found on
  // peer, where 1 of 16 workflows had been missing for months.
  it("accepts Date objects for created/updated (unquoted YAML dates)", () => {
    const raw = { ...baseWorkflow(), created: new Date("2026-05-10T00:00:00Z"), updated: new Date("2026-05-11T00:00:00Z") }
    const parsed = workflowSchema.safeParse(raw)
    expect(parsed.success).toBe(true)
    if (parsed.success) {
      expect(typeof parsed.data.created).toBe("string")
      expect(parsed.data.created).toBe("2026-05-10T00:00:00.000Z")
    }
  })

  it("rejects v1 shape (states + transitions)", () => {
    const bad = {
      id: "old", title: "old", version: 1,
      states: { a: { agent: "x", prompt: "x" } },
      transitions: [],
      trigger: { source: "manual" },
    }
    expect(workflowSchema.safeParse(bad).success).toBe(false)
  })

  it("requires at least one node", () => {
    const bad = { id: "empty", version: 2, title: "t", priority: 0, nodes: [], edges: [], envAllow: [], retention: { maxRuns: 1, maxDays: 1 } }
    expect(workflowSchema.safeParse(bad).success).toBe(false)
  })
})

describe("lintWorkflow", () => {
  it("flags missing trigger", () => {
    const wf = baseWorkflow()
    const noTrigger: Workflow = { ...wf, nodes: wf.nodes.filter((n) => !n.type.startsWith("trigger.")) }
    const issues = lintWorkflow(noTrigger)
    expect(issues.some((i) => i.includes("trigger.*"))).toBe(true)
  })

  it("flags orphan edges", () => {
    const wf = baseWorkflow()
    const orphaned: Workflow = { ...wf, edges: [...wf.edges, { from: "nowhere", to: "done" }] }
    const issues = lintWorkflow(orphaned)
    expect(issues.some((i) => i.includes("missing node"))).toBe(true)
  })

  it("flags unreachable nodes", () => {
    const wf = baseWorkflow()
    const withOrphan: Workflow = {
      ...wf,
      nodes: [...wf.nodes, { id: "orphan", type: "end", config: {} }],
    }
    const issues = lintWorkflow(withOrphan)
    expect(issues.some((i) => i.includes("unreachable"))).toBe(true)
  })

  it("flags branch edges using undeclared ports", () => {
    const wf = baseWorkflow()
    const bad: Workflow = {
      ...wf,
      edges: [...wf.edges, { from: "route", fromPort: "undeclared", to: "done" }],
    }
    const issues = lintWorkflow(bad)
    expect(issues.some((i) => i.includes("undeclared"))).toBe(true)
  })
})

describe("engine: nextNodes + initialPending", () => {
  it("enqueues the trigger's successors on initial pending", () => {
    const wf = baseWorkflow()
    const init = initialPendingFromTrigger(wf)
    expect(init?.triggerId).toBe("trigger")
    expect(init?.pending).toEqual(["classify"])
  })

  it("branch dispatches only the selected port", () => {
    const wf = baseWorkflow()
    const r = nextNodes({ workflow: wf, fromNodeId: "route", selectedPort: "ok" })
    expect(r.nextPending).toEqual(["reply_ok"])
    const r2 = nextNodes({ workflow: wf, fromNodeId: "route", selectedPort: "fallback" })
    expect(r2.nextPending).toEqual(["reply_fail"])
  })

  it("linear nodes fire all outgoing edges", () => {
    const wf = baseWorkflow()
    const r = nextNodes({ workflow: wf, fromNodeId: "classify" })
    expect(r.nextPending).toEqual(["route"])
  })
})

describe("engine: evaluateBranch", () => {
  it("returns the matching case's `to`", () => {
    const wf = baseWorkflow()
    const branch = wf.nodes.find((n) => n.id === "route")!
    expect(evaluateBranch(branch, { classify: { result: "ok" } })).toBe("ok")
    expect(evaluateBranch(branch, { classify: { result: "unknown" } })).toBe("fallback")
  })
})

describe("idempotencyKey", () => {
  it("is stable + distinct per (runId, nodeId, eventId)", () => {
    const a = idempotencyKey("r1", "n1", "e1")
    const b = idempotencyKey("r1", "n1", "e1")
    const c = idempotencyKey("r1", "n2", "e1")
    const d = idempotencyKey("r1", "n1", "e2")
    expect(a).toBe(b)
    expect(a).not.toBe(c)
    expect(a).not.toBe(d)
  })
})

describe("template rendering", () => {
  it("resolves dotted paths", () => {
    expect(render("hi {{a.b}}", { a: { b: "x" } })).toBe("hi x")
    expect(render("missing {{a.missing}}", { a: {} })).toBe("missing ")
  })
  it("renderParams walks nested objects + arrays", () => {
    const out = renderParams(
      { body: "hi {{x}}", tags: ["t-{{x}}", 42], nested: { key: "{{x}}" } },
      { x: "world" },
    )
    expect(out).toEqual({ body: "hi world", tags: ["t-world", 42], nested: { key: "world" } })
  })
  it("resolves dotted paths whose node ids contain hyphens", () => {
    // Auto-generated ids from the editor look like "n-fcjwrx" — they
    // must resolve the same as underscore-ids.
    expect(render("{{n-fcjwrx.sender.name}}", { "n-fcjwrx": { sender: { name: "Ana" } } })).toBe("Ana")
    expect(render("{{a-b-c.x}}", { "a-b-c": { x: 1 } })).toBe("1")
  })
  it("env allowlist gates reads", () => {
    process.env.WF_TEST_ALLOWED = "ok"
    process.env.WF_TEST_SECRET = "nope"
    const out = render("{{env.WF_TEST_ALLOWED}} | {{env.WF_TEST_SECRET}}", {}, { envAllow: ["WF_TEST_ALLOWED"] })
    expect(out).toBe("ok | ")
    delete process.env.WF_TEST_ALLOWED
    delete process.env.WF_TEST_SECRET
  })
})

describe("RunStore (V2)", () => {
  beforeEach(() => {
    rmSync(TEST_DIR, { recursive: true, force: true })
    mkdirSync(TEST_DIR, { recursive: true })
  })
  afterEach(() => rmSync(TEST_DIR, { recursive: true, force: true }))

  it("creates a run, records executions, and reconstructs state", () => {
    const runs = new RunStore({ baseDir: TEST_DIR, nodeId: "node-a" })
    const run = runs.create({
      workflowId: "wf", initialPending: ["classify"],
      entityRef: { backend: "manual", id: "x" },
      initialContext: { trigger: { text: "hi" } },
    })
    expect(run.homeNode).toBe("node-a")
    expect(run.pending).toEqual(["classify"])
    expect(run.context.trigger.text).toBe("hi")

    const key = idempotencyKey(run.id, "classify", "evt-1")
    runs.recordExecution({
      runId: run.id,
      entry: { at: new Date().toISOString(), nodeId: "classify", inputKeys: ["trigger"], status: "ok", output: { result: "ok" }, idempotencyKey: key },
      nextPending: ["route"],
      context: { ...run.context, classify: { result: "ok" } },
    })

    const reloaded = runs.get(run.id)!
    expect(reloaded.history).toHaveLength(1)
    expect(reloaded.pending).toEqual(["route"])
    expect(reloaded.context.classify.result).toBe("ok")
  })

  it("drops duplicate executions by idempotency key", () => {
    const runs = new RunStore({ baseDir: TEST_DIR, nodeId: "node-a" })
    const run = runs.create({ workflowId: "wf", initialPending: ["a"], entityRef: { backend: "manual", id: "x" } })
    const key = idempotencyKey(run.id, "a", "evt-1")
    runs.recordExecution({
      runId: run.id,
      entry: { at: new Date().toISOString(), nodeId: "a", inputKeys: [], status: "ok", idempotencyKey: key },
      nextPending: [],
    })
    // Re-record with the same key: should be a no-op.
    const after = runs.recordExecution({
      runId: run.id,
      entry: { at: new Date().toISOString(), nodeId: "a", inputKeys: [], status: "ok", idempotencyKey: key },
      nextPending: [],
    })
    expect(after?.history).toHaveLength(1)
  })

  it("tracks entity -> run mapping and clears on completion", () => {
    const runs = new RunStore({ baseDir: TEST_DIR, nodeId: "node-a" })
    const ref = { backend: "manual" as const, id: "entity-1" }
    const run = runs.create({ workflowId: "wf", initialPending: ["a"], entityRef: ref })
    expect(runs.getActiveByEntity(ref)).toBe(run.id)
    runs.setStatus(run.id, "completed")
    expect(runs.getActiveByEntity(ref)).toBeNull()
  })
})

describe("resolveHandler", () => {
  it("knows Phase 1 node types", () => {
    for (const t of ["trigger.channel", "trigger.manual", "agent", "branch", "action.send", "action.createIssue", "end"]) {
      expect(resolveHandler(t)).toBeDefined()
    }
  })
  it("returns undefined for unknown types", () => {
    expect(resolveHandler("not-a-real-type")).toBeUndefined()
  })
})

describe("WorkflowDispatcher integration", () => {
  beforeEach(() => {
    rmSync(TEST_DIR, { recursive: true, force: true })
    mkdirSync(TEST_DIR, { recursive: true })
  })
  afterEach(() => rmSync(TEST_DIR, { recursive: true, force: true }))

  it("walks a manual-triggered flow end-to-end", async () => {
    const store = new WorkflowStore({ baseDir: TEST_DIR })
    const wf = store.save(baseWorkflow({
      nodes: [
        { id: "trigger", type: "trigger.channel", config: { source: "manual" } },
        { id: "classify", type: "agent", config: { agentId: "cls", prompt: "hi {{trigger.text}}" } },
        { id: "reply",   type: "action.send", config: { channel: "fake", chatId: "c1", text: "replied: {{classify.reply}}" } },
        { id: "done",    type: "end", config: {} },
      ],
      edges: [
        { from: "trigger", to: "classify" },
        { from: "classify", to: "reply" },
        { from: "reply", to: "done" },
      ],
    }))
    const runs = new RunStore({ baseDir: TEST_DIR, nodeId: "node-a" })

    const sends: Array<{ chatId: string; text: string }> = []
    const channels = {
      fake: { send: async (m: { chatId: string; text: string }) => { sends.push(m); return "msg-1" } },
    }
    const agents = {
      execute: async (_: AgentExecuteRequest): Promise<AgentExecuteResponse> =>
        ({ content: "RESULT: ok\nhello world", taskId: "t1", durationMs: 10 }),
    }
    const dispatcher = new WorkflowDispatcher({ store, runs, nodeId: "node-a", channels, agents })

    await dispatcher.dispatch({
      trigger: { source: "manual" },
      entityRef: { backend: "manual", id: "e1" },
      event: { id: "evt-1", payload: { text: "hello" } },
    })

    // Give the background walk a beat to complete.
    await new Promise((r) => setTimeout(r, 30))

    const list = runs.list({ workflowId: wf.id })
    expect(list).toHaveLength(1)
    const final = list[0]
    expect(final.status).toBe("completed")
    const steps = final.history.map((h) => h.nodeId)
    expect(steps).toEqual(["classify", "reply", "done"])
    expect(sends).toHaveLength(1)
    expect(sends[0].text).toContain("hello world")
  })

  it("branch routes the walker down the matching port", async () => {
    const store = new WorkflowStore({ baseDir: TEST_DIR })
    store.save(baseWorkflow())
    const runs = new RunStore({ baseDir: TEST_DIR, nodeId: "node-a" })

    const sends: Array<{ chatId: string; text: string }> = []
    const channels = {
      fake: { send: async (m: { chatId: string; text: string }) => { sends.push(m); return "msg" } },
    }
    const agents = {
      execute: async (): Promise<AgentExecuteResponse> => ({ content: "RESULT: ok", taskId: "t", durationMs: 1 }),
    }
    const dispatcher = new WorkflowDispatcher({ store, runs, nodeId: "node-a", channels, agents })

    await dispatcher.dispatch({
      trigger: { source: "manual" },
      entityRef: { backend: "manual", id: "e1" },
      event: { id: "evt-1", payload: { text: "hi" } },
    })
    await new Promise((r) => setTimeout(r, 30))

    const final = runs.list()[0]
    const ids = final.history.map((h) => h.nodeId)
    expect(ids).toContain("reply_ok")
    expect(ids).not.toContain("reply_fail")
  })

  it("forwards to home node when run is owned remotely", async () => {
    const store = new WorkflowStore({ baseDir: TEST_DIR })
    store.save(baseWorkflow())
    // Seed a run owned by a different node so the dispatcher's home-node
    // check forwards instead of walking.
    const remote = new RunStore({ baseDir: TEST_DIR, nodeId: "node-b" })
    remote.create({ workflowId: "test-wf", initialPending: [], entityRef: { backend: "manual", id: "e-remote" } })

    const runs = new RunStore({ baseDir: TEST_DIR, nodeId: "node-a" })
    const forwarded: Array<{ peer: string; workflowId: string }> = []
    const agents = {
      execute: async (): Promise<AgentExecuteResponse> => ({ content: "" }),
    }
    const dispatcher = new WorkflowDispatcher({
      store, runs, nodeId: "node-a", channels: {}, agents,
      forwarder: {
        forwardTransition: async (peer, payload) => {
          forwarded.push({ peer, workflowId: payload.workflowId })
        },
      },
    })

    await dispatcher.dispatch({
      trigger: { source: "manual" },
      entityRef: { backend: "manual", id: "e-remote" },
      event: { id: "evt-x", payload: { text: "hi" } },
    })
    expect(forwarded).toHaveLength(1)
    expect(forwarded[0].peer).toBe("node-b")
  })

  it("broadcasts trigger to mesh peers on local-origin dispatch only", async () => {
    const store = new WorkflowStore({ baseDir: TEST_DIR })
    store.save(baseWorkflow({
      nodes: [
        { id: "trigger", type: "trigger.channel", config: { source: "manual" } },
        { id: "done", type: "end", config: {} },
      ],
      edges: [{ from: "trigger", to: "done" }],
    }))
    const runs = new RunStore({ baseDir: TEST_DIR, nodeId: "node-a" })
    const broadcasts: any[] = []
    const dispatcher = new WorkflowDispatcher({
      store, runs, nodeId: "node-a", channels: {},
      agents: { execute: async (): Promise<AgentExecuteResponse> => ({ content: "" }) },
      forwarder: {
        forwardTransition: async () => {},
        broadcastTrigger: async (p) => { broadcasts.push(p) },
      },
    })

    await dispatcher.dispatch({
      trigger: { source: "manual" },
      entityRef: { backend: "manual", id: "e-1" },
      event: { id: "evt-1", payload: {} },
    })
    await new Promise((r) => setTimeout(r, 10))
    expect(broadcasts).toHaveLength(1)

    // Remote-origin must not re-broadcast (echo guard)
    await dispatcher.dispatch({
      trigger: { source: "manual" },
      entityRef: { backend: "manual", id: "e-2" },
      event: { id: "evt-2", payload: {} },
      fromRemote: { peer: "node-b" },
    })
    await new Promise((r) => setTimeout(r, 10))
    expect(broadcasts).toHaveLength(1)
  })

  it("matchByTrigger requires mesh.allowRemote when dispatch is fromRemote", async () => {
    const store = new WorkflowStore({ baseDir: TEST_DIR })
    store.save(baseWorkflow({
      id: "local-only",
      nodes: [
        { id: "trigger", type: "trigger.channel", config: { source: "whatsapp-message" } },
        { id: "done", type: "end", config: {} },
      ],
      edges: [{ from: "trigger", to: "done" }],
    }))
    store.save(baseWorkflow({
      id: "remote-ok",
      mesh: { allowRemote: true },
      nodes: [
        { id: "trigger", type: "trigger.channel", config: { source: "whatsapp-message" } },
        { id: "done", type: "end", config: {} },
      ],
      edges: [{ from: "trigger", to: "done" }],
    }))
    const runs = new RunStore({ baseDir: TEST_DIR, nodeId: "node-a" })
    const dispatcher = new WorkflowDispatcher({
      store, runs, nodeId: "node-a", channels: {},
      agents: { execute: async (): Promise<AgentExecuteResponse> => ({ content: "" }) },
    })

    const r = await dispatcher.dispatch({
      trigger: { source: "whatsapp-message" },
      entityRef: { backend: "whatsapp", id: "e-3" },
      event: { id: "evt-3", payload: {} },
      fromRemote: { peer: "peer-server" },
    })
    expect(r.claimed.map((w) => w.id)).toEqual(["remote-ok"])
  })

  it("sendHandler falls back to mesh forwardChannelSend when channel is non-local", async () => {
    const store = new WorkflowStore({ baseDir: TEST_DIR })
    store.save(baseWorkflow({
      nodes: [
        { id: "trigger", type: "trigger.channel", config: { source: "manual" } },
        { id: "reply", type: "action.send", config: { channel: "remote-wa", chatId: "10000000000", text: "hi" } },
        { id: "done", type: "end", config: {} },
      ],
      edges: [{ from: "trigger", to: "reply" }, { from: "reply", to: "done" }],
    }))
    const runs = new RunStore({ baseDir: TEST_DIR, nodeId: "node-a" })
    const forwarded: any[] = []
    const dispatcher = new WorkflowDispatcher({
      store, runs, nodeId: "node-a",
      channels: {}, // no local channel
      agents: { execute: async (): Promise<AgentExecuteResponse> => ({ content: "" }) },
      forwarder: {
        forwardTransition: async () => {},
        forwardChannelSend: async (p) => { forwarded.push(p); return { messageId: "remote-msg-1" } },
      },
    })

    await dispatcher.dispatch({
      trigger: { source: "manual" },
      entityRef: { backend: "manual", id: "e-fwd" },
      event: { id: "evt-fwd", payload: {} },
    })
    await new Promise((r) => setTimeout(r, 30))

    expect(forwarded).toHaveLength(1)
    expect(forwarded[0]).toMatchObject({ channel: "remote-wa", chatId: "10000000000", text: "hi" })
    const final = runs.list()[0]
    expect(final.status).toBe("completed")
    const replyEntry = final.history.find((h) => h.nodeId === "reply")
    expect(replyEntry?.output).toMatchObject({ messageId: "remote-msg-1", viaMesh: true })
  })

  it("reports claimed workflows so the router can skip its default reply", async () => {
    const store = new WorkflowStore({ baseDir: TEST_DIR })
    store.save(baseWorkflow({
      nodes: [
        { id: "trigger", type: "trigger.channel", config: { source: "manual" } },
        { id: "reply", type: "action.send", config: { channel: "fake", chatId: "c1", text: "hi" } },
        { id: "done", type: "end", config: {} },
      ],
      edges: [
        { from: "trigger", to: "reply" },
        { from: "reply", to: "done" },
      ],
    }))
    const runs = new RunStore({ baseDir: TEST_DIR, nodeId: "node-a" })
    const channels = { fake: { send: async () => "m" } }
    const agents = { execute: async (): Promise<AgentExecuteResponse> => ({ content: "" }) }
    const dispatcher = new WorkflowDispatcher({ store, runs, nodeId: "node-a", channels, agents })

    const result = await dispatcher.dispatch({
      trigger: { source: "manual" },
      entityRef: { backend: "manual", id: "e-claim" },
      event: { id: "evt-1", payload: { text: "hi" } },
    })
    expect(result.claimed).toHaveLength(1)
    expect(result.claimed[0].id).toBe("test-wf")
    expect(result.runs).toHaveLength(1)
  })

  it("does not claim when trigger filter doesn't match", async () => {
    const store = new WorkflowStore({ baseDir: TEST_DIR })
    store.save(baseWorkflow())
    const runs = new RunStore({ baseDir: TEST_DIR, nodeId: "node-a" })
    const dispatcher = new WorkflowDispatcher({
      store, runs, nodeId: "node-a",
      channels: {},
      agents: { execute: async (): Promise<AgentExecuteResponse> => ({ content: "" }) },
    })
    const result = await dispatcher.dispatch({
      trigger: { source: "nope-not-a-source" },
      entityRef: { backend: "manual", id: "e-x" },
      event: { id: "evt-1", payload: {} },
    })
    expect(result.claimed).toHaveLength(0)
    expect(result.runs).toHaveLength(0)
  })

  it("workflow's top-level project: hard-scopes trigger matching across projects", async () => {
    const store = new WorkflowStore({ baseDir: TEST_DIR })
    // Two workflows tagged to different projects, both subscribed to the
    // same gitlab-issue trigger. Mirrors the real initech-vs-globex situation.
    // fanOut: true so every matching workflow gets claimed (not just the
    // first by priority) — that's how we observe the project filter.
    store.save(baseWorkflow({
      id: "initech-pm-triage",
      project: "initech/int.initech.example.com",
      fanOut: true,
      nodes: [
        { id: "trigger", type: "trigger.hook", config: { source: "gitlab-issue", event: "on:gitlab-issue" } },
        { id: "done", type: "end", config: {} },
      ],
      edges: [{ from: "trigger", to: "done" }],
    }))
    store.save(baseWorkflow({
      id: "globex-pm-triage",
      project: "globex/globex-system-v2",
      fanOut: true,
      nodes: [
        { id: "trigger", type: "trigger.hook", config: { source: "gitlab-issue", event: "on:gitlab-issue" } },
        { id: "done", type: "end", config: {} },
      ],
      edges: [{ from: "trigger", to: "done" }],
    }))
    // Cross-project workflow with no `project` field: should still match.
    store.save(baseWorkflow({
      id: "audit-all-issues",
      fanOut: true,
      nodes: [
        { id: "trigger", type: "trigger.hook", config: { source: "gitlab-issue", event: "on:gitlab-issue" } },
        { id: "done", type: "end", config: {} },
      ],
      edges: [{ from: "trigger", to: "done" }],
    }))

    const runs = new RunStore({ baseDir: TEST_DIR, nodeId: "node-a" })
    const dispatcher = new WorkflowDispatcher({
      store, runs, nodeId: "node-a",
      channels: {},
      agents: { execute: async (): Promise<AgentExecuteResponse> => ({ content: "" }) },
    })
    const result = await dispatcher.dispatch({
      trigger: { source: "gitlab-issue", project: "initech/int.initech.example.com" },
      entityRef: { backend: "gitlab", id: "initech/int.initech.example.com#446" },
      event: { id: "evt", payload: { project: "initech/int.initech.example.com" } },
    })
    const claimedIds = result.claimed.map((w) => w.id).sort()
    expect(claimedIds).not.toContain("globex-pm-triage")
    expect(claimedIds).toContain("initech-pm-triage")
    expect(claimedIds).toContain("audit-all-issues")  // global workflows still see every project
  })
})

describe("WorkflowStore", () => {
  beforeEach(() => {
    rmSync(TEST_DIR, { recursive: true, force: true })
    mkdirSync(TEST_DIR, { recursive: true })
  })
  afterEach(() => rmSync(TEST_DIR, { recursive: true, force: true }))

  it("writes + reads V2 workflows", () => {
    const store = new WorkflowStore({ baseDir: TEST_DIR })
    const wf = baseWorkflow()
    store.save(wf)
    const got = store.get(wf.id)
    expect(got?.id).toBe(wf.id)
    expect(got?.version).toBe(2)
    expect(got?.nodes).toHaveLength(6)
  })

  it("validateAll reports lint issues", () => {
    const store = new WorkflowStore({ baseDir: TEST_DIR })
    // Write a workflow with an unreachable node by bypassing save()
    const bad = baseWorkflow({
      nodes: [
        ...baseWorkflow().nodes,
        { id: "orphan", type: "end", config: {} },
      ],
    })
    writeFileSync(resolve(TEST_DIR, `${bad.id}.json`), JSON.stringify(bad, null, 2))
    const results = store.validateAll()
    expect(results[0].isValid).toBe(false)
    expect(results[0].issues.some((i) => i.includes("unreachable"))).toBe(true)
  })
})

describe("example workflow: whatsapp-client-support", () => {
  it("parses + lints cleanly", () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const wf = require("../examples/workflows/whatsapp-client-support.json")
    const parsed = workflowSchema.safeParse(wf)
    expect(parsed.success).toBe(true)
    if (parsed.success) {
      const issues = lintWorkflow(parsed.data)
      expect(issues).toEqual([])
    }
  })
})

// --- Phase 2: checkpoint pause/resume + label verbs + transform -----------

describe("Phase 2: transform node", () => {
  it("resolves a dotted path into { value }", async () => {
    const handler = resolveHandler("transform")!
    const result = await handler({
      workflow: baseWorkflow(),
      run: {
        id: "r", workflowId: "w", workflowVersion: 2 as const, homeNode: "n", status: "running",
        context: { upstream: { nested: { greeting: "hi" } } }, pending: [], history: [],
        entityRef: { backend: "manual", id: "e" }, createdAt: "", updatedAt: "",
      },
      node: { id: "t", type: "transform", config: { path: "upstream.nested.greeting" } },
      channels: {}, agents: { execute: async () => ({ content: "" }) }, log: () => {},
    })
    expect(result.output).toEqual({ value: "hi" })
  })

  it("renders a template object against context", async () => {
    const handler = resolveHandler("transform")!
    const result = await handler({
      workflow: baseWorkflow(),
      run: {
        id: "r", workflowId: "w", workflowVersion: 2 as const, homeNode: "n", status: "running",
        context: { trigger: { sender: { name: "Alice" } } }, pending: [], history: [],
        entityRef: { backend: "manual", id: "e" }, createdAt: "", updatedAt: "",
      },
      node: { id: "t", type: "transform", config: { template: { greeting: "hello {{trigger.sender.name}}" } } },
      channels: {}, agents: { execute: async () => ({ content: "" }) }, log: () => {},
    })
    expect(result.output).toEqual({ greeting: "hello Alice" })
  })
})

describe("Phase 2: action.setLabel + action.readLabel", () => {
  it("calls adapter.setLabels with rendered params + agent id", async () => {
    const calls: Array<{ project: string; iid: string; add: string[]; remove: string[]; agentId?: string }> = []
    const channels = {
      gitlab: {
        setLabels: async (a: { project: string; kind?: string; iid: string; add?: string[]; remove?: string[]; agentId?: string }) => {
          calls.push({ project: a.project, iid: a.iid, add: a.add ?? [], remove: a.remove ?? [], agentId: a.agentId })
          return [...(a.add ?? [])]
        },
      },
    }
    const handler = resolveHandler("action.setLabel")!
    const result = await handler({
      workflow: baseWorkflow({ envAllow: [] }),
      run: {
        id: "r", workflowId: "w", workflowVersion: 2 as const, homeNode: "n", status: "running",
        context: { trigger: { project: "acme/web", issue: { iid: "42" } } }, pending: [], history: [],
        entityRef: { backend: "gitlab", id: "acme/web#42" }, createdAt: "", updatedAt: "",
      },
      node: {
        id: "label-it", type: "action.setLabel",
        config: { channel: "gitlab", project: "{{trigger.project}}", iid: "{{trigger.issue.iid}}", add: ["Triage"], remove: ["New"] },
      },
      channels, agents: { execute: async () => ({ content: "" }) }, log: () => {},
    })
    expect(calls).toHaveLength(1)
    expect(calls[0]).toEqual({ project: "acme/web", iid: "42", add: ["Triage"], remove: ["New"], agentId: undefined })
    expect(result.output).toEqual({ labels: ["Triage"], add: ["Triage"], remove: ["New"] })
  })

  it("action.readLabel exposes { labels: [...] }", async () => {
    const channels = {
      gitlab: { getLabels: async () => ["Triage", "bug"] },
    }
    const handler = resolveHandler("action.readLabel")!
    const result = await handler({
      workflow: baseWorkflow(),
      run: {
        id: "r", workflowId: "w", workflowVersion: 2 as const, homeNode: "n", status: "running",
        context: {}, pending: [], history: [],
        entityRef: { backend: "gitlab", id: "acme/web#42" }, createdAt: "", updatedAt: "",
      },
      node: {
        id: "read-it", type: "action.readLabel",
        config: { channel: "gitlab", project: "acme/web", iid: "42" },
      },
      channels, agents: { execute: async () => ({ content: "" }) }, log: () => {},
    })
    expect(result.output).toEqual({ labels: ["Triage", "bug"] })
  })
})

describe("Phase 3: action.react / editMessage / logTime / callHTTP", () => {
  const baseCtx = (config: Record<string, unknown>, channels: Record<string, unknown>, nodeType: string) => ({
    workflow: baseWorkflow({ envAllow: [] }),
    run: {
      id: "r", workflowId: "w", workflowVersion: 2 as const, homeNode: "n", status: "running" as const,
      context: { trigger: { chatId: "c1", messageId: "m1" } }, pending: [], history: [],
      entityRef: { backend: "manual", id: "e" }, createdAt: "", updatedAt: "",
    },
    node: { id: "act", type: nodeType as any, config },
    channels,
    agents: { execute: async () => ({ content: "" }) },
    log: () => {},
  })

  it("action.react calls adapter.react with chatId/messageId/emoji", async () => {
    const calls: Array<{ chatId: string; messageId: string; emoji: string }> = []
    const channels = {
      fake: { react: async (chatId: string, messageId: string, emoji?: string) => { calls.push({ chatId, messageId, emoji: emoji ?? "" }) } },
    }
    const handler = resolveHandler("action.react")!
    const r = await handler(baseCtx({ channel: "fake", chatId: "{{trigger.chatId}}", messageId: "{{trigger.messageId}}", emoji: "✅" }, channels, "action.react"))
    expect(calls).toEqual([{ chatId: "c1", messageId: "m1", emoji: "✅" }])
    expect(r.output).toEqual({ emoji: "✅" })
  })

  it("action.editMessage calls adapter.editMessage and returns { edited }", async () => {
    const channels = { fake: { editMessage: async () => true } }
    const handler = resolveHandler("action.editMessage")!
    const r = await handler(baseCtx({ channel: "fake", chatId: "c1", messageId: "m1", text: "updated" }, channels, "action.editMessage"))
    expect(r.output).toEqual({ edited: true })
  })

  it("action.logTime passes durationMs + resolved agentId to adapter", async () => {
    const calls: Array<{ chatId: string; durationMs: number; agentId?: string }> = []
    const channels = {
      gitlab: { logTimeSpent: async (chatId: string, durationMs: number, agentId?: string) => { calls.push({ chatId, durationMs, agentId }) } },
    }
    const handler = resolveHandler("action.logTime")!
    const r = await handler(baseCtx({ channel: "gitlab", chatId: "proj:issue:42", durationMs: 900000 }, channels, "action.logTime"))
    expect(calls).toEqual([{ chatId: "proj:issue:42", durationMs: 900000, agentId: undefined }])
    expect(r.output).toEqual({ durationMs: 900000 })
  })

  it("action.callHTTP fetches, parses JSON, exposes { ok, status, body }", async () => {
    // Patch globalThis.fetch in-place for the test.
    const originalFetch = global.fetch
    const fetchCalls: Array<{ url: string; method?: string; body?: unknown }> = []
    global.fetch = (async (url: string, init: any) => {
      fetchCalls.push({ url, method: init?.method, body: init?.body })
      return {
        ok: true,
        status: 201,
        text: async () => JSON.stringify({ issue: 42 }),
      }
    }) as any
    try {
      const handler = resolveHandler("action.callHTTP")!
      const r = await handler(baseCtx({ url: "https://example.com/hook", method: "POST", body: { x: 1 } }, {}, "action.callHTTP"))
      expect(fetchCalls[0].url).toBe("https://example.com/hook")
      expect(r.output).toEqual({ ok: true, status: 201, body: { issue: 42 } })
    } finally {
      global.fetch = originalFetch
    }
  })
})

describe("Phase 3: trigger wiring helpers", () => {
  // Unit test the handler map — trigger.cron/hook/manual all route to the
  // passthrough handler (the real firing is scheduler-driven).
  it("trigger.cron, trigger.hook, trigger.manual all register", () => {
    expect(resolveHandler("trigger.cron")).toBeDefined()
    expect(resolveHandler("trigger.hook")).toBeDefined()
    expect(resolveHandler("trigger.manual")).toBeDefined()
    expect(resolveHandler("trigger.channel")).toBeDefined()
  })
})

describe("Phase 2: checkpoint pause + resume", () => {
  beforeEach(() => {
    rmSync(TEST_DIR, { recursive: true, force: true })
    mkdirSync(TEST_DIR, { recursive: true })
  })
  afterEach(() => rmSync(TEST_DIR, { recursive: true, force: true }))

  it("pauses on checkpoint and resumes on the next event", async () => {
    const store = new WorkflowStore({ baseDir: TEST_DIR })
    const wf = store.save(workflowSchema.parse({
      id: "pause-demo",
      version: 2,
      title: "pause demo",
      priority: 0,
      fanOut: false,
      envAllow: [],
      retention: { maxRuns: 10, maxDays: 10 },
      nodes: [
        { id: "trigger", type: "trigger.channel", config: { source: "manual" } },
        { id: "first",   type: "action.send", config: { channel: "fake", chatId: "c", text: "hello" } },
        { id: "wait",    type: "checkpoint", config: { name: "await-reply", resumeMatch: {} } },
        { id: "after",   type: "action.send", config: { channel: "fake", chatId: "c", text: "goodbye {{wait.event.text}}" } },
        { id: "done",    type: "end", config: {} },
      ],
      edges: [
        { from: "trigger", to: "first" },
        { from: "first", to: "wait" },
        { from: "wait", to: "after" },
        { from: "after", to: "done" },
      ],
    }))
    const runs = new RunStore({ baseDir: TEST_DIR, nodeId: "node-a" })
    const sends: Array<{ text: string }> = []
    const channels = { fake: { send: async (m: { text: string }) => { sends.push(m); return "mid" } } }
    const agents = { execute: async (): Promise<AgentExecuteResponse> => ({ content: "" }) }
    const dispatcher = new WorkflowDispatcher({ store, runs, nodeId: "node-a", channels, agents })

    // First event — should run through "first" + pause at "wait".
    await dispatcher.dispatch({
      trigger: { source: "manual" },
      entityRef: { backend: "manual", id: "e-pause" },
      event: { id: "evt-1", payload: { text: "opening" } },
    })
    await new Promise((r) => setTimeout(r, 30))
    let paused = runs.list({ workflowId: wf.id })[0]
    expect(paused.status).toBe("paused")
    expect(paused.pausedAt?.nodeId).toBe("wait")
    expect(sends).toHaveLength(1)

    // Second event for the same entity — should resume and fire "after".
    await dispatcher.dispatch({
      trigger: { source: "manual" },
      entityRef: { backend: "manual", id: "e-pause" },
      event: { id: "evt-2", payload: { text: "world" } },
    })
    await new Promise((r) => setTimeout(r, 30))
    const final = runs.list({ workflowId: wf.id })[0]
    expect(final.status).toBe("completed")
    expect(sends).toHaveLength(2)
    expect(sends[1].text).toBe("goodbye world")
  })
})

// ---------------- Phase 1 BPM: userTask + subProcess + forms ----------------

describe("BPM: subProcess (nested workflows + depth cap)", () => {
  beforeEach(() => { rmSync(TEST_DIR, { recursive: true, force: true }); mkdirSync(TEST_DIR, { recursive: true }) })
  afterEach(() => rmSync(TEST_DIR, { recursive: true, force: true }))

  it("parent pauses, child runs, parent resumes on child end", async () => {
    const store = new WorkflowStore({ baseDir: TEST_DIR })
    store.save(workflowSchema.parse({
      id: "child-wf", version: 2, title: "child", priority: 0, fanOut: false,
      envAllow: [], retention: { maxRuns: 10, maxDays: 10 },
      nodes: [
        { id: "trigger", type: "trigger.manual", config: {} },
        { id: "greet",   type: "action.send", config: { channel: "fake", chatId: "c", text: "child saw {{trigger.nick}}" } },
        { id: "done",    type: "end", config: {} },
      ],
      edges: [
        { from: "trigger", to: "greet" },
        { from: "greet", to: "done" },
      ],
    }))
    const parentWf = store.save(workflowSchema.parse({
      id: "parent-wf", version: 2, title: "parent", priority: 0, fanOut: false,
      envAllow: [], retention: { maxRuns: 10, maxDays: 10 },
      nodes: [
        { id: "trigger",  type: "trigger.channel", config: { source: "manual" } },
        { id: "call",     type: "subProcess", config: {
          workflowId: "child-wf",
          inputMap: { trigger: { nick: "{{trigger.name}}" } },
          awaitCompletion: true,
        } },
        { id: "finish",   type: "action.send", config: { channel: "fake", chatId: "c", text: "parent done, child said {{call.output.messageId}}" } },
        { id: "done",     type: "end", config: {} },
      ],
      edges: [
        { from: "trigger", to: "call" },
        { from: "call",    to: "finish" },
        { from: "finish",  to: "done" },
      ],
    }))
    const runs = new RunStore({ baseDir: TEST_DIR, nodeId: "node-a" })
    const sends: Array<{ text: string }> = []
    const channels = { fake: { send: async (m: { text: string }) => { sends.push(m); return "m-child" } } }
    const agents = { execute: async (): Promise<AgentExecuteResponse> => ({ content: "" }) }
    const dispatcher = new WorkflowDispatcher({ store, runs, nodeId: "node-a", channels, agents })

    await dispatcher.dispatch({
      trigger: { source: "manual" },
      entityRef: { backend: "manual", id: "e-sp" },
      event: { id: "evt-1", payload: { name: "Alice" } },
    })
    // Give the dispatcher time for both parent pause + child walk + parent
    // resume + parent walk to complete.
    await new Promise((r) => setTimeout(r, 80))

    const all = runs.list()
    const parent = all.find((r) => r.workflowId === "parent-wf")!
    const child  = all.find((r) => r.workflowId === "child-wf")!
    expect(child.status).toBe("completed")
    expect(child.parentRunId).toBe(parent.id)
    expect(child.depth).toBe(1)
    expect(parent.status).toBe("completed")
    // Child saw the mapped input via {{trigger.nick}}.
    expect(sends[0].text).toBe("child saw Alice")
    // Parent saw the child's output bundle on the subProcess node.
    expect(sends[1].text).toContain("child said")
  })

  it("rejects child spawn when max depth is exceeded", async () => {
    const store = new WorkflowStore({ baseDir: TEST_DIR })
    // child-A calls child-B which has maxChildDepth=2 → child-B at depth 1
    // spawning child-B again (self) would be depth 2, which equals the cap,
    // so the spawn is refused.
    store.save(workflowSchema.parse({
      id: "recursive-wf", version: 2, title: "recursive", priority: 0, fanOut: false,
      envAllow: [], retention: { maxRuns: 10, maxDays: 10 },
      maxChildDepth: 2,
      nodes: [
        { id: "trigger", type: "trigger.channel", config: { source: "manual" } },
        { id: "recurse", type: "subProcess", config: { workflowId: "recursive-wf", awaitCompletion: true } },
        { id: "done",    type: "end", config: {} },
      ],
      edges: [
        { from: "trigger", to: "recurse" },
        { from: "recurse", to: "done" },
      ],
    }))
    const runs = new RunStore({ baseDir: TEST_DIR, nodeId: "node-a" })
    const channels = {}
    const agents = { execute: async (): Promise<AgentExecuteResponse> => ({ content: "" }) }
    const dispatcher = new WorkflowDispatcher({ store, runs, nodeId: "node-a", channels, agents })

    await dispatcher.dispatch({
      trigger: { source: "manual" },
      entityRef: { backend: "manual", id: "e-rec" },
      event: { id: "evt-1", payload: {} },
    })
    await new Promise((r) => setTimeout(r, 80))

    // Root run spawns level-1 child, which attempts level-2 child but
    // depth 1 + 1 = 2 === cap, so level-1 fails with the cap error.
    const all = runs.list({ workflowId: "recursive-wf" })
    const depth0 = all.find((r) => r.depth === 0)!
    const depth1 = all.find((r) => r.depth === 1)
    expect(depth1).toBeDefined()
    expect(depth1!.status).toBe("failed")
    const noteMatches = depth1!.history.some((h) => h.status === "failed" && (h.note ?? "").includes("max child workflow depth"))
    expect(noteMatches).toBe(true)
    // #1905: the failed child reaches the root. Its subProcess node has no
    // `error` edge, so the root run fails there instead of staying paused.
    expect(depth0.status).toBe("failed")
    expect(depth0.pausedAt ?? null).toBeNull()
    const rootNote = depth0.history.find((h) => h.nodeId === "recurse" && h.status === "failed")?.note ?? ""
    expect(rootNote).toContain("max child workflow depth")
  })

  // #1905: a child run that ends any way but `completed` must reach the parent.
  const childFailsWf = () => workflowSchema.parse({
    id: "child-fails", version: 2, title: "child fails", priority: 0, fanOut: false,
    envAllow: [], retention: { maxRuns: 10, maxDays: 10 },
    nodes: [
      { id: "trigger", type: "trigger.manual", config: {} },
      { id: "work",    type: "transform", config: { template: { did: "the work" } } },
      { id: "notify",  type: "action.send", retry: { maxAttempts: 3, backoffMs: 1 }, config: { channel: "down", chatId: "c", text: "done" } },
      { id: "done",    type: "end", config: {} },
    ],
    edges: [
      { from: "trigger", to: "work" },
      { from: "work", to: "notify" },
      { from: "notify", to: "done" },
    ],
  })
  const parentWithErrorPath = (childId: string, extra: Record<string, unknown> = {}) => workflowSchema.parse({
    id: "parent-err", version: 2, title: "parent", priority: 0, fanOut: false,
    envAllow: [], retention: { maxRuns: 10, maxDays: 10 },
    nodes: [
      { id: "trigger", type: "trigger.channel", config: { source: "manual" } },
      { id: "call",    type: "subProcess", config: { workflowId: childId, awaitCompletion: true, ...extra } },
      { id: "finish",  type: "action.send", config: { channel: "fake", chatId: "c", text: "child ok" } },
      { id: "alert",   type: "action.send", config: { channel: "fake", chatId: "c", text: "child {{call.status}}: {{call.error}}" } },
      { id: "done",    type: "end", config: {} },
    ],
    edges: [
      { from: "trigger", to: "call" },
      { from: "call", to: "finish" },
      { from: "call", fromPort: "error", to: "alert" },
      { from: "finish", to: "done" },
      { from: "alert", to: "done" },
    ],
  })

  it("child with a failing node: parent resumes and takes the error path", async () => {
    const store = new WorkflowStore({ baseDir: TEST_DIR })
    store.save(childFailsWf())
    store.save(parentWithErrorPath("child-fails"))
    const runs = new RunStore({ baseDir: TEST_DIR, nodeId: "node-a" })
    const sends: Array<{ text: string }> = []
    let attempts = 0
    const channels = {
      fake: { send: async (m: { text: string }) => { sends.push(m); return "m" } },
      down: { send: async () => { attempts++; throw new Error("channel is down") } },
    }
    const agents = { execute: async (): Promise<AgentExecuteResponse> => ({ content: "" }) }
    const dispatcher = new WorkflowDispatcher({ store, runs, nodeId: "node-a", channels, agents })

    await dispatcher.dispatch({
      trigger: { source: "manual" },
      entityRef: { backend: "manual", id: "e-fail" },
      event: { id: "evt-1", payload: {} },
    })
    await new Promise((r) => setTimeout(r, 150))

    const all = runs.list()
    const parent = all.find((r) => r.workflowId === "parent-err")!
    const child  = all.find((r) => r.workflowId === "child-fails")!
    expect(attempts).toBe(3)
    expect(child.status).toBe("failed")
    expect(parent.status).toBe("completed")
    expect(parent.pausedAt ?? null).toBeNull()
    // Only the error path ran, and it saw why the child failed.
    expect(sends).toHaveLength(1)
    expect(sends[0].text).toContain("child failed:")
    expect(sends[0].text).toContain("notify")
    expect(sends[0].text).toContain("channel is down")
    expect(parent.context.call).toMatchObject({ childRunId: child.id, status: "failed", port: "error", output: { did: "the work" } })
  })

  it("a canceled child also moves the parent to the error path", async () => {
    const store = new WorkflowStore({ baseDir: TEST_DIR })
    store.save(workflowSchema.parse({
      id: "child-waits", version: 2, title: "child waits", priority: 0, fanOut: false,
      envAllow: [], retention: { maxRuns: 10, maxDays: 10 },
      nodes: [
        { id: "trigger", type: "trigger.manual", config: {} },
        { id: "wait",    type: "signal.wait", config: { name: "never" } },
        { id: "done",    type: "end", config: {} },
      ],
      edges: [{ from: "trigger", to: "wait" }, { from: "wait", to: "done" }],
    }))
    store.save(parentWithErrorPath("child-waits"))
    const runs = new RunStore({ baseDir: TEST_DIR, nodeId: "node-a" })
    const sends: Array<{ text: string }> = []
    const channels = { fake: { send: async (m: { text: string }) => { sends.push(m); return "m" } } }
    const agents = { execute: async (): Promise<AgentExecuteResponse> => ({ content: "" }) }
    const dispatcher = new WorkflowDispatcher({ store, runs, nodeId: "node-a", channels, agents })

    await dispatcher.dispatch({
      trigger: { source: "manual" },
      entityRef: { backend: "manual", id: "e-cancel" },
      event: { id: "evt-1", payload: {} },
    })
    await new Promise((r) => setTimeout(r, 60))
    const child = runs.list().find((r) => r.workflowId === "child-waits")!
    expect(child.status).toBe("paused")
    expect(runs.list().find((r) => r.workflowId === "parent-err")!.status).toBe("paused")

    await dispatcher.cancelRun(child.id)
    await new Promise((r) => setTimeout(r, 60))

    const parent = runs.list().find((r) => r.workflowId === "parent-err")!
    expect(parent.status).toBe("completed")
    expect(sends).toHaveLength(1)
    expect(sends[0].text).toContain("child canceled:")
  })

  it("timeoutMin: the parent stops waiting, takes the error path, and the child is canceled", async () => {
    const store = new WorkflowStore({ baseDir: TEST_DIR })
    store.save(workflowSchema.parse({
      id: "child-waits", version: 2, title: "child waits", priority: 0, fanOut: false,
      envAllow: [], retention: { maxRuns: 10, maxDays: 10 },
      nodes: [
        { id: "trigger", type: "trigger.manual", config: {} },
        { id: "wait",    type: "signal.wait", config: { name: "never" } },
        { id: "done",    type: "end", config: {} },
      ],
      edges: [{ from: "trigger", to: "wait" }, { from: "wait", to: "done" }],
    }))
    // 0.002 minutes = 120 ms.
    store.save(parentWithErrorPath("child-waits", { timeoutMin: 0.002 }))
    const runs = new RunStore({ baseDir: TEST_DIR, nodeId: "node-a" })
    const sends: Array<{ text: string }> = []
    const channels = { fake: { send: async (m: { text: string }) => { sends.push(m); return "m" } } }
    const agents = { execute: async (): Promise<AgentExecuteResponse> => ({ content: "" }) }
    const timers = new TimerService({ baseDir: resolve(TEST_DIR, "_timer-base"), tickIntervalMs: 20 })
    const dispatcher = new WorkflowDispatcher({ store, runs, nodeId: "node-a", channels, agents, timers })
    timers.start()

    await dispatcher.dispatch({
      trigger: { source: "manual" },
      entityRef: { backend: "manual", id: "e-timeout" },
      event: { id: "evt-1", payload: {} },
    })
    await new Promise((r) => setTimeout(r, 50))
    const waiting = runs.list().find((r) => r.workflowId === "parent-err")!
    expect(waiting.status).toBe("paused")
    expect(waiting.pausedAt).toMatchObject({ kind: "subProcess" })
    expect((waiting.pausedAt as { timeoutAt?: string }).timeoutAt).toBeTruthy()

    await new Promise((r) => setTimeout(r, 500))
    timers.stop()

    const parent = runs.list().find((r) => r.workflowId === "parent-err")!
    const child  = runs.list().find((r) => r.workflowId === "child-waits")!
    expect(parent.status).toBe("completed")
    expect(parent.context.call).toMatchObject({ status: "timedOut", port: "error" })
    expect(sends).toHaveLength(1)
    expect(sends[0].text).toContain("child timedOut:")
    expect(child.status).toBe("canceled")
  })

  it("a child that completes before timeoutMin leaves on the main port and drops the timer", async () => {
    const store = new WorkflowStore({ baseDir: TEST_DIR })
    store.save(workflowSchema.parse({
      id: "child-ok", version: 2, title: "child ok", priority: 0, fanOut: false,
      envAllow: [], retention: { maxRuns: 10, maxDays: 10 },
      nodes: [
        { id: "trigger", type: "trigger.manual", config: {} },
        { id: "done",    type: "end", config: {} },
      ],
      edges: [{ from: "trigger", to: "done" }],
    }))
    store.save(parentWithErrorPath("child-ok", { timeoutMin: 30 }))
    const runs = new RunStore({ baseDir: TEST_DIR, nodeId: "node-a" })
    const sends: Array<{ text: string }> = []
    const channels = { fake: { send: async (m: { text: string }) => { sends.push(m); return "m" } } }
    const agents = { execute: async (): Promise<AgentExecuteResponse> => ({ content: "" }) }
    const timers = new TimerService({ baseDir: resolve(TEST_DIR, "_timer-base"), tickIntervalMs: 20 })
    const dispatcher = new WorkflowDispatcher({ store, runs, nodeId: "node-a", channels, agents, timers })

    await dispatcher.dispatch({
      trigger: { source: "manual" },
      entityRef: { backend: "manual", id: "e-ok" },
      event: { id: "evt-1", payload: {} },
    })
    await new Promise((r) => setTimeout(r, 100))

    const parent = runs.list().find((r) => r.workflowId === "parent-err")!
    expect(parent.status).toBe("completed")
    expect(parent.context.call).toMatchObject({ status: "completed", port: "done" })
    expect(sends.map((s) => s.text)).toEqual(["child ok"])
    expect(timers.list()).toHaveLength(0)
  })

  it("rejects a timeoutMin that is not a positive number", async () => {
    const store = new WorkflowStore({ baseDir: TEST_DIR })
    store.save(childFailsWf())
    store.save(parentWithErrorPath("child-fails", { timeoutMin: "soon" }))
    const runs = new RunStore({ baseDir: TEST_DIR, nodeId: "node-a" })
    const agents = { execute: async (): Promise<AgentExecuteResponse> => ({ content: "" }) }
    const dispatcher = new WorkflowDispatcher({ store, runs, nodeId: "node-a", channels: {}, agents })

    await dispatcher.dispatch({
      trigger: { source: "manual" },
      entityRef: { backend: "manual", id: "e-bad" },
      event: { id: "evt-1", payload: {} },
    })
    await new Promise((r) => setTimeout(r, 60))

    const all = runs.list()
    expect(all).toHaveLength(1)
    expect(all[0].status).toBe("failed")
    expect(all[0].history.at(-1)?.note).toContain("timeoutMin")
  })
})

describe("BPM Phase 2: gateway.parallel (fanOut + join)", () => {
  beforeEach(() => { rmSync(TEST_DIR, { recursive: true, force: true }); mkdirSync(TEST_DIR, { recursive: true }) })
  afterEach(() => rmSync(TEST_DIR, { recursive: true, force: true }))

  it("fires the join node exactly once after every upstream arrives", async () => {
    const store = new WorkflowStore({ baseDir: TEST_DIR })
    store.save(workflowSchema.parse({
      id: "parallel-demo", version: 2, title: "parallel", priority: 0, fanOut: false,
      envAllow: [], retention: { maxRuns: 10, maxDays: 10 },
      nodes: [
        { id: "trigger", type: "trigger.channel", config: { source: "manual" } },
        { id: "fan",     type: "gateway.parallel", config: { mode: "fanOut" } },
        { id: "a",       type: "action.send", config: { channel: "fake", chatId: "c", text: "branch a" } },
        { id: "b",       type: "action.send", config: { channel: "fake", chatId: "c", text: "branch b" } },
        { id: "c",       type: "action.send", config: { channel: "fake", chatId: "c", text: "branch c" } },
        { id: "join",    type: "gateway.parallel", config: { mode: "join" } },
        { id: "after",   type: "action.send", config: { channel: "fake", chatId: "c", text: "joined" } },
        { id: "done",    type: "end", config: {} },
      ],
      edges: [
        { from: "trigger", to: "fan" },
        { from: "fan", to: "a" },
        { from: "fan", to: "b" },
        { from: "fan", to: "c" },
        { from: "a", to: "join" },
        { from: "b", to: "join" },
        { from: "c", to: "join" },
        { from: "join", to: "after" },
        { from: "after", to: "done" },
      ],
    }))
    const runs = new RunStore({ baseDir: TEST_DIR, nodeId: "node-a" })
    const sends: Array<{ text: string }> = []
    const channels = { fake: { send: async (m: { text: string }) => { sends.push(m); return "m" } } }
    const agents = { execute: async (): Promise<AgentExecuteResponse> => ({ content: "" }) }
    const dispatcher = new WorkflowDispatcher({ store, runs, nodeId: "node-a", channels, agents })

    await dispatcher.dispatch({
      trigger: { source: "manual" },
      entityRef: { backend: "manual", id: "e-par" },
      event: { id: "evt-1", payload: {} },
    })
    await new Promise((r) => setTimeout(r, 80))

    const final = runs.list()[0]
    expect(final.status).toBe("completed")
    const byNode = final.history.map((h) => h.nodeId)
    // All three branches + one join + one after + one end.
    expect(byNode.filter((n) => n === "a")).toHaveLength(1)
    expect(byNode.filter((n) => n === "b")).toHaveLength(1)
    expect(byNode.filter((n) => n === "c")).toHaveLength(1)
    expect(byNode.filter((n) => n === "join")).toHaveLength(1)
    expect(byNode.filter((n) => n === "after")).toHaveLength(1)
    expect(sends.map((s) => s.text).sort()).toEqual(["branch a", "branch b", "branch c", "joined"].sort())
  })

  it("runs fan-out branches concurrently (not serially)", async () => {
    const store = new WorkflowStore({ baseDir: TEST_DIR })
    store.save(workflowSchema.parse({
      id: "parallel-timing", version: 2, title: "timing", priority: 0, fanOut: false,
      envAllow: [], retention: { maxRuns: 10, maxDays: 10 },
      nodes: [
        { id: "trigger", type: "trigger.channel", config: { source: "manual" } },
        { id: "fan",     type: "gateway.parallel", config: { mode: "fanOut" } },
        { id: "a",       type: "action.send", config: { channel: "slow", chatId: "c", text: "a" } },
        { id: "b",       type: "action.send", config: { channel: "slow", chatId: "c", text: "b" } },
        { id: "c",       type: "action.send", config: { channel: "slow", chatId: "c", text: "c" } },
        { id: "join",    type: "gateway.parallel", config: { mode: "join" } },
        { id: "done",    type: "end", config: {} },
      ],
      edges: [
        { from: "trigger", to: "fan" },
        { from: "fan", to: "a" }, { from: "fan", to: "b" }, { from: "fan", to: "c" },
        { from: "a", to: "join" }, { from: "b", to: "join" }, { from: "c", to: "join" },
        { from: "join", to: "done" },
      ],
    }))
    const runs = new RunStore({ baseDir: TEST_DIR, nodeId: "node-a" })
    // Each send takes 80ms. Serial execution would be 3*80 = 240ms; parallel
    // execution is ~80ms (the walk loop dispatches the whole batch at once).
    // Count overlap rather than stopwatch the run: "concurrently, not
    // serially" is a claim about whether two sends are ever in flight at
    // once, and asserting it directly is immune to how loaded the machine is.
    let inFlight = 0
    let maxInFlight = 0
    const channels = {
      slow: { send: async () => {
        inFlight++
        maxInFlight = Math.max(maxInFlight, inFlight)
        await new Promise((r) => setTimeout(r, 80))
        inFlight--
        return "m"
      } },
    }
    const agents = { execute: async (): Promise<AgentExecuteResponse> => ({ content: "" }) }
    const dispatcher = new WorkflowDispatcher({ store, runs, nodeId: "node-a", channels, agents })

    await dispatcher.dispatch({
      trigger: { source: "manual" },
      entityRef: { backend: "manual", id: "e-timing" },
      event: { id: "evt-1", payload: {} },
    })
    // Wait until the run finishes — the walk loop is async-kicked.
    let final = runs.list({ workflowId: "parallel-timing" })[0]
    for (let i = 0; i < 300 && (!final || final.status === "running"); i++) {
      await new Promise((r) => setTimeout(r, 10))
      final = runs.list({ workflowId: "parallel-timing" })[0]
    }
    expect(final.status).toBe("completed")
    // Serial execution would never have two sends open at the same moment.
    expect(maxInFlight).toBeGreaterThan(1)
  })

  it("no duplicate exec entries or stale joinCounters under 6-way fan-out", async () => {
    const store = new WorkflowStore({ baseDir: TEST_DIR })
    const branches = ["a", "b", "c", "d", "e", "f"]
    store.save(workflowSchema.parse({
      id: "parallel-race", version: 2, title: "race", priority: 0, fanOut: false,
      envAllow: [], retention: { maxRuns: 10, maxDays: 10 },
      nodes: [
        { id: "trigger", type: "trigger.channel", config: { source: "manual" } },
        { id: "fan",     type: "gateway.parallel", config: { mode: "fanOut" } },
        ...branches.map((id) => ({
          id, type: "action.send" as const,
          config: { channel: "fake", chatId: "c", text: id },
        })),
        { id: "join",    type: "gateway.parallel", config: { mode: "join" } },
        { id: "done",    type: "end", config: {} },
      ],
      edges: [
        { from: "trigger", to: "fan" },
        ...branches.map((id) => ({ from: "fan", to: id })),
        ...branches.map((id) => ({ from: id, to: "join" })),
        { from: "join", to: "done" },
      ],
    }))
    const runs = new RunStore({ baseDir: TEST_DIR, nodeId: "node-a" })
    const channels = {
      fake: { send: async () => {
        // Force a few microtask yields so branches actually interleave.
        for (let i = 0; i < 3; i++) await Promise.resolve()
        return "m"
      } },
    }
    const agents = { execute: async (): Promise<AgentExecuteResponse> => ({ content: "" }) }
    const dispatcher = new WorkflowDispatcher({ store, runs, nodeId: "node-a", channels, agents })

    await dispatcher.dispatch({
      trigger: { source: "manual" },
      entityRef: { backend: "manual", id: "e-race" },
      event: { id: "evt-1", payload: {} },
    })
    let final = runs.list({ workflowId: "parallel-race" })[0]
    for (let i = 0; i < 300 && (!final || final.status === "running"); i++) {
      await new Promise((r) => setTimeout(r, 10))
      final = runs.list({ workflowId: "parallel-race" })[0]
    }

    expect(final.status).toBe("completed")
    // Every branch + join + end execute exactly once.
    for (const id of branches) {
      expect(final.history.filter((h) => h.nodeId === id && h.status === "ok")).toHaveLength(1)
    }
    expect(final.history.filter((h) => h.nodeId === "join" && h.status === "ok")).toHaveLength(1)
    expect(final.history.filter((h) => h.nodeId === "done")).toHaveLength(1)
    // joinCounters should be empty — the join fired and consumed the entry.
    expect(final.joinCounters).toEqual({})
    // No duplicate idempotency keys (dedup held under concurrency).
    const keys = final.history.map((h) => h.idempotencyKey)
    expect(new Set(keys).size).toBe(keys.length)
  })
})

describe("BPM Phase 2: timer service + signal bus", () => {
  beforeEach(() => { rmSync(TEST_DIR, { recursive: true, force: true }); mkdirSync(TEST_DIR, { recursive: true }) })
  afterEach(() => rmSync(TEST_DIR, { recursive: true, force: true }))

  it("timer.boundary pauses the run and resumes when the timer fires", async () => {
    const { TimerService } = await import("../src/workflows/timers")
    const store = new WorkflowStore({ baseDir: TEST_DIR })
    store.save(workflowSchema.parse({
      id: "timer-demo", version: 2, title: "timer", priority: 0, fanOut: false,
      envAllow: [], retention: { maxRuns: 10, maxDays: 10 },
      nodes: [
        { id: "trigger", type: "trigger.channel", config: { source: "manual" } },
        { id: "before",  type: "action.send", config: { channel: "fake", chatId: "c", text: "before" } },
        { id: "wait",    type: "timer.boundary", config: { after: "PT1S" } },
        { id: "after",   type: "action.send", config: { channel: "fake", chatId: "c", text: "after fired at {{wait.firedAt}}" } },
        { id: "done",    type: "end", config: {} },
      ],
      edges: [
        { from: "trigger", to: "before" },
        { from: "before",  to: "wait" },
        { from: "wait",    to: "after" },
        { from: "after",   to: "done" },
      ],
    }))
    const runs = new RunStore({ baseDir: TEST_DIR, nodeId: "node-a" })
    const sends: Array<{ text: string }> = []
    const channels = { fake: { send: async (m: { text: string }) => { sends.push(m); return "m" } } }
    const agents = { execute: async (): Promise<AgentExecuteResponse> => ({ content: "" }) }
    const timers = new TimerService({ baseDir: resolve(TEST_DIR, "_timer-base"), tickIntervalMs: 50 })
    const dispatcher = new WorkflowDispatcher({ store, runs, nodeId: "node-a", channels, agents, timers })
    timers.start()

    await dispatcher.dispatch({
      trigger: { source: "manual" },
      entityRef: { backend: "manual", id: "e-tm" },
      event: { id: "evt-1", payload: {} },
    })
    await new Promise((r) => setTimeout(r, 60))
    // After the initial walk we should be paused on the timer.
    let snap = runs.list()[0]
    expect(snap.status).toBe("paused")
    expect(snap.pausedAt?.kind).toBe("timerWait")

    // Wait for the tick loop to fire and resume.
    await new Promise((r) => setTimeout(r, 1500))
    timers.stop()

    const final = runs.list()[0]
    expect(final.status).toBe("completed")
    expect(sends).toHaveLength(2)
    expect(sends[1].text).toContain("after fired at")
  })

  // #1816: a paused timer run must fire after a daemon restart, even when
  // its timer was lost while the daemon was down.
  describe("paused timer survives a daemon restart", () => {
    const timerWf = () => workflowSchema.parse({
      id: "timer-restart", version: 2, title: "timer restart", priority: 0, fanOut: false,
      envAllow: [], retention: { maxRuns: 10, maxDays: 10 },
      nodes: [
        { id: "trigger", type: "trigger.channel", config: { source: "manual" } },
        { id: "wait",    type: "timer.boundary", config: { after: "PT1S" } },
        { id: "after",   type: "action.send", config: { channel: "fake", chatId: "c", text: "fired" } },
        { id: "done",    type: "end", config: {} },
      ],
      edges: [
        { from: "trigger", to: "wait" },
        { from: "wait",    to: "after" },
        { from: "after",   to: "done" },
      ],
    })
    /** One daemon "boot": fresh stores, timer service and dispatcher over
     *  the same directory. The timer service is not started. */
    const boot = async (sends: Array<{ text: string }>, logs: string[] = []) => {
      const { TimerService } = await import("../src/workflows/timers")
      const store = new WorkflowStore({ baseDir: TEST_DIR })
      const runs = new RunStore({ baseDir: TEST_DIR, nodeId: "node-a" })
      const channels = { fake: { send: async (m: { text: string }) => { sends.push(m); return "m" } } }
      const agents = { execute: async (): Promise<AgentExecuteResponse> => ({ content: "" }) }
      const timers = new TimerService({ baseDir: resolve(TEST_DIR, "_timer-base"), tickIntervalMs: 50 })
      const dispatcher = new WorkflowDispatcher({ store, runs, nodeId: "node-a", channels, agents, timers, log: (m) => logs.push(m) })
      return { store, runs, timers, dispatcher }
    }
    const pauseOnTimer = async (sends: Array<{ text: string }>) => {
      const first = await boot(sends)
      first.store.save(timerWf())
      await first.dispatcher.dispatch({
        trigger: { source: "manual" },
        entityRef: { backend: "manual", id: "e-restart" },
        event: { id: "evt-1", payload: {} },
      })
      await new Promise((r) => setTimeout(r, 60))
      const paused = first.runs.list()[0]
      expect(paused.status).toBe("paused")
      expect(paused.pausedAt?.kind).toBe("timerWait")
      expect(first.timers.list()).toHaveLength(1)
      return { first, runId: paused.id }
    }
    const until = async (cond: () => boolean, ms = 3000) => {
      const end = Date.now() + ms
      while (!cond() && Date.now() < end) await new Promise((r) => setTimeout(r, 25))
    }

    it("fires a persisted timer that came due while the daemon was down", async () => {
      const sends: Array<{ text: string }> = []
      const { runId } = await pauseOnTimer(sends)
      // Daemon down past the due time, then a new boot.
      await new Promise((r) => setTimeout(r, 1100))
      const second = await boot(sends)
      second.timers.start()
      await until(() => second.runs.get(runId)?.status === "completed")
      second.timers.stop()
      expect(second.runs.get(runId)?.status).toBe("completed")
      expect(sends.map((s) => s.text)).toEqual(["fired"])
      expect(second.timers.list()).toHaveLength(0)
    })

    it("resumes an overdue paused run whose timer was lost, logged as timer-recovered", async () => {
      const sends: Array<{ text: string }> = []
      const { first, runId } = await pauseOnTimer(sends)
      // The timer is dropped while the run stays paused.
      first.timers.cancel({ runId })
      const logs: string[] = []
      const second = await boot(sends, logs)
      // Not overdue yet: the sweep leaves it alone.
      expect(await second.dispatcher.recoverOverdueTimers()).toBe(0)
      expect(second.runs.get(runId)?.status).toBe("paused")
      // Well past due: the sweep resumes it.
      expect(await second.dispatcher.recoverOverdueTimers(Date.now() + 5000)).toBe(1)
      await until(() => second.runs.get(runId)?.status === "completed")
      const run = second.runs.get(runId)!
      expect(run.status).toBe("completed")
      expect(sends.map((s) => s.text)).toEqual(["fired"])
      const entry = run.history.find((h) => h.nodeId === "wait" && h.status === "resumed")
      expect(entry?.note).toBe("timer-recovered")
      expect(logs.some((l) => l.includes("timer-recovered"))).toBe(true)
      // A second sweep finds nothing left to resume.
      expect(await second.dispatcher.recoverOverdueTimers(Date.now() + 5000)).toBe(0)
      expect(sends).toHaveLength(1)
    })

    it("the started timer service runs the sweep on boot", async () => {
      const sends: Array<{ text: string }> = []
      const { first, runId } = await pauseOnTimer(sends)
      first.timers.cancel({ runId })
      await new Promise((r) => setTimeout(r, 1200))
      const second = await boot(sends)
      second.timers.start()
      await until(() => second.runs.get(runId)?.status === "completed")
      second.timers.stop()
      expect(second.runs.get(runId)?.status).toBe("completed")
      expect(sends).toHaveLength(1)
    })

    it("scans every run only on the first sweep, then reads just the timer-paused runs", async () => {
      const sends: Array<{ text: string }> = []
      const d = await boot(sends)
      d.store.save(timerWf())
      let listCalls = 0
      const list = d.runs.list.bind(d.runs)
      d.runs.list = (opts) => { listCalls++; return list(opts) }
      expect(await d.dispatcher.recoverOverdueTimers()).toBe(0)
      expect(listCalls).toBe(1)
      // A run that pauses after the first sweep is still found.
      await d.dispatcher.dispatch({
        trigger: { source: "manual" },
        entityRef: { backend: "manual", id: "e-index" },
        event: { id: "evt-index", payload: {} },
      })
      await new Promise((r) => setTimeout(r, 60))
      const runId = list()[0].id
      expect(d.runs.get(runId)?.pausedAt?.kind).toBe("timerWait")
      d.timers.cancel({ runId })
      listCalls = 0
      expect(await d.dispatcher.recoverOverdueTimers(Date.now() + 5000)).toBe(1)
      await until(() => d.runs.get(runId)?.status === "completed")
      expect(d.runs.get(runId)?.status).toBe("completed")
      expect(await d.dispatcher.recoverOverdueTimers(Date.now() + 5000)).toBe(0)
      expect(listCalls).toBe(0)
    })
  })

  it("timer service keeps a timer file until its callback settles", async () => {
    const { TimerService } = await import("../src/workflows/timers")
    const baseDir = resolve(TEST_DIR, "_timer-settle")
    const a = new TimerService({ baseDir, tickIntervalMs: 20 })
    a.schedule({ runId: "r", workflowId: "w", nodeId: "n", fireAt: new Date(Date.now() - 1000).toISOString() })
    let release!: () => void
    let firesA = 0
    a.onFire(() => { firesA++; return new Promise<void>((r) => { release = r }) })
    a.start()
    await new Promise((r) => setTimeout(r, 80))
    a.stop()
    // Fired once, still on disk while the callback runs ("daemon dies here").
    expect(firesA).toBe(1)
    expect(a.list()).toHaveLength(1)
    // The next boot fires it again.
    const b = new TimerService({ baseDir, tickIntervalMs: 20 })
    let firesB = 0
    b.onFire(() => { firesB++ })
    b.start()
    await new Promise((r) => setTimeout(r, 80))
    b.stop()
    expect(firesB).toBe(1)
    expect(b.list()).toHaveLength(0)
    release()
  })

  it("signal.emit resumes a matching signal.wait in the same workflow", async () => {
    const store = new WorkflowStore({ baseDir: TEST_DIR })
    store.save(workflowSchema.parse({
      id: "signal-demo", version: 2, title: "signal", priority: 0, fanOut: false,
      envAllow: [], retention: { maxRuns: 10, maxDays: 10 },
      nodes: [
        { id: "trigger", type: "trigger.channel", config: { source: "manual" } },
        { id: "wait",    type: "signal.wait", config: { name: "approved", scope: "workflow" } },
        { id: "ok",      type: "action.send", config: { channel: "fake", chatId: "c", text: "got signal {{wait.name}}" } },
        { id: "done",    type: "end", config: {} },
      ],
      edges: [
        { from: "trigger", to: "wait" },
        { from: "wait",    to: "ok" },
        { from: "ok",      to: "done" },
      ],
    }))
    const runs = new RunStore({ baseDir: TEST_DIR, nodeId: "node-a" })
    const sends: Array<{ text: string }> = []
    const channels = { fake: { send: async (m: { text: string }) => { sends.push(m); return "m" } } }
    const agents = { execute: async (): Promise<AgentExecuteResponse> => ({ content: "" }) }
    const dispatcher = new WorkflowDispatcher({ store, runs, nodeId: "node-a", channels, agents })

    await dispatcher.dispatch({
      trigger: { source: "manual" },
      entityRef: { backend: "manual", id: "e-sig" },
      event: { id: "evt-1", payload: {} },
    })
    await new Promise((r) => setTimeout(r, 40))
    let paused = runs.list()[0]
    expect(paused.status).toBe("paused")
    expect(paused.pausedAt?.kind).toBe("signalWait")

    // Emit the signal — should fire resume.
    dispatcher.emitSignal({ name: "approved", scope: "workflow", workflowId: "signal-demo" })
    await new Promise((r) => setTimeout(r, 40))

    const final = runs.list()[0]
    expect(final.status).toBe("completed")
    expect(sends[0].text).toBe("got signal approved")
  })

  it("signal.wait in scope=workflow ignores signals from other workflows", async () => {
    const { SignalBus, matchesSignal } = await import("../src/workflows/signals")
    const ok = matchesSignal(
      { name: "x", scope: "workflow", workflowId: "a", match: {} },
      { name: "x", scope: "workflow", workflowId: "a", payload: {}, emittedAt: "t" },
    )
    expect(ok).toBe(true)
    const cross = matchesSignal(
      { name: "x", scope: "workflow", workflowId: "a", match: {} },
      { name: "x", scope: "workflow", workflowId: "b", payload: {}, emittedAt: "t" },
    )
    expect(cross).toBe(false)
    const global = matchesSignal(
      { name: "x", scope: "global", workflowId: "a", match: {} },
      { name: "x", scope: "global", workflowId: "b", payload: {}, emittedAt: "t" },
    )
    expect(global).toBe(true)
    // Sanity: unused import usage.
    expect(typeof SignalBus).toBe("function")
  })
})

// ---------------- Phase 3: KPIs + renderers + CLI primitives ----------------

// ---------------- Phase 4: DMN rule node ----------------

describe("BPM Phase 4: DMN rule node", () => {
  beforeEach(() => { rmSync(TEST_DIR, { recursive: true, force: true }); mkdirSync(TEST_DIR, { recursive: true }) })
  afterEach(() => rmSync(TEST_DIR, { recursive: true, force: true }))

  it("first matching row selects the port; default fires when none match", async () => {
    const store = new WorkflowStore({ baseDir: TEST_DIR })
    store.save(workflowSchema.parse({
      id: "rule-demo", version: 2, title: "rule", priority: 0, fanOut: false,
      envAllow: [], retention: { maxRuns: 10, maxDays: 10 },
      nodes: [
        { id: "trigger", type: "trigger.channel", config: { source: "manual" } },
        { id: "classify", type: "rule", config: {
          inputs: ["{{trigger.tier}}", "{{trigger.amount}}"],
          rules: [
            { when: ["gold", ">100"], to: "vip",  output: { route: "vip" } },
            { when: ["*", ">50"],     to: "high", output: { route: "high" } },
          ],
          default: { to: "low", output: { route: "low" } },
        }},
        { id: "vip",  type: "action.send", config: { channel: "fake", chatId: "c", text: "VIP {{classify.route}}" } },
        { id: "high", type: "action.send", config: { channel: "fake", chatId: "c", text: "HIGH {{classify.route}}" } },
        { id: "low",  type: "action.send", config: { channel: "fake", chatId: "c", text: "LOW {{classify.route}}" } },
        { id: "done", type: "end", config: {} },
      ],
      edges: [
        { from: "trigger", to: "classify" },
        { from: "classify", fromPort: "vip",  to: "vip" },
        { from: "classify", fromPort: "high", to: "high" },
        { from: "classify", fromPort: "low",  to: "low" },
        { from: "vip",  to: "done" },
        { from: "high", to: "done" },
        { from: "low",  to: "done" },
      ],
    }))
    const runs = new RunStore({ baseDir: TEST_DIR, nodeId: "node-a" })
    const sends: Array<{ text: string }> = []
    const channels = { fake: { send: async (m: { text: string }) => { sends.push(m); return "m" } } }
    const agents = { execute: async (): Promise<AgentExecuteResponse> => ({ content: "" }) }
    const dispatcher = new WorkflowDispatcher({ store, runs, nodeId: "node-a", channels, agents })

    const run = async (payload: Record<string, unknown>, id: string) => {
      await dispatcher.dispatch({
        trigger: { source: "manual" },
        entityRef: { backend: "manual", id },
        event: { id: "evt-" + id, payload },
      })
      await new Promise((r) => setTimeout(r, 30))
    }
    // Exactly one message per run: the one for the row that matched (#3203).
    await run({ tier: "gold",   amount: "500" }, "e1")
    expect(sends.map((s) => s.text)).toEqual(["VIP vip"])
    await run({ tier: "silver", amount: "75" },  "e2")
    expect(sends.map((s) => s.text)).toEqual(["VIP vip", "HIGH high"])
    await run({ tier: "bronze", amount: "5" },   "e3")
    expect(sends.map((s) => s.text)).toEqual(["VIP vip", "HIGH high", "LOW low"])
  })

  it("lintWorkflow flags rule nodes with unknown outgoing ports", () => {
    const wf = workflowSchema.parse({
      id: "rule-bad", version: 2, title: "bad rule", priority: 0, fanOut: false,
      envAllow: [], retention: { maxRuns: 10, maxDays: 10 },
      nodes: [
        { id: "trigger", type: "trigger.channel", config: { source: "manual" } },
        { id: "classify", type: "rule", config: {
          inputs: ["{{trigger.x}}"],
          rules: [{ when: ["*"], to: "match", output: {} }],
          default: { to: "fallback", output: {} },
        }},
        { id: "match",    type: "end", config: {} },
        { id: "fallback", type: "end", config: {} },
      ],
      edges: [
        { from: "trigger", to: "classify" },
        { from: "classify", fromPort: "match",    to: "match" },
        { from: "classify", fromPort: "fallback", to: "fallback" },
        { from: "classify", fromPort: "undeclared", to: "match" },
      ],
    })
    const issues = lintWorkflow(wf)
    expect(issues.some((i) => i.includes("undeclared"))).toBe(true)
  })
})

// The Slack user-task renderer was removed alongside the Slack channel
// adapter (zero traffic on any node, ever — see
// docs/architecture/surface-reduction.md). The Telegram and WhatsApp
// renderers above cover the same one-click-URL vs deep-link branching.
