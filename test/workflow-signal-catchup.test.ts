import { afterEach, beforeEach, describe, expect, it } from "vitest"
import { mkdtempSync, rmSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import Database from "better-sqlite3"
import { RequestStore } from "../src/requests/store"
import { PlanStore } from "../src/requests/plan-store"
import { JobStore } from "../src/jobs/store"
import { JobEventLog } from "../src/jobs/outbox"
import { loggedSignal, signalFact } from "../src/workflows/facts"
import { RunStore, WorkflowDispatcher, WorkflowStore, workflowSchema } from "../src/workflows"
import type { SignalEmission } from "../src/workflows/signals"

// A signal.wait whose signal was logged but never delivered (#3194).

let dir: string
let db: Database.Database
let log: JobEventLog
let store: WorkflowStore
let sends: string[]

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "signal-catchup-"))
  db = new Database(":memory:")
  new RequestStore(db)
  new PlanStore(db)
  new JobStore(db)
  log = new JobEventLog(db)
  sends = []
  store = new WorkflowStore({ baseDir: dir })
  store.save(workflowSchema.parse({
    id: "catchup", version: 2, title: "catchup", priority: 0, fanOut: false,
    envAllow: [], retention: { maxRuns: 10, maxDays: 10 },
    nodes: [
      { id: "trigger", type: "trigger.channel", config: { source: "manual" } },
      { id: "wait", type: "signal.wait", config: { name: "approved", scope: "workflow", match: { mr: "7" } } },
      { id: "ok", type: "action.send", config: { channel: "fake", chatId: "c", text: "by {{wait.payload.who}}" } },
      { id: "done", type: "end", config: {} },
    ],
    edges: [{ from: "trigger", to: "wait" }, { from: "wait", to: "ok" }, { from: "ok", to: "done" }],
  }))
})

afterEach(() => {
  db.close()
  rmSync(dir, { recursive: true, force: true })
})

function dispatcher() {
  const runs = new RunStore({ baseDir: dir, nodeId: "node-a" })
  const d = new WorkflowDispatcher({
    store, runs, nodeId: "node-a",
    channels: { fake: { send: async (m: { text: string }) => { sends.push(m.text); return "m" } } },
    agents: { execute: async () => ({ content: "" }) },
    signalLog: {
      mark: () => log.lastSeq(),
      after: (name, mark) => log.ofTypeAfter(`signal.${name}`, mark).map(loggedSignal),
    },
  })
  return { d, runs }
}

const signal = (who: string, mr = "7", workflowId = "catchup"): SignalEmission =>
  ({ name: "approved", scope: "workflow", workflowId, payload: { mr, who }, emittedAt: new Date().toISOString() })

const tick = () => new Promise((r) => setTimeout(r, 40))

async function startWaiting() {
  const { d, runs } = dispatcher()
  await d.dispatch({ trigger: { source: "manual" }, entityRef: { backend: "manual", id: "e" }, event: { id: "evt", payload: {} } })
  await tick()
  expect(runs.list()[0].status).toBe("paused")
}

describe("signal.wait catch-up from the event log", () => {
  it("resumes a run whose signal was logged before a stop", async () => {
    await startWaiting()
    log.append(signalFact(signal("sam")))

    const { d, runs } = dispatcher()
    expect(await d.recoverMissedSignals()).toBe(1)
    await tick()
    expect(runs.list()[0].status).toBe("completed")
    expect(sends).toEqual(["by sam"])
  })

  it("ignores a signal logged before the wait began", async () => {
    log.append(signalFact(signal("early")))
    await startWaiting()

    const { d, runs } = dispatcher()
    expect(await d.recoverMissedSignals()).toBe(0)
    expect(runs.list()[0].status).toBe("paused")
  })

  it("keeps the wait's filter, and takes the oldest match", async () => {
    await startWaiting()
    log.append(signalFact(signal("other-mr", "8")))
    log.append(signalFact(signal("other-workflow", "7", "elsewhere")))
    log.append(signalFact(signal("first")))
    log.append(signalFact(signal("second")))

    const { d } = dispatcher()
    expect(await d.recoverMissedSignals()).toBe(1)
    await tick()
    expect(sends).toEqual(["by first"])
  })
})
