import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { mkdtempSync, rmSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"

// #282: a message queued behind a long turn runs later with the text it had
// when it was queued. The agent then reports on that stale snapshot ("I
// checked the new head X" after Y was pushed). A flushed turn that waited
// long enough carries one line saying so; a short wait gets nothing.

const hang = vi.hoisted(() => ({ on: false }))
vi.mock("../src/agents/request-planner", async (importOriginal) => {
  const real: any = await importOriginal()
  return {
    ...real,
    evaluateRequest: (...args: any[]) => hang.on ? new Promise(() => {}) : real.evaluateRequest(...args),
  }
})

import { AgentRegistry } from "../src/agents/registry"
import { MessageQueue, STALE_QUEUE_NOTE_AFTER_MS, staleQueueNote } from "../src/agents/message-queue"
import { isQueued } from "../src/agents/queued"
import { getEventBus } from "../src/events/bus"
import { daemonConfigSchema } from "../src/daemon/config"
import { openDb, closeDb } from "../src/storage/sqlite"
import { attachSqliteSubscribers } from "../src/storage/subscribers"
import { listQueuedMessages } from "../src/storage/queued-messages"

describe("staleQueueNote", () => {
  const at = Date.UTC(2026, 0, 5, 14, 2)

  it("is null for a short wait", () => {
    expect(staleQueueNote(at, at + 5_000)).toBeNull()
    expect(staleQueueNote(at, at + STALE_QUEUE_NOTE_AFTER_MS)).toBeNull()
  })

  it("is one line naming both times after a long wait", () => {
    const note = staleQueueNote(at, at + 17 * 60_000)!
    expect(note).toContain("queued at 14:02 UTC, running at 14:19 UTC")
    expect(note).toContain("re-check the current state")
    expect(note).not.toContain("\n")
  })
})

describe("MessageQueue collect batches keep the oldest queue time", () => {
  it("sets queuedAt to the earliest message, not the flush time", async () => {
    const q = new MessageQueue("collect")
    q.markRunning("a", "telegram", "c")
    q.enqueue("a", "telegram", "c", { text: "one", sender: "s", timestamp: 1_000, channel: "telegram", chatId: "c" })
    q.enqueue("a", "telegram", "c", { text: "two", sender: "s", timestamp: 5_000, channel: "telegram", chatId: "c" })
    const [batch] = await q.markDone("a", "telegram", "c")
    expect(batch.queuedAt).toBe(1_000)
    expect(batch.timestamp).toBeGreaterThan(5_000)
  })
})

describe("registry flush of a queued channel message", () => {
  let dir: string
  const prevCwd = process.cwd()

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "agentx-stale-note-"))
    process.chdir(dir)
    hang.on = true
  })
  afterEach(() => {
    hang.on = false
    process.chdir(prevCwd)
    rmSync(dir, { recursive: true, force: true })
  })

  const config = () => daemonConfigSchema.parse({
    node: { id: "test", name: "test" },
    agents: { ops: { name: "Ops", tier: "claude-code", workspace: dir, maxConcurrent: 1 } },
    people: [{ id: "sam", name: "Sam", role: "member", identities: ["telegram:77"] }],
  })

  const ctx = { channel: "telegram", chatId: "chat-1", sender: "Sam" }
  const pendingOf = (r: AgentRegistry) => (r as any).messageQueue.queues.get("ops:telegram:chat-1").pending

  /** Start a hanging turn on chat-1; resolves with its id and run. */
  async function busy(r: AgentRegistry) {
    let onStart!: (id: string) => void
    const started = new Promise<string>((res) => { onStart = res })
    const run = r.execute({ message: "first", agentId: "ops", context: ctx, onStart })
    return { id: await started, run }
  }

  /** The message of the turn the flush started (the planner hangs it). */
  async function flushedMessage(r: AgentRegistry, first: { id: string; run: Promise<unknown> }): Promise<string> {
    r.cancelRunningTask(first.id, "done")
    await first.run
    const state = (r as any).agents.get("ops")
    for (let i = 0; i < 100 && state.runningTasks.length === 0; i++) await new Promise((res) => setTimeout(res, 20))
    return state.runningTasks[0].message
  }

  /** Stop the turn a flush started and wait for it to end, so a test
   *  leaves nothing behind to end during a later one: once the planner
   *  stub stops hanging, a leftover turn would spawn, fail and announce
   *  its queue end into another test's listener. */
  async function stopFlushed(r: AgentRegistry): Promise<void> {
    const state = (r as any).agents.get("ops")
    for (let i = 0; i < 100 && state.runningTasks.length === 0; i++) await new Promise((res) => setTimeout(res, 20))
    for (const run of [...state.runningTasks]) r.cancelRunningTask(run.id, "done")
    for (let i = 0; i < 100 && state.runningTasks.length > 0; i++) await new Promise((res) => setTimeout(res, 20))
    await new Promise((res) => setTimeout(res, 50))
  }

  async function flushOne(ageMs: number): Promise<string> {
    const r = new AgentRegistry(config(), () => {})
    const first = await busy(r)
    const queued = await r.execute({ message: "look at the PR head", agentId: "ops", context: ctx })
    expect(isQueued(queued.error)).toBe(true)
    // Age the queued message as if it had waited behind a long turn.
    pendingOf(r)[0].timestamp = Date.now() - ageMs
    return flushedMessage(r, first)
  }

  it("announces a queued message on the event bus, with who sent it (request status, #383)", async () => {
    const seen: any[] = []
    const listen = (p: any) => { seen.push(p) }
    getEventBus().on("task:queued", listen)
    const r = new AgentRegistry(config(), () => {})
    await busy(r)
    const queued = await r.execute({ message: "second", agentId: "ops", context: { ...ctx, senderId: "77" } })
    getEventBus().off("task:queued", listen)
    expect(isQueued(queued.error)).toBe(true)
    expect(seen).toHaveLength(1)
    expect(seen[0]).toMatchObject({ agentId: "ops", channel: "telegram", chatId: "chat-1", humanRoot: true, sender: { name: "Sam", id: "77" } })
    // The person and the text, for the member page's line (#443).
    expect(seen[0]).toMatchObject({ person: "sam", messagePreview: "second" })
    expect(seen[0].queuedAt).toBeLessThanOrEqual(Date.now())
  })

  it("announces the end of a flushed turn that never started (request status, #383)", async () => {
    const seen: any[] = []
    const listen = (p: any) => { seen.push(p) }
    getEventBus().on("task:queue-ended", listen)
    const r = new AgentRegistry(config(), () => {})
    const first = await busy(r)
    const before = Date.now()
    await r.execute({ message: "second", agentId: "ops", context: ctx })
    // The flushed turn stops at the rate limit, before it starts.
    ;(r as any).rateLimiter.acquire = async () => ({ ok: false, reason: "rate limit" })
    r.cancelRunningTask(first.id, "done")
    await first.run
    for (let i = 0; i < 100 && seen.length === 0; i++) await new Promise((res) => setTimeout(res, 20))
    getEventBus().off("task:queue-ended", listen)
    expect(seen).toHaveLength(1)
    expect(seen[0]).toMatchObject({ agentId: "ops", channel: "telegram", chatId: "chat-1" })
    expect(seen[0].flushedAt).toBeGreaterThanOrEqual(before)
    expect((r as any).agents.get("ops").runningTasks).toHaveLength(0)
  })

  it("announces the hand-over of the line before the flushed turns start (#443)", async () => {
    const seen: any[] = []
    const listen = (p: any) => { seen.push(p) }
    getEventBus().on("task:queue-flushed", listen)
    const r = new AgentRegistry(config(), () => {})
    const first = await busy(r)
    await r.execute({ message: "second", agentId: "ops", context: ctx })
    await r.execute({ message: "third", agentId: "ops", context: ctx })
    const before = Date.now()
    await flushedMessage(r, first)
    getEventBus().off("task:queue-flushed", listen)
    expect(seen).toHaveLength(1)
    expect(seen[0]).toMatchObject({ agentId: "ops", channel: "telegram", chatId: "chat-1", count: 1 })
    expect(seen[0].flushedAt).toBeGreaterThanOrEqual(before)
    await stopFlushed(r)
  })

  it("hands over the line when every waiting message is dropped at the flush, so its rows go (#2280)", async () => {
    const db = openDb({ path: join(dir, "db.sqlite"), quiet: true } as any)!
    const detach = attachSqliteSubscribers(db)
    const seen: any[] = []
    const listen = (p: any) => { seen.push(p) }
    getEventBus().on("task:queue-flushed", listen)
    try {
      const r = new AgentRegistry(config(), () => {})
      r.setQueuedOutdated(() => true)
      const first = await busy(r)
      await r.execute({ message: "second", agentId: "ops", context: ctx })
      expect(listQueuedMessages(db).map((row) => row.chatId)).toEqual(["chat-1"])
      r.cancelRunningTask(first.id, "done")
      await first.run
      for (let i = 0; i < 100 && seen.length === 0; i++) await new Promise((res) => setTimeout(res, 20))
      expect(seen).toHaveLength(1)
      expect(seen[0]).toMatchObject({ agentId: "ops", channel: "telegram", chatId: "chat-1", count: 0 })
      expect(listQueuedMessages(db)).toEqual([])
      expect((r as any).agents.get("ops").runningTasks).toHaveLength(0)
    } finally {
      getEventBus().off("task:queue-flushed", listen)
      detach()
      closeDb()
    }
  })

  it("starts no run for a plan nudge whose request was closed while it waited for its lane (#2966)", async () => {
    const req = "req-01M8R20MESN7HEC00P3WXEJZ0X"
    const r = new AgentRegistry(config(), () => {})
    let closed = false
    const asked: string[] = []
    r.setRunOutdated((_agentId, channel, text) => {
      if (channel !== "requests" || !text.includes("[agentx:plan-nudge")) return false
      asked.push(text)
      return closed
    })
    // A run of ops already holds the request, in another chat.
    let onStart!: (id: string) => void
    const started = new Promise<string>((res) => { onStart = res })
    const holder = r.execute({ message: `Working on ${req}`, agentId: "ops", context: { channel: "a2a", chatId: "a2a:pm:ops" }, onStart })
    const holderId = await started
    // The nudge waits behind it.
    let nudgeStarted = false
    const nudge = r.execute({
      message: `[agentx:plan-nudge id=${req} step=4]\nStep 4 has had no progress for 30 minutes.`,
      agentId: "ops",
      context: { channel: "requests", chatId: req, sender: "operator" },
      onStart: () => { nudgeStarted = true },
    })
    await new Promise((res) => setTimeout(res, 50))
    // The request is closed meanwhile; then the holder ends.
    closed = true
    r.cancelRunningTask(holderId, "done")
    await holder
    const res = await nudge
    expect(asked).toHaveLength(1)
    expect(res).toMatchObject({ content: "" })
    expect(res.error).toBeUndefined()
    expect(nudgeStarted).toBe(false)
    const state = (r as any).agents.get("ops")
    expect(state.runningTasks).toHaveLength(0)
    expect(state.activeTasks).toBe(0)
  })

  it("records a follow-up from the dashboard as the owner's place in the line (#443)", async () => {
    const seen: any[] = []
    const listen = (p: any) => { seen.push(p) }
    getEventBus().on("task:queued", listen)
    const r = new AgentRegistry(config(), () => {})
    const first = await busy(r)
    const out = r.queueFollowUp(first.id, "and also this", "operator")
    getEventBus().off("task:queued", listen)
    expect(out).toMatchObject({ agentId: "ops", channel: "telegram", chatId: "chat-1", pending: 1 })
    expect(seen).toHaveLength(1)
    expect(seen[0]).toMatchObject({ agentId: "ops", channel: "telegram", chatId: "chat-1", humanRoot: false, person: "owner", messagePreview: "and also this" })
    r.cancelRunningTask(first.id, "done")
    await first.run
    await stopFlushed(r)
  })

  it("prepends the note when the message waited past the threshold", async () => {
    const message = await flushOne(10 * 60_000)
    const [firstLine, ...rest] = message.split("\n")
    expect(firstLine).toMatch(/^\[queued at \d\d:\d\d UTC, running at \d\d:\d\d UTC — /)
    expect(rest.join("\n")).toBe("look at the PR head")
  })

  it("leaves a short wait untouched", async () => {
    expect(await flushOne(2_000)).toBe("look at the PR head")
  })

  it("a flushed message that queues again keeps its clean text and first queue time: one note", async () => {
    const r = new AgentRegistry(config(), () => {})
    const first = await busy(r)
    const firstQueued = Date.now() - 20 * 60_000
    // What the flush dispatches, meeting a chat that is busy again.
    const again = await r.execute({ message: "look at the PR head", agentId: "ops", context: ctx, queuedAt: firstQueued })
    expect(isQueued(again.error)).toBe(true)
    expect(pendingOf(r)[0]).toMatchObject({ text: "look at the PR head", queuedAt: firstQueued })

    const message = await flushedMessage(r, first)
    expect(message.match(/\[queued at /g)).toHaveLength(1)
    expect(message).toContain(`queued at ${new Date(firstQueued).toISOString().slice(11, 16)} UTC`)
    expect(message.endsWith("\nlook at the PR head")).toBe(true)
  })
})
