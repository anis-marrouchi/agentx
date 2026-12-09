import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { mkdirSync, rmSync } from "fs"
import { resolve } from "path"
import {
  RunStore,
  WorkflowStore,
  WorkflowDispatcher,
  lintWorkflow,
  workflowSchema,
  type AgentExecuteResponse,
  type WorkflowRun,
} from "../src/workflows"

// A branch or rule that picks a port with nowhere to go stops the run
// (#3203): the save check flags the missing edge, and the walk ends the
// run `failed` and tells the owner once.

const TEST_DIR = resolve(__dirname, "../.test-workflow-dead-port-3203")

const until = async (fn: () => boolean, ms = 2000) => {
  const end = Date.now() + ms
  while (!fn()) {
    if (Date.now() > end) throw new Error("condition not met in time")
    await new Promise((r) => setTimeout(r, 10))
  }
}

const base = { version: 2, title: "dead port", priority: 0, fanOut: false, envAllow: [], retention: { maxRuns: 10, maxDays: 10 } }
const isGo = { kind: "equals", params: { path: "trigger.pick", value: "go" } }

/** trigger → pick (branch: go | stay) → send → done. `stay` has no edge
 *  unless `wired`. */
function branchWorkflow(id: string, opts: { trigger: string; wired?: boolean; noDefault?: boolean; unported?: boolean }) {
  return workflowSchema.parse({
    ...base, id,
    nodes: [
      { id: "trigger", type: opts.trigger, config: opts.trigger === "trigger.channel" ? { source: "manual" } : {} },
      { id: "pick", type: "branch", config: { cases: [{ when: isGo, to: "go" }], ...(opts.noDefault ? {} : { default: "stay" }) } },
      { id: "send", type: "action.send", config: { channel: "fake", chatId: "c", text: "went" } },
      { id: "done", type: "end", config: {} },
    ],
    edges: [
      { from: "trigger", to: "pick" },
      { from: "pick", fromPort: "go", to: "send" },
      ...(opts.wired ? [{ from: "pick", fromPort: "stay", to: "done" }] : []),
      ...(opts.unported ? [{ from: "pick", to: "send" }] : []),
      { from: "send", to: "done" },
    ],
  })
}

function harness() {
  const store = new WorkflowStore({ baseDir: TEST_DIR })
  const runs = new RunStore({ baseDir: TEST_DIR, nodeId: "node-a" })
  const sends: string[] = []
  const ended: WorkflowRun[] = []
  const agents = { execute: async (): Promise<AgentExecuteResponse> => ({ content: "" }) }
  const dispatcher = new WorkflowDispatcher({
    store, runs, nodeId: "node-a", agents,
    channels: { fake: { send: async (m: { text: string }) => { sends.push(m.text); return "m" } } },
    onRunEnded: (run) => { ended.push(run) },
  })
  return { store, runs, sends, ended, dispatcher }
}

async function dispatch(h: ReturnType<typeof harness>, id: string, payload: Record<string, unknown>): Promise<WorkflowRun> {
  const res = await h.dispatcher.dispatch({
    trigger: { source: "manual" },
    entityRef: { backend: "manual", id },
    event: { id: "evt-" + id, payload },
  })
  expect(res.runs).toHaveLength(1)
  const runId = res.runs[0]!.id
  await until(() => h.runs.get(runId)!.status !== "running")
  return h.runs.get(runId)!
}

describe("#3203 lint: every declared port needs an edge", () => {
  it("flags a branch case port and a branch default with no edge", () => {
    const wf = workflowSchema.parse({
      ...base, id: "lint-branch",
      nodes: [
        { id: "trigger", type: "trigger.manual", config: {} },
        { id: "pick", type: "branch", config: { cases: [{ when: isGo, to: "go" }, { when: isGo, to: "maybe" }], default: "stay" } },
        { id: "done", type: "end", config: {} },
      ],
      edges: [{ from: "trigger", to: "pick" }, { from: "pick", fromPort: "go", to: "done" }],
    })
    const issues = lintWorkflow(wf)
    expect(issues).toContain('branch "pick" port "maybe" has no edge; add an edge to an end node if the run should stop here')
    expect(issues).toContain('branch "pick" port "stay" has no edge; add an edge to an end node if the run should stop here')
    expect(issues.some((i) => i.includes('port "go" has no edge'))).toBe(false)
  })

  it("flags a rule row's port and its default port with no edge", () => {
    const wf = workflowSchema.parse({
      ...base, id: "lint-rule",
      nodes: [
        { id: "trigger", type: "trigger.manual", config: {} },
        { id: "classify", type: "rule", config: { inputs: ["{{trigger.x}}"], rules: [{ when: ["a"], to: "a" }, { when: ["b"], to: "b" }], default: { to: "other" } } },
        { id: "done", type: "end", config: {} },
      ],
      edges: [{ from: "trigger", to: "classify" }, { from: "classify", fromPort: "a", to: "done" }],
    })
    const issues = lintWorkflow(wf)
    expect(issues).toContain('rule "classify" port "b" has no edge; add an edge to an end node if the run should stop here')
    expect(issues).toContain('rule "classify" port "other" has no edge; add an edge to an end node if the run should stop here')
    expect(issues.some((i) => i.includes('port "a" has no edge'))).toBe(false)
  })

  it("passes when every port has an edge, one of them to an end node", () => {
    expect(lintWorkflow(branchWorkflow("lint-ok", { trigger: "trigger.manual", wired: true }))).toEqual([])
  })
})

describe("#3203 walk: a port with nowhere to go stops the run", () => {
  beforeEach(() => { rmSync(TEST_DIR, { recursive: true, force: true }); mkdirSync(TEST_DIR, { recursive: true }) })
  afterEach(() => rmSync(TEST_DIR, { recursive: true, force: true }))

  it("a top-level run ends failed with the stop note and the owner is told once", async () => {
    const h = harness()
    h.store.save(branchWorkflow("top", { trigger: "trigger.channel" }))
    const run = await dispatch(h, "e1", { pick: "other" })
    expect(run.status).toBe("failed")
    expect(run.pending).toEqual([])
    const last = run.history.at(-1)!
    expect(last).toMatchObject({ nodeId: "pick", status: "failed", note: 'stopped: pick picked "stay", which leads nowhere' })
    await new Promise((r) => setTimeout(r, 30))
    expect(h.ended.map((r) => r.id)).toEqual([run.id])
    expect(h.sends).toEqual([])
  })

  it("a follow-up run ends failed, not completed", async () => {
    const h = harness()
    h.store.save(branchWorkflow("follow", { trigger: "trigger.manual" }))
    const { run } = await h.dispatcher.startRun({ workflowId: "follow", inputs: { pick: "other" } })
    await until(() => h.runs.get(run!.id)!.status !== "running")
    const after = h.runs.get(run!.id)!
    expect(after.status).toBe("failed")
    expect(after.history.at(-1)?.note).toBe('stopped: pick picked "stay", which leads nowhere')
    await until(() => h.ended.length > 0)
    await new Promise((r) => setTimeout(r, 30))
    expect(h.ended.map((r) => r.id)).toEqual([run!.id])
  })

  it("a straight follow-up run with no branch still ends completed", async () => {
    const h = harness()
    h.store.save(workflowSchema.parse({
      ...base, id: "straight",
      nodes: [
        { id: "trigger", type: "trigger.manual", config: {} },
        { id: "send", type: "action.send", config: { channel: "fake", chatId: "c", text: "hi" } },
      ],
      edges: [{ from: "trigger", to: "send" }],
    }))
    const { run } = await h.dispatcher.startRun({ workflowId: "straight" })
    await until(() => h.runs.get(run!.id)!.status !== "running")
    expect(h.runs.get(run!.id)!.status).toBe("completed")
    expect(h.sends).toEqual(["hi"])
  })

  it("a branch with no match and no default stops the run, even with an edge without a port", async () => {
    const h = harness()
    h.store.save(branchWorkflow("nomatch", { trigger: "trigger.channel", noDefault: true, unported: true }))
    const run = await dispatch(h, "e2", { pick: "other" })
    expect(run.status).toBe("failed")
    expect(run.history.at(-1)?.note).toBe("stopped: pick matched no case and has no default, which leads nowhere")
    await new Promise((r) => setTimeout(r, 30))
    expect(h.sends).toEqual([])
    expect(h.ended).toHaveLength(1)
  })

  it("a branch that picks a wired port still runs on", async () => {
    const h = harness()
    h.store.save(branchWorkflow("wired", { trigger: "trigger.channel", wired: true }))
    const run = await dispatch(h, "e3", { pick: "go" })
    expect(run.status).toBe("completed")
    expect(h.sends).toEqual(["went"])
    expect(h.ended).toEqual([])
  })
})
