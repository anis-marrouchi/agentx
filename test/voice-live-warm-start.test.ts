import { describe, it, expect, beforeEach, afterEach, vi } from "vitest"
import { mkdtempSync, rmSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import {
  ProcessRegistry,
  staleHandleReason,
  type ProcessFactory,
  type ProcessHandle,
  type ProcessKey,
  type ProcessSnapshot,
  type ProcessState,
  type SpawnOptions,
  type TurnEvent,
} from "../src/agents/process-registry"
import { setProcessRegistry, resetProcessRegistryForTesting } from "../src/agents/process-registry-instance"
import { AgentRegistry } from "../src/agents/registry"
import { claudeVoiceRuns } from "../src/daemon/voice-live-wiring"
import { daemonConfigSchema } from "../src/daemon/config"

// #3410: every turn of a live talk started a new `claude` process (4–6 s on
// an old Mac, 33–40 s for the first one). The process now starts when the
// talk opens and serves every turn of it.

class FakeHandle implements ProcessHandle {
  killReasons: string[] = []
  turns = 0
  private _state: ProcessState = "warm-cold"
  private lastTurnAt = Date.now()
  sessionId: string | null
  constructor(readonly key: ProcessKey, readonly opts: SpawnOptions) { this.sessionId = opts.resumeSessionId ?? null }
  state() { return this._state }
  snapshot(): ProcessSnapshot {
    return {
      key: this.key, pid: 1, claudeSessionId: this.sessionId, state: this._state, spawnedAt: this.lastTurnAt,
      lastTurnAt: this.lastTurnAt, turnCount: this.turns, lastInputTokens: 0, pendingTaskId: null, claudeMdHash: null,
    }
  }
  setIdle(at = Date.now()) { this._state = "idle"; this.lastTurnAt = at }
  claim() {}
  async *runTurn(): AsyncIterable<TurnEvent> {
    this.turns++
    this.sessionId ??= "sess-1"
    yield { type: "system", raw: { type: "system", subtype: "init", session_id: this.sessionId } }
    yield { type: "result", raw: { type: "result", subtype: "success", is_error: false, result: "Hi.", session_id: this.sessionId, usage: { input_tokens: 5, output_tokens: 3 } } }
    this.setIdle()
  }
  async kill(reason: string) { this.killReasons.push(reason); this._state = "dead" }
}
class FakeFactory implements ProcessFactory {
  spawned: FakeHandle[] = []
  spawn(key: ProcessKey, opts: SpawnOptions) { const h = new FakeHandle(key, opts); this.spawned.push(h); return h }
}

const KEY: ProcessKey = { agentId: "ops", channel: "voice", chatId: "voice:ops" }
const OPTS: SpawnOptions = { ...KEY, workspace: "/tmp/x" }

describe("ProcessRegistry.hold: a talk keeps its process", () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())
  const setup = (over = {}) => {
    const reg = new ProcessRegistry({ factory: new FakeFactory(), idleTimeoutMs: 1_000, staleTimeoutMs: 60_000, sweepIntervalMs: 100, log: () => {}, ...over })
    return { reg, h: reg.acquire(KEY, OPTS) as FakeHandle }
  }

  it("the idle timer leaves a held process alone, and ends it after the let-go", async () => {
    const { reg, h } = setup()
    reg.start()
    h.setIdle()
    const letGo = reg.hold(KEY)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(h.killReasons).toEqual([])
    letGo()
    await vi.advanceTimersByTimeAsync(200)
    expect(h.killReasons[0]).toMatch(/^idle/)
    await reg.stop()
  })

  it("the stale limit still ends it, so a lost let-go keeps nothing for good", async () => {
    const { reg, h } = setup()
    reg.start()
    h.setIdle()
    reg.hold(KEY)
    await vi.advanceTimersByTimeAsync(61_000)
    expect(h.killReasons[0]).toMatch(/^stale/)
    await reg.stop()
  })

  it("closeIdle and a full pool leave it alone", () => {
    const { reg, h } = setup({ maxProcessesGlobal: 1 })
    h.setIdle(Date.now() - 500_000)
    const letGo = reg.hold(KEY)
    expect(reg.closeIdle({ max: 10, minQuietMs: 1, reason: "memory" })).toEqual([])
    const other = { ...KEY, chatId: "other" }
    expect(() => reg.acquire(other, { ...OPTS, chatId: "other" })).toThrow()
    letGo()
    reg.acquire(other, { ...OPTS, chatId: "other" })
    expect(h.killReasons).toHaveLength(1)
  })

  it("a process no turn used ends with the last talk; one that served stays for the idle timer", () => {
    const { reg, h } = setup()
    const a = reg.hold(KEY)
    const b = reg.hold(KEY)
    a()
    a() // a second let-go of the same talk counts once
    expect(h.killReasons).toEqual([])
    b()
    expect(h.killReasons).toEqual(["live talk ended before its first turn"])

    const served = reg.acquire(KEY, OPTS) as FakeHandle
    const letGo = reg.hold(KEY)
    expect(reg.hasServed(KEY)).toBe(false)
    served.setIdle()
    expect(reg.hasServed(KEY)).toBe(true)
    letGo()
    expect(served.killReasons).toEqual([])
  })
})

describe("staleHandleReason for a process started ahead of its first turn", () => {
  it("a session stored since the start means a new process; its own new session id does not", () => {
    const fresh = new FakeHandle(KEY, OPTS)
    expect(staleHandleReason(fresh, OPTS)).toBeNull()
    expect(staleHandleReason(fresh, { ...OPTS, resumeSessionId: "s1" })).toBe("session stored since the start")
    fresh.sessionId = "its-own"
    expect(staleHandleReason(fresh, OPTS)).toBeNull()
    const resumed = new FakeHandle(KEY, { ...OPTS, resumeSessionId: "s1" })
    expect(staleHandleReason(resumed, { ...OPTS, resumeSessionId: "s1" })).toBeNull()
    expect(staleHandleReason(resumed, OPTS)).toBe("session rotated")
  })
})

describe("a live talk through the agent registry", () => {
  let dir: string
  let factory: FakeFactory
  const prevCwd = process.cwd()
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "agentx-warm-start-"))
    process.chdir(dir)
    writeFileSync(join(dir, "SOUL.md"), "You are Ops.")
    writeFileSync(join(dir, "CLAUDE.md"), "Project rules.")
  })
  afterEach(() => { resetProcessRegistryForTesting(); process.chdir(prevCwd); rmSync(dir, { recursive: true, force: true }) })

  function runs(agent: Record<string, unknown> = {}, session: Record<string, unknown> = {}) {
    factory = new FakeFactory()
    setProcessRegistry(new ProcessRegistry({ factory, log: () => {} }))
    const logs: string[] = []
    const registry = new AgentRegistry(daemonConfigSchema.parse({
      node: { id: "test", name: "test" },
      session,
      agents: { ops: { name: "Ops", tier: "claude-code", model: "claude-opus-5-5", workspace: dir, systemPrompt: "Be brief.", ...agent } },
    }), (m) => logs.push(m))
    const voice = claudeVoiceRuns({ registry: registry as any, append: () => "[VOICE MODE]", owner: (c) => ({ ...c, owner: true }), isQueued: () => false })
    const ask = (m: string, opts?: { model?: string }) => voice.ask("ops", m, { onText: () => {}, onTool: () => {} }, new AbortController().signal, opts)
    return { registry, voice, ask, logs }
  }

  it("one process, started when the talk opens, serves every turn, without persistentProcess", async () => {
    const { voice, ask, logs } = runs()
    const letGo = voice.warm!("ops")
    expect(factory.spawned).toHaveLength(1)
    expect(await ask("hello")).toBe("Hi.")
    expect(await ask("and now?")).toBe("Hi.")
    expect(factory.spawned).toHaveLength(1)
    expect(factory.spawned[0].turns).toBe(2)
    letGo()
    expect(factory.spawned[0].killReasons).toEqual([])
    expect(logs.filter((l) => l.includes("early start"))).toEqual([])
  })

  it.each([
    ["the agent's own model", {}, {}, undefined],
    ["a lighter talk model", {}, {}, { model: "claude-haiku-5-5" }],
    ["a lean session", {}, { profileByChannel: { voice: "lean" } }, undefined],
    ["a thin start prompt", { startPrompt: "thin" }, {}, undefined],
  ])("starts it with exactly what the first turn would: %s", async (_name, agent, session, opts) => {
    const early = runs(agent, session)
    early.voice.warm!("ops", opts)
    const warm = factory.spawned[0].opts
    const turn = runs(agent, session)
    await turn.ask("hello", opts)
    expect(factory.spawned).toHaveLength(1)
    expect(warm).toEqual(factory.spawned[0].opts)
  })

  it("the next talk resumes the stored session", async () => {
    const { voice, ask, registry } = runs()
    await ask("hello")
    const stored = factory.spawned[0].sessionId
    // The process ended in between.
    factory = new FakeFactory()
    setProcessRegistry(new ProcessRegistry({ factory, log: () => {} }))
    voice.warm!("ops")
    expect(factory.spawned[0].opts.resumeSessionId).toBe(stored)
    await ask("again")
    expect(factory.spawned).toHaveLength(1)
    expect(registry).toBeDefined()
  })

  it("does nothing for an unknown agent, another engine, or no pool", () => {
    const { voice, registry } = runs({ tier: "codex-cli", model: "gpt-5" })
    voice.warm!("ops")()
    registry.warmChat({ agentId: "nobody", context: {} } as any)()
    expect(factory.spawned).toHaveLength(0)
    const on = runs()
    resetProcessRegistryForTesting()
    expect(() => on.voice.warm!("ops")()).not.toThrow()
  })
})
