import { beforeEach, describe, expect, it } from "vitest"
import { getEventBus, TypedEventBus } from "../src/events/bus"
import { withRoot, type EventEnvelope } from "../src/events/envelope"
import { publishNamedEvent } from "../src/events/emit"
import { toEnvelope } from "../src/events/feed-transport"
import { STANDARD_EVENT_NAMES, standardEventsLine } from "../src/events/standard"
import { EventWaker, noticeText } from "../src/events/wake"
import { WakeJournal } from "../src/events/wake-journal"
import { eventSubscriptionSchema } from "../src/daemon/config"
import { emitBody } from "../src/commands/events"

// #2654 PR 1: a `notice` subscription keeps a matched event for the
// agent's next run instead of starting one; an urgent event still wakes.

beforeEach(() => { getEventBus().removeAllListeners() })

const at = () => new Date().toISOString()
const ev = (id: string, rootId: string, agentId: string, extra: Partial<EventEnvelope> = {}): EventEnvelope =>
  ({ id, rootId, node: "n", agentId, kind: "custom", type: "pr.ready", at: at(), summary: `pr ${id}`, ...extra })
const tick = () => new Promise((r) => setImmediate(r))

function setup(subs: Record<string, any[]>, opts: { full?: boolean; now?: () => number } = {}) {
  const woke: string[] = []
  const notices: Array<{ agentId: string; text: string }> = []
  const logs: string[] = []
  const journal = new WakeJournal()
  const agents = Object.fromEntries(Object.entries(subs).map(([id, s]) => [id, { subscriptions: s }]))
  const w = new EventWaker({
    agents: () => agents,
    dispatch: (agentId, e) => { woke.push(`${agentId}:${e.id}`) },
    notice: (agentId, e, sub) => {
      if (opts.full) return false
      notices.push({ agentId, text: noticeText(e, sub.prompt) })
      return true
    },
    log: (m) => logs.push(m),
    journal,
    now: opts.now,
  })
  return { w, woke, notices, logs, journal }
}

describe("notice delivery", () => {
  it("is a valid delivery in the config", () => {
    expect(eventSubscriptionSchema.parse({ kinds: ["pr.ready"], delivery: "notice" }).delivery).toBe("notice")
  })

  it("keeps a matched event as a notice and starts no run", async () => {
    const { w, woke, notices, journal } = setup({ a: [{ kinds: ["pr.ready"], delivery: "notice", prompt: "Review it." }] })
    expect(w.handle(ev("1", "R1", "b"))).toEqual([{ agentId: "a", eventId: "1", woke: false, noticed: true }])
    await tick()
    expect(woke).toEqual([])
    expect(notices).toHaveLength(1)
    expect(notices[0].agentId).toBe("a")
    expect(notices[0].text).toContain("pr.ready b@n: pr 1")
    expect(notices[0].text).toContain("When this arrives: Review it.")
    expect(journal.list()).toEqual([expect.objectContaining({ agentId: "a", eventId: "1", status: "noticed" })])
  })

  it("wakes on an urgent event, within the subscription's hourly limit", async () => {
    const { w, woke, notices } = setup({ a: [{ kinds: ["pr.ready"], delivery: "notice", maxPerHour: 1 }] })
    expect(w.handle(ev("1", "R1", "b", { urgent: true }))[0]).toMatchObject({ woke: true })
    // Over the limit, an urgent event falls back to a notice, not lost.
    expect(w.handle(ev("2", "R2", "b", { urgent: true }))[0]).toMatchObject({ woke: false, noticed: true })
    await tick()
    expect(woke).toEqual(["a:1"])
    expect(notices.map((n) => n.text)).toEqual([expect.stringContaining("pr 2")])
  })

  it("lets a wake subscription win over a notice one", async () => {
    const { w, woke, notices } = setup({ a: [
      { kinds: ["pr.ready"], delivery: "notice" },
      { kinds: ["pr.ready"], delivery: "wake" },
    ] })
    expect(w.handle(ev("1", "R1", "b"))[0]).toMatchObject({ woke: true })
    await tick()
    expect(woke).toEqual(["a:1"])
    expect(notices).toEqual([])
  })

  it("has no hourly limit for plain notices", async () => {
    const { w, notices } = setup({ a: [{ kinds: ["pr.ready"], delivery: "notice", maxPerHour: 1 }] })
    for (let i = 0; i < 5; i++) w.handle(ev(String(i), `R${i}`, "b"))
    expect(notices).toHaveLength(5)
  })

  it("loop guard: never a notice for the agent's own event or its own root", () => {
    const { w, notices } = setup({ a: [{ kinds: ["*"], agents: ["a", "b"], delivery: "notice" }] })
    expect(w.handle(ev("1", "R1", "a"))).toEqual([{ agentId: "a", eventId: "1", woke: false, reason: "own-event" }])
    // b's event under the root a worked on is a's doing.
    expect(w.handle(ev("2", "R1", "b"))[0]).toMatchObject({ woke: false, reason: "own-root" })
    expect(notices).toEqual([])
  })

  it("loop guard: a run started by an urgent event cannot be woken by what it causes", async () => {
    const bus = new TypedEventBus()
    const woke: string[] = []
    const agents = {
      a: { subscriptions: [{ kinds: ["pr.ready"], delivery: "notice" as const }] },
      b: { subscriptions: [{ kinds: ["pr.ready"], delivery: "notice" as const }] },
    }
    new EventWaker({
      agents: () => agents,
      // Each woken agent answers with its own urgent event under the root it was woken for.
      dispatch: (agentId, e) => {
        woke.push(agentId)
        withRoot({ rootId: e.rootId, parentId: e.id }, () =>
          bus.publish({ kind: "custom", type: "pr.ready", summary: `from ${agentId}`, agentId, urgent: true }))
      },
      notice: () => true,
      log: () => {},
    }).attach(bus)
    bus.publish({ kind: "custom", type: "pr.ready", summary: "start", agentId: "c", urgent: true })
    for (let i = 0; i < 5; i++) await tick()
    expect(woke.sort()).toEqual(["a", "b"])
  })

  it("dedup: one notice per root, however many events it has", () => {
    const { w, notices } = setup({ a: [{ kinds: ["pr.ready"], delivery: "notice" }] })
    expect(w.handle(ev("1", "R1", "b"))[0]).toMatchObject({ noticed: true })
    expect(w.handle(ev("2", "R1", "c"))[0]).toMatchObject({ woke: false, reason: "duplicate-root" })
    expect(notices).toHaveLength(1)
  })

  it("says so when the agent's notices are full", () => {
    const { w, logs } = setup({ a: [{ kinds: ["pr.ready"], delivery: "notice" }] }, { full: true })
    expect(w.handle(ev("1", "R1", "b"))[0]).toMatchObject({ woke: false, reason: "notices-full" })
    expect(logs.some((l) => l.includes("wake skipped for a: notices-full"))).toBe(true)
  })

  it("ignores notice subscriptions when no notice sink is wired", () => {
    const w = new EventWaker({ agents: () => ({ a: { subscriptions: [{ kinds: ["*"], delivery: "notice" as const }] } }), dispatch: () => {}, log: () => {} })
    expect(w.handle(ev("1", "R1", "b"))).toEqual([])
  })
})

describe("urgent events", () => {
  it("emit carries urgent, refuses a non-boolean, and leaves it off by default", () => {
    const bus = new TypedEventBus()
    const ok = publishNamedEvent(bus, { name: "job.blocked", urgent: true }, new Set())
    expect(ok.ok && ok.event.urgent).toBe(true)
    const plain = publishNamedEvent(bus, { name: "job.blocked" }, new Set())
    expect(plain.ok && "urgent" in plain.event).toBe(false)
    expect(publishNamedEvent(bus, { name: "job.blocked", urgent: "yes" }, new Set())).toEqual({ ok: false, error: "urgent must be true or false" })
  })

  it("survives the mesh feed", () => {
    expect(toEnvelope({ id: "1", node: "p", kind: "custom", type: "deploy.done", at: at(), urgent: true })?.urgent).toBe(true)
    expect(toEnvelope({ id: "1", node: "p", kind: "custom", type: "deploy.done", at: at(), urgent: "true" })?.urgent).toBeUndefined()
  })

  it("the CLI sends --urgent", () => {
    expect(emitBody("deploy.done", { urgent: true }, {} as any)).toEqual({ name: "deploy.done", urgent: true })
  })
})

describe("standard event set", () => {
  it("names the shared cues, each a valid event name", () => {
    expect(STANDARD_EVENT_NAMES).toEqual(expect.arrayContaining(["pr.ready", "deploy.done", "job.blocked", "article.posted"]))
    const bus = new TypedEventBus()
    // `pr.merge_ready` is the daemon's own to send (#3194 S1).
    for (const name of STANDARD_EVENT_NAMES) {
      expect(publishNamedEvent(bus, { name }, new Set(), null, Date.now(), { system: name === "pr.merge_ready" }).ok, name).toBe(true)
    }
    expect(standardEventsLine()).toContain("`pr.ready`")
  })
})
