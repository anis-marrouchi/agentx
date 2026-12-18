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
