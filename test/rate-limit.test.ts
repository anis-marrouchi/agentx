import { describe, it, expect, afterEach } from "vitest"
import { mkdtempSync, rmSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { RateLimiter } from "../src/daemon/rate-limit"
import { AgentXDaemon } from "../src/daemon"
import { AgentRegistry } from "../src/agents/registry"
import { loadDaemonConfig } from "../src/daemon/config"

describe("RateLimiter.acquire (queueing)", () => {
  it("returns immediately when a slot is available", async () => {
    const rl = new RateLimiter(5, 100)
    const start = Date.now()
    const r = await rl.acquire("a")
    expect(r.ok).toBe(true)
    expect(Date.now() - start).toBeLessThan(50)
  })

  it("waits for the per-minute window to reopen under pressure", async () => {
    const rl = new RateLimiter(2, 100)
    // Burn both slots for agent A.
    await rl.acquire("a")
    await rl.acquire("a")
    expect(rl.check("a").allowed).toBe(false)

    // Acquire a third — should block a bit, then succeed. We can't wait a real
    // minute in a unit test, so we just verify the onWait hook fires and the
    // returned promise doesn't resolve instantly.
    let waited: { reason: string; waitMs: number } | null = null
    const p = rl.acquire("a", {
      maxWaitMs: 200,
      onWait: (reason, waitMs) => { waited = { reason, waitMs } },
    })
    const result = await p
    expect(result.ok).toBe(false)            // our 200ms cap is shorter than the 60s window
    expect(waited).not.toBeNull()
    expect(waited!.reason).toMatch(/Rate limit/)
    expect(waited!.waitMs).toBeGreaterThan(0)
  })

  it("isolates agents — one agent's ceiling does not block another", async () => {
    const rl = new RateLimiter(1, 100)
    await rl.acquire("a")
    const r = await rl.acquire("b")
    expect(r.ok).toBe(true)
  })

  it("usage() reflects recorded slots", async () => {
    const rl = new RateLimiter(10, 100)
    await rl.acquire("x")
    await rl.acquire("x")
    expect(rl.usage("x").lastMinute).toBe(2)
    expect(rl.usage("x").lastHour).toBe(2)
  })

  it("defaults allow 12+ consecutive calls in one minute without queueing", async () => {
    const rl = new RateLimiter()
    for (let i = 0; i < 12; i++) {
      const r = rl.check("pro")
      expect(r.allowed).toBe(true)
    }
    expect(rl.usage("pro").lastMinute).toBe(12)
  })

  it("supports per-agent overrides via setAgentLimit and acquire limits", async () => {
    const rl = new RateLimiter(2, 100)
    rl.setAgentLimit("fast", { maxPerMinute: 15 })
    for (let i = 0; i < 12; i++) {
      expect(rl.check("fast").allowed).toBe(true)
    }
    // Other agents still use default 2/min.
    expect(rl.check("slow").allowed).toBe(true)
    expect(rl.check("slow").allowed).toBe(true)
    expect(rl.check("slow").allowed).toBe(false)

    // Per-call limits override both defaults and stored per-agent limits.
    const res = await rl.acquire("slow", { limits: { maxPerMinute: 5 } })
    expect(res.ok).toBe(true)
  })
})

describe("rateLimit config hot-reload", () => {
  let dir: string | undefined
  const prevCwd = process.cwd()

  afterEach(() => {
    process.chdir(prevCwd)
    if (dir) {
      rmSync(dir, { recursive: true, force: true })
      dir = undefined
    }
  })

  it("applies standalone session.rateLimit and agents.<id>.rateLimit edits on save without restart", async () => {
    dir = mkdtempSync(join(tmpdir(), "agentx-ratelimit-reload-"))
    process.chdir(dir)
    const path = join(dir, "agentx.json")
    const raw: any = {
      node: { id: "test", name: "test" },
      session: { rateLimit: { maxPerMinute: 30, maxPerHour: 300 } },
      agents: {
        bench: {
          name: "Bench",
          workspace: dir,
          tier: "orchestrator",
          rateLimit: { maxPerMinute: 12, maxPerHour: 120 },
        },
        other: {
          name: "Other",
          workspace: dir,
          tier: "orchestrator",
        },
      },
    }
    writeFileSync(path, JSON.stringify(raw))
    const config = loadDaemonConfig(path)
    // Simulate boot-time state.def snapshots alongside the live config reference.
    const agents = new Map([
      ["bench", { id: "bench", def: { ...config.agents.bench }, activeTasks: 0 }],
      ["other", { id: "other", def: { ...config.agents.other }, activeTasks: 0 }],
    ])
    const registry = Object.assign(Object.create(AgentRegistry.prototype), {
      config,
      agents,
      pendingTiers: new Map(),
      log: () => {},
      setLandscape: () => {},
    }) as AgentRegistry
    const daemon = Object.assign(Object.create(AgentXDaemon.prototype), {
      configPath: path,
      config,
      log: () => {},
      hooks: { clear: () => {} },
      contacts: { size: () => 0, reload: () => ({ count: 0 }) },
      router: { updateConfig: () => {} },
      registry,
      broadcastSSE: () => {},
    })

    // Boot-time effective limits.
    expect(registry.effectiveRateLimits("bench")).toEqual({ maxPerMinute: 12, maxPerHour: 120 })
    expect(registry.effectiveRateLimits("other")).toEqual({ maxPerMinute: 30, maxPerHour: 300 })

    // 1. Standalone session.rateLimit edit (agents untouched) applies on save.
    raw.session.rateLimit = { maxPerMinute: 45, maxPerHour: 450 }
    writeFileSync(path, JSON.stringify(raw))
    let result = await daemon.reload()
    expect(result.applied).toContain("session.rateLimit")
    expect(result.restartRequired).toEqual([])
    expect(registry.effectiveRateLimits("other")).toEqual({ maxPerMinute: 45, maxPerHour: 450 })
    expect(registry.effectiveRateLimits("bench")).toEqual({ maxPerMinute: 12, maxPerHour: 120 })

    // 2. Per-agent rateLimit edit applies on save even though state.def still has boot-time values.
    raw.agents.bench.rateLimit = { maxPerMinute: 60 }
    writeFileSync(path, JSON.stringify(raw))
    result = await daemon.reload()
    expect(result.applied).toContain("agents.meta")
    expect(result.restartRequired).toEqual([])
    expect(registry.effectiveRateLimits("bench")).toEqual({ maxPerMinute: 60, maxPerHour: 450 })

    // 3. Clearing agents.<id>.rateLimit falls back to live session.rateLimit (not stale state.def).
    delete raw.agents.bench.rateLimit
    writeFileSync(path, JSON.stringify(raw))
    result = await daemon.reload()
    expect(result.applied).toContain("agents.meta")
    expect(result.restartRequired).toEqual([])
    expect(registry.effectiveRateLimits("bench")).toEqual({ maxPerMinute: 45, maxPerHour: 450 })
  })
})
