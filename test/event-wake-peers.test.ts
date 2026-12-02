import { describe, expect, it } from "vitest"
import { TypedEventBus } from "../src/events/bus"
import type { EventEnvelope } from "../src/events/envelope"
import { EventWaker } from "../src/events/wake"
import { eventsForAgent } from "../src/events/subscriptions"

// Events that reached this node from a peer through the mesh feed (#166)
// wake an agent only when its wake subscription names that peer in `nodes`.

const peerEvent = (id: string, node = "node-b"): EventEnvelope =>
  ({ id, rootId: `R-${id}`, node, agentId: "helper", kind: "agent", type: "task:completed", at: new Date().toISOString(), summary: "completed in 5ms" })

function setup(subscriptions: any[]) {
  const bus = new TypedEventBus().configure({ node: "node-a" })
  const woke: string[] = []
  const agents = { watcher: { subscriptions } }
  new EventWaker({
    agents: () => agents,
    dispatch: (_agentId, e) => { woke.push(e.id) },
    log: () => {},
    isLocal: (e) => bus.isLocal(e),
  }).attach(bus)
  return { bus, woke, agents }
}

const tick = () => new Promise((r) => setImmediate(r))

describe("wake on peer events", () => {
  it("does not wake a broad subscription for another machine's events", async () => {
    const { bus, woke } = setup([{ kinds: ["task:completed"], delivery: "wake", maxPerHour: 10 }])
    bus.ingest(peerEvent("p1"))
    await tick()
    expect(woke).toEqual([])
    // A local event still wakes it.
    bus.emit("task:completed", { agentId: "helper", channel: "cron", chatId: "c", durationMs: 5, at: new Date().toISOString(), taskId: "T-local" })
    await tick()
    expect(woke).toHaveLength(1)
  })

  it("wakes when the subscription names that node", async () => {
    const { bus, woke } = setup([{ kinds: ["task:completed"], nodes: ["node-b"], delivery: "wake", maxPerHour: 10 }])
    bus.ingest(peerEvent("p1"))
    bus.ingest(peerEvent("p2", "node-c"))
    await tick()
    expect(woke).toEqual(["p1"])
  })

  it("still lets pull subscriptions read peer events", () => {
    const { bus, agents } = setup([{ kinds: ["task:completed"], delivery: "wake", maxPerHour: 10 }])
    bus.ingest(peerEvent("p1"))
    expect(eventsForAgent("watcher", agents.watcher.subscriptions, bus.recent()).map((e) => e.id)).toEqual(["p1"])
  })
})

// #1062 Event E: tighter guards for wakes caused by peer events.
describe("peer wake guards", () => {
  const T0 = Date.parse("2026-12-02T12:00:00Z")
  function waker(agents: Record<string, { subscriptions: any[] }>, now: { t: number }) {
    const woke: Array<{ agentId: string; id: string; deadline?: number }> = []
    const w = new EventWaker({
      agents: () => agents,
      dispatch: (agentId, e, _s, opts) => { woke.push({ agentId, id: e.id, deadline: opts.deadline }) },
      log: () => {},
      isLocal: (e) => e.node === "node-a",
      now: () => now.t,
    })
    return { w, woke }
  }
  const ev = (id: string, over: Partial<EventEnvelope> = {}): EventEnvelope =>
    ({ id, rootId: `R-${id}`, node: "node-b", agentId: "helper", kind: "agent", type: "task:completed", at: new Date(T0).toISOString(), summary: "done", ...over })
  const sub = (over: any = {}) => ({ kinds: ["task:completed"], nodes: ["node-b"], delivery: "wake", ...over })

  it("defaults maxPerHour to 2 for peer events and 4 for local ones", () => {
    const now = { t: T0 }
    const { w } = waker({ watcher: { subscriptions: [sub({ nodes: ["node-a", "node-b"] })] } }, now)
    const peer = [1, 2, 3].map((i) => w.handle(ev(`p${i}`))[0])
    expect(peer.map((o) => o.woke)).toEqual([true, true, false])
    expect(peer[2]).toMatchObject({ reason: "rate-limit" })
    const { w: w2 } = waker({ watcher: { subscriptions: [sub({ nodes: undefined })] } }, now)
    const local = [1, 2, 3, 4, 5].map((i) => w2.handle(ev(`l${i}`, { node: "node-a" }))[0].woke)
    expect(local).toEqual([true, true, true, true, false])
  })

  it("keeps a maxPerHour the subscription sets for peer events", () => {
    const { w } = waker({ watcher: { subscriptions: [sub({ maxPerHour: 3 })] } }, { t: T0 })
    expect([1, 2, 3, 4].map((i) => w.handle(ev(`p${i}`))[0].woke)).toEqual([true, true, true, false])
  })

  it("gives a peer wake a 60-minute deadline when none is set", async () => {
    const now = { t: T0 }
    const { w, woke } = waker({ watcher: { subscriptions: [sub()] } }, now)
    w.handle(ev("p1"))
    await tick()
    expect(woke[0].deadline).toBe(T0 + 60 * 60_000)
    // An old event from a catch-up after an outage does not wake.
    now.t = T0 + 61 * 60_000
    expect(w.handle(ev("p2"))[0]).toMatchObject({ woke: false, reason: "expired" })
  })

  it("keeps the subscription's or the event's own deadline for peer wakes", async () => {
    const now = { t: T0 }
    const { w, woke } = waker({ watcher: { subscriptions: [sub({ maxPerHour: 10 })] } }, now)
    w.handle(ev("p1", { expiresAt: new Date(T0 + 5 * 60 * 60_000).toISOString() } as any))
    await tick()
    expect(woke[0].deadline).toBe(T0 + 5 * 60 * 60_000)
    const { w: w2, woke: woke2 } = waker({ watcher: { subscriptions: [sub({ maxDelayMin: 240 })] } }, now)
    w2.handle(ev("p2"))
    await tick()
    expect(woke2[0].deadline).toBe(T0 + 240 * 60_000)
  })

  it("does not give local wakes a default deadline", async () => {
    const { w, woke } = waker({ watcher: { subscriptions: [sub({ nodes: undefined })] } }, { t: T0 })
    w.handle(ev("l1", { node: "node-a" }))
    await tick()
    expect(woke[0].deadline).toBeUndefined()
  })

  it("does not wake on a peer event under a root this node published under", () => {
    const now = { t: T0 }
    const { w } = waker({ watcher: { subscriptions: [sub()] } }, now)
    // Another local agent (not the watcher) worked under root R-x.
    w.handle(ev("l1", { node: "node-a", agentId: "builder", rootId: "R-x" }))
    expect(w.handle(ev("p1", { rootId: "R-x" }))[0]).toMatchObject({ woke: false, reason: "node-root" })
    // After 24 hours the root is forgotten.
    now.t = T0 + 25 * 60 * 60_000
    expect(w.handle(ev("p2", { rootId: "R-x", at: new Date(now.t).toISOString() }))[0].woke).toBe(true)
  })

  it("caps wakes from one peer at 20 an hour across agents", () => {
    const now = { t: T0 }
    const agents: Record<string, { subscriptions: any[] }> = {}
    for (let i = 0; i < 25; i++) agents[`a${i}`] = { subscriptions: [sub()] }
    const { w } = waker(agents, now)
    const out = w.handle(ev("p1"))
    expect(out.filter((o) => o.woke)).toHaveLength(20)
    expect(out.filter((o) => !o.woke).every((o) => (o as any).reason === "rate-limit")).toBe(true)
    // Another peer has its own budget.
    expect(w.handle(ev("p2", { node: "node-c" })).filter((o) => o.woke)).toHaveLength(0)
    agents.a0.subscriptions = [sub({ nodes: ["node-c"] })]
    expect(w.handle(ev("p3", { node: "node-c" })).filter((o) => o.woke)).toHaveLength(1)
    // An hour later the budget is back.
    now.t = T0 + 61 * 60_000
    const later = w.handle(ev("p4", { at: new Date(now.t).toISOString() }))
    expect(later.filter((o) => o.woke).length).toBeGreaterThan(0)
  })

  it("still keeps a notice when the peer budget is spent", () => {
    const now = { t: T0 }
    const agents: Record<string, { subscriptions: any[] }> = {}
    for (let i = 0; i < 20; i++) agents[`a${i}`] = { subscriptions: [sub()] }
    agents.late = { subscriptions: [sub({ delivery: "notice" })] }
    const noticed: string[] = []
    const w = new EventWaker({
      agents: () => agents, dispatch: () => {}, log: () => {},
      notice: (agentId) => { noticed.push(agentId); return true },
      isLocal: (e) => e.node === "node-a", now: () => now.t,
    })
    const out = w.handle(ev("p1", { urgent: true } as any))
    expect(out.filter((o) => o.woke)).toHaveLength(20)
    expect(noticed).toEqual(["late"])
  })
})
