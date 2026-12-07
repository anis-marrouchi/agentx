import { afterEach, beforeEach, describe, it, expect } from "vitest"
import { mkdirSync, rmSync } from "fs"
import { resolve } from "path"
import { MR_FLOW_SIGNAL, MR_FLOW_WORKFLOW, MrReadyBridge, isPassNote, liveShaOf, type MrFlowSignal, type MrReadyFlowConfig } from "../src/channels/mr-ready-flow"
import { setMrFlowActionDeps } from "../src/channels/mr-ready-flow-actions"
import { ensureMrReadyFlowWorkflow } from "../src/channels/mr-ready-flow-workflow"
import { registerAllBuiltins } from "../src/actions/builtin"
import { RunStore, WorkflowStore, WorkflowDispatcher, lintWorkflow, type AgentExecuteResponse } from "../src/workflows"
import { mergeRequestEventInfo, type GitLabMREvent } from "../src/channels/gitlab"

function mrEvent(attrs: Partial<GitLabMREvent["object_attributes"]>, changes?: GitLabMREvent["changes"]): GitLabMREvent {
  return {
    object_kind: "merge_request",
    user: { name: "Dev", username: "dev" },
    project: { path_with_namespace: "grp/app", web_url: "https://gitlab.example.test/grp/app" },
    object_attributes: {
      iid: 7, title: "feat: x", description: "", state: "opened", action: "update", source_branch: "7-x", target_branch: "main",
      url: "https://gitlab.example.test/grp/app/-/merge_requests/7", last_commit: { id: "abc1234def" }, draft: false, ...attrs,
    },
    ...(changes ? { changes } : {}),
  } as GitLabMREvent
}

const ready = () => mergeRequestEventInfo(mrEvent({}, { draft: { previous: true, current: false } }))!

describe("MR ready detection", () => {
  it("sees draft -> ready from changes.draft and from a title losing Draft:", () => {
    expect(ready().readyNow).toBe(true)
    expect(mergeRequestEventInfo(mrEvent({}, { title: { previous: "Draft: feat: x", current: "feat: x" } }))!.readyNow).toBe(true)
    expect(mergeRequestEventInfo(mrEvent({ action: "open" }))!.readyNow).toBe(true)
  })
  it("not for a draft, a plain edit or a push", () => {
    expect(mergeRequestEventInfo(mrEvent({ action: "open", draft: true }))!.readyNow).toBeUndefined()
    expect(mergeRequestEventInfo(mrEvent({}, { title: { previous: "a", current: "b" } }))!.readyNow).toBeUndefined()
    expect(mergeRequestEventInfo(mrEvent({ oldrev: "0000000" }))!.readyNow).toBeUndefined()
  })
})


function bridge(cfg: MrReadyFlowConfig = { reviewer: "rev-agent", deployer: "ops-agent" }) {
  const runs = new Set<string>()
  const started: string[] = []
  const signals: MrFlowSignal[] = []
  const b = new MrReadyBridge({
    config: () => cfg,
    hasRun: (mr) => runs.has(mr),
    start: (i) => { started.push(i.mr); runs.add(i.mr) },
    signal: (p) => { signals.push(p) },
    log: () => {},
  })
  return { b, runs, started, signals }
}

const note = (agentId: string, text: string) => ({ repo: "grp/app", number: 7, text, author: `${agentId}_bot`, agentId, url: "https://gitlab.example.test/n/1" })

describe("MrReadyBridge (#3122 AC3): GitLab events into the mr-ready-flow workflow", () => {
  it("Ready starts one run per MR", () => {
    const { b, started } = bridge()
    b.onMergeRequest(ready())
    b.onMergeRequest(ready())
    expect(started).toEqual(["grp/app!7"])
  })

  it("off with no reviewer, and only in listed projects", () => {
    expect((() => { const x = bridge({}); x.b.onMergeRequest(ready()); return x.started })()).toEqual([])
    expect((() => { const x = bridge({ reviewer: "r", projects: ["grp/other"] }); x.b.onMergeRequest(ready()); return x.started })()).toEqual([])
  })

  it("notes become signals: the reviewer's PASS, live notes, a close; nothing for FAIL, CHANGES NEEDED or not live", () => {
    const { b, signals } = bridge()
    b.onNote(note("rev-agent", "PASS"))
    expect(signals).toEqual([]) // no run yet
    b.onMergeRequest(ready())
    b.onNote(note("other-agent", "PASS"))
    b.onNote(note("rev-agent", "FAIL: AC2 not met"))
    b.onNote(note("rev-agent", "retest PASS, but 2 CHANGES NEEDED"))
    b.onNote(note("ops-agent", "Merged 8a02e46e. Not live yet: live scenes still differ."))
    b.onNote(note("ops-agent", "Deploy not live: build failed at 8a02e46e"))
    expect(signals).toEqual([])
    b.onNote(note("rev-agent", "Verdict: PASS"))
    b.onNote(note("ops-agent", "Live on main at 9f8e7d6c"))
    b.onNote(note("pm-agent", "live at 63940e7"))
    b.onMergeRequest(mergeRequestEventInfo(mrEvent({ action: "close" }))!)
    expect(signals.map((s) => s.kind)).toEqual(["pass", "live-deployer", "live", "closed"])
    expect(signals[1]).toMatchObject({ mr: "grp/app!7", by: "ops-agent", sha: "9f8e7d6c", proof: "https://gitlab.example.test/n/1" })
  })

  it("verdict and live readers", () => {
    expect(isPassNote("Verdict: PASS")).toBe(true)
    expect(isPassNote("passes")).toBe(false)
    expect(isPassNote("PASS on B1, FAIL on B2")).toBe(false)
    expect(isPassNote("retest PASS, but 2 CHANGES NEEDED")).toBe(false)
    expect(liveShaOf("live at 63940e7")).toBe("63940e7")
    expect(liveShaOf("merged 63940e7")).toBeNull()
    // Hakim's review of #3123: notes we post every day.
    expect(liveShaOf("Merged 8a02e46e. Not live yet: live scenes still differ.")).toBeNull()
    expect(liveShaOf("Deploy not live: build failed at 8a02e46e")).toBeNull()
    expect(liveShaOf("8a02e46e isn't live")).toBeNull()
    expect(liveShaOf("8a02e46e is not deployed, live check later")).toBeNull()
  })
})

describe("mr-ready-flow workflow (#3122 AC3): the steps run as a workflow", () => {
  const dir = resolve(__dirname, "../.test-mr-ready-flow")
  beforeEach(() => { rmSync(dir, { recursive: true, force: true }); mkdirSync(dir, { recursive: true }) })
  afterEach(() => { rmSync(dir, { recursive: true, force: true }); setMrFlowActionDeps(null) })

  function engine(cfg: MrReadyFlowConfig = { reviewer: "rev-agent", deployer: "ops-agent" }) {
    registerAllBuiltins()
    expect(ensureMrReadyFlowWorkflow(dir)).toBe(true)
    expect(ensureMrReadyFlowWorkflow(dir)).toBe(false)
    const store = new WorkflowStore({ baseDir: dir })
    const runs = new RunStore({ baseDir: dir, nodeId: "node-a" })
    const agents = { execute: async (): Promise<AgentExecuteResponse> => ({ content: "" }) }
    const dispatcher = new WorkflowDispatcher({ store, runs, nodeId: "node-a", channels: {}, agents })
    const sent: Array<{ to: string; message: string }> = []
    const closed: Array<{ id: string; evidence: string }> = []
    setMrFlowActionDeps({
      config: () => cfg,
      handOff: (to, message) => { sent.push({ to, message }) },
      openItem: () => "prm-1",
      closeItem: (id, evidence) => { closed.push({ id, evidence }) },
      log: () => {},
    })
    const b = new MrReadyBridge({
      config: () => cfg,
      hasRun: (mr) => runs.list({ workflowId: MR_FLOW_WORKFLOW, active: true }).some((r) => r.entityRef.id === mr),
      start: async (inputs) => { await dispatcher.startRun({ workflowId: MR_FLOW_WORKFLOW, inputs, entityRef: { backend: "gitlab", id: inputs.mr } }) },
      signal: (p) => { dispatcher.emitSignal({ name: MR_FLOW_SIGNAL, workflowId: MR_FLOW_WORKFLOW, payload: { ...p } }) },
      log: () => {},
    })
    return { store, runs, b, sent, closed }
  }
  const tick = () => new Promise((r) => setTimeout(r, 60))

  it("installs a valid workflow with no lint issues", () => {
    const { store } = engine()
    const wf = store.get(MR_FLOW_WORKFLOW)!
    expect(wf).toBeTruthy()
    expect(lintWorkflow(wf).filter((i) => i.severity === "error")).toEqual([])
  })

  it("Ready -> reviewer; ignored notes wait; PASS -> deployer; not-live waits; live closes the item", async () => {
    const { runs, b, sent, closed } = engine()
    b.onMergeRequest(ready())
    await tick()
    b.onMergeRequest(ready())
    await tick()
    expect(runs.list({ workflowId: MR_FLOW_WORKFLOW })).toHaveLength(1)
    expect(sent.map((s) => s.to)).toEqual(["rev-agent"])
    b.onNote(note("pm-agent", "live at 63940e7")) // a live note before the PASS, not from the deployer
    await tick()
    expect(runs.list({ workflowId: MR_FLOW_WORKFLOW })[0].pausedAt).toMatchObject({ kind: "signalWait", nodeId: "wait_pass" })
    b.onNote(note("rev-agent", "PASS"))
    await tick()
    expect(sent.map((s) => s.to)).toEqual(["rev-agent", "ops-agent"])
    b.onNote(note("ops-agent", "Merged 8a02e46e. Not live yet: live scenes still differ."))
    await tick()
    expect(closed).toEqual([])
    b.onNote({ ...note("ops-agent", "Live on main at 9f8e7d6c"), url: "https://gitlab.example.test/n/2" })
    await tick()
    expect(closed).toEqual([{ id: "prm-1", evidence: "https://gitlab.example.test/n/2" }])
    expect(runs.list({ workflowId: MR_FLOW_WORKFLOW })[0].status).toBe("completed")
  })

  it("closed without a merge closes the item and ends the run", async () => {
    const { runs, b, sent, closed } = engine()
    b.onMergeRequest(ready())
    await tick()
    b.onMergeRequest(mergeRequestEventInfo(mrEvent({ action: "close" }))!)
    await tick()
    expect(sent.map((s) => s.to)).toEqual(["rev-agent"])
    expect(closed[0].id).toBe("prm-1")
    expect(runs.list({ workflowId: MR_FLOW_WORKFLOW })[0].status).toBe("completed")
  })

  it("a signal for another MR does not move this run", async () => {
    const { runs, b, sent } = engine()
    b.onMergeRequest(ready())
    await tick()
    b.onNote({ ...note("rev-agent", "PASS"), number: 8 })
    await tick()
    expect(sent.map((s) => s.to)).toEqual(["rev-agent"])
    expect(runs.list({ workflowId: MR_FLOW_WORKFLOW })[0].status).toBe("paused")
  })
})
