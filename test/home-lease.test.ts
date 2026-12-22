import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { mkdtempSync, rmSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"

// #2084: one run at a time per agent and named home (an issue, a pull
// request, a merge request). The lane in work-lane.ts is the one writer;
// the registry admits a run, then waits for the home, then runs it.

const hang = vi.hoisted(() => ({ on: false }))
vi.mock("../src/agents/request-planner", async (importOriginal) => {
  const real: any = await importOriginal()
  return {
    ...real,
    evaluateRequest: (...args: any[]) => hang.on ? new Promise(() => {}) : real.evaluateRequest(...args),
  }
})

import { WorkLanes, leaseHomeOf, MESH_TASK_WAIT_MS, SAME_WORK_MARKER, type HomeEntry } from "../src/agents/work-lane"
import { AgentRegistry } from "../src/agents/registry"
import { getAttachRegistry } from "../src/attach"
import type { AgentTask } from "../src/agents/runtime"
import { daemonConfigSchema } from "../src/daemon/config"
import { workflowAgents } from "../src/daemon/workflow-agents"
import { countHomeOverlaps } from "../src/daemon/concurrent-runs"
import { resolveHandler } from "../src/workflows/nodes/handlers"
import { nudgeText } from "../src/workflows/nodes/follow-up"
import { getEventBus } from "../src/events/bus"
import { withRoot } from "../src/events/envelope"
import { SAME_WORK_DELIVERED_TEXT } from "../src/agents/mid-turn"

const H = "noqta/agentx#2084"
const REQ = "req-01M6TKA0XQ92ADP3408JTM88S6"
const quick = (p: Promise<unknown>, ms = 60) => Promise.race([p.then(() => true), new Promise((r) => setTimeout(() => r(false), ms))])
const tick = (ms = 30) => new Promise((r) => setTimeout(r, ms))

describe("leaseHomeOf", () => {
  it("takes only a home qualified with its project", () => {
    expect(leaseHomeOf("noqta/agentx#12")).toBe("noqta/agentx#12")
    expect(leaseHomeOf("group/sub/proj!7")).toBe("group/sub/proj!7")
    expect(leaseHomeOf("!12")).toBeNull()
    expect(leaseHomeOf("#12")).toBeNull()
    expect(leaseHomeOf("the login bug")).toBeNull()
    expect(leaseHomeOf(undefined)).toBeNull()
  })
})

describe("WorkLanes home lease", () => {
  const hold = (lanes: WorkLanes, agent = "coder", home = H): HomeEntry => {
    const w = lanes.homeWait(agent, home)
    expect(w.check()).toBeNull()
    w.claim()
    return w.entry!
  }

  it("keeps a waiter out until the holder has wrapped up, then tells it what that run said", async () => {
    const lanes = new WorkLanes()
    const freed = vi.fn()
    lanes.onFree = freed
    const joined = vi.fn()
    const first = hold(lanes)
    first.setTaskId("task-1")
    const b = lanes.homeWait("coder", H, { source: "b", onWait: joined })
    expect(b.check()).toMatchObject({ name: "task-1", state: "running" })
    b.check()
    expect(joined).toHaveBeenCalledTimes(1)
    expect(lanes.homeWaiting("coder", H)).toBe(1)
    first.release({ text: "Opened MR !5.", ok: true })
    // The run before it is still ending in this tick.
    expect(b.check()).not.toBeNull()
    expect(freed).not.toHaveBeenCalled()
    await new Promise((r) => setImmediate(r))
    expect(freed).toHaveBeenCalledTimes(1)
    expect(b.check()).toBeNull()
    b.claim()
    expect(lanes.homeWaiting("coder", H)).toBe(0)
    expect(b.entry!.note).toContain(SAME_WORK_MARKER)
    expect(b.entry!.note).toContain("Opened MR !5.")
    // The run that holds it never waits on itself.
    expect(b.check()).toBeNull()
    const held = b.entry
    b.claim()
    expect(b.entry).toBe(held)
  })

  it("gives no note to a run that did not wait", async () => {
    const lanes = new WorkLanes()
    hold(lanes).release({ text: "Opened MR !5.", ok: true })
    await new Promise((r) => setImmediate(r))
    expect(hold(lanes).note).toBe("")
  })

  it("has no same-root skip and lets other agents and other homes through", () => {
    const lanes = new WorkLanes()
    hold(lanes)
    hold(lanes, "reviewer")
    hold(lanes, "coder", "noqta/agentx#1")
    expect(lanes.homeWait("coder", H).check()).toMatchObject({ state: "not started yet" })
  })

  it("says who held the home when a waiter is refused, and stops counting it", () => {
    let t = 0
    const logs: string[] = []
    const lanes = new WorkLanes({ now: () => t, log: (x) => logs.push(x) })
    hold(lanes).setTaskId("task-1")
    const w = lanes.homeWait("coder", H)
    w.check()
    t = 5 * 60_000
    expect(w.refuse()).toEqual({ by: "task-1", waitedMs: 5 * 60_000 })
    w.leave()
    w.leave()
    expect(lanes.homeWaiting("coder", H)).toBe(0)
    expect(lanes.homeHolder("coder", H)?.taskId).toBe("task-1")
    expect(logs.some((x) => /still held by task-1 \(running\) after 300s; refused \(home_busy\), not run/.test(x))).toBe(true)
  })

  it("frees the lease once however often it is released", async () => {
    const lanes = new WorkLanes()
    const a = hold(lanes)
    a.release({ text: "", ok: true })
    await new Promise((r) => setImmediate(r))
    const b = hold(lanes)
    a.release({ text: "", ok: true })
    expect(lanes.homeHolder("coder", H)?.holderId).toBe(b.holderId)
    b.release({ text: "", ok: true })
  })
})

describe("counting runs on a home beside another", () => {
  it("counts same agent, same home, overlapping only", () => {
    const n = countHomeOverlaps([
      { runId: "a", agentId: "coder", home: H, startedAt: 0, endedAt: 100 },
      { runId: "b", agentId: "coder", home: H, startedAt: 50, endedAt: 150 },
      { runId: "c", agentId: "reviewer", home: H, startedAt: 60, endedAt: 70 },
      { runId: "d", agentId: "coder", home: H, startedAt: 150, endedAt: 160 },
      { runId: "e", agentId: "coder", home: "noqta/agentx#1", startedAt: 60, endedAt: 70 },
    ])
    expect(n).toEqual({ count: 1, runs: ["b"] })
  })
})

describe("the nudge (X3)", () => {
  it("quotes no request id, so it takes no lane", () => {
    const text = nudgeText({ id: "run-1", meta: { title: `Ship the box (${REQ})` } } as never, "build", 1, 2, 30 * 60_000)
    expect(text).not.toContain("req-")
    expect(text).toContain(`"Ship the box"`)
    expect(text).toContain("run=run-1 step=build")
  })
})

describe("the agent node's home (B3)", () => {
  const agentHandler = resolveHandler("agent")!
  const ctx = (config: Record<string, unknown>, execute: (req: any) => Promise<any>, inputs: Record<string, unknown> = {}) => ({
    workflow: { id: "wf", envAllow: [] },
    run: { id: "run-1", context: { inputs } },
    node: { id: "n1", type: "agent", config },
    channels: {},
    agents: { execute },
    log: () => {},
  }) as never

  it("passes a rendered home, none when it renders empty, and fails a bare one", async () => {
    const execute = vi.fn(async () => ({ content: "RESULT: ok" }))
    await agentHandler(ctx({ agentId: "coder", prompt: "x", home: "{{inputs.home}}" }, execute, { home: "https://gitlab.com/noqta/agentx/-/merge_requests/9" }))
    expect((execute.mock.calls[0] as any)[0].home).toBe("noqta/agentx!9")
    await agentHandler(ctx({ agentId: "coder", prompt: "x", home: "{{inputs.home}}" }, execute))
    expect((execute.mock.calls[1] as any)[0]).not.toHaveProperty("home")
    const r = await agentHandler(ctx({ agentId: "coder", prompt: "x", home: "!12" }, execute))
    expect((r as any).error).toMatch(/not a project issue or merge request/)
    expect(execute).toHaveBeenCalledTimes(2)
  })
})

// --- Through the registry (runs hang in planning until cancelled) ---

let dir: string
const prevCwd = process.cwd()
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "agentx-home-lease-"))
  process.chdir(dir)
  hang.on = true
})
afterEach(() => {
  hang.on = false
  process.chdir(prevCwd)
  rmSync(dir, { recursive: true, force: true })
})

function registry(maxConcurrent = 3, extra: Record<string, unknown> = {}) {
  const config = daemonConfigSchema.parse({
    node: { id: "test", name: "test" },
    agents: { coder: { name: "Coder", tier: "claude-code", workspace: dir, maxConcurrent } },
    ...extra,
  })
  const logs: string[] = []
  const r = new AgentRegistry(config, (m) => logs.push(m))
  const tasks: AgentTask[] = []
  /** Running task id by chat, once a run started. */
  const startedIn = new Map<string, string>()
  const real = r.execute.bind(r)
  r.execute = ((t: AgentTask, ...rest: any[]) => {
    tasks.push(t)
    const chat = String(t.context?.chatId)
    return (real as any)({ ...t, onStart: (id: string) => { startedIn.set(chat, id); t.onStart?.(id) } }, ...rest)
  }) as any
  return { r, logs, tasks, startedIn }
}

function start(r: AgentRegistry, context: Record<string, unknown>, extra: Partial<AgentTask> = {}) {
  let onStart!: (id: string) => void
  const started = new Promise<string>((res) => { onStart = res })
  let didStart = false
  const run = r.execute({
    message: extra.message ?? "work on it", agentId: "coder", context: context as never,
    ...extra,
    onStart: (id) => { didStart = true; onStart(id) },
  })
  return { started, run, didStart: () => didStart }
}

const a2a = (chat: string, home?: string) => ({ channel: "a2a", chatId: chat, ...(home ? { home } : {}) })

describe("one run per agent and home, in the registry", () => {
  it("C1: a hand-back on a held home waits, then runs once the holder ends", async () => {
    const { r } = registry()
    const joined: unknown[] = []
    const onJoined = (p: unknown) => { joined.push(p) }
    getEventBus().on("task:joined", onJoined)
    const holder = start(r, a2a("a2a:pm:coder:1", H))
    const holderId = await holder.started
    const back = start(r, a2a("a2a:reviewer:coder:2", H))
    await tick(1500)
    expect(back.didStart()).toBe(false)
    expect(joined).toContainEqual(expect.objectContaining({ agentId: "coder", home: H, taskId: holderId }))
    // Another agent's home or no home at all: not held.
    const other = start(r, a2a("a2a:pm:coder:3"))
    await other.started
    r.cancelRunningTask(holderId, "done")
    await holder.run
    const id = await back.started
    r.cancelRunningTask(id, "done")
    await back.run
    r.cancelRunningTask(await other.started, "done")
    await other.run
    getEventBus().off("task:joined", onJoined)
  }, 15_000)

  it("C6: a waiter out of budget gets home_busy and never runs", async () => {
    const { r, logs } = registry()
    const holder = start(r, a2a("a2a:pm:coder:1", H))
    const holderId = await holder.started
    const peer = start(r, { channel: "a2a", chatId: "a2a:peer:coder:9", home: H, fromPeer: true }, { slotWaitMs: 1200 })
    const res = await peer.run
    expect(res.error).toMatch(/^home_busy: agent "coder" is already working on noqta\/agentx#2084/)
    expect(res.errorKind).toBe("agent_busy")
    expect(peer.didStart()).toBe(false)
    expect(logs.some((l) => /refused \(home_busy\), not run/.test(l))).toBe(true)
    expect(MESH_TASK_WAIT_MS).toBe(20 * 60_000)
    r.cancelRunningTask(holderId, "done")
    await holder.run
  }, 15_000)

  it("C6b: the slot wait after the lane gets only what is left of the budget", async () => {
    const { r } = registry(1)
    const busy = start(r, a2a("a2a:pm:coder:1"))
    const busyId = await busy.started
    const t0 = Date.now()
    const late = start(r, a2a("a2a:pm:coder:2", H), { slotWaitMs: 700 })
    const res = await late.run
    expect(res.error).toMatch(/slot wait timed out/)
    expect(Date.now() - t0).toBeLessThan(3000)
    expect(late.didStart()).toBe(false)
    r.cancelRunningTask(busyId, "done")
    await busy.run
  }, 15_000)

  it("#2337: a run waiting for a slot holds no lease, so the run behind it is not refused for the home", async () => {
    const { r } = registry(1)
    const busy = start(r, a2a("a2a:pm:coder:1"))
    const busyId = await busy.started
    const first = start(r, a2a("a2a:pm:coder:2", H), { slotWaitMs: 10_000 })
    await tick(200)
    expect((r as any).workLanes.homeHolder("coder", H)).toBeNull()
    const second = start(r, a2a("a2a:pm:coder:3", H), { slotWaitMs: 800, message: "hand-off: review #2337" })
    const res = await second.run
    expect(res.error).toMatch(/slot wait timed out/)
    expect(res.error).not.toMatch(/home_busy/)
    // B1: out of budget before the lease, the hand-off is kept, not lost.
    expect(res.error).toMatch(/kept as a notice for its next run, do not send it again$/)
    const notices = (r as any).notices
    expect(notices.count("coder")).toBe(1)
    expect(notices.byAgent.get("coder")[0].text).toMatch(/Refused on noqta\/agentx#2084 while every slot of yours was busy[\s\S]*hand-off: review #2337/)
    r.cancelRunningTask(busyId, "done")
    await busy.run
    const firstId = await first.started
    r.cancelRunningTask(firstId, "done")
    await first.run
  }, 15_000)

  it("#2337 C2: runs of one home waiting for a slot go in the order they came", async () => {
    const { r } = registry(1)
    const busy = start(r, a2a("a2a:pm:coder:1"))
    const busyId = await busy.started
    const first = start(r, a2a("a2a:pm:coder:2", H), { slotWaitMs: 10_000 })
    await tick(400)
    const second = start(r, a2a("a2a:pm:coder:3", H), { slotWaitMs: 10_000 })
    // Free the slot just before the second's own poll would come round
    // ahead of the first's: without the line, the second took it.
    await tick(700)
    r.cancelRunningTask(busyId, "done")
    await busy.run
    const firstId = await first.started
    await tick(800)
    expect(second.didStart()).toBe(false)
    r.cancelRunningTask(firstId, "done")
    await first.run
    const secondId = await second.started
    r.cancelRunningTask(secondId, "done")
    await second.run
  }, 15_000)

  it("#2337 C1: a run whose free slot is taken in the gap waits after the lease, and is kept if that wait runs out", async () => {
    const { r } = registry(1)
    // An immediate acquisition can cross a clock tick without queuing.
    let now = Date.now()
    const lanes = new WorkLanes({ now: () => now++ })
    const registryLanes = r as unknown as { workLanes: WorkLanes }
    registryLanes.workLanes = lanes
    // The run without a home is sent first but has not taken the slot yet,
    // so the home run, in the same tick, sees it free and does not wait
    // before its lease; the other run then takes the slot first.
    const other = start(r, a2a("a2a:pm:coder:1"))
    const home = start(r, a2a("a2a:pm:coder:2", H), { slotWaitMs: 800, message: "hand-off in the gap" })
    const otherId = await other.started
    const res = await home.run
    expect(home.didStart()).toBe(false)
    expect(res.error).toMatch(/slot wait timed out.*kept as a notice for its next run, do not send it again$/)
    const notices = (r as any).notices
    expect(notices.byAgent.get("coder")[0].text).toMatch(/hand-off in the gap/)
    r.cancelRunningTask(otherId, "done")
    await other.run
  }, 15_000)

  it("#2337: a home_busy refusal is kept for the agent's next run, says so, and the log names the holder running", async () => {
    const { r, logs } = registry()
    const holder = start(r, a2a("a2a:pm:coder:1", H))
    const holderId = await holder.started
    const peer = start(r, a2a("a2a:owner:coder:9", H), { slotWaitMs: 1200, message: "owner ask: ship the fix" })
    const res = await peer.run
    expect(res.error).toMatch(/^home_busy: .*kept as a notice for its next run, do not send it again$/)
    expect(peer.didStart()).toBe(false)
    expect(logs.some((l) => /still held by \S+ \(running\) after \d+s; refused \(home_busy\)/.test(l))).toBe(true)
    const notices = (r as any).notices
    expect(notices.count("coder")).toBe(1)
    expect(notices.byAgent.get("coder")[0].text).toMatch(/Refused on noqta\/agentx#2084[\s\S]*owner ask: ship the fix/)
    // The agent's next run of agent work takes it.
    const next = start(r, a2a("a2a:pm:coder:10"))
    const nextId = await next.started
    expect(notices.count("coder")).toBe(0)
    r.cancelRunningTask(nextId, "done")
    await next.run
    r.cancelRunningTask(holderId, "done")
    await holder.run
  }, 15_000)

  it("#3122: a hand-off the delegation queue holds is refused as busy but not kept as a notice", async () => {
    const { r } = registry(1)
    const busy = start(r, a2a("a2a:pm:coder:1"))
    const busyId = await busy.started
    expect(r.hasFreeSlot("coder")).toBe(false)
    const queued = start(r, { ...a2a("a2a:pm:coder:2", H), handoffQueue: true }, { slotWaitMs: 600, message: "queued hand-off" })
    const res = await queued.run
    expect(res.errorKind).toBe("agent_busy")
    expect(res.error).toMatch(/slot wait timed out/)
    expect(res.error).not.toMatch(/kept as a notice/)
    expect((r as any).notices.count("coder")).toBe(0)
    r.cancelRunningTask(busyId, "done")
    await busy.run
    expect(r.hasFreeSlot("coder")).toBe(true)
    expect(r.hasFreeSlot("nobody")).toBe(false)
  }, 15_000)

  it("#3288: one line in the queue names the slot and the home a run waits for", async () => {
    const { r } = registry(1)
    const waiting = () => (r as any).admission.snapshot().waiting
    const holder = start(r, a2a("a2a:pm:coder:1", H))
    const holderId = await holder.started
    const next = start(r, a2a("a2a:pm:coder:2", H), { slotWaitMs: 10_000 })
    await tick(100)
    expect(waiting()).toHaveLength(1)
    expect(waiting()[0].waits.map((w: any) => w.kind)).toEqual(["slot", "home"])
    expect(waiting()[0].waits[1]).toMatchObject({ text: `home ${H} busy`, behind: holderId })
    expect(waiting()[0].dropAt).not.toBeNull()
    r.cancelRunningTask(holderId, "done")
    await holder.run
    const id = await next.started
    expect(waiting()).toEqual([])
    r.cancelRunningTask(id, "done")
    await next.run
  }, 15_000)

  it("#3288: a forge comment on a held home waits its turn with no deadline", async () => {
    const { r } = registry()
    const holder = start(r, a2a("a2a:pm:coder:1", H))
    const holderId = await holder.started
    const forge = start(r, { channel: "github", chatId: "noqta/agentx:issue:2084", home: H })
    await tick(100)
    const [entry] = (r as any).admission.snapshot().waiting
    expect(entry).toMatchObject({ channel: "github", dropAt: null })
    expect(forge.didStart()).toBe(false)
    r.cancelRunningTask(holderId, "done")
    await holder.run
    r.cancelRunningTask(await forge.started, "done")
    await forge.run
  }, 15_000)

  it("#3288: an attached session is not offered a message while another run is on its home", async () => {
    const { r } = registry()
    const holder = start(r, a2a("a2a:pm:coder:1", H))
    const holderId = await holder.started
    const reg = getAttachRegistry()
    const session = vi.spyOn(reg, "sessionFor").mockReturnValue({ sessionId: "sess-1" } as any)
    const offer = vi.spyOn(reg, "offer").mockReturnValue(Promise.resolve({ kind: "answered", text: "did it", sessionId: "sess-1" }) as any)
    try {
      const next = start(r, a2a("a2a:pm:coder:2", H), { slotWaitMs: 10_000 })
      await tick(200)
      expect(offer).not.toHaveBeenCalled()
      r.cancelRunningTask(holderId, "done")
      await holder.run
      expect((await next.run).content).toMatch(/^did it/)
      expect(offer).toHaveBeenCalledTimes(1)
      expect((r as any).workLanes.homeHolder("coder", H)).toBeNull()
    } finally {
      session.mockRestore()
      offer.mockRestore()
    }
  }, 15_000)

  it("a caller that leaves while waiting is dropped and never runs", async () => {
    const { r } = registry()
    const holder = start(r, a2a("a2a:pm:coder:1", H))
    const holderId = await holder.started
    const ac = new AbortController()
    const gone = start(r, a2a("a2a:pm:coder:2", H), { callerSignal: ac.signal })
    await tick(200)
    ac.abort(new Error("delegation timed out"))
    const res = await gone.run
    expect(res.error).toMatch(/Caller gone/)
    expect(gone.didStart()).toBe(false)
    r.cancelRunningTask(holderId, "done")
    await holder.run
  }, 15_000)

  it("Y1 and Y1f: a message in the holder's chat, and a forge comment on its thread, wait and run after it", async () => {
    const { r } = registry()
    const holder = start(r, a2a("a2a:pm:coder:1", H))
    const holderId = await holder.started
    const same = start(r, a2a("a2a:pm:coder:1", H))
    // A forge comment has nobody awaiting it: no budget, never refused.
    const forge = start(r, { channel: "gitlab", chatId: "noqta/agentx:issue:2084", sender: "anis" }, { slotWaitMs: 300 })
    await tick(1200)
    expect(same.didStart()).toBe(false)
    expect(forge.didStart()).toBe(false)
    r.cancelRunningTask(holderId, "done")
    await holder.run
    const sameId = await same.started
    expect(forge.didStart()).toBe(false)
    r.cancelRunningTask(sameId, "done")
    await same.run
    const forgeId = await forge.started
    r.cancelRunningTask(forgeId, "done")
    await forge.run
  }, 20_000)

  it("person chats are never held", async () => {
    const { r } = registry()
    const holder = start(r, a2a("a2a:pm:coder:1", H))
    const holderId = await holder.started
    const person = start(r, { channel: "telegram", chatId: "42", home: H })
    const personId = await person.started
    r.cancelRunningTask(personId, "done")
    r.cancelRunningTask(holderId, "done")
    await Promise.all([holder.run, person.run])
  }, 15_000)

  it("C5: a nested turn under the same root goes ahead on a request lane, but waits on the holder's home", async () => {
    const { r } = registry()
    const root = { rootId: "root-1" }
    const holder = withRoot(root, () => start(r, a2a("a2a:pm:coder:1", H), { message: `do ${REQ}` }))
    const holderId = await holder.started
    const nested = withRoot(root, () => start(r, a2a("a2a:pm:coder:2"), { message: `also ${REQ}` }))
    const nestedId = await nested.started
    const onHome = withRoot(root, () => start(r, a2a("a2a:pm:coder:3", H), { message: `then ${REQ}` }))
    await tick(1200)
    expect(onHome.didStart()).toBe(false)
    r.cancelRunningTask(nestedId, "done")
    r.cancelRunningTask(holderId, "done")
    await Promise.all([holder.run, nested.run])
    r.cancelRunningTask(await onHome.started, "done")
    await onHome.run
  }, 15_000)

  it("names the lease a hand-off's run will hold, so the hand-off waits only when it holds none", () => {
    const { r } = registry()
    expect(r.namedLeaseHome("coder", "Team/Site#7")).toBe("team/site#7")
    expect(r.namedLeaseHome("coder", "req-01JABCDEF")).toBeNull()
    expect(r.namedLeaseHome("nobody", "team/site#7")).toBeNull()
    const off = registry(3, { homeLease: { enabled: false } }).r
    expect(off.namedLeaseHome("coder", "team/site#7")).toBeNull()
  })

  it("setting off: runs on one home go side by side, as before", async () => {
    const { r } = registry(3, { homeLease: { enabled: false } })
    const a = start(r, a2a("a2a:pm:coder:1", H))
    const b = start(r, a2a("a2a:pm:coder:2", H))
    const [ia, ib] = await Promise.all([a.started, b.started])
    r.cancelRunningTask(ia, "done")
    r.cancelRunningTask(ib, "done")
    await Promise.all([a.run, b.run])
  }, 15_000)

  it("the backstop stops the live run first, then frees the lease after the grace", async () => {
    vi.useFakeTimers()
    try {
      const { r, logs } = registry()
      const cancel = vi.spyOn(r, "cancelRunningTask").mockReturnValue(null)
      const release = vi.fn()
      ;(r as any).leaseBackstop("coder", H, "task-9", 25, { release } as unknown as HomeEntry)
      expect(cancel).toHaveBeenCalledWith("task-9", "lease backstop")
      expect(release).not.toHaveBeenCalled()
      vi.advanceTimersByTime(30_000)
      expect(release).toHaveBeenCalledTimes(1)
      expect(logs.some((l) => /lease backstop stops it/.test(l))).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe("same-work queue (#2891)", () => {
  it("a message on a request another run holds goes into that run, and never runs once read", async () => {
    const { r, logs } = registry()
    const holder = start(r, a2a("a2a:pm:coder:1"), { message: `do ${REQ}` })
    const holderId = await holder.started
    const waiter = start(r, a2a("a2a:reviewer:coder:2"), { message: `also check ${REQ}` })
    await tick(300)
    const taken = r.takeMidTurn("coder", "a2a", "a2a:pm:coder:1")
    expect(taken).toHaveLength(1)
    expect(taken[0].text).toBe(`also check ${REQ}`)
    expect(taken[0].from).toContain("a2a:reviewer:coder:2")
    const res = await waiter.run
    expect(res).toMatchObject({ content: SAME_WORK_DELIVERED_TEXT, midTurnDelivered: true })
    expect(waiter.didStart()).toBe(false)
    expect(logs.some((l) => l.includes("read this message mid-turn"))).toBe(true)
    r.cancelRunningTask(holderId, "done")
    await holder.run
  }, 15_000)

  it("B2: a forge comment or a run with a home makes no offer, and runs after the holder", async () => {
    const { r } = registry()
    const holder = start(r, a2a("a2a:pm:coder:1"), { message: `do ${REQ}` })
    const holderId = await holder.started
    const forge = start(r, { channel: "gitlab", chatId: "noqta/agentx:issue:9", sender: "anis" }, { message: `see ${REQ}` })
    const homed = start(r, a2a("a2a:reviewer:coder:2", "noqta/agentx#9"), { message: `also ${REQ}` })
    await tick(1200)
    expect(r.takeMidTurn("coder", "a2a", "a2a:pm:coder:1")).toEqual([])
    expect(forge.didStart()).toBe(false)
    expect(homed.didStart()).toBe(false)
    r.cancelRunningTask(holderId, "done")
    await holder.run
    // One request lane: they run one after the other, each as a real run.
    for (let i = 0; i < 2; i++) {
      await tick(1500)
      for (const t of [forge, homed]) if (t.didStart()) r.cancelRunningTask(await t.started, "done")
    }
    const [f, h] = await Promise.all([forge.run, homed.run])
    expect(f.midTurnDelivered).toBeFalsy()
    expect(h.midTurnDelivered).toBeFalsy()
    expect(forge.didStart() && homed.didStart()).toBe(true)
  }, 20_000)

  it("#3288: the wait is a line of the queue, holds no slot, and the lane is kept until the run ends", async () => {
    const { r, tasks } = registry(2)
    const holder = start(r, a2a("a2a:pm:coder:1"), { message: `do ${REQ}` })
    const holderId = await holder.started
    const second = start(r, a2a("a2a:reviewer:coder:2"), { message: `also ${REQ}` })
    await tick(200)
    const [line] = r.admission.snapshot().waiting
    expect(line.waits).toEqual([expect.objectContaining({ kind: "request", behind: "a2a:a2a:pm:coder:1", goesAhead: true })])
    // The waiter spends none of the agent's two slots.
    const other = start(r, a2a("a2a:qa:coder:3"), { message: "something else" })
    r.cancelRunningTask(await other.started, "done")
    await other.run
    r.cancelRunningTask(holderId, "done")
    await holder.run
    const secondId = await second.started
    const third = start(r, a2a("a2a:qa:coder:4"), { message: `and ${REQ}` })
    await tick(300)
    expect(third.didStart()).toBe(false)
    r.cancelRunningTask(secondId, "done")
    await second.run
    r.cancelRunningTask(await third.started, "done")
    await third.run
    expect(tasks).toHaveLength(4)
    expect((r as any).workLanes.held("coder", REQ)).toBe(false)
  }, 20_000)

  it("#3288: an attached session is not offered a message while another run is on its request", async () => {
    const { r } = registry()
    const holder = start(r, a2a("a2a:pm:coder:1"), { message: `do ${REQ}` })
    const holderId = await holder.started
    const reg = getAttachRegistry()
    const session = vi.spyOn(reg, "sessionFor").mockReturnValue({ sessionId: "sess-1" } as any)
    const offer = vi.spyOn(reg, "offer").mockReturnValue(Promise.resolve({ kind: "answered", text: "did it", sessionId: "sess-1" }) as any)
    try {
      const next = start(r, a2a("a2a:pm:coder:2"), { message: `also ${REQ}` })
      await tick(200)
      expect(offer).not.toHaveBeenCalled()
      r.cancelRunningTask(holderId, "done")
      await holder.run
      expect((await next.run).content).toMatch(/^did it/)
      expect(offer).toHaveBeenCalledTimes(1)
      expect((r as any).workLanes.held("coder", REQ)).toBe(false)
    } finally {
      session.mockRestore()
      offer.mockRestore()
    }
  }, 15_000)
})

describe("workflow nodes through the real wrapper", () => {
  it("B1: a node with the home waits for the holder, then runs with context.home and the run's chat", async () => {
    const { r, tasks, startedIn } = registry()
    const holder = start(r, a2a("a2a:pm:coder:1", H))
    const holderId = await holder.started
    const agents = workflowAgents(r)
    let nodeDone = false
    const node = agents.execute({ agentId: "coder", message: "review it", workflowRunId: "wr-1", home: H }).then((x) => { nodeDone = true; return x })
    await tick(1200)
    const nodeTask = tasks.find((t) => t.context?.chatId === "workflow:wr-1")!
    expect(nodeTask.context).toMatchObject({ channel: "workflow", chatId: "workflow:wr-1", home: H })
    expect(startedIn.has("workflow:wr-1")).toBe(false)
    expect(nodeDone).toBe(false)
    r.cancelRunningTask(holderId, "done")
    await holder.run
    for (let i = 0; i < 50 && !startedIn.has("workflow:wr-1"); i++) await tick(100)
    r.cancelRunningTask(startedIn.get("workflow:wr-1")!, "done")
    await node
  }, 20_000)

  it("B2, X1, X2: a node or nudge with no home starts at once beside the holder, with no home", async () => {
    const { r, tasks, startedIn } = registry()
    const holder = start(r, a2a("a2a:pm:coder:1", H))
    const holderId = await holder.started
    const agents = workflowAgents(r)
    const nudge = agents.execute({ agentId: "coder", message: nudgeText({ id: "wr-2", meta: { title: `x (${REQ})` } } as never, "n1", 1, 2, 60_000), workflowRunId: "wr-2" })
    for (let i = 0; i < 50 && !startedIn.has("workflow:wr-2"); i++) await tick(100)
    expect(startedIn.has("workflow:wr-2")).toBe(true)
    expect(tasks.find((t) => t.context?.chatId === "workflow:wr-2")!.context).not.toHaveProperty("home")
    expect(tasks.find((t) => t.context?.chatId === "workflow:wr-2")!.message).not.toContain("req-")
    r.cancelRunningTask(startedIn.get("workflow:wr-2")!, "done")
    r.cancelRunningTask(holderId, "done")
    await Promise.all([nudge, holder.run])
  }, 15_000)
})
