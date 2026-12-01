// #2839: a cancel with keepProcessOnCancel stops the turn with Claude's own
// interrupt and keeps the warm process for the next turn; without it, or
// when the handle cannot interrupt, the process is killed as before.
import { describe, it, expect, beforeEach, afterEach } from "vitest"
import {
  ProcessRegistry,
  type ProcessFactory,
  type ProcessHandle,
  type ProcessKey,
  type ProcessSnapshot,
  type ProcessState,
  type SpawnOptions,
  type TurnEvent,
} from "../src/agents/process-registry"
import { setProcessRegistry, resetProcessRegistryForTesting } from "../src/agents/process-registry-instance"
import { executeTask } from "../src/agents/runtime"
import type { AgentDef } from "../src/daemon/config"

/** A turn that works until it is interrupted, then ends with Claude's
 *  error_during_execution result, as the CLI does. */
class LongTurnHandle implements ProcessHandle {
  private _state: ProcessState = "warm-cold"
  readonly id = `h-${Math.random().toString(36).slice(2, 8)}`
  killReasons: string[] = []
  private stop?: () => void
  constructor(readonly key: ProcessKey, readonly opts: SpawnOptions, private canInterrupt: boolean) {}
  state(): ProcessState { return this._state }
  snapshot(): ProcessSnapshot {
    return { key: this.key, pid: 0, claudeSessionId: null, state: this._state, spawnedAt: 0, lastTurnAt: Date.now(), turnCount: 0, lastInputTokens: 0, pendingTaskId: null, claudeMdHash: null }
  }
  async *runTurn(): AsyncIterable<TurnEvent> {
    this._state = "busy"
    yield { type: "system", raw: { type: "system", subtype: "init" } }
    await new Promise<void>((r) => { this.stop = r })
    if (this._state === "dead") return
    this._state = "idle"
    yield { type: "result", raw: { type: "result", subtype: "error_during_execution", is_error: true, session_id: "s1" } }
  }
  interrupt?: () => boolean = () => {
    if (!this.canInterrupt || this._state !== "busy") return false
    setTimeout(() => this.stop?.(), 10)
    return true
  }
  async kill(reason: string): Promise<void> {
    this.killReasons.push(reason)
    this._state = "dead"
    // The real handle closes stdio; here the waiting turn ends a tick later.
    setTimeout(() => this.stop?.(), 10)
  }
}

class Factory implements ProcessFactory {
  spawned: LongTurnHandle[] = []
  constructor(private canInterrupt: boolean) {}
  spawn(key: ProcessKey, opts: SpawnOptions): ProcessHandle {
    const h = new LongTurnHandle(key, opts, this.canInterrupt)
    this.spawned.push(h)
    return h
  }
}

const agent = {
  name: "lead", workspace: "/tmp/agentx-test", tier: "claude-code", intents: [], maxDelegationDepth: 5,
  maxConcurrent: 1, maxExecutionMinutes: 20, permissionMode: "default", persistentProcess: true, toolUseRequired: [],
} as unknown as AgentDef

const cancelledTurn = async (keepProcessOnCancel: boolean) => {
  const ac = new AbortController()
  const run = executeTask(agent, {
    agentId: "lead", message: "a long answer", taskId: "01T1",
    context: { channel: "voice", chatId: "voice:lead" }, keepProcessOnCancel,
  } as any, {}, undefined, undefined, undefined, () => ac.abort(), ac.signal)
  return run
}

beforeEach(() => resetProcessRegistryForTesting())
afterEach(() => resetProcessRegistryForTesting())

describe("cancel on the persistent path (#2839)", () => {
  it("with keepProcessOnCancel: interrupts the turn, reports a cancel, keeps the process", async () => {
    const factory = new Factory(true)
    setProcessRegistry(new ProcessRegistry({ factory, sweepIntervalMs: 1_000_000 }))
    const r = await cancelledTurn(true)
    expect(r.error).toMatch(/cancel/i)
    expect(factory.spawned).toHaveLength(1)
    expect(factory.spawned[0].killReasons).toEqual([])
    expect(factory.spawned[0].state()).toBe("idle")
  })

  it("without it: kills the process, as before", async () => {
    const factory = new Factory(true)
    setProcessRegistry(new ProcessRegistry({ factory, sweepIntervalMs: 1_000_000 }))
    const r = await cancelledTurn(false)
    expect(r.error).toMatch(/cancel/i)
    expect(factory.spawned[0].killReasons).toEqual(["operator-cancel"])
  })

  it("when the handle cannot interrupt: kills the process", async () => {
    const factory = new Factory(false)
    setProcessRegistry(new ProcessRegistry({ factory, sweepIntervalMs: 1_000_000 }))
    await cancelledTurn(true)
    expect(factory.spawned[0].killReasons).toEqual(["operator-cancel"])
  })
})
