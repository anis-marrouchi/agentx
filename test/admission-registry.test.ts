import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { mkdtempSync, rmSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"

// #1521 — every run passes the node admission queue before it takes its
// place: over the node's session cap it waits, unstarted, and starts once a
// running one ends. Runs hang in preparation so they stay "running".

const hang = vi.hoisted(() => ({ on: false }))
vi.mock("../src/agents/request-planner", async (importOriginal) => {
  const real: any = await importOriginal()
  return {
    ...real,
    evaluateRequest: (...args: any[]) => hang.on ? new Promise(() => {}) : real.evaluateRequest(...args),
  }
})

import { AgentRegistry } from "../src/agents/registry"
import { setProcessRegistry } from "../src/agents/process-registry-instance"
import { daemonConfigSchema } from "../src/daemon/config"

let dir: string
const prevCwd = process.cwd()
const prevEnv = process.env.AGENTX_ADMISSION

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "agentx-admission-"))
  process.chdir(dir)
  hang.on = true
  delete process.env.AGENTX_ADMISSION
})
afterEach(() => {
  hang.on = false
  process.chdir(prevCwd)
  rmSync(dir, { recursive: true, force: true })
  if (prevEnv === undefined) delete process.env.AGENTX_ADMISSION
  else process.env.AGENTX_ADMISSION = prevEnv
})

function registry(admission: Record<string, unknown> = {}) {
  const config = daemonConfigSchema.parse({
    node: { id: "test", name: "test" },
    agents: {
      a: { name: "A", tier: "claude-code", workspace: dir, maxConcurrent: 1 },
      b: { name: "B", tier: "claude-code", workspace: dir, maxConcurrent: 1 },
    },
    // Resource checks off: the test machine's load must not decide this.
    admission: {
      maxSessions: 1, ownerExtraSessions: 0, minStartGapSeconds: 0, boot: { windowSeconds: 0 },
      minAvailableMemoryMB: 0, minAvailableMemoryPercent: 0, maxSwapUsedMB: 1e9, minDiskFreeMB: 0, maxLoadPerCpu: 0,
      ...admission,
    },
  })
  return new AgentRegistry(config, () => {})
}

function start(r: AgentRegistry, agentId: string, channel = "api", callerSignal?: AbortSignal) {
  let onStart!: (taskId: string) => void
  const started = new Promise<string>((resolve) => { onStart = resolve })
  let didStart = false
  const run = r.execute({
    message: "report", agentId, context: { channel, chatId: `${channel}:${agentId}` },
    onStart: (id) => { didStart = true; onStart(id) }, callerSignal,
  })
  return { started, run, didStart: () => didStart }
}

const settle = () => new Promise((r) => setTimeout(r, 50))

describe("node admission queue in the registry", () => {
  it("asks the live process pool to close idle sessions while memory holds a run (noqta/noqta#509)", async () => {
    const closeIdle = vi.fn(() => [])
    setProcessRegistry({ closeIdle } as any)
    try {
      const r = registry({ maxSessions: 2, minAvailableMemoryMB: 1e9 })
      await start(r, "a").started
      expect(closeIdle).not.toHaveBeenCalled()
      start(r, "b")
      await vi.waitFor(() => expect(closeIdle).toHaveBeenCalled())
      expect((closeIdle.mock.calls[0] as any[])[0].reason).toMatch(/^gate shut \(memory: /)
      r.admission.close()
    } finally {
      setProcessRegistry(null)
    }
  })

  it("lists a run behind its busy agent with a guess, and one held by the rate limit (#3288)", async () => {
    const r = registry({ maxSessions: 4 })
    const first = start(r, "a")
    const firstId = await first.started
    const second = start(r, "a", "api")
    await settle()
    const row = () => r.queueSnapshot().waiting[0]
    expect(row()).toMatchObject({ agentId: "a", position: 1, blockedBy: ["agent busy"], estimate: null })
    expect(row().dropAt).toBeTruthy()
    const runClass = row().runClass!
    for (let i = 0; i < 5; i++) r.admission.times.record("a", { id: `p${i}`, runClass, ms: 600_000 })
    // Past runs took 10 min and this one just started.
    const guess = Date.parse(row().estimate!) - Date.now()
    expect(guess).toBeGreaterThan(9 * 60_000)
    expect(guess).toBeLessThanOrEqual(600_000)
    expect(r.queueSnapshot().agents).toEqual([
      expect.objectContaining({ agentId: "a", state: "working", waiting: 1 }),
      expect.objectContaining({ agentId: "b", state: "idle", line: "idle" }),
    ])

    // The rate limiter holds the next run before it is in line.
    let letGo!: () => void
    const limiter = (r as any).rateLimiter
    vi.spyOn(limiter, "acquire").mockImplementationOnce(async (_id: any, o: any) => {
      o.onWait("rate limit: 2/min", 30_000)
      await new Promise<void>((done) => { letGo = done })
      return { allowed: false, reason: "rate limit: 2/min" }
    })
    const limited = start(r, "b")
    await vi.waitFor(() => expect(r.queueSnapshot().waiting).toHaveLength(2))
    const held = r.queueSnapshot().waiting.find((w) => w.agentId === "b")!
    expect(held).toMatchObject({ position: 2, estimate: null, waits: [expect.objectContaining({ kind: "rate-limit" })] })
    expect(held.blockedBy[0]).toMatch(/^rate limit: 2\/min, room in ~\d+s$/)
    expect(held.dropAt).toBeTruthy()
    expect(r.queueSnapshot().agents!.find((a) => a.agentId === "b")!.line).toBe("waiting for its rate limit, position 2")
    letGo()
    expect((await limited.run).error).toBeTruthy()
    expect(r.queueSnapshot().waiting.map((w) => w.agentId)).toEqual(["a"])

    r.cancelRunningTask(firstId, "done")
    await first.run
    r.cancelRunningTask(await second.started, "done")
    await second.run
    expect(r.queueSnapshot().waiting).toEqual([])
  })

  it("holds a run over the node cap and starts it when the running one ends", async () => {
    const r = registry()
    const first = start(r, "a")
    const firstId = await first.started
    const second = start(r, "b")
    await settle()
    expect(second.didStart()).toBe(false)
    const snap = r.admission.snapshot()
    expect(snap.running.map((x) => x.agentId)).toEqual(["a"])
    expect(snap.waiting.map((x) => x.agentId)).toEqual(["b"])
    expect(snap.waiting[0].blockedBy.join()).toMatch(/session cap: 1\/1/)
    // Waiting at the gate holds no agent slot and is not in flight.
    expect(r.getActiveTaskCount()).toBe(1)

    r.cancelRunningTask(firstId, "done")
    await first.run
    const secondId = await second.started
    expect(r.admission.snapshot().running.map((x) => x.agentId)).toEqual(["b"])
    r.cancelRunningTask(secondId, "done")
    await second.run
    expect(r.admission.snapshot().running).toEqual([])
  })

  it("a caller that leaves while waiting is not started", async () => {
    const r = registry()
    const first = start(r, "a")
    const firstId = await first.started
    const caller = new AbortController()
    const second = start(r, "b", "api", caller.signal)
    await settle()
    caller.abort(new Error("caller disconnected"))
    const res = await second.run
    expect(res.error).toMatch(/Caller gone/)
    expect(r.admission.snapshot().waiting).toEqual([])
    r.cancelRunningTask(firstId, "done")
    await first.run
    // The agent's own slot was given back too: it runs again.
    const again = start(r, "b")
    const againId = await again.started
    r.cancelRunningTask(againId, "done")
    await again.run
  })

  it("a run waiting at the gate does not hold its agent: the agent's next message waits with its own priority", async () => {
    const r = registry()
    const first = start(r, "a")
    const firstId = await first.started
    // b waits at the gate (node full); b's slot stays free, so a second
    // message to b reaches the gate too rather than b's local queue.
    const b1 = start(r, "b", "cron")
    const b2 = start(r, "b", "api")
    await settle()
    const waiting = r.admission.snapshot().waiting
    expect(waiting.map((w) => `${w.agentId}:${w.priority}`)).toEqual(["b:normal", "b:background"])
    r.cancelRunningTask(firstId, "done")
    await first.run
    const b2Id = await b2.started
    expect(b1.didStart()).toBe(false)
    r.cancelRunningTask(b2Id, "done")
    await b2.run
    const b1Id = await b1.started
    r.cancelRunningTask(b1Id, "done")
    await b1.run
  })

  // #3288: a claim that fails after the slot and the chat were taken.
  const failNextStart = (r: AgentRegistry) => {
    const real = r.admission.admit.bind(r.admission)
    vi.spyOn(r.admission, "admit").mockImplementationOnce((req) => real({
      ...req, claims: [...(req.claims ?? []), { kind: "home", claim: () => { throw new Error("boom") } }],
    }))
  }

  it("a start that fails at a late claim gives back its slot and its voice chat", async () => {
    const r = registry({ maxSessions: 4 })
    failNextStart(r)
    const failed = start(r, "a", "voice")
    expect(await failed.run).toMatchObject({ content: "", error: expect.stringContaining("its start failed") })
    expect(failed.didStart()).toBe(false)
    expect(r.getActiveTaskCount()).toBe(0)
    // Same agent (one slot), same voice chat: both are free again.
    const next = start(r, "a", "voice")
    r.cancelRunningTask(await next.started, "done")
    await next.run
  })

  it("a failed start does not take the voice chat away from the run admitted right after it", async () => {
    const r = registry({ maxSessions: 1 })
    const first = start(r, "b")
    const firstId = await first.started
    failNextStart(r)
    const failed = start(r, "a", "voice")
    const next = start(r, "a", "voice")
    await settle()
    // Both waited on the node cap; one pass fails the first, starts the second.
    r.cancelRunningTask(firstId, "done")
    expect((await failed.run).error).toMatch(/its start failed/)
    const nextId = await next.started
    const third = start(r, "a", "voice")
    await settle()
    expect(third.didStart()).toBe(false)
    expect(r.getActiveTaskCount()).toBe(1)
    r.cancelRunningTask(nextId, "done")
    await next.run
    r.cancelRunningTask(await third.started, "done")
    await third.run
  })

  it("on close, a waiting non-chat run is answered as interrupted", async () => {
    const r = registry()
    const first = start(r, "a")
    const firstId = await first.started
    const waiting = start(r, "b", "cron")
    await settle()
    expect(r.admission.close()).toEqual({ kept: 0, refused: 1, parked: 0 })
    const res = await waiting.run
    expect(res.errorKind).toBe("interrupted")
    expect(res.queueClosed).toBe(true)
    expect(res.parked).toBeUndefined()
    expect(waiting.didStart()).toBe(false)
    r.cancelRunningTask(firstId, "done")
    await first.run
  })

  it("on close, parks a waiting agent-to-agent run for the next daemon, redacted, and not a schedule (#2436)", async () => {
    const r = registry()
    const rows: any[] = []
    r.setParkHook((row) => { rows.push(row); return true })
    const first = start(r, "a")
    const firstId = await first.started
    const a2a = r.execute({
      message: "check the deploy, token: ghp_abcdefghijklmnopqrstuvwxyz0123456789", agentId: "b",
      context: { channel: "a2a", chatId: "pm-agent", sender: "agent:pm-agent" } as any,
    })
    const cron = start(r, "b", "cron")
    await settle()
    expect(r.admission.close()).toEqual({ kept: 0, refused: 1, parked: 1 })
    const res = await a2a
    expect(res).toMatchObject({ errorKind: "interrupted", queueClosed: true, parked: true })
    expect(res.error).toMatch(/starts on the new daemon/)
    expect((await cron.run).parked).toBeUndefined()
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ agentId: "b", channel: "a2a", chatId: "pm-agent" })
    expect(rows[0].message).not.toMatch(/ghp_/)
    expect(JSON.parse(rows[0].origin)).toMatchObject({ kind: "direct", context: { sender: "agent:pm-agent" } })
    // maxWaitMinutes (default 60) is the parked run's time limit (C1).
    expect(rows[0].expiresAt - rows[0].parkedAt).toBe(60 * 60_000)
    r.cancelRunningTask(firstId, "done")
    await first.run
  })

  it("AGENTX_ADMISSION=off lets everything start", async () => {
    process.env.AGENTX_ADMISSION = "off"
    const r = registry()
    const first = start(r, "a"), second = start(r, "b")
    const ids = await Promise.all([first.started, second.started])
    for (const id of ids) r.cancelRunningTask(id, "done")
    await Promise.all([first.run, second.run])
  })
})
