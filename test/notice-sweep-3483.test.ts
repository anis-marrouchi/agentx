import { describe, expect, it } from "vitest"
import { NOTICE_FANOUT_WINDOW_MS, NOTICE_IDLE_MS, NoticeFanout, sweepSkip } from "../src/agents/notices"
import { AdmissionQueue, DEFAULT_ADMISSION_SETTINGS } from "../src/admission/queue"
import { ResourceSampler } from "../src/native/resources"
import { AgentRegistry } from "../src/agents/registry"
import { daemonConfigSchema } from "../src/daemon/config"

describe("notice sweep (#3483)", () => {
  const now = 10 * NOTICE_IDLE_MS
  it("skips an agent with no run since boot or none in the idle window", () => {
    expect(sweepSkip(undefined, now, 0)).toBe("idle")
    expect(sweepSkip(now - NOTICE_IDLE_MS - 1, now, 0)).toBe("idle")
  })
  it("starts a recently active agent, but only one per tick", () => {
    expect(sweepSkip(now - 1000, now, 0)).toBeNull()
    expect(sweepSkip(now - 1000, now, 1)).toBe("tick")
  })
})

describe("notice broadcast count (#3483)", () => {
  it("counts different agents from one sender in the window, not repeats", () => {
    const f = new NoticeFanout()
    expect(f.count("coo", "a", 0)).toBe(1)
    expect(f.count("coo", "a", 1)).toBe(1)
    expect(f.count("coo", "b", 2)).toBe(2)
    expect(f.count("other", "a", 3)).toBe(1)
    expect(f.count("coo", "c", NOTICE_FANOUT_WINDOW_MS + 10)).toBe(1)
  })
})

describe("admission cancel (#3483)", () => {
  it("drops a waiting entry by id and answers its caller", async () => {
    const settings = { ...DEFAULT_ADMISSION_SETTINGS, maxSessions: 1, minStartGapSeconds: 0, boot: { windowSeconds: 0, startsPerInterval: 0, intervalSeconds: 30 } }
    const sampler = new ResourceSampler("/", 0, async () => ({
      at: 0, memTotalMB: 8192, memAvailableMB: 4000, swapTotalMB: 2048, swapUsedMB: 0, swapGrows: false, diskFreeMB: 50_000, load1: 0, cpuCount: 8,
    }))
    const q = new AdmissionQueue(() => settings, sampler, () => {}, () => 0)
    void q.admit({ agentId: "a", channel: "api" })
    const waiting = q.admit({ agentId: "b", channel: "api" })
    await new Promise((r) => setTimeout(r, 5))
    const id = q.snapshot().waiting[0].id
    expect(q.cancel("adm-nope")).toBe(false)
    expect(q.cancel(id)).toBe(true)
    expect(await waiting).toMatchObject({ ok: false, reason: "cancelled" })
    expect(q.snapshot().waiting).toEqual([])
    expect(q.cancel(id)).toBe(false)
  })
})

describe("admission reload (#3483)", () => {
  it("setAdmission changes the cap the queue reports", () => {
    const config = daemonConfigSchema.parse({ node: { id: "t", name: "t" }, agents: {}, admission: { maxSessions: 2 } })
    const r = new AgentRegistry(config, () => {})
    r.setAdmission({ ...config.admission, maxSessions: 4 } as any)
    expect(r.admission.snapshot().caps.maxSessions).toBe(4)
  })
})

describe("notice sweep after a restart (#3483)", () => {
  it("reads the last run from stored history when this boot has none", async () => {
    const { mkdtempSync, rmSync } = await import("fs")
    const { tmpdir } = await import("os")
    const { join } = await import("path")
    const { openDb, closeDb } = await import("../src/storage/sqlite")
    const { recordTraceStart } = await import("../src/storage/traces")
    const { AgentXDaemon } = await import("../src/daemon")
    const dir = mkdtempSync(join(tmpdir(), "agentx-notice-sweep-"))
    const db = openDb({ path: join(dir, "db.sqlite") })!
    try {
      recordTraceStart(db, { agentId: "coo", channel: "a2a", chatId: "x" })
      const live: Record<string, number> = {}
      const daemon = Object.assign(Object.create(AgentXDaemon.prototype), {
        db, log: () => {}, registry: { lastActiveAt: (id: string) => live[id] },
      })
      const now = Date.now()
      const seeded = daemon.noticeLastRun("coo") as number
      expect(Math.abs(now - seeded)).toBeLessThan(60_000)
      expect(sweepSkip(seeded, now, 0)).toBeNull()
      expect(daemon.noticeLastRun("never-ran")).toBeUndefined()
      live.coo = 42
      expect(daemon.noticeLastRun("coo")).toBe(42)
    } finally {
      closeDb(db)
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe("admission /reload (#3483)", () => {
  it("hands changed admission settings to the registry and reports them", async () => {
    const { mkdtempSync, rmSync, writeFileSync } = await import("fs")
    const { tmpdir } = await import("os")
    const { join } = await import("path")
    const { AgentXDaemon } = await import("../src/daemon")
    const { loadDaemonConfig } = await import("../src/daemon/config")
    const dir = mkdtempSync(join(tmpdir(), "agentx-admission-reload-"))
    const prevCwd = process.cwd()
    process.chdir(dir)
    try {
      const path = join(dir, "agentx.json")
      const raw: Record<string, unknown> = { node: { id: "t", name: "t" }, agents: {}, admission: { maxSessions: 2 } }
      writeFileSync(path, JSON.stringify(raw))
      const handed: any[] = []
      const daemon = Object.assign(Object.create(AgentXDaemon.prototype), {
        configPath: path,
        config: loadDaemonConfig(path),
        log: () => {},
        hooks: { clear: () => {} },
        contacts: { size: () => 0, reload: () => ({ count: 0 }) },
        router: { updateConfig: () => {} },
        registry: { setAdmission: (a: unknown) => { handed.push(a) } },
        broadcastSSE: () => {},
      })
      expect((await daemon.reload()).applied).toEqual([])
      raw.admission = { maxSessions: 4 }
      writeFileSync(path, JSON.stringify(raw))
      const result = await daemon.reload()
      expect(result.applied).toEqual(["admission"])
      expect(handed).toHaveLength(1)
      expect(handed[0].maxSessions).toBe(4)
    } finally {
      process.chdir(prevCwd)
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it("setAdmission re-checks the queue so a raised cap starts a waiting run", () => {
    const config = daemonConfigSchema.parse({ node: { id: "t", name: "t" }, agents: {}, admission: { maxSessions: 2 } })
    const r = new AgentRegistry(config, () => {})
    let pumped = 0
    const pump = r.admission.pump.bind(r.admission)
    r.admission.pump = async () => { pumped++; return pump() }
    r.setAdmission({ ...config.admission, maxSessions: 4 } as any)
    expect(pumped).toBe(1)
  })
})
