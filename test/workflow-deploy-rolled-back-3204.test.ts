import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { mkdirSync, readFileSync, rmSync } from "fs"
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
import { actionSchema } from "../src/actions/types"

// A dev deploy that fails or rolls back must not end `completed` with
// nobody woken (#3204). The deploy step routes its failure (action.run
// onError "continue"), the owner is woken by the deploy-rolled-back child,
// and the parent run ends `failed`.

const registry = vi.hoisted(() => ({ actions: new Map<string, unknown>() }))
vi.mock("../src/actions/store", () => ({
  ActionStore: class { get(id: string) { return registry.actions.get(id) ?? null } },
}))

const TEST_DIR = resolve(__dirname, "../.test-workflow-deploy-rolled-back-3204")
const CHILD = JSON.parse(readFileSync(resolve(__dirname, "../examples/workflows/deploy-rolled-back.json"), "utf-8"))

const until = async (fn: () => boolean, ms = 4000) => {
  const end = Date.now() + ms
  while (!fn()) {
    if (Date.now() > end) throw new Error("condition not met in time")
    await new Promise((r) => setTimeout(r, 10))
  }
}

const base = { version: 2, priority: 0, fanOut: false, envAllow: [], retention: { maxRuns: 10, maxDays: 10 } }

function shellAction(id: string, command: string) {
  return actionSchema.parse({ id, title: id, kind: "shell", timeoutMs: 10_000, inputs: [], command })
}

/** trigger → deploy_wait → gate (ok → done | fail → report → rolled_back → deploy_failed). */
function parentWorkflow(opts: { onError?: string } = { onError: "continue" }) {
  return workflowSchema.parse({
    ...base, id: "app-merge-deploy", title: "merge → deploy",
    nodes: [
      { id: "trigger", type: "trigger.manual", config: {} },
      { id: "deploy_wait", type: "action.run", config: { actionId: "deploy-wait", ...(opts.onError ? { onError: opts.onError } : {}) } },
      { id: "gate_deploy", type: "branch", config: { cases: [{ when: { kind: "equals", params: { path: "deploy_wait.ok", value: true } }, to: "report_ok" }], default: "report_failed" } },
      { id: "report_ok", type: "action.send", config: { channel: "fake", chatId: "{{trigger.chatId}}", text: "deployed" } },
      { id: "report_failed", type: "action.send", config: { channel: "fake", chatId: "{{trigger.chatId}}", text: "deploy failed:\n{{deploy_wait.output}}" } },
      {
        id: "rolled_back", type: "subProcess",
        config: {
          workflowId: "deploy-rolled-back",
          inputMap: { in: {
            target: "app-dev",
            verifyOutput: "{{deploy_wait.output}}",
            mergeRequest: "{{trigger.mergeRequest}}",
            channel: "fake",
            chatId: "{{trigger.chatId}}",
          } },
        },
      },
      { id: "done", type: "end", config: { status: "completed" } },
      { id: "deploy_failed", type: "end", config: { status: "failed" } },
    ],
    edges: [
      { from: "trigger", to: "deploy_wait" },
      { from: "deploy_wait", to: "gate_deploy" },
      { from: "gate_deploy", fromPort: "report_ok", to: "report_ok" },
      { from: "gate_deploy", fromPort: "report_failed", to: "report_failed" },
      { from: "report_ok", to: "done" },
      { from: "report_failed", to: "rolled_back" },
      { from: "rolled_back", to: "deploy_failed" },
      { from: "rolled_back", fromPort: "error", to: "deploy_failed" },
    ],
  })
}

function harness(ownerReply: string | { error: string }) {
  const store = new WorkflowStore({ baseDir: TEST_DIR })
  const runs = new RunStore({ baseDir: TEST_DIR, nodeId: "node-a" })
  const sends: string[] = []
  const calls: { agentId: string; message: string }[] = []
  const agents = {
    execute: async (req: { agentId: string; message: string }): Promise<AgentExecuteResponse> => {
      calls.push({ agentId: req.agentId, message: req.message })
      if (req.agentId === "owner-agent") {
        return typeof ownerReply === "string" ? { content: ownerReply } : { content: "", error: ownerReply.error, errorKind: "timeout" }
      }
      return { content: "on it" }
    },
  }
  const dispatcher = new WorkflowDispatcher({
    store, runs, nodeId: "node-a", agents,
    channels: { fake: { send: async (m: { text: string }) => { sends.push(m.text); return "m" } } },
  })
  store.save(workflowSchema.parse(CHILD))
  return { store, runs, sends, calls, dispatcher }
}

async function runParent(h: ReturnType<typeof harness>): Promise<WorkflowRun> {
  const { run } = await h.dispatcher.startRun({
    workflowId: "app-merge-deploy",
    inputs: { chatId: "thread-1", mergeRequest: "https://git.example.com/app/-/merge_requests/7" },
  })
  await until(() => ["completed", "failed", "canceled"].includes(h.runs.get(run!.id)!.status))
  return h.runs.get(run!.id)!
}

function childOf(h: ReturnType<typeof harness>, parent: WorkflowRun): WorkflowRun {
  const entry = parent.history.find((e) => e.nodeId === "rolled_back" && e.output && "childRunId" in e.output)
  return h.runs.get(String(entry!.output!.childRunId))!
}

describe("#3204 action.run onError", () => {
  beforeEach(() => {
    rmSync(TEST_DIR, { recursive: true, force: true }); mkdirSync(TEST_DIR, { recursive: true })
    registry.actions.clear()
    registry.actions.set("deploy-wait", shellAction("deploy-wait", "echo 'DEPLOY FAILED: run 42 concluded failure'; exit 1"))
  })
  afterEach(() => rmSync(TEST_DIR, { recursive: true, force: true }))

  it("without onError a failed action still fails the run at the step", async () => {
    const h = harness("RESULT: refix")
    h.store.save(parentWorkflow({}))
    const run = await runParent(h)
    expect(run.status).toBe("failed")
    expect(run.history.at(-1)).toMatchObject({ nodeId: "deploy_wait", status: "failed" })
    expect(h.calls).toEqual([])
  })

  it("rejects an onError value it does not know", async () => {
    const h = harness("RESULT: refix")
    h.store.save(parentWorkflow({ onError: "ignore" }))
    const run = await runParent(h)
    expect(run.status).toBe("failed")
    expect(run.history.at(-1)?.note).toContain('invalid onError "ignore"')
  })

  it("a passing deploy still ends completed and wakes nobody", async () => {
    registry.actions.set("deploy-wait", shellAction("deploy-wait", "echo 'OK deploy run 42 success'"))
    const h = harness("RESULT: refix")
    h.store.save(parentWorkflow())
    const run = await runParent(h)
    expect(run.status).toBe("completed")
    expect(h.sends).toEqual(["deployed"])
    expect(h.calls).toEqual([])
  })
})

describe("#3204 a rolled-back deploy wakes its owner and ends failed", () => {
  beforeEach(() => {
    rmSync(TEST_DIR, { recursive: true, force: true }); mkdirSync(TEST_DIR, { recursive: true })
    registry.actions.clear()
    registry.actions.set("deploy-wait", shellAction("deploy-wait", "echo 'DEPLOY FAILED: run 42 concluded failure'; exit 1"))
  })
  afterEach(() => rmSync(TEST_DIR, { recursive: true, force: true }))

  it("the example child passes the save check: every port has an edge", () => {
    expect(lintWorkflow(workflowSchema.parse(CHILD))).toEqual([])
    expect(lintWorkflow(parentWorkflow())).toEqual([])
  })

  it("refix: the owner is woken with target, output and merge request; the Coder gets the fix; the parent ends failed", async () => {
    const h = harness("Coder should fix the migration.\nRESULT: refix")
    h.store.save(parentWorkflow())
    const run = await runParent(h)
    expect(run.status).toBe("failed")
    expect(run.history.at(-1)).toMatchObject({ nodeId: "deploy_failed" })
    expect(h.sends[0]).toContain("DEPLOY FAILED: run 42")

    const owner = h.calls.find((c) => c.agentId === "owner-agent")!
    expect(owner.message).toContain("Target: app-dev")
    expect(owner.message).toContain("DEPLOY FAILED: run 42 concluded failure")
    expect(owner.message).toContain("https://git.example.com/app/-/merge_requests/7")

    const coder = h.calls.find((c) => c.agentId === "coder")!
    expect(coder.message).toContain("https://git.example.com/app/-/merge_requests/7")
    expect(coder.message).toContain("Coder should fix the migration.")
    expect(h.calls.some((c) => c.agentId === "devops")).toBe(false)
    expect(childOf(h, run).status).toBe("completed")
  })

  it("redeploy: DevOps is asked to deploy again", async () => {
    const h = harness("RESULT: redeploy")
    h.store.save(parentWorkflow())
    const run = await runParent(h)
    expect(run.status).toBe("failed")
    expect(h.calls.map((c) => c.agentId)).toEqual(["owner-agent", "devops"])
    expect(childOf(h, run).status).toBe("completed")
  })

  it("any other answer: a note on the thread, the child ends failed, the parent takes its error port", async () => {
    const h = harness("Not sure yet.")
    h.store.save(parentWorkflow())
    const run = await runParent(h)
    expect(run.status).toBe("failed")
    expect(run.history.at(-1)).toMatchObject({ nodeId: "deploy_failed" })
    expect(h.calls.map((c) => c.agentId)).toEqual(["owner-agent"])
    expect(h.sends.at(-1)).toContain("rolled back and has no next move")
    const child = childOf(h, run)
    expect(child.status).toBe("failed")
    expect(run.history.find((e) => e.nodeId === "rolled_back" && e.output && "childRunId" in e.output)?.output).toMatchObject({ status: "failed" })
  })

  it("a failed owner turn (timeout) also posts the note and ends failed", async () => {
    const h = harness({ error: "timed out after 14400s" })
    h.store.save(parentWorkflow())
    const run = await runParent(h)
    expect(run.status).toBe("failed")
    expect(h.sends.at(-1)).toContain("timed out after 14400s")
    expect(childOf(h, run).status).toBe("failed")
  })
})
