import { describe, expect, it, vi } from "vitest"
import { AdmissionQueue, ClaimTaken, contextWithAdmissionPriority, DEFAULT_ADMISSION_SETTINGS, gateReasons, priorityOf, requestedPriorityOf, type AdmissionSettings, type AdmissionTicket } from "../src/admission/queue"
import { parseMeminfo, parseSwapUsage, parseVmStat, ResourceSampler, type ResourceSample } from "../src/native/resources"
import { formatQueue } from "../src/admission/format"
import type { CloseIdleRequest, ProcessKey } from "../src/agents/process-registry"

const roomy: ResourceSample = {
  at: 0, memTotalMB: 8192, memAvailableMB: 4000, swapTotalMB: 2048, swapUsedMB: 100, swapGrows: true,
  diskFreeMB: 50_000, load1: 2, cpuCount: 8,
}

function setup(over: Partial<AdmissionSettings> = {}, sample: Partial<ResourceSample> = {}) {
  let now = 1_000_000
  const res: { current: ResourceSample } = { current: { ...roomy, ...sample } }
  const settings: AdmissionSettings = {
    ...DEFAULT_ADMISSION_SETTINGS,
    minStartGapSeconds: 0,
    boot: { windowSeconds: 0, startsPerInterval: 0, intervalSeconds: 30 },
    sampleSeconds: 60,
    ...over,
  }
  const sampler = new ResourceSampler("/", 0, async () => ({ ...res.current, at: now }))
  const logs: string[] = []
  const q = new AdmissionQueue(() => settings, sampler, (m) => logs.push(m), () => now)
  return { q, res, logs, settings, advance: (ms: number) => { now += ms } }
}

const tick = () => new Promise((r) => setTimeout(r, 0))

/** Calls admit and records the ticket once it settles. */
function ask(q: AdmissionQueue, agentId: string, extra: Record<string, unknown> = {}) {
  const box: { ticket?: AdmissionTicket | null } = {}
  void q.admit({ agentId, channel: "telegram", ...extra }).then((o) => { box.ticket = o.ok ? o.ticket : null })
  return box
}

describe("admission gate (#1521)", () => {
  it("starts a run at once when the node has room", async () => {
    const { q } = setup()
    const a = ask(q, "a")
    await tick(); await tick()
    expect(a.ticket).toBeTruthy()
    expect(q.snapshot().running.map((r) => r.agentId)).toEqual(["a"])
  })

  it("says what each run is about, with its run and step only once it runs (#3267)", async () => {
    const { q, res } = setup({}, { memAvailableMB: 200 })
    const facts = () => ({ requester: "pm", runId: "run-1", step: "Test (2/3)" })
    ask(q, "first", { facts })
    ask(q, "second", { facts })
    await tick(); await tick()
    expect(q.snapshot().running[0]).toMatchObject({ requester: "pm", runId: "run-1", step: "Test (2/3)" })
    const waiting = q.snapshot().waiting[0]
    expect(waiting.requester).toBe("pm")
    expect(waiting).not.toHaveProperty("runId")
    expect(waiting).not.toHaveProperty("step")
    res.current = { ...roomy }
  })

  it("keeps showing a run whose facts cannot be read (#3267)", async () => {
    const { q, logs } = setup()
    ask(q, "a", { label: "Ship it", facts: () => { throw new Error("gone") } })
    await tick(); await tick()
    expect(q.snapshot().running[0].label).toBe("Ship it")
    expect(logs.join()).toMatch(/could not read what it is: gone/)
  })

  it("holds work while memory is short and starts it once memory frees up", async () => {
    const { q, res } = setup({}, { memAvailableMB: 200 })
    const first = ask(q, "first")
    await tick(); await tick()
    // Nothing of ours runs: one start is still allowed.
    expect(first.ticket).toBeTruthy()
    const second = ask(q, "second")
    await tick(); await tick()
    expect(second.ticket).toBeUndefined()
    expect(q.snapshot().waiting[0].blockedBy.join()).toMatch(/memory: 200 MB available/)
    res.current = { ...roomy }
    await q.pump()
    expect(second.ticket).toBeTruthy()
  })

  it("holds even the first run when allowOneWhenIdle is off", async () => {
    const { q } = setup({ allowOneWhenIdle: false }, { load1: 40 })
    const a = ask(q, "a")
    await tick(); await tick()
    expect(a.ticket).toBeUndefined()
    expect(q.snapshot().gate.open).toBe(false)
  })

  it("keeps to the session cap, and the next run starts when one ends", async () => {
    const { q } = setup({ maxSessions: 2, ownerExtraSessions: 0 })
    const a = ask(q, "a"), b = ask(q, "b"), c = ask(q, "c")
    await tick(); await tick()
    expect([!!a.ticket, !!b.ticket, c.ticket]).toEqual([true, true, undefined])
    expect(q.snapshot().next?.agentId).toBe("c")
    a.ticket!.release()
    await tick(); await tick()
    expect(c.ticket).toBeTruthy()
    expect(q.snapshot().running).toHaveLength(2)
  })

  it("orders the queue owner > critical > normal > background, then by age", async () => {
    const { q, advance } = setup({ maxSessions: 1, ownerExtraSessions: 0, priority: { ...DEFAULT_ADMISSION_SETTINGS.priority, criticalAgents: ["crit"] } })
    const hold = ask(q, "busy")
    await tick(); await tick()
    ask(q, "cron-job", { channel: "cron" }); advance(10)
    ask(q, "normal-1"); advance(10)
    ask(q, "crit"); advance(10)
    ask(q, "normal-2"); advance(10)
    ask(q, "voice", { channel: "voice" })
    await tick(); await tick()
    expect(q.snapshot().waiting.map((w) => w.agentId)).toEqual(["voice", "crit", "normal-1", "normal-2", "cron-job"])
    hold.ticket!.release()
  })

  it("lets owner turns go one over the cap, never past short memory", async () => {
    const { q, res } = setup({ maxSessions: 2, ownerExtraSessions: 1 })
    ask(q, "a")
    await tick(); await tick()
    const owner = ask(q, "v", { channel: "voice" })
    await tick(); await tick()
    expect(owner.ticket).toBeTruthy()
    res.current = { ...roomy, memAvailableMB: 200 }
    const owner2 = ask(q, "v2", { owner: true })
    await tick(); await tick()
    expect(owner2.ticket).toBeUndefined()
    expect(q.snapshot().waiting[0].blockedBy.join()).toMatch(/memory: 200 MB available/)
  })

  it("the turn of a live talk is not held by the session cap, only by short memory (#2839)", async () => {
    // 12-01 08:25Z: a Claude voice turn sat 43 s in this queue at owner
    // priority, behind the cap, while the person heard silence.
    const { q, res } = setup({ maxSessions: 2, ownerExtraSessions: 1 })
    ask(q, "a"); ask(q, "b")
    for (let i = 0; i < 6; i++) await tick()
    ask(q, "c", { owner: true })
    for (let i = 0; i < 6; i++) await tick()
    expect(q.snapshot().running).toHaveLength(3)
    const owner = ask(q, "v", { channel: "voice" })
    const live = ask(q, "v", { channel: "voice", live: true })
    for (let i = 0; i < 6; i++) await tick()
    expect(owner.ticket).toBeUndefined() // an owner turn nobody waits on live
    expect(live.ticket).toBeTruthy()
    res.current = { ...roomy, memAvailableMB: 200 }
    const live2 = ask(q, "v2", { channel: "voice", live: true })
    for (let i = 0; i < 6; i++) await tick()
    expect(live2.ticket).toBeUndefined()
  })

  it("a live voice turn starts while the gate is closed for disk at 1.1 GB, never under 500 MB (12-02)", async () => {
    // 12-02 09:07 local: "[admission] gate closed: disk: ~1.1 GB free, needs
    // 2048 MB" held every run for minutes, Anis's voice turn included.
    const { q, res, logs, advance } = setup({ minStartGapSeconds: 30 }, { diskFreeMB: 1100 })
    const a = ask(q, "a")
    for (let i = 0; i < 6; i++) await tick()
    expect(a.ticket).toBeTruthy() // nothing of ours ran: allowOneWhenIdle
    const normal = ask(q, "n")
    advance(10)
    const live = ask(q, "v", { channel: "voice", live: true })
    for (let i = 0; i < 6; i++) await tick()
    expect(normal.ticket).toBeUndefined()
    expect(q.snapshot().waiting[0].blockedBy.join()).toMatch(/disk: 1100 MB free, needs 2048 MB/)
    // Past the disk limit, the start pace and the run held ahead of it.
    expect(live.ticket).toBeTruthy()
    expect(logs.join("\n")).toMatch(/started v \(owner\) past the gate \(disk: 1100 MB free/)
    res.current = { ...roomy, diskFreeMB: 400 }
    const live2 = ask(q, "v2", { channel: "voice", live: true })
    for (let i = 0; i < 6; i++) await tick()
    expect(live2.ticket).toBeUndefined()
    expect(q.snapshot().waiting.find((w) => w.agentId === "v2")!.blockedBy.join()).toMatch(/disk: 400 MB free/)
  })

  it("a full class only holds its own runs", async () => {
    const { q } = setup({ classes: { browser: { max: 1, agents: ["web-1", "web-2"] } } })
    const w1 = ask(q, "web-1")
    await tick(); await tick()
    const w2 = ask(q, "web-2"), other = ask(q, "other")
    await tick(); await tick()
    expect(w1.ticket).toBeTruthy()
    expect(w2.ticket).toBeUndefined()
    expect(other.ticket).toBeTruthy()
    expect(q.snapshot().caps.classes.browser).toEqual({ max: 1, running: 1 })
    w1.ticket!.release()
    await tick(); await tick()
    expect(w2.ticket).toBeTruthy()
  })

  it("paces starts in the warm-up window after boot", async () => {
    const { q, advance } = setup({ boot: { windowSeconds: 300, startsPerInterval: 2, intervalSeconds: 30 } })
    const boxes = ["a", "b", "c", "d"].map((id) => ask(q, id))
    await tick(); await tick()
    expect(boxes.map((b) => !!b.ticket)).toEqual([true, true, false, false])
    expect(q.snapshot().waiting[0].blockedBy.join()).toMatch(/start pace/)
    advance(30_001)
    await q.pump()
    expect(boxes.map((b) => !!b.ticket)).toEqual([true, true, true, true])
  })

  it("owner turns skip the warm-up pace", async () => {
    const { q } = setup({ boot: { windowSeconds: 300, startsPerInterval: 1, intervalSeconds: 30 } })
    ask(q, "a")
    await tick(); await tick()
    const v = ask(q, "v", { channel: "voice" })
    const n = ask(q, "n")
    await tick(); await tick()
    expect(v.ticket).toBeTruthy()
    expect(n.ticket).toBeUndefined()
  })

  it("observe mode starts everything and logs what it would hold", async () => {
    const { q, logs } = setup({ mode: "observe", maxSessions: 1, ownerExtraSessions: 0 })
    const a = ask(q, "a"), b = ask(q, "b")
    await tick(); await tick()
    expect(!!a.ticket && !!b.ticket).toBe(true)
    expect(logs.some((l) => /observe: would hold b/.test(l))).toBe(true)
  })

  it("off: starts everything and still lists what runs", async () => {
    const { q } = setup({ enabled: false, maxSessions: 1 })
    const a = await q.admit({ agentId: "a", channel: "api" })
    const b = await q.admit({ agentId: "b", channel: "api" })
    expect(a.ok && b.ok).toBe(true)
    expect(q.snapshot().running).toHaveLength(2)
  })

  it("a caller that leaves is dropped from the queue", async () => {
    const { q } = setup({ maxSessions: 1, ownerExtraSessions: 0 })
    ask(q, "a")
    await tick(); await tick()
    const ac = new AbortController()
    const p = q.admit({ agentId: "b", channel: "api", signal: ac.signal })
    await tick()
    expect(q.snapshot().waiting).toHaveLength(1)
    ac.abort()
    expect((await p).ok).toBe(false)
    expect(q.snapshot().waiting).toHaveLength(0)
  })

  it("on close, a kept chat message is never answered; other waiting runs are told", async () => {
    const { q } = setup({ maxSessions: 1, ownerExtraSessions: 0 })
    const a = ask(q, "a")
    await tick(); await tick()
    const chat = ask(q, "chat", { keepOnClose: true })
    let cron: any
    void q.admit({ agentId: "cron", channel: "cron" }).then((o) => { cron = o })
    await tick(); await tick()
    expect(q.close()).toEqual({ kept: 1, refused: 1, parked: 0 })
    await tick()
    expect(cron).toMatchObject({ ok: false, reason: "closed" })
    a.ticket!.release()
    await tick(); await tick()
    expect(chat.ticket).toBeUndefined()
    expect(q.snapshot().waiting).toHaveLength(0)
  })

  it("release is idempotent", async () => {
    const { q } = setup({ maxSessions: 2 })
    const a = await q.admit({ agentId: "a", channel: "api" })
    await q.admit({ agentId: "b", channel: "api" })
    if (!a.ok) throw new Error("not admitted")
    a.ticket.release(); a.ticket.release()
    expect(q.snapshot().running).toHaveLength(1)
  })
})

describe("review fixes (#1526)", () => {
  it("a busy agent holds only its own run, and the slot is taken at admission", async () => {
    const { q } = setup()
    let slots = 1
    const busy = { canStart: () => slots > 0, onStart: () => { slots-- } }
    const first = ask(q, "a", busy)
    await tick(); await tick()
    expect(first.ticket).toBeTruthy()
    expect(slots).toBe(0)
    const second = ask(q, "a", busy), other = ask(q, "b")
    await tick(); await tick()
    expect(second.ticket).toBeUndefined()
    expect(other.ticket).toBeTruthy()
    expect(q.snapshot().waiting[0].blockedBy).toEqual(["agent busy"])
    slots = 1; first.ticket!.release()
    await tick(); await tick()
    expect(second.ticket).toBeTruthy()
  })

  it("a later owner message to the same agent goes before a waiting cron", async () => {
    const { q } = setup({ maxSessions: 1, ownerExtraSessions: 0 })
    const hold = ask(q, "other")
    await tick(); await tick()
    const cron = ask(q, "a", { channel: "cron" })
    const owner = ask(q, "a", { channel: "telegram", owner: true })
    await tick(); await tick()
    expect(q.snapshot().waiting.map((w) => w.priority)).toEqual(["owner", "background"])
    hold.ticket!.release()
    await tick(); await tick()
    expect(owner.ticket).toBeTruthy()
    expect(cron.ticket).toBeUndefined()
  })

  it("a delegated helper may go past a full cap, so parents waiting on it do not deadlock", async () => {
    const { q } = setup({ maxSessions: 2, delegationHeadroom: 2 })
    ask(q, "p1"); ask(q, "p2")
    await tick(); await tick()
    const plain = ask(q, "n")
    const helper = ask(q, "h", { channel: "a2a", delegated: true })
    await tick(); await tick()
    expect(plain.ticket).toBeUndefined()
    expect(helper.ticket).toBeTruthy()
  })

  it("time spent waiting only for its own busy agent never runs out", async () => {
    const { q, advance } = setup({ maxWaitMinutes: 1 })
    let free = false
    let out: any
    void q.admit({ agentId: "a", channel: "telegram", canStart: () => free }).then((o) => { out = o })
    await tick(); await tick()
    advance(120_000)
    await q.pump()
    expect(out).toBeUndefined()
    free = true
    await q.pump()
    expect(out?.ok).toBe(true)
  })

  it("switching the queue off frees runs already waiting", async () => {
    const { q, settings } = setup({ maxSessions: 1, ownerExtraSessions: 0 })
    ask(q, "a")
    await tick(); await tick()
    const b = ask(q, "b")
    await tick(); await tick()
    expect(b.ticket).toBeUndefined()
    settings.enabled = false
    await q.pump()
    expect(b.ticket).toBeTruthy()
  })

  it("refuses a run that waited past maxWaitMinutes", async () => {
    const { q, advance } = setup({ maxSessions: 1, ownerExtraSessions: 0, maxWaitMinutes: 1 })
    ask(q, "a")
    await tick(); await tick()
    let out: any
    void q.admit({ agentId: "b", channel: "api" }).then((o) => { out = o })
    await tick(); await tick()
    advance(61_000)
    await q.pump()
    expect(out).toMatchObject({ ok: false, reason: "timeout" })
    expect(out.blockedBy.join()).toMatch(/session cap/)
  })
})

describe("critical fast lane (#1807)", () => {
  // The node in the report: 8 GB, swap far over its automatic limit (6144 MB),
  // memory half free.
  const swapped = { swapTotalMB: 8192, swapUsedMB: 6785, memAvailableMB: 4000 }

  /** One run already going, so allowOneWhenIdle does not let the next one past. */
  async function busy(over: Partial<AdmissionSettings> = {}, sample: Partial<ResourceSample> = swapped) {
    const t = setup(over, sample)
    const first = ask(t.q, "first")
    await tick(); await tick()
    expect(first.ticket).toBeTruthy()
    return t
  }

  it("starts a critical run past a swap hold while a normal run waits on swap", async () => {
    const { q, logs } = await busy()
    const normal = ask(q, "normal")
    const alert = ask(q, "alert", { channel: "a2a", atLeast: "critical" })
    await tick(); await tick()
    expect(alert.ticket).toBeTruthy()
    expect(normal.ticket).toBeUndefined()
    expect(q.snapshot().waiting[0].blockedBy.join()).toMatch(/swap: 6785 MB used, limit 6144 MB/)
    expect(logs.some((l) => /started alert \(critical\) past the gate \(swap: 6785 MB used/.test(l))).toBe(true)
  })

  it("is not held by load either", async () => {
    const { q } = await busy({}, { load1: 40 })
    const alert = ask(q, "alert", { atLeast: "critical" })
    await tick(); await tick()
    expect(alert.ticket).toBeTruthy()
  })

  it("an owner turn is not held by swap or load either, while normal work waits", async () => {
    const { q, logs } = await busy()
    const normal = ask(q, "normal")
    const owner = ask(q, "owner", { channel: "voice" })
    const alert = ask(q, "alert", { atLeast: "critical" })
    await tick(); await tick()
    expect(owner.ticket).toBeTruthy()
    expect(alert.ticket).toBeTruthy()
    expect(normal.ticket).toBeUndefined()
    expect(logs.some((l) => /started owner \(owner\) past the gate \(swap: 6785 MB used/.test(l))).toBe(true)

    const loaded = await busy({}, { load1: 40 })
    const owner2 = ask(loaded.q, "owner", { owner: true })
    await tick(); await tick()
    expect(owner2.ticket).toBeTruthy()
  })

  it("an owner turn still waits while memory is short", async () => {
    const { q } = await busy({}, { ...swapped, memAvailableMB: 300 })
    const owner = ask(q, "owner", { channel: "voice" })
    await tick(); await tick()
    expect(owner.ticket).toBeUndefined()
    expect(q.snapshot().waiting[0].blockedBy.join()).toMatch(/memory: 300 MB available/)
  })

  it("still waits while memory is short", async () => {
    const { q } = await busy({}, { ...swapped, memAvailableMB: 300 })
    const alert = ask(q, "alert", { atLeast: "critical" })
    await tick(); await tick()
    expect(alert.ticket).toBeUndefined()
    expect(q.snapshot().waiting[0].blockedBy.join()).toMatch(/memory: 300 MB available/)
  })

  it("still waits on short disk and the session cap", async () => {
    const disk = await busy({}, { ...swapped, diskFreeMB: 100 })
    const a = ask(disk.q, "alert", { atLeast: "critical" })
    await tick(); await tick()
    expect(a.ticket).toBeUndefined()
    const cap = await busy({ maxSessions: 1, ownerExtraSessions: 0 })
    const b = ask(cap.q, "alert", { atLeast: "critical" })
    await tick(); await tick()
    expect(b.ticket).toBeUndefined()
    expect(cap.q.snapshot().waiting[0].blockedBy.join()).toMatch(/session cap/)
  })

  // #3009: a low-disk alert must not wait for the disk it reports.
  it("starts at 946 MB free disk, down to the 500 MB floor; normal and owner keep the 2048 MB limit", async () => {
    const { q, logs } = await busy({}, { diskFreeMB: 946 })
    const normal = ask(q, "normal")
    const owner = ask(q, "owner", { owner: true })
    const alert = ask(q, "alert", { channel: "a2a", atLeast: "critical" })
    await tick(); await tick()
    expect(alert.ticket).toBeTruthy()
    expect(normal.ticket).toBeUndefined()
    expect(owner.ticket).toBeUndefined()
    const held = q.snapshot().waiting.map((w) => w.blockedBy.join())
    expect(held).toHaveLength(2)
    for (const h of held) expect(h).toMatch(/disk: 946 MB free, needs 2048 MB/)
    expect(logs.some((l) => /started alert \(critical\) past the gate \(disk: 946 MB free/.test(l))).toBe(true)
  })

  it("is held under the 500 MB disk floor, and the reason names the floor", async () => {
    const { q, res } = await busy({}, { diskFreeMB: 400 })
    const alert = ask(q, "alert", { atLeast: "critical" })
    await tick(); await tick()
    expect(alert.ticket).toBeUndefined()
    expect(q.snapshot().waiting[0].blockedBy.join()).toMatch(/disk: 400 MB free, needs 500 MB \(floor for live and critical runs\)/)
    res.current = { ...res.current, diskFreeMB: 946 }
    await q.pump()
    expect(alert.ticket).toBeTruthy()
  })

  it("short memory still holds it while the disk is above the floor", async () => {
    const { q } = await busy({}, { diskFreeMB: 946, memAvailableMB: 300 })
    const alert = ask(q, "alert", { atLeast: "critical" })
    await tick(); await tick()
    expect(alert.ticket).toBeUndefined()
    expect(q.snapshot().waiting[0].blockedBy.join()).toMatch(/memory: 300 MB available/)
  })

  it("still keeps to the start pace", async () => {
    const { q } = await busy({ minStartGapSeconds: 10 })
    const alert = ask(q, "alert", { atLeast: "critical" })
    await tick(); await tick()
    expect(alert.ticket).toBeUndefined()
    expect(q.snapshot().waiting[0].blockedBy.join()).toMatch(/start pace/)
  })

  it("is never refused at maxWaitMinutes for swap; a normal run is", async () => {
    const { q, advance, res } = await busy({ maxWaitMinutes: 1 })
    let normal: any
    void q.admit({ agentId: "normal", channel: "api" }).then((o) => { normal = o })
    // Agent busy: only its own slot holds it, so the swap clock never runs.
    let free = false
    let alert: any
    void q.admit({ agentId: "alert", channel: "a2a", atLeast: "critical", canStart: () => free }).then((o) => { alert = o })
    await tick(); await tick()
    advance(61_000)
    await q.pump()
    expect(normal).toMatchObject({ ok: false, reason: "timeout" })
    expect(alert).toBeUndefined()
    free = true
    res.current = { ...res.current }
    await q.pump()
    expect(alert?.ok).toBe(true)
  })

  it("never lowers an owner turn, and a plain priority setting is unchanged", () => {
    const s = DEFAULT_ADMISSION_SETTINGS
    expect(priorityOf({ agentId: "a", channel: "voice", atLeast: "critical" }, s)).toBe("owner")
    expect(priorityOf({ agentId: "a", channel: "cron", atLeast: "critical" }, s)).toBe("critical")
    expect(priorityOf({ agentId: "a", channel: "a2a" }, s)).toBe("normal")
  })

  it("accepts only \"critical\" from a caller, and moves a mesh body's priority into its context", () => {
    expect(requestedPriorityOf("critical")).toBe("critical")
    expect(requestedPriorityOf("owner")).toBeUndefined()
    expect(requestedPriorityOf(undefined)).toBeUndefined()
    expect(contextWithAdmissionPriority({ priority: "critical", context: { channel: "a2a" } })).toEqual({ channel: "a2a", admissionPriority: "critical" })
    expect(contextWithAdmissionPriority({ priority: "owner" })).toBeUndefined()
  })
})

describe("gate reasons", () => {
  it("names every limit that is crossed", () => {
    const r = gateReasons({ ...roomy, memAvailableMB: 300, swapUsedMB: 7000, diskFreeMB: 1000, load1: 30 }, DEFAULT_ADMISSION_SETTINGS)
    expect(r.map((x) => x.split(":")[0])).toEqual(["memory", "swap", "disk", "load"])
    // 10% of 8 GB beats the 512 MB floor; swap limit is 3/4 of the memory; load 2 × 8 CPUs.
    expect(r.join("\n")).toMatch(/needs 819 MB[\s\S]*limit 6144 MB[\s\S]*limit 16/)
  })

  it("skips swap when the node has none, and disk when unreadable", () => {
    expect(gateReasons({ ...roomy, swapTotalMB: 0, swapUsedMB: 0, diskFreeMB: null }, DEFAULT_ADMISSION_SETTINGS)).toEqual([])
  })

  it("defaults the cap to one session per GB above the first 2 GB", () => {
    const { q } = setup()
    return q.refresh().then(() => expect(q.snapshot().caps.maxSessions).toBe(6))
  })

  it("on a fixed swap size, holds above half of it", () => {
    const fixed = { ...roomy, swapGrows: false, swapTotalMB: 2048, swapUsedMB: 1100 }
    expect(gateReasons(fixed, DEFAULT_ADMISSION_SETTINGS)).toEqual(["swap: 1100 MB used, limit 1024 MB"])
  })
})

describe("priority", () => {
  it("reads channel, person and agent from settings", () => {
    const s = { ...DEFAULT_ADMISSION_SETTINGS, priority: { ...DEFAULT_ADMISSION_SETTINGS.priority, ownerPeople: ["sam"], criticalAgents: ["ops"] } }
    expect(priorityOf({ agentId: "x", channel: "voice" }, s)).toBe("owner")
    expect(priorityOf({ agentId: "x", channel: "telegram", person: "sam" }, s)).toBe("owner")
    expect(priorityOf({ agentId: "ops", channel: "telegram" }, s)).toBe("critical")
    expect(priorityOf({ agentId: "x", channel: "cron" }, s)).toBe("background")
    expect(priorityOf({ agentId: "x", channel: "telegram" }, s)).toBe("normal")
    expect(priorityOf({ agentId: "x", channel: "cron", priority: "critical" }, s)).toBe("critical")
  })
})

describe("resource parsers", () => {
  it("reads available memory from vm_stat", () => {
    const out = [
      "Mach Virtual Memory Statistics: (page size of 16384 bytes)",
      "Pages free:                               10000.",
      "Pages active:                             90000.",
      "Pages inactive:                           20000.",
      "Pages speculative:                         2000.",
      "Pages purgeable:                           4000.",
    ].join("\n")
    expect(parseVmStat(out)).toBe(Math.round((36000 * 16384) / 1048576))
    expect(parseVmStat("")).toBeNull()
  })

  it("reads swap from sysctl vm.swapusage", () => {
    expect(parseSwapUsage("total = 3072.00M  used = 2250.25M  free = 821.75M  (encrypted)")).toEqual({ totalMB: 3072, usedMB: 2250 })
    expect(parseSwapUsage("total = 2.00G  used = 1.50G  free = 0.50G")).toEqual({ totalMB: 2048, usedMB: 1536 })
    expect(parseSwapUsage("")).toBeNull()
  })

  it("reads /proc/meminfo", () => {
    const out = "MemTotal: 8000000 kB\nMemAvailable: 2048000 kB\nSwapTotal: 1048576 kB\nSwapFree: 524288 kB\n"
    expect(parseMeminfo(out)).toEqual({ availableMB: 2000, swapTotalMB: 1024, swapUsedMB: 512 })
  })
})

describe("agentx queue output", () => {
  it("shows resources, gate, running, waiting and next", async () => {
    const { q, advance } = setup({ maxSessions: 1, ownerExtraSessions: 0 }, { swapUsedMB: 7000 })
    ask(q, "a")
    await tick(); await tick()
    ask(q, "b", { chatId: "42" })
    await tick(); await tick()
    advance(5000)
    const text = formatQueue(q.snapshot(), 1_005_000)
    expect(text).toMatch(/Gate: closed — swap: 7000 MB used/)
    expect(text).toMatch(/Running \(1\)\n {2}a {2}normal {2}telegram/)
    expect(text).toMatch(/1\. b {2}normal {2}telegram:42 {2}waiting 5s/)
    expect(text).toMatch(/Next: b \(normal, telegram:42\)/)
  })
})

describe("closing idle sessions under memory pressure (noqta/noqta#509)", () => {
  const shut = { swapUsedMB: 7000 }

  function setupClose(over: Partial<AdmissionSettings> = {}, sample: Partial<ResourceSample> = shut, found: ProcessKey[] = [{ agentId: "idle", channel: "telegram", chatId: "1" }]) {
    let now = 1_000_000
    const res = { current: { ...roomy, ...sample } as ResourceSample }
    const settings: AdmissionSettings = {
      ...DEFAULT_ADMISSION_SETTINGS,
      minStartGapSeconds: 0,
      boot: { windowSeconds: 0, startsPerInterval: 0, intervalSeconds: 30 },
      sampleSeconds: 60,
      ...over,
    }
    const logs: string[] = []
    const calls: CloseIdleRequest[] = []
    const sampler = new ResourceSampler("/", 0, async () => ({ ...res.current, at: now }))
    const q = new AdmissionQueue(() => settings, sampler, (m) => logs.push(m), () => now, (req) => { calls.push(req); return found })
    return { q, res, logs, calls, advance: (ms: number) => { now += ms } }
  }

  /** One run going (so the gate holds the next) and one held by the gate. */
  async function holdOne(q: AdmissionQueue) {
    ask(q, "running", { chatId: "r" })
    await tick(); await tick()
    ask(q, "held", { chatId: "h" })
    await tick(); await tick()
  }

  it("closes a round when a run is held by swap, with the settings and reason", async () => {
    const { q, calls, logs } = setupClose()
    await holdOne(q)
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({ max: 3, minQuietMs: 60_000, dryRun: false })
    expect(calls[0].reason).toBe("gate shut (swap: 7000 MB used, limit 6144 MB)")
    expect(logs.join()).toMatch(/closed 1 idle session\(s\), 1 waiting/)
  })

  it("closes for short memory too", async () => {
    const { q, calls } = setupClose({}, { memAvailableMB: 200 })
    await holdOne(q)
    expect(calls[0].reason).toMatch(/^gate shut \(memory: 200 MB available/)
  })

  it("waits settleSeconds between rounds, then closes again while the gate stays shut", async () => {
    const { q, calls, advance } = setupClose()
    await holdOne(q)
    advance(29_000)
    await q.pump()
    expect(calls).toHaveLength(1)
    advance(1_000)
    await q.pump()
    expect(calls).toHaveLength(2)
  })

  it("stops once the gate opens", async () => {
    const { q, res, calls, advance } = setupClose()
    await holdOne(q)
    res.current = { ...roomy }
    advance(60_000)
    await q.pump()
    expect(calls).toHaveLength(1)
  })

  it("spares a chat with a run waiting or running, and no other", async () => {
    const { q, calls } = setupClose()
    await holdOne(q)
    const skip = calls[0].skip!
    expect(skip({ agentId: "running", channel: "telegram", chatId: "r" })).toBe(true)
    expect(skip({ agentId: "held", channel: "telegram", chatId: "h" })).toBe(true)
    expect(skip({ agentId: "held", channel: "telegram", chatId: "other" })).toBe(false)
  })

  it("does nothing when only disk or load shuts the gate", async () => {
    const disk = setupClose({}, { diskFreeMB: 100 })
    await holdOne(disk.q)
    expect(disk.q.snapshot().gate.open).toBe(false)
    const load = setupClose({}, { load1: 100 })
    await holdOne(load.q)
    expect(load.q.snapshot().gate.open).toBe(false)
    expect([...disk.calls, ...load.calls]).toEqual([])
  })

  it("does nothing when no run waits, or the only waiting run waits on its own agent", async () => {
    const { q, calls } = setupClose()
    const first = ask(q, "first")
    await tick(); await tick()
    expect(first.ticket).toBeTruthy()
    expect(calls).toEqual([])
    ask(q, "own", { canStart: () => false })
    await tick(); await tick()
    expect(calls).toEqual([])
  })

  it("is off with closeIdle.enabled false", async () => {
    const { q, calls } = setupClose({ closeIdle: { ...DEFAULT_ADMISSION_SETTINGS.closeIdle, enabled: false } })
    await holdOne(q)
    expect(calls).toEqual([])
  })

  it("only names what it would close in observe mode", async () => {
    const { q, calls, logs } = setupClose({ mode: "observe" })
    ask(q, "first", { chatId: "1" })
    await tick(); await tick()
    ask(q, "second", { chatId: "2" })
    await tick(); await tick()
    expect(calls[0].dryRun).toBe(true)
    expect(logs.join()).toMatch(/observe: would close 1 idle session\(s\) — idle:telegram:1/)
  })

  it("says once when there is nothing to close, and again after the gate has opened", async () => {
    const { q, res, logs, calls, advance } = setupClose({}, shut, [])
    await holdOne(q)
    advance(5_000)
    await q.pump()
    expect(calls).toHaveLength(2)
    const said = () => logs.filter((l) => l.includes("no idle session to close")).length
    expect(said()).toBe(1)
    res.current = { ...roomy }
    await q.pump()
    ask(q, "running2", { chatId: "x" })
    await tick(); await tick()
    res.current = { ...roomy, ...shut }
    ask(q, "held2", { chatId: "y" })
    await tick(); await tick()
    expect(said()).toBe(2)
  })
})

describe("start hold for a daemon upgrade (#2360)", () => {
  it("holds new starts, owner and critical too, and keeps the queued runs", async () => {
    const { q } = setup({ priority: { ...DEFAULT_ADMISSION_SETTINGS.priority, criticalAgents: ["crit"] } })
    const running = ask(q, "running")
    await tick(); await tick()
    expect(running.ticket).toBeTruthy()
    const hold = q.holdStarts("agentx daemon upgrade", 1_000_000 + 3_600_000)
    expect(hold).toMatchObject({ by: "agentx daemon upgrade", waiting: 0, running: 1 })
    const chat = { keepOnClose: true }
    const normal = ask(q, "normal", chat), owner = ask(q, "owner", { channel: "voice", ...chat }), crit = ask(q, "crit", chat)
    await tick(); await tick()
    expect([normal.ticket, owner.ticket, crit.ticket]).toEqual([undefined, undefined, undefined])
    const snap = q.snapshot()
    expect(snap.waiting).toHaveLength(3)
    expect(snap.waiting[0].blockedBy).toEqual(["start hold: agentx daemon upgrade"])
    expect(snap.hold).toMatchObject({ waiting: 3, running: 1 })
    expect(formatQueue(snap)).toMatch(/Starts held: agentx daemon upgrade/)
    // The running count reaches 0 while the queue stays full.
    running.ticket!.release()
    await tick(); await tick()
    expect(q.snapshot().running).toHaveLength(0)
    expect(q.waitingCount).toBe(3)
  })

  it("holds agent-to-agent, schedule, workflow and plan-step starts too (#2436)", async () => {
    const { q } = setup()
    q.holdStarts("agentx daemon upgrade", 1_000_000 + 3_600_000)
    const a2a = ask(q, "a2a", { channel: "a2a" }), sched = ask(q, "sched", { channel: "cron" })
    const wf = ask(q, "wf", { channel: "workflow" }), step = ask(q, "step", { channel: "requests" })
    const chat = ask(q, "chat", { keepOnClose: true })
    await tick(); await tick()
    expect([a2a.ticket, sched.ticket, wf.ticket, step.ticket, chat.ticket]).toEqual([undefined, undefined, undefined, undefined, undefined])
    expect(q.snapshot().waiting.map((w) => w.blockedBy[0])).toEqual(Array(5).fill("start hold: agentx daemon upgrade"))
  })

  it("at the switch parks what its caller can park, oldest first, keeps chat and refuses the rest (#2436)", async () => {
    const { q } = setup()
    q.holdStarts("agentx daemon upgrade", 1_000_000 + 3_600_000)
    const order: string[] = []
    const outs: Record<string, any> = {}
    const add = (agentId: string, extra: Record<string, unknown>) => {
      void q.admit({ agentId, channel: "a2a", ...extra }).then((o) => { outs[agentId] = o })
    }
    add("first", { park: () => { order.push("first"); return true } })
    add("cron", { channel: "cron" })
    add("second", { park: () => { order.push("second"); return true } })
    add("failing", { park: () => { throw new Error("disk full") } })
    const chat = ask(q, "chat", { keepOnClose: true })
    await tick(); await tick()
    expect(q.close()).toEqual({ kept: 1, refused: 2, parked: 2 })
    await tick()
    expect(order).toEqual(["first", "second"])
    for (const id of ["first", "second", "cron", "failing"]) expect(outs[id]).toMatchObject({ ok: false, reason: "closed" })
    expect(chat.ticket).toBeUndefined()
  })

  it("a node with an agent-to-agent chain reaches 0 running inside the hold (#2436)", async () => {
    const { q } = setup()
    const parent = ask(q, "parent", { channel: "a2a" })
    await tick(); await tick()
    expect(parent.ticket).toBeTruthy()
    q.holdStarts("agentx daemon upgrade", 1_000_000 + 3_600_000)
    // The running parent delegates: its helper starts, a new hop does not.
    const helper = ask(q, "helper", { channel: "a2a", delegated: true })
    const hop = ask(q, "hop", { channel: "a2a" })
    await tick(); await tick()
    expect(helper.ticket).toBeTruthy()
    expect(hop.ticket).toBeUndefined()
    helper.ticket!.release()
    parent.ticket!.release()
    await tick(); await tick()
    expect(q.snapshot().running).toHaveLength(0)
    expect(q.waitingCount).toBe(1)
  })

  it("still starts a delegated helper, whose parent waits on it", async () => {
    const { q } = setup()
    q.holdStarts("agentx daemon upgrade", 1_000_000 + 3_600_000)
    const helper = ask(q, "helper", { delegated: true })
    await tick(); await tick()
    expect(helper.ticket).toBeTruthy()
  })

  it("reopens on release and starts what waited", async () => {
    const { q, logs } = setup()
    q.holdStarts("agentx daemon upgrade", 1_000_000 + 3_600_000)
    const a = ask(q, "a", { keepOnClose: true })
    await tick(); await tick()
    expect(a.ticket).toBeUndefined()
    expect(q.releaseHold()).toMatchObject({ waiting: 1 })
    await tick(); await tick()
    expect(a.ticket).toBeTruthy()
    expect(q.startHold).toBeNull()
    expect(q.releaseHold()).toBeNull()
    expect(logs.join("\n")).toMatch(/start hold for agentx daemon upgrade released/)
  })

  it("ends by itself at its deadline, so a dead upgrade job cannot keep the queue shut", async () => {
    const { q, advance } = setup()
    q.holdStarts("agentx daemon upgrade", 1_000_000 + 60_000)
    const a = ask(q, "a", { keepOnClose: true })
    await tick(); await tick()
    expect(a.ticket).toBeUndefined()
    advance(60_000)
    await q.pump()
    expect(a.ticket).toBeTruthy()
    expect(q.startHold).toBeNull()
  })

  it("starts the waiting runs at the deadline with no other wake-up", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
    try {
      // The queue samples every 60 s; the hold ends after 5 s.
      const { q, advance } = setup()
      q.holdStarts("agentx daemon upgrade", 1_000_000 + 5_000)
      const a = ask(q, "a", { keepOnClose: true })
      await vi.advanceTimersByTimeAsync(0)
      expect(a.ticket).toBeUndefined()
      advance(5_000)
      await vi.advanceTimersByTimeAsync(5_100)
      expect(a.ticket).toBeTruthy()
      expect(q.startHold).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it("tells onHoldEnd once when the hold is released or expires (#2502)", async () => {
    const { q, advance } = setup()
    const ends: string[] = []
    q.onHoldEnd = (how) => ends.push(how)
    q.holdStarts("agentx daemon upgrade", 1_000_000 + 60_000)
    q.releaseHold()
    q.releaseHold()
    q.holdStarts("agentx daemon upgrade", 1_000_000 + 60_000)
    advance(60_000)
    await q.pump()
    expect(q.startHold).toBeNull()
    expect(ends).toEqual(["released", "expired"])
  })

  it("does not move the deadline later on a repeat hold", async () => {
    const { q, advance } = setup()
    const first = q.holdStarts("agentx daemon upgrade", 1_000_000 + 60_000)
    const again = q.holdStarts("someone else", 1_000_000 + 7_200_000)
    expect(again.until).toBe(first.until)
    expect(again).toMatchObject({ by: "agentx daemon upgrade", since: first.since })
    // A nearer deadline is taken.
    expect(q.holdStarts("agentx daemon upgrade", 1_000_000 + 30_000).until).toBe(new Date(1_000_000 + 30_000).toISOString())
    const a = ask(q, "a", { keepOnClose: true })
    await tick(); await tick()
    expect(a.ticket).toBeUndefined()
    advance(30_000)
    await q.pump()
    expect(a.ticket).toBeTruthy()
  })

  it("does not count the held time toward maxWaitMinutes", async () => {
    const { q, advance } = setup({ maxSessions: 1, ownerExtraSessions: 0, maxWaitMinutes: 1 })
    const a = ask(q, "a")
    await tick(); await tick()
    let out: any
    void q.admit({ agentId: "b", channel: "api", keepOnClose: true }).then((o) => { out = o })
    await tick(); await tick()
    // 30 s held by the session cap, then 2 h held for the upgrade.
    advance(30_000)
    await q.pump()
    q.holdStarts("agentx daemon upgrade", 1_000_000 + 30_000 + 7_200_000)
    advance(7_200_000)
    await q.pump()
    expect(out).toBeUndefined()
    q.releaseHold()
    await tick(); await tick()
    expect(out).toBeUndefined()
    // The node clock resumes where it stopped: refused 30 s later, not before.
    advance(29_000)
    await q.pump()
    expect(out).toBeUndefined()
    advance(2_000)
    await q.pump()
    expect(out).toMatchObject({ ok: false, reason: "timeout" })
    expect(a.ticket).toBeTruthy()
  })

  it("keeps the wait clock of a run the hold did not hold", async () => {
    const { q, advance } = setup({ maxSessions: 1, ownerExtraSessions: 0, delegationHeadroom: 0, maxWaitMinutes: 1 })
    const a = ask(q, "a")
    await tick(); await tick()
    let out: any
    // A delegated helper is not held (#2436); it waits on the session cap.
    void q.admit({ agentId: "b", channel: "a2a", delegated: true }).then((o) => { out = o })
    await tick(); await tick()
    advance(30_000)
    await q.pump()
    q.holdStarts("agentx daemon upgrade", 1_000_000 + 30_000 + 7_200_000)
    advance(20_000)
    q.releaseHold()
    await tick(); await tick()
    expect(out).toBeUndefined()
    // 30 s + 20 s + 15 s on the cap is past 1 min: refused, no extra time.
    advance(15_000)
    await q.pump()
    expect(out).toMatchObject({ ok: false, reason: "timeout" })
    expect(a.ticket).toBeTruthy()
  })
})

// #3177: an incident owner's wake is not held by the shortage it reports.
describe("incident owner wake past the shortage it reports (#3177)", () => {
  async function busy(sample: Partial<ResourceSample>) {
    const t = setup({}, sample)
    const first = ask(t.q, "first")
    await tick(); await tick()
    expect(first.ticket).toBeTruthy()
    return t
  }

  it("machine.disk_low at ~1 GiB free and short memory: disk owner waits on memory, memory owner starts", async () => {
    const { q } = await busy({ diskFreeMB: 1024, memAvailableMB: 300 })
    const normal = ask(q, "normal")
    const diskOwner = ask(q, "disk-owner", { channel: "events", atLeast: "critical", reports: ["disk:"] })
    const memOwner = ask(q, "mem-owner", { channel: "events", atLeast: "critical", reports: ["memory:"] })
    await tick(); await tick()
    expect(normal.ticket).toBeUndefined()
    expect(memOwner.ticket).toBeTruthy()
    // Disk is reported, memory is not: the disk owner still waits on memory.
    expect(diskOwner.ticket).toBeUndefined()
  })

  it("machine.disk_low at ~1 GiB free: the owner's wake starts while normal work waits", async () => {
    const { q } = await busy({ diskFreeMB: 1024 })
    const normal = ask(q, "normal")
    const owner = ask(q, "owner", { channel: "events", atLeast: "critical", reports: ["disk:"] })
    await tick(); await tick()
    expect(owner.ticket).toBeTruthy()
    expect(normal.ticket).toBeUndefined()
  })

  it("machine.memory_low: the owner's wake starts on short memory, behind held normal work", async () => {
    const { q } = await busy({ memAvailableMB: 300 })
    const normal = ask(q, "normal")
    const plainCritical = ask(q, "alert", { atLeast: "critical" })
    const owner = ask(q, "owner", { channel: "events", atLeast: "critical", reports: ["memory:"] })
    await tick(); await tick()
    expect(owner.ticket).toBeTruthy()
    expect(normal.ticket).toBeUndefined()
    expect(plainCritical.ticket).toBeUndefined()
  })

  it("the disk owner is still held under the 500 MB floor", async () => {
    const { q } = await busy({ diskFreeMB: 400 })
    const owner = ask(q, "owner", { atLeast: "critical", reports: ["disk:"] })
    await tick(); await tick()
    expect(owner.ticket).toBeUndefined()
    expect(q.snapshot().waiting[0].blockedBy.join()).toMatch(/floor for live and critical runs/)
  })

  it("reportsOf keeps only the machine shortages", async () => {
    const { reportsOf } = await import("../src/admission/queue")
    expect(reportsOf(["disk:", "load:", "x"])).toEqual(["disk:"])
    expect(reportsOf("disk:")).toBeUndefined()
    expect(reportsOf([])).toBeUndefined()
  })
})

describe("claims with undo (#3288)", () => {
  const boom = () => { throw new Error("boom") }

  it("half-claim: a throwing claim undoes the ones before it, in reverse, and the run does not start", async () => {
    const { q, logs } = setup()
    const order: string[] = []
    let slots = 0
    const out = await q.admit({
      agentId: "a", channel: "telegram",
      claims: [
        { kind: "slot", claim: () => { slots++; order.push("slot"); return () => { slots--; order.push("undo slot") } } },
        { kind: "home", claim: () => { order.push("home"); return () => order.push("undo home") } },
        { kind: "request", claim: boom },
      ],
    })
    expect(out).toMatchObject({ ok: false, reason: "start-failed", blockedBy: ["request claim: boom"] })
    expect(order).toEqual(["slot", "home", "undo home", "undo slot"])
    expect(slots).toBe(0)
    expect(q.snapshot().running).toHaveLength(0)
    expect(logs.join("\n")).toMatch(/\[admission\] start of a failed at request claim: boom/)
  })

  it("a throwing onStart stops the start instead of being swallowed", async () => {
    const { q } = setup()
    const out = await q.admit({ agentId: "a", channel: "telegram", onStart: boom })
    expect(out).toMatchObject({ ok: false, reason: "start-failed" })
    expect(q.snapshot().running).toHaveLength(0)
  })

  it("admission off still runs the claims and their undo", async () => {
    const { q } = setup({ enabled: false })
    let slots = 0
    const ok = await q.admit({ agentId: "a", channel: "telegram", claims: [{ kind: "slot", claim: () => { slots++; return () => { slots-- } } }] })
    expect(ok.ok).toBe(true)
    expect(slots).toBe(1)
    const bad = await q.admit({
      agentId: "b", channel: "telegram",
      claims: [{ kind: "slot", claim: () => { slots++; return () => { slots-- } } }, { kind: "chat", claim: boom }],
    })
    expect(bad).toMatchObject({ ok: false, reason: "start-failed" })
    expect(slots).toBe(1)
  })

  /** One seat of `kind`, as the registry's slot and home claims are. */
  function seat(kind: string) {
    const s = { by: null as string | null, claimFor: (who: string) => ({
      kind,
      check: () => (s.by ? { kind, text: `${kind}: held by ${s.by}`, behind: s.by } : null),
      claim: () => { s.by = who; return () => { s.by = null } },
    }) }
    return s
  }

  it("a run waits for its claims, says for what, and starts when the ticket gives them back", async () => {
    const { q } = setup()
    const slot = seat("slot"), home = seat("home")
    const a = ask(q, "a", { claims: [slot.claimFor("a"), home.claimFor("a")] })
    await tick(); await tick()
    const b = ask(q, "b", { claims: [slot.claimFor("b"), home.claimFor("b")] })
    await tick(); await tick()
    expect(b.ticket).toBeUndefined()
    expect(q.snapshot().waiting[0].waits).toEqual([
      { kind: "slot", text: "slot: held by a", behind: "a" }, { kind: "home", text: "home: held by a", behind: "a" },
    ])
    a.ticket!.release()
    expect(slot.by).toBeNull()
    expect(b.ticket).toBeUndefined() // not inside the release itself
    await tick(); await tick()
    expect(b.ticket).toBeTruthy()
    a.ticket!.release() // a second release gives nothing back twice
    expect([slot.by, home.by]).toEqual(["b", "b"])
  })

  it("priority then age decides who gets a claim next", async () => {
    const { q, advance } = setup()
    const slot = seat("slot")
    const first = ask(q, "a", { claims: [slot.claimFor("first")] })
    await tick(); await tick()
    const cron = ask(q, "a", { channel: "cron", claims: [slot.claimFor("cron")] })
    advance(1000)
    const chat = ask(q, "a", { claims: [slot.claimFor("chat")] })
    advance(1000)
    const owner = ask(q, "a", { owner: true, claims: [slot.claimFor("owner")] })
    await tick(); await tick()
    const got: string[] = []
    for (const box of [first, owner, chat, cron]) {
      got.push(slot.by!)
      expect(box.ticket).toBeTruthy()
      box.ticket!.release()
      await tick(); await tick()
    }
    expect(got).toEqual(["first", "owner", "chat", "cron"])
  })

  it("drops a run at dropAt while a claim holds it, and names the claim", async () => {
    const { q, advance, logs } = setup()
    const slot = seat("slot")
    slot.by = "other"
    const p = q.admit({ agentId: "a", channel: "a2a", dropAt: 1_000_000 + 60_000, claims: [slot.claimFor("a")] })
    await tick(); await tick()
    advance(59_000); await q.pump()
    expect(q.waitingCount).toBe(1)
    advance(1_000); await q.pump()
    expect(await p).toMatchObject({ ok: false, reason: "timeout", kind: "slot", waitedMs: 60_000, blockedBy: ["slot: held by other"] })
    expect(logs.join("\n")).toMatch(/a adm-1 waiting→dropped after 60s \(reasons: slot\): slot: held by other/)
  })

  it("logs one line per run that leaves the queue, with every kind of thing that held it", async () => {
    const { q, advance, logs } = setup()
    const slot = seat("slot"), home = seat("home")
    slot.by = "other"; home.by = "other"
    ask(q, "straight")
    ask(q, "a", { claims: [slot.claimFor("a"), home.claimFor("a")] })
    await tick(); await tick()
    for (let i = 0; i < 5; i++) { advance(1_000); await q.pump() }
    slot.by = null
    await q.pump()
    home.by = null
    await q.pump()
    await tick()
    expect(logs.filter((l) => /straight|waiting→/.test(l))).toEqual(["[admission] a adm-2 waiting→started after 5s (reasons: slot, home)"])
  })

  it("a pass over 200 waiting runs reads memory only and stays under 5 ms", async () => {
    const { q } = setup()
    const slot = seat("slot")
    slot.by = "other"
    for (let i = 0; i < 200; i++) ask(q, `agent-${i % 20}`, { dropAt: 1_000_000 + 60_000 + i, claims: [slot.claimFor("x")] })
    await tick(); await tick()
    expect(q.waitingCount).toBe(200)
    // The best of 20 passes: what a pass costs, not what else the test
    // machine was doing meanwhile.
    let best = Infinity
    for (let i = 0; i < 20; i++) {
      const t0 = performance.now()
      await q.pump()
      best = Math.min(best, performance.now() - t0)
    }
    expect(best).toBeLessThan(5)
    q.close()
  })

  it("a run close to its dropAt goes first among its own agent's runs, and moves no other agent", async () => {
    const { q, advance } = setup()
    const slot = seat("slot"), other = seat("slot")
    slot.by = other.by = "busy"
    const min = 60_000
    const cron = ask(q, "a", { channel: "cron", chatId: "cron", dropAt: 1_000_000 + 10 * min, claims: [slot.claimFor("cron")] })
    advance(1000)
    ask(q, "b", { chatId: "b1", claims: [other.claimFor("b1")] })
    ask(q, "a", { chatId: "a1", claims: [slot.claimFor("a1")] })
    ask(q, "b", { chatId: "b2", claims: [other.claimFor("b2")] })
    await tick(); await tick()
    const order = () => q.snapshot().waiting.map((w) => w.chatId)
    expect(order()).toEqual(["b1", "a1", "b2", "cron"])
    // 20% of a 10 min wait: from 8 min on.
    advance(7 * min); await q.pump()
    expect(order()).toEqual(["b1", "a1", "b2", "cron"])
    advance(min); await q.pump()
    expect(order()).toEqual(["b1", "cron", "b2", "a1"])
    slot.by = null
    await q.pump(); await tick()
    expect(cron.ticket).toBeTruthy()
    expect(slot.by).toBe("cron")
  })

  it("a background run behind a stream of chat runs starts before it is dropped", async () => {
    const { q, advance } = setup()
    const slot = seat("slot")
    let current = ask(q, "a", { claims: [slot.claimFor("chat")] })
    await tick(); await tick()
    const cron = ask(q, "a", { channel: "cron", dropAt: 1_000_000 + 25 * 60_000, claims: [slot.claimFor("cron")] })
    let next = current
    for (let min = 0; min < 25 && !cron.ticket; min++) {
      next = ask(q, "a", { claims: [slot.claimFor("chat")] })
      advance(60_000)
      await q.pump()
      current.ticket?.release()
      await tick(); await tick()
      current = next
      // The oldest chat run got the slot; the one asked now ends next round.
    }
    expect(cron.ticket).toBeTruthy()
  })

  it("orders and lists 200 waiting runs in a few ms", async () => {
    const { q, advance } = setup()
    const slot = seat("slot")
    slot.by = "busy"
    for (let i = 0; i < 200; i++) ask(q, `agent-${i % 20}`, { chatId: String(i), dropAt: 1_000_000 + 60_000, claims: [slot.claimFor(String(i))] })
    await tick(); await tick()
    advance(55_000); await q.pump()
    const times = Array.from({ length: 5 }, () => {
      const t = performance.now()
      expect(q.snapshot().waiting).toHaveLength(200)
      return performance.now() - t
    })
    expect(Math.min(...times)).toBeLessThan(5)
  })

  it("replays 10 Dec: two hand-offs for one busy agent are one line each, in order, and none is dropped", async () => {
    // devops-agent ran 1796883523849-lvdg8m; pm-agent sent dlg-mxh63cg2 at
    // 06:19:46 and dlg-mxh64sm9 at 06:20:53, both about noqta/noqta#987.
    const { q, advance } = setup()
    const slot = seat("slot")
    slot.by = "1796883523849-lvdg8m"
    const handOff = (id: string, at: number) => ask(q, "devops-agent", { channel: "a2a", chatId: id, dropAt: at + 25 * 60_000, claims: [slot.claimFor(id)] })
    const first = handOff("dlg-mxh63cg2", 1_000_000)
    advance(67_000)
    const second = handOff("dlg-mxh64sm9", 1_067_000)
    await tick(); await tick()
    expect(q.snapshot().waiting.map((w) => [w.position, w.chatId, w.waits[0].behind])).toEqual([
      [1, "dlg-mxh63cg2", "1796883523849-lvdg8m"], [2, "dlg-mxh64sm9", "1796883523849-lvdg8m"],
    ])
    advance(36_000) // 06:21:29
    slot.by = null
    await q.pump(); await tick()
    expect(first.ticket).toBeTruthy()
    expect(q.snapshot().waiting.map((w) => [w.position, w.chatId, w.waits[0].behind])).toEqual([[1, "dlg-mxh64sm9", "dlg-mxh63cg2"]])
    advance(739_000) // 06:33:48
    first.ticket!.release()
    await tick(); await tick()
    expect(second.ticket).toBeTruthy()
    expect(q.waitingCount).toBe(0)
  })

  it("does not drop a run at dropAt for a wait it goes past by itself", async () => {
    const { q, advance } = setup()
    const slot = seat("slot")
    slot.by = "other"
    let onRequest = true
    const claims = [
      { kind: "request", check: () => (onRequest ? { kind: "request", text: "on it", goesAhead: true } : null), claim: () => () => {} },
      slot.claimFor("a"),
    ]
    const both = q.admit({ agentId: "a", channel: "a2a", dropAt: 1_000_000 + 1000, claims })
    const only = ask(q, "b", { dropAt: 1_000_000 + 1000, claims: [claims[0]] })
    await tick(); await tick()
    advance(2000); await q.pump()
    // Named by the wait that does end it, not by the first one.
    expect(await both).toMatchObject({ ok: false, reason: "timeout", kind: "slot" })
    expect(only.ticket).toBeUndefined()
    expect(q.waitingCount).toBe(1)
    onRequest = false
    await q.pump()
    await tick()
    expect(only.ticket).toBeTruthy()
  })

  it("wakes at dropAt with no other wake-up", async () => {
    const slot = seat("slot")
    slot.by = "other"
    const sampler = new ResourceSampler("/", 0, async () => ({ ...roomy, at: Date.now() }))
    const q = new AdmissionQueue(() => ({ ...DEFAULT_ADMISSION_SETTINGS, sampleSeconds: 60 }), sampler)
    const out = await q.admit({ agentId: "a", channel: "a2a", dropAt: Date.now() + 30, claims: [slot.claimFor("a")] })
    expect(out).toMatchObject({ ok: false, reason: "timeout", kind: "slot" })
  })

  it("a run only the machine holds is not dropped at dropAt", async () => {
    const { q, advance } = setup({}, { memAvailableMB: 200 })
    ask(q, "first")
    await tick(); await tick()
    const a = ask(q, "a", { dropAt: 1_000_000 + 1000, claims: [seat("slot").claimFor("a")] })
    await tick(); advance(5000); await q.pump()
    expect(a.ticket).toBeUndefined()
    expect(q.snapshot().waiting[0].waits).toEqual([])
  })

  it("time held by another run is not the node's: maxWaitMinutes does not refuse it", async () => {
    const { q, advance } = setup({ maxWaitMinutes: 1 }, { memAvailableMB: 200 })
    ask(q, "first")
    await tick(); await tick()
    const slot = seat("slot")
    slot.by = "other"
    const a = ask(q, "a", { claims: [slot.claimFor("a")] })
    await tick(); advance(120_000); await q.pump(); advance(120_000); await q.pump()
    expect(a.ticket).toBeUndefined()
    expect(q.waitingCount).toBe(1)
  })

  it("answers delivered when a running turn took the message meanwhile", async () => {
    const { q } = setup()
    const slot = seat("slot")
    slot.by = "other"
    let taken = false
    const p = q.admit({ agentId: "a", channel: "telegram", delivered: () => taken, claims: [slot.claimFor("a")] })
    await tick(); await tick()
    taken = true
    slot.by = null
    q.kick()
    expect(await p).toMatchObject({ ok: false, reason: "delivered" })
    expect(slot.by).toBeNull()
  })

  it("a claim taken by someone else after the check goes back to waiting", async () => {
    const { q } = setup()
    const slot = seat("slot")
    let guest = true
    const home = { kind: "home", claim: () => {
      if (guest) throw new ClaimTaken({ kind: "home", text: "home held by a guest", behind: "guest" })
      return () => {}
    } }
    const a = ask(q, "a", { claims: [slot.claimFor("a"), home] })
    await tick(); await tick()
    expect(a.ticket).toBeUndefined()
    expect(slot.by).toBeNull()
    expect(q.snapshot().waiting[0]).toMatchObject({ blockedBy: ["home held by a guest"] })
    guest = false
    await q.pump()
    expect(a.ticket).toBeTruthy()
  })

  it("a check that throws holds the run and says so once", async () => {
    const { q, logs } = setup()
    const a = ask(q, "a", { claims: [{ kind: "home", check: boom, claim: () => () => {} }] })
    await tick(); await tick(); await q.pump()
    expect(a.ticket).toBeUndefined()
    expect(logs.filter((l) => /home: could not check: boom/.test(l))).toHaveLength(1)
  })

  for (const [name, over, extra] of [
    ["admission off", { enabled: false }, {}],
    ["observe", { mode: "observe" }, {}],
    ["a run with no local process", {}, { ungated: true }],
  ] as Array<[string, Partial<AdmissionSettings>, Record<string, unknown>]>) {
    it(`${name}: past the machine limits, but still waits for its claims`, async () => {
      const { q } = setup({ maxSessions: 1, minStartGapSeconds: 600, ...over }, { memAvailableMB: 10 })
      const slot = seat("slot")
      const other = ask(q, "other", extra)
      const a = ask(q, "a", { ...extra, claims: [slot.claimFor("a")] })
      const b = ask(q, "a", { ...extra, claims: [slot.claimFor("b")] })
      await tick(); await tick()
      expect(other.ticket).toBeTruthy()
      expect(a.ticket).toBeTruthy()
      expect(b.ticket).toBeUndefined()
      a.ticket!.release()
      await tick(); await tick()
      expect(b.ticket).toBeTruthy()
    })
  }

  it("a run with no local process takes no seat, and no failing reading holds it or a deadline", async () => {
    let now = 1000
    const sampler = new ResourceSampler("/", 0, async () => { throw new Error("no reading") })
    const q = new AdmissionQueue(() => DEFAULT_ADMISSION_SETTINGS, sampler, () => {}, () => now)
    const slot = seat("slot")
    const a = ask(q, "a", { ungated: true, claims: [slot.claimFor("a")] })
    expect(slot.by).toBe("a") // in the same step
    await tick()
    expect(a.ticket).toBeTruthy()
    expect(q.snapshot().running).toEqual([])
    const p = q.admit({ agentId: "b", channel: "a2a", dropAt: 2000, claims: [slot.claimFor("b")] })
    now = 2000
    await q.pump()
    expect(await p).toMatchObject({ ok: false, reason: "timeout" })
  })

  it("a run held by another run holds nothing up behind it", async () => {
    const { q } = setup({ minStartGapSeconds: 10 })
    const slot = seat("slot")
    slot.by = "other"
    const held = ask(q, "a", { priority: "critical", claims: [slot.claimFor("a")] })
    const free = ask(q, "b")
    await tick(); await tick()
    expect(held.ticket).toBeUndefined()
    expect(free.ticket).toBeTruthy()
  })

  it("a failed start leaves no place taken: the run behind it starts", async () => {
    const { q } = setup()
    const bad = ask(q, "a", { claims: [{ kind: "slot", claim: boom }] })
    const good = ask(q, "b")
    await tick(); await tick()
    expect(bad.ticket).toBeNull()
    expect(good.ticket).toBeTruthy()
    expect(q.snapshot().running.map((r) => r.agentId)).toEqual(["b"])
  })
})
