import { describe, it, expect } from "vitest"
import { EventEmitter } from "node:events"
import { PassThrough, Writable } from "node:stream"
import { CodexProcessPool, CodexUnavailable } from "../src/agents/codex-process"

function fixture(mode = "ok") {
  let spawned = 0
  let killed = 0
  const requests: any[] = []
  const launch = () => {
    spawned++
    const child: any = new EventEmitter()
    child.stdout = new PassThrough()
    child.stderr = new PassThrough()
    child.exitCode = null
    child.kill = () => { if (child.exitCode === null) killed++; child.exitCode = 0; child.emit("exit", 0) }
    const send = (v: any) => child.stdout.write(JSON.stringify(v) + "\n")
    child.stdin = new Writable({ write(data, _, done) {
      const m = JSON.parse(data.toString())
      requests.push(m)
      queueMicrotask(() => {
        if (!m.id) return
        if (mode === "init-error" && m.method === "initialize") { child.emit("exit", 1); return }
        if (m.method === "turn/start" && mode === "turn-error") { child.emit("exit", 1); return }
        // The two resume errors Codex sent in production (2026-12-12).
        if (m.method === "thread/resume" && mode === "resume-lost") {
          send({ id: m.id, error: { code: -32600, message: `no rollout found for thread id ${m.params.threadId}` } }); return
        }
        if (m.method === "thread/resume" && mode === "resume-locked") {
          send({ id: m.id, error: { code: -32600, message: `thread ${m.params.threadId} already has an active writer` } }); return
        }
        send({ id: m.id, result: m.method.startsWith("thread/") ? { thread: { id: m.params.threadId || "thread-new" } } : {} })
        if (m.method === "turn/start" && mode === "slow") {
          setTimeout(() => {
            send({ method: "item/agentMessage/delta", params: { threadId: "thread-new", delta: "hello" } })
            send({ method: "turn/completed", params: { threadId: "thread-new", turn: { status: "completed" } } })
          }, 30)
          return
        }
        if (m.method === "turn/start" && mode !== "hang") {
          send({ method: "item/agentMessage/delta", params: { threadId: "thread-new", delta: "hello" } })
          if (mode === "usage") {
            // Two model calls inside one turn. `last` is per call, `total` is
            // the thread's running sum, and OpenAI's inputTokens INCLUDES the
            // cached part.
            send({ method: "thread/tokenUsage/updated", params: { threadId: "thread-new", tokenUsage: {
              last: { inputTokens: 1000, cachedInputTokens: 0, outputTokens: 50 },
              total: { inputTokens: 1000, cachedInputTokens: 0, outputTokens: 50 } } } })
            send({ method: "thread/tokenUsage/updated", params: { threadId: "thread-new", tokenUsage: {
              last: { inputTokens: 1200, cachedInputTokens: 900, outputTokens: 30 },
              total: { inputTokens: 2200, cachedInputTokens: 900, outputTokens: 80 } } } })
          }
          send({ method: "turn/completed", params: { threadId: "thread-new", turn: { status: "completed" } } })
        }
      })
      done()
    } })
    return child
  }
  const pool = new CodexProcessPool(launch, 2, 10)
  const options = { key: "agent/chat", cwd: "/tmp", env: {}, args: [], bypass: false, prompt: "test", timeoutMs: 2000 }
  return { pool, options, requests, spawned: () => spawned, killed: () => killed }
}

describe("Codex persistent processes", () => {
  it("reuses the process and resumes only the explicitly supplied thread", async () => {
    const f = fixture()
    try {
      expect((await f.pool.run(f.options)).content).toBe("hello")
      await f.pool.run({ ...f.options, resume: "thread-new" })
      expect(f.spawned()).toBe(1)
      expect(f.requests.filter(r => r.method === "initialize")).toHaveLength(1)
      expect(f.requests.find(r => r.method === "thread/resume").params.threadId).toBe("thread-new")
      await f.pool.run(f.options)
      expect(f.requests.filter(r => r.method === "thread/start")).toHaveLength(2)
      // The zsh note goes with a new thread only, never with a resume.
      expect(f.requests.find(r => r.method === "thread/start").params.developerInstructions).toMatch(/`path`/)
      expect(f.requests.find(r => r.method === "thread/resume").params.developerInstructions).toBeUndefined()
    } finally { f.pool.stop() }
  })
  it("isolates chats and rotates on permission, model, environment and fresh-session changes", async () => {
    const f = fixture()
    try {
      await f.pool.run(f.options)
      await f.pool.run({ ...f.options, key: "another" })
      await f.pool.run({ ...f.options, bypass: true })
      await f.pool.run({ ...f.options, model: "other-model" })
      await f.pool.run({ ...f.options, env: { AGENTX_CHAT_ID: "changed" } })
      await f.pool.run({ ...f.options, fresh: true })
      expect(f.spawned()).toBe(6)
    } finally { f.pool.stop() }
  })
  it("starts a fresh thread when the saved thread cannot be resumed", async () => {
    for (const mode of ["resume-lost", "resume-locked"]) {
      const f = fixture(mode)
      const events: any[] = []
      try {
        const result = await f.pool.run({ ...f.options, resume: "thread-gone", onEvent: (e) => events.push(e) })
        expect(result.error).toBeUndefined()
        expect(result.content).toBe("hello")
        // The new thread replaces the stale one in the saved session.
        expect(result.codexSessionId).toBe("thread-new")
        expect(f.requests.map(r => r.method).filter(m => m?.startsWith("thread/"))).toEqual(["thread/resume", "thread/start"])
        expect(events.find(e => e.type === "codex.resume_failed")).toMatchObject({ threadId: "thread-gone" })
      } finally { f.pool.stop() }
    }
  })
  it("releases the thread from another idle chat before resuming it", async () => {
    const f = fixture()
    try {
      await f.pool.run({ ...f.options, key: "first" })
      await f.pool.run({ ...f.options, key: "second", resume: "thread-new" })
      expect(f.killed()).toBe(1)
      expect(f.spawned()).toBe(2)
    } finally { f.pool.stop() }
  })
  it("allows fallback only before turn submission", async () => {
    const before = fixture("init-error")
    await expect(before.pool.run(before.options)).rejects.toBeInstanceOf(CodexUnavailable)
    const after = fixture("turn-error")
    expect((await after.pool.run(after.options)).error).toMatch(/exited/)
    expect(after.requests.filter(r => r.method === "turn/start")).toHaveLength(1)
  })
  it("cancels an in-flight turn without replay", async () => {
    const f = fixture("hang")
    const controller = new AbortController()
    const promise = f.pool.run({ ...f.options, signal: controller.signal })
    setTimeout(() => controller.abort(), 5)
    expect((await promise).error).toMatch(/cancelled/)
    f.pool.stop()
  })
  it("runs a second message on a busy chat after the first, never refusing it (#2934)", async () => {
    const f = fixture("slow")
    try {
      const first = f.pool.run(f.options)
      await new Promise(r => setTimeout(r, 1))
      const second = f.pool.run({ ...f.options, resume: "thread-new" })
      const results = await Promise.all([first, second])
      expect(results.map(r => [r.content, r.error])).toEqual([["hello", undefined], ["hello", undefined]])
      expect(f.spawned()).toBe(1)
      expect(f.requests.filter(r => r.method === "turn/start")).toHaveLength(2)
    } finally { f.pool.stop() }
  })
  it("cancels a waiting turn without touching the running one (#2934)", async () => {
    const f = fixture("slow")
    try {
      const first = f.pool.run(f.options)
      const controller = new AbortController()
      const second = f.pool.run({ ...f.options, signal: controller.signal })
      controller.abort()
      expect((await second).error).toMatch(/cancelled/)
      expect((await first).content).toBe("hello")
      expect(f.requests.filter(r => r.method === "turn/start")).toHaveLength(1)
      // The queue is free again: a third turn runs.
      expect((await f.pool.run(f.options)).content).toBe("hello")
    } finally { f.pool.stop() }
  })
  it("reports the whole turn's usage, with cached input split out", async () => {
    const f = fixture("usage")
    try {
      const { usage, contextTokens } = await f.pool.run(f.options)
      expect(usage).toEqual({ inputTokens: 1300, outputTokens: 80, cacheReadTokens: 900, cacheCreateTokens: 0 })
      // A tool-heavy turn pays for all calls, but rotation must use only
      // the final request's context (cached input is already included).
      expect(contextTokens).toBe(1200)
    } finally { f.pool.stop() }
  })
  it("times out and removes idle processes", async () => {
    const f = fixture("hang")
    expect((await f.pool.run({ ...f.options, timeoutMs: 5 })).error).toMatch(/timed out/)
    const g = fixture()
    await g.pool.run(g.options)
    await new Promise(r => setTimeout(r, 25))
    await g.pool.run(g.options)
    expect(g.spawned()).toBe(2)
    g.pool.stop()
  })
})
