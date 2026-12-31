import { describe, it, expect, beforeEach, afterEach } from "vitest"
import { mkdtempSync, rmSync } from "fs"
import { tmpdir } from "os"
import path from "path"
import { openDb, closeDb, getSchemaVersion, pruneSqliteTables } from "../src/storage/sqlite"
import { forgeCommentsOn, insertForgeComment } from "../src/storage/forge-comments"
import {
  recordTraceStart,
  recordTraceEnd,
  recordTraceStep,
  getTrace,
  listTraces,
  cleanupOrphanedTraces,
} from "../src/storage/traces"

let tmp: string

beforeEach(() => {
  closeDb()
  tmp = mkdtempSync(path.join(tmpdir(), "agentx-traces-"))
})

afterEach(() => {
  closeDb()
  rmSync(tmp, { recursive: true, force: true })
})

function openTmp() {
  return openDb({ path: path.join(tmp, "db.sqlite") })!
}

describe("task_traces migration", () => {
  it("migrates to schema v7 (task_traces + task_trace_steps)", () => {
    const db = openTmp()
    expect(getSchemaVersion(db)).toBeGreaterThanOrEqual(7)
    expect(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='task_traces'").get()).toBeDefined()
    expect(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='task_trace_steps'").get()).toBeDefined()
  })
})

describe("recordTraceStart + recordTraceEnd", () => {
  it("inserts an in-flight row and finalizes it", () => {
    const db = openTmp()
    const taskId = recordTraceStart(db, {
      agentId: "atlas",
      channel: "telegram",
      chatId: "c1",
      messagePreview: "hello",
    })
    expect(taskId).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/) // ULID

    const before = getTrace(db, taskId)!
    expect(before.task.status).toBe("in-flight")
    expect(before.task.finishedAt).toBeNull()
    expect(before.task.durationMs).toBeNull()

    recordTraceEnd(db, taskId, {
      status: "ok",
      finalSessionId: "sess-final",
      inputTokens: 100,
      outputTokens: 50,
      cacheReadTokens: 1000,
      cacheCreateTokens: 200,
    })

    const after = getTrace(db, taskId)!
    expect(after.task.status).toBe("ok")
    expect(after.task.finalSessionId).toBe("sess-final")
    expect(after.task.inputTokens).toBe(100)
    expect(after.task.cacheReadTokens).toBe(1000)
    expect(after.task.finishedAt).not.toBeNull()
    expect(after.task.durationMs).not.toBeNull()
    expect(after.task.durationMs!).toBeGreaterThanOrEqual(0)
  })

  it("preserves workflow + intent linkage when supplied", () => {
    const db = openTmp()
    const taskId = recordTraceStart(db, {
      agentId: "worker",
      workflowRunId: "wf-run-1",
      workflowId: "leadCapture",
      workflowNodeId: "step-3",
      intentEventId: "01H0EVENT",
      intentDecidedBy: "channel-router",
    })
    const t = getTrace(db, taskId)!.task
    expect(t.workflowRunId).toBe("wf-run-1")
    expect(t.workflowId).toBe("leadCapture")
    expect(t.workflowNodeId).toBe("step-3")
    expect(t.intentEventId).toBe("01H0EVENT")
    expect(t.intentDecidedBy).toBe("channel-router")
  })

  it("records error status with message", () => {
    const db = openTmp()
    const taskId = recordTraceStart(db, { agentId: "a" })
    recordTraceEnd(db, taskId, { status: "error", error: "boom" })
    const t = getTrace(db, taskId)!.task
    expect(t.status).toBe("error")
    expect(t.error).toBe("boom")
  })
})

describe("recordTraceStep", () => {
  it("appends steps with auto-incrementing seq", () => {
    const db = openTmp()
    const taskId = recordTraceStart(db, { agentId: "a" })
    const s1 = recordTraceStep(db, taskId, { name: "tool_use", action: "Read", inputSummary: '{"file":"foo"}' })
    const s2 = recordTraceStep(db, taskId, { name: "tool_result", action: "Read", outputSummary: "ok", status: "ok" })
    const s3 = recordTraceStep(db, taskId, { name: "tool_use", action: "Edit" })
    expect(s1).toBe(0)
    expect(s2).toBe(1)
    expect(s3).toBe(2)

    const trace = getTrace(db, taskId)!
    expect(trace.steps).toHaveLength(3)
    expect(trace.steps.map((s) => s.action)).toEqual(["Read", "Read", "Edit"])
    expect(trace.steps[0].inputSummary).toBe('{"file":"foo"}')
  })

  it("scopes seq per task — two tasks don't share a counter", () => {
    const db = openTmp()
    const a = recordTraceStart(db, { agentId: "a" })
    const b = recordTraceStart(db, { agentId: "b" })
    recordTraceStep(db, a, { name: "tool_use" })
    recordTraceStep(db, b, { name: "tool_use" })
    recordTraceStep(db, a, { name: "tool_result" })
    expect(getTrace(db, a)!.steps.map((s) => s.seq)).toEqual([0, 1])
    expect(getTrace(db, b)!.steps.map((s) => s.seq)).toEqual([0])
  })

  it("returns ordered steps even if started_at ms collide", () => {
    const db = openTmp()
    const taskId = recordTraceStart(db, { agentId: "a" })
    for (let i = 0; i < 50; i++) recordTraceStep(db, taskId, { name: "tick" })
    const seqs = getTrace(db, taskId)!.steps.map((s) => s.seq)
    expect(seqs).toEqual([...Array(50).keys()])
  })
})

describe("getTrace", () => {
  it("returns null for an unknown task id", () => {
    const db = openTmp()
    expect(getTrace(db, "01XXXXX")).toBeNull()
  })
})

describe("listTraces", () => {
  it("filters by agentId, status, since/until and orders newest-first", () => {
    const db = openTmp()
    const a1 = recordTraceStart(db, { agentId: "a" })
    const a2 = recordTraceStart(db, { agentId: "a" })
    const b1 = recordTraceStart(db, { agentId: "b" })
    recordTraceEnd(db, a1, { status: "ok" })
    recordTraceEnd(db, a2, { status: "error", error: "x" })

    const allA = listTraces(db, { agentId: "a" })
    expect(allA).toHaveLength(2)
    // newest first: a2 was started after a1
    expect(allA[0].taskId).toBe(a2)
    expect(allA[1].taskId).toBe(a1)

    const errors = listTraces(db, { status: "error" })
    expect(errors.map((t) => t.taskId)).toEqual([a2])

    const inFlight = listTraces(db, { status: "in-flight" })
    expect(inFlight.map((t) => t.taskId)).toEqual([b1])
  })

  it("filters by workflowRunId", () => {
    const db = openTmp()
    const inWf = recordTraceStart(db, { agentId: "a", workflowRunId: "wf-1" })
    recordTraceStart(db, { agentId: "a" })
    expect(listTraces(db, { workflowRunId: "wf-1" }).map((t) => t.taskId)).toEqual([inWf])
  })

  it("respects limit (default 100, max 1000)", () => {
    const db = openTmp()
    for (let i = 0; i < 5; i++) recordTraceStart(db, { agentId: "a" })
    expect(listTraces(db, { limit: 2 })).toHaveLength(2)
    expect(listTraces(db, { limit: 9999 })).toHaveLength(5)
    expect(listTraces(db, { limit: -1 })).toHaveLength(1) // clamped to 1
  })
})

describe("attachSqliteSubscribers — task:started / task:completed → traces", () => {
  it("opens a trace at task:started and finalizes it at task:completed", async () => {
    const { attachSqliteSubscribers } = await import("../src/storage/subscribers")
    const { getEventBus } = await import("../src/events/bus")
    const db = openTmp()
    const bus = getEventBus()
    bus.removeAllListeners()
    const dispose = attachSqliteSubscribers(db)
    try {
      const startedAt = new Date().toISOString()
      bus.emit("task:started", {
        agentId: "atlas",
        channel: "telegram",
        chatId: "c-100",
        messagePreview: "hello",
        at: startedAt,
      })
      const inFlight = listTraces(db, { agentId: "atlas" })
      expect(inFlight).toHaveLength(1)
      expect(inFlight[0].status).toBe("in-flight")
      expect(inFlight[0].messagePreview).toBe("hello")
      expect(inFlight[0].workflowRunId).toBeNull()

      bus.emit("task:completed", {
        agentId: "atlas",
        channel: "telegram",
        chatId: "c-100",
        durationMs: 1234,
        inputTokens: 50,
        outputTokens: 25,
        cacheReadTokens: 100,
        cacheCreateTokens: 10,
        at: new Date().toISOString(),
      } as any)

      const done = listTraces(db, { agentId: "atlas" })
      expect(done).toHaveLength(1)
      expect(done[0].status).toBe("ok")
      expect(done[0].inputTokens).toBe(50)
      expect(done[0].cacheReadTokens).toBe(100)
      expect(done[0].finishedAt).not.toBeNull()
      // Not reported by this emitter — stays unknown rather than "fresh".
      expect(done[0].resumed).toBeNull()
      expect(done[0].tier2CacheReadTokens).toBeNull()
    } finally {
      dispose()
      bus.removeAllListeners()
    }
  })

  it("records tier-2 buckets and the resume decision from task:completed", async () => {
    const { attachSqliteSubscribers } = await import("../src/storage/subscribers")
    const { getEventBus } = await import("../src/events/bus")
    const db = openTmp()
    const bus = getEventBus()
    bus.removeAllListeners()
    const dispose = attachSqliteSubscribers(db)
    try {
      for (const [chatId, resumed] of [["c-fresh", false], ["c-resumed", true]] as const) {
        bus.emit("task:started", { agentId: "atlas", channel: "telegram", chatId, messagePreview: "hi", at: new Date().toISOString() })
        bus.emit("task:completed", {
          agentId: "atlas",
          channel: "telegram",
          chatId,
          durationMs: 1,
          tier2InputTokens: 7,
          tier2OutputTokens: 900,
          tier2CacheReadTokens: 1_800_000,
          tier2CacheCreateTokens: 40_000,
          resumed,
          resumeSessionId: resumed ? "sess-prev" : undefined,
          jevArm: resumed ? "holdout" : undefined,
          at: new Date().toISOString(),
        })
      }
      const byChat = Object.fromEntries(listTraces(db, { agentId: "atlas" }).map(t => [t.chatId, t]))
      expect(byChat["c-resumed"].resumed).toBe(true)
      expect(byChat["c-resumed"].resumeSessionId).toBe("sess-prev")
      expect(byChat["c-resumed"].tier2CacheReadTokens).toBe(1_800_000)
      expect(byChat["c-resumed"].tier2CacheCreateTokens).toBe(40_000)
      expect(byChat["c-resumed"].tier2InputTokens).toBe(7)
      expect(byChat["c-resumed"].tier2OutputTokens).toBe(900)
      expect(byChat["c-fresh"].resumed).toBe(false)
      expect(byChat["c-fresh"].resumeSessionId).toBeNull()
      expect(byChat["c-resumed"].jevArm).toBe("holdout")
      expect(byChat["c-fresh"].jevArm).toBeNull()
    } finally {
      dispose()
      bus.removeAllListeners()
    }
  })

  it("extracts workflowRunId from chatId convention 'workflow:<id>'", async () => {
    const { attachSqliteSubscribers } = await import("../src/storage/subscribers")
    const { getEventBus } = await import("../src/events/bus")
    const db = openTmp()
    const bus = getEventBus()
    bus.removeAllListeners()
    const dispose = attachSqliteSubscribers(db)
    try {
      bus.emit("task:started", {
        agentId: "worker",
        channel: "telegram",
        chatId: "workflow:run-abc",
        messagePreview: "step",
        at: new Date().toISOString(),
      })
      const traces = listTraces(db, { agentId: "worker" })
      expect(traces).toHaveLength(1)
      expect(traces[0].workflowRunId).toBe("run-abc")
      expect(traces[0].chatId).toBe("workflow:run-abc")
      // listTraces by workflowRunId must find it
      expect(listTraces(db, { workflowRunId: "run-abc" })).toHaveLength(1)
    } finally {
      dispose()
      bus.removeAllListeners()
    }
  })

  it("appends a session_rotation step on session:rotated within an in-flight task", async () => {
    const { attachSqliteSubscribers } = await import("../src/storage/subscribers")
    const { getEventBus } = await import("../src/events/bus")
    const db = openTmp()
    const bus = getEventBus()
    bus.removeAllListeners()
    const dispose = attachSqliteSubscribers(db)
    try {
      bus.emit("task:started", {
        agentId: "atlas",
        channel: "telegram",
        chatId: "c-200",
        messagePreview: "hi",
        at: new Date().toISOString(),
      })
      bus.emit("session:rotated", {
        agentId: "atlas",
        channel: "telegram",
        chatId: "c-200",
        reason: "tier-2",
        lastTurnInputTokens: 180_000,
        at: new Date().toISOString(),
      } as any)

      const traces = listTraces(db, { agentId: "atlas" })
      const trace = getTrace(db, traces[0].taskId)!
      expect(trace.steps).toHaveLength(1)
      expect(trace.steps[0].name).toBe("session_rotation")
      expect(trace.steps[0].action).toBe("tier-2")
      expect(trace.steps[0].inputSummary).toBe("last_turn_input_tokens=180000")
    } finally {
      dispose()
      bus.removeAllListeners()
    }
  })

  it("finalizes the right trace when two tasks on the same (agent, channel, chatId) overlap", async () => {
    // Reproduces a bug found in the 2026-05-03 live smoke test: with the
    // old pending-map keyed only by (agent, channel, chatId), task B's
    // started overwrote task A's slot, then A's completion ended B with
    // A's data, and B's completion fired into nothing — leaving A
    // stranded as in-flight. The fix: task:completed now carries an
    // explicit taskId from the producer.
    const { attachSqliteSubscribers } = await import("../src/storage/subscribers")
    const { getEventBus } = await import("../src/events/bus")
    const db = openTmp()
    const bus = getEventBus()
    bus.removeAllListeners()
    const dispose = attachSqliteSubscribers(db)
    try {
      bus.emit("task:started", {
        agentId: "agent", channel: "telegram", chatId: "shared",
        messagePreview: "first", at: new Date().toISOString(),
        taskId: "01TASK_A",
      })
      bus.emit("task:started", {
        agentId: "agent", channel: "telegram", chatId: "shared",
        messagePreview: "second", at: new Date().toISOString(),
        taskId: "01TASK_B",
      })
      // Both completions arrive in any order — each ends its own trace.
      bus.emit("task:completed", {
        taskId: "01TASK_A",
        agentId: "agent", channel: "telegram", chatId: "shared",
        durationMs: 13000, inputTokens: 100, outputTokens: 50,
        at: new Date().toISOString(),
      } as any)
      bus.emit("task:completed", {
        taskId: "01TASK_B",
        agentId: "agent", channel: "telegram", chatId: "shared",
        durationMs: 8000, inputTokens: 30, outputTokens: 20,
        at: new Date().toISOString(),
      } as any)

      const a = getTrace(db, "01TASK_A")!.task
      const b = getTrace(db, "01TASK_B")!.task
      expect(a.status).toBe("ok")
      expect(a.inputTokens).toBe(100)
      expect(b.status).toBe("ok")
      expect(b.inputTokens).toBe(30)
      // Their finished_at must be set; old bug left A.finished_at = null.
      expect(a.finishedAt).not.toBeNull()
      expect(b.finishedAt).not.toBeNull()
    } finally {
      dispose()
      bus.removeAllListeners()
    }
  })

  it("marks the trace status='error' when task:completed carries an error", async () => {
    const { attachSqliteSubscribers } = await import("../src/storage/subscribers")
    const { getEventBus } = await import("../src/events/bus")
    const db = openTmp()
    const bus = getEventBus()
    bus.removeAllListeners()
    const dispose = attachSqliteSubscribers(db)
    try {
      bus.emit("task:started", {
        agentId: "a",
        channel: "telegram",
        chatId: "c",
        messagePreview: "x",
        at: new Date().toISOString(),
      })
      bus.emit("task:completed", {
        agentId: "a",
        channel: "telegram",
        chatId: "c",
        durationMs: 100,
        error: "boom",
        at: new Date().toISOString(),
      } as any)
      const traces = listTraces(db, { agentId: "a" })
      expect(traces[0].status).toBe("error")
      expect(traces[0].error).toBe("boom")
    } finally {
      dispose()
      bus.removeAllListeners()
    }
  })
})

describe("emitTraceStepsFromStreamEvent — stream-json → task:step", () => {
  it("emits one task:step per tool_use block in an assistant message", async () => {
    const { emitTraceStepsFromStreamEvent } = await import("../src/agents/registry")
    const { getEventBus } = await import("../src/events/bus")
    const bus = getEventBus()
    bus.removeAllListeners()
    const seen: any[] = []
    bus.on("task:step", (p: any) => seen.push(p))
    try {
      emitTraceStepsFromStreamEvent("01TASK", "atlas", {
        type: "assistant",
        message: {
          content: [
            { type: "text", text: "thinking..." },
            { type: "tool_use", name: "Bash", input: { command: "ls" } },
            { type: "tool_use", name: "Read", input: { file: "/tmp/x" } },
          ],
        },
      })
      expect(seen).toHaveLength(2)
      expect(seen[0]).toMatchObject({
        taskId: "01TASK",
        agentId: "atlas",
        name: "tool_use",
        action: "Bash",
        status: "in-flight",
      })
      expect(seen[0].inputSummary).toContain('"command":"ls"')
      expect(seen[1].action).toBe("Read")
    } finally {
      bus.removeAllListeners()
    }
  })

  it("marks every step of a phone talk's run, and no other (#3930)", async () => {
    const { emitTraceStepsFromStreamEvent } = await import("../src/agents/registry")
    const { getEventBus } = await import("../src/events/bus")
    const bus = getEventBus()
    bus.removeAllListeners()
    const seen: any[] = []
    bus.on("task:step", (p: any) => seen.push(p))
    const events = [
      { type: "assistant", message: { content: [{ type: "tool_use", name: "Bash", input: {} }] } },
      { type: "user", message: { content: [{ type: "tool_result", content: "ok" }] } },
      { type: "item.completed", item: { type: "command_execution", command: "ls" } },
    ]
    try {
      for (const e of events) emitTraceStepsFromStreamEvent("01TASK", "atlas", e, true)
      for (const e of events) emitTraceStepsFromStreamEvent("01TASK", "atlas", e)
      expect(seen.map((s) => s.onPhone)).toEqual([true, true, true, undefined, undefined, undefined])
    } finally {
      bus.removeAllListeners()
    }
  })

  it("emits a task:step for tool_result, status reflects is_error", async () => {
    const { emitTraceStepsFromStreamEvent } = await import("../src/agents/registry")
    const { getEventBus } = await import("../src/events/bus")
    const bus = getEventBus()
    bus.removeAllListeners()
    const seen: any[] = []
    bus.on("task:step", (p: any) => seen.push(p))
    try {
      emitTraceStepsFromStreamEvent("01TASK", "atlas", {
        type: "user",
        message: {
          content: [
            { type: "tool_result", content: "ok output", is_error: false },
            { type: "tool_result", content: "boom", is_error: true },
          ],
        },
      })
      expect(seen).toHaveLength(2)
      expect(seen[0]).toMatchObject({ name: "tool_result", status: "ok", outputSummary: "ok output" })
      expect(seen[1]).toMatchObject({ name: "tool_result", status: "error", outputSummary: "boom" })
    } finally {
      bus.removeAllListeners()
    }
  })

  it("ignores irrelevant event types (system, result, text-only assistant)", async () => {
    const { emitTraceStepsFromStreamEvent } = await import("../src/agents/registry")
    const { getEventBus } = await import("../src/events/bus")
    const bus = getEventBus()
    bus.removeAllListeners()
    const seen: any[] = []
    bus.on("task:step", (p: any) => seen.push(p))
    try {
      emitTraceStepsFromStreamEvent("01TASK", "atlas", { type: "system", subtype: "init" })
      emitTraceStepsFromStreamEvent("01TASK", "atlas", { type: "result", duration_ms: 500 })
      emitTraceStepsFromStreamEvent("01TASK", "atlas", {
        type: "assistant",
        message: { content: [{ type: "text", text: "no tools here" }] },
      })
      expect(seen).toHaveLength(0)
    } finally {
      bus.removeAllListeners()
    }
  })

  it("clipForTrace truncates large payloads with a [+N] tail", async () => {
    const { clipForTrace, TRACE_STEP_SUMMARY_BYTES } = await import("../src/agents/registry")
    const small = "hello"
    expect(clipForTrace(small)).toBe(small)
    const big = "x".repeat(TRACE_STEP_SUMMARY_BYTES + 1234)
    const out = clipForTrace(big)
    expect(out.length).toBeGreaterThan(TRACE_STEP_SUMMARY_BYTES)
    expect(out).toMatch(/…\[\+1234\]$/)
  })
})

describe("attachSqliteSubscribers — task:step → task_trace_steps", () => {
  it("persists tool_use and tool_result steps in order", async () => {
    const { attachSqliteSubscribers } = await import("../src/storage/subscribers")
    const { getEventBus } = await import("../src/events/bus")
    const db = openTmp()
    const bus = getEventBus()
    bus.removeAllListeners()
    const dispose = attachSqliteSubscribers(db)
    try {
      // Open a trace via a started event so the subscriber maps the chat
      // → trace id (also confirms the upstream taskId path: subscriber
      // honours the supplied id, not a fresh one).
      bus.emit("task:started", {
        agentId: "atlas",
        channel: "telegram",
        chatId: "c",
        messagePreview: "x",
        at: new Date().toISOString(),
        taskId: "01PROVIDED",
      })

      bus.emit("task:step", {
        taskId: "01PROVIDED",
        agentId: "atlas",
        name: "tool_use",
        action: "Bash",
        status: "in-flight",
        inputSummary: '{"command":"ls"}',
        at: new Date().toISOString(),
      } as any)
      bus.emit("task:step", {
        taskId: "01PROVIDED",
        agentId: "atlas",
        name: "tool_result",
        status: "ok",
        outputSummary: "file1\nfile2",
        at: new Date().toISOString(),
      } as any)

      const trace = getTrace(db, "01PROVIDED")!
      expect(trace.task.taskId).toBe("01PROVIDED")
      expect(trace.steps).toHaveLength(2)
      expect(trace.steps[0]).toMatchObject({ seq: 0, name: "tool_use", action: "Bash" })
      expect(trace.steps[1]).toMatchObject({ seq: 1, name: "tool_result", status: "ok" })
    } finally {
      dispose()
      bus.removeAllListeners()
    }
  })
})

describe("cleanupOrphanedTraces", () => {
  it("cancels all in-flight traces and leaves finalized ones alone", () => {
    const db = openTmp()
    const orphan = recordTraceStart(db, { agentId: "a" })
    const finished = recordTraceStart(db, { agentId: "b" })
    recordTraceEnd(db, finished, { status: "ok" })

    const n = cleanupOrphanedTraces(db)
    expect(n).toBe(1)

    const o = getTrace(db, orphan)!.task
    expect(o.status).toBe("canceled")
    expect(o.error).toContain("daemon-restart")
    expect(o.finishedAt).not.toBeNull()
    // duration_ms intentionally not computed — we don't know the real
    // end time, NULL is more honest than a backdated value.
    expect(o.durationMs).toBeNull()

    const f = getTrace(db, finished)!.task
    expect(f.status).toBe("ok")
  })

  it("returns 0 when nothing is in-flight", () => {
    const db = openTmp()
    expect(cleanupOrphanedTraces(db)).toBe(0)
  })
})

describe("pruneSqliteTables — task_traces cascade", () => {
  it("deletes old traces and cascades steps", () => {
    const db = openTmp()
    const oldId = recordTraceStart(db, { agentId: "a" })
    recordTraceStep(db, oldId, { name: "tool_use" })
    // Backdate to 31 days ago.
    const longAgo = Date.now() - 31 * 24 * 60 * 60 * 1000
    db.prepare("UPDATE task_traces SET started_at = ? WHERE task_id = ?").run(longAgo, oldId)

    const recent = recordTraceStart(db, { agentId: "a" })
    recordTraceStep(db, recent, { name: "tool_use" })

    const pruned = pruneSqliteTables(db, 30)
    expect(pruned.taskTraces).toBe(1)

    expect(getTrace(db, oldId)).toBeNull()
    expect(getTrace(db, recent)).not.toBeNull()
    // FK CASCADE means the old trace's steps are gone too.
    const orphanSteps = db
      .prepare("SELECT COUNT(*) AS c FROM task_trace_steps WHERE task_id = ?")
      .get(oldId) as { c: number }
    expect(orphanSteps.c).toBe(0)
  })
})

describe("pruneSqliteTables — forge_comments (#1184)", () => {
  it("drops comment ids older than the window and keeps recent ones", () => {
    const db = openTmp()
    const longAgo = Date.now() - 31 * 24 * 60 * 60 * 1000
    insertForgeComment(db, { channel: "github", chatId: "o/r:issue:1", commentId: "old", agentId: "a", at: longAgo })
    insertForgeComment(db, { channel: "github", chatId: "o/r:issue:1", commentId: "new", agentId: "a", at: Date.now() })

    const pruned = pruneSqliteTables(db, 30)
    expect(pruned.forgeComments).toBe(1)
    const left = forgeCommentsOn(db, "github", "o/r:issue:1", 0, Date.now() + 1000)
    expect(left.map((c) => c.commentId)).toEqual(["new"])
  })
})
