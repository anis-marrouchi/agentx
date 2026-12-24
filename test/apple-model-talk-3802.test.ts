// The second try inside a live talk (#3802): rules first, one action, and
// today's path whenever the model has no answer.
import { afterEach, describe, expect, it, vi } from "vitest"
import type { QwenLiveConfig, WsLike } from "../src/voice/live/qwen-live"
import { LiveSession, type LiveSessionDeps, type OrbSocket } from "../src/voice/live/session"
import { instantCommand } from "../src/voice/instant"
import { daemonConfigSchema } from "../src/daemon/config"

const QCFG: QwenLiveConfig = { apiKey: "sk-test-secret", workspace: "ws-1", region: "intl", model: "qwen-audio-3.1-live" }

class FakeQwen implements WsLike {
  readyState = 1
  sent: any[] = []
  onopen: ((e: unknown) => void) | null = null
  onmessage: ((e: { data: unknown }) => void) | null = null
  onerror: ((e: unknown) => void) | null = null
  onclose: ((e: { code: number; reason: string }) => void) | null = null
  constructor() { queueMicrotask(() => this.onopen?.({})) }
  send(data: string) {
    const ev = JSON.parse(data)
    this.sent.push(ev)
    if (ev.type === "session.update") queueMicrotask(() => this.emit({ type: "session.updated" }))
  }
  close(code = 1000, reason = "") { this.readyState = 3; this.onclose?.({ code, reason }) }
  emit(ev: unknown) { this.onmessage?.({ data: JSON.stringify(ev) }) }
}

const flush = (ms = 20) => new Promise((r) => setTimeout(r, ms))
const talks: LiveSession[] = []
afterEach(() => { for (const s of talks.splice(0)) s.stop("test") })

async function talk(pick?: LiveSessionDeps["pick"]) {
  const qwen = new FakeQwen(), did: string[] = [], asked: string[] = [], logs: string[] = []
  const orb: OrbSocket = { send() {}, close() {}, on() {} } as any
  const s = new LiveSession(orb, {
    qwen: QCFG, agent: "coder", usage: { record() {}, list: () => [], totalSeconds: () => 0 } as any, log: (l) => logs.push(l),
    claimGuardMs: 60_000, unsaidMs: 60_000,
    ask: async (_a, m) => { asked.push(m); return "Agent answer." },
    instant: async (w) => { const c = w.map((x) => instantCommand(x)).find(Boolean); if (!c || !("what" in c)) return null; did.push(c.what); return `Done: ${c.what}.` },
    ...(pick ? { pick } : {}), ws: () => qwen,
  })
  talks.push(s)
  await s.start()
  return { s, did, asked, logs, qwen,
    async says(id: string, words: string) {
      qwen.emit({ type: "session.input_transcript.delta", delta: words })
      qwen.emit({ type: "session.delegation.created", delegation_id: id, summary: words })
      await flush()
    } }
}

describe("#3802 in a live talk", () => {
  it("is off by default", () => {
    expect(daemonConfigSchema.shape.voice.parse(undefined).live.appleModel).toBe(false)
  })

  it("without it, words the rules do not read go to the agent, as today", async () => {
    const t = await talk()
    await t.says("d1", "Move the page lower")
    expect(t.did).toEqual([])
    expect(t.asked).toHaveLength(1)
  })

  it("does the picked phrase once, with no agent run", async () => {
    const t = await talk(async () => "scroll down")
    await t.says("d1", "Move the page lower")
    expect(t.did).toEqual(["scroll down"])
    expect(t.asked).toEqual([])
    await vi.waitFor(() => expect(JSON.stringify(t.qwen.sent)).toContain("Done: scroll down."), 3_000)
  })

  it("never asks the model about words the rules read", async () => {
    const pick = vi.fn(async () => "scroll up")
    const t = await talk(pick)
    await t.says("d1", "Scroll down")
    expect(pick).not.toHaveBeenCalled()
    expect(t.did).toEqual(["scroll down"])
    await vi.waitFor(() => expect(JSON.stringify(t.qwen.sent)).toContain("Done: scroll down."), 3_000)
  })

  it.each<[string, LiveSessionDeps["pick"]]>([["no pick", async () => null], ["a failure", async () => { throw new Error("low memory") }]])("%s: the agent gets the words", async (_n, pick) => {
    const t = await talk(pick)
    await t.says("d1", "Move the page lower")
    expect(t.did).toEqual([])
    expect(t.asked).toHaveLength(1)
  })

  it.each(["stop", "end"])("%s while the model thinks: nothing is done, and no agent run starts", async (how) => {
    let answer!: (p: string) => void
    const t = await talk(() => new Promise((r) => { answer = r }))
    await t.says("d1", "Move the page lower")
    if (how === "stop") await t.says("d2", "Stop")
    else t.s.stop("test")
    answer("scroll down")
    await flush()
    expect(t.did).toEqual([])
    expect(t.asked.filter((m) => /lower/.test(m))).toEqual([])
  })

  it("a correction while the model thinks drops the older words", async () => {
    let answer!: (p: string) => void
    const t = await talk(() => new Promise((r) => { answer = r }))
    await t.says("d1", "Move the page lower")
    ;(t.s as any).newestWins("No, scroll up", "test")
    answer("scroll down")
    await flush()
    expect(t.did).toEqual([])
    expect(t.asked).toEqual([])
  })
})
