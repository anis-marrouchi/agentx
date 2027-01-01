import { afterEach, describe, expect, it, vi } from "vitest"
import { APP_LIVE_TALK_SCRIPT } from "../src/daemon/ui/pages/app-live-talk.client"
import * as logic from "../src/daemon/ui/pages/app-live-talk-logic"

// #3269: the live talk in the phone's Chat. The rules, then the socket and
// the sound against a fake socket, microphone and audio context.

const { liveTalkAfter, liveTalkFrame, liveTalkLine, liveTalkPcm, liveTalkPhase, liveTalkSamples, liveTalkStart, liveTalkStep, liveTalkUrl } = logic
const after = (evs: Record<string, any>[]) => evs.reduce(liveTalkStep, liveTalkStart())

describe("the rules of a live talk", () => {
  it("reads frames, and ignores ones it does not know", () => {
    expect(liveTalkFrame("not json")).toBeNull()
    expect(liveTalkFrame("3")).toBeNull()
    expect(liveTalkFrame('{"n":1}')).toBeNull()
    const s = liveTalkStart()
    expect(liveTalkStep(s, liveTalkFrame('{"type":"members"}')!)).toBe(s)
  })

  it("keeps each side's words by exchange, whichever arrives first", () => {
    const s = after([{ type: "turn", n: 1, you: "What is" }, { type: "turn", n: 1, you: "What is open?" }, { type: "turn", n: 1, agent: "Two issues." }, { type: "turn", n: 2, you: "Thanks" }])
    expect(s.turns).toEqual([{ n: 1, you: "What is open?", agent: "Two issues." }, { n: 2, you: "Thanks", agent: "" }])
  })

  it("shows speaking over a hand-over, and the hand-over over listening", () => {
    const s = after([{ type: "ready" }])
    expect(liveTalkPhase(liveTalkStart(), false)).toBe("opening")
    expect(liveTalkPhase(s, false)).toBe("listening")
    const busy = liveTalkStep(s, { type: "working", tasks: 1, doing: "Reading the plan…" })
    expect(liveTalkPhase(busy, false)).toBe("working")
    expect(liveTalkPhase(busy, true)).toBe("speaking")
    expect(liveTalkLine(busy, "working")).toBe("Reading the plan… Keep talking.")
    expect(liveTalkPhase(liveTalkStep(busy, { type: "working", tasks: 0 }), false)).toBe("listening")
  })

  it("says Muted whatever else goes on", () => {
    const s = after([{ type: "ready" }, { type: "working", tasks: 1, doing: "Reading the plan…" }])
    for (const phase of ["opening", "speaking", "working", "listening"] as const) expect(liveTalkLine(s, phase, true)).toMatch(/^Muted\./)
    expect(liveTalkLine(s, "listening")).toBe("Listening. Talk any time.")
  })

  it("falls back to hold to talk only when live talk failed, with one line that says so", () => {
    const s = after([{ type: "ready" }])
    expect(liveTalkAfter(s, { why: "stopped" })).toEqual({ turns: false, line: "", bad: false })
    for (const why of ["lost", "timeout", "audio"] as const) {
      const a = liveTalkAfter(liveTalkStart(), { why })
      expect(a.turns).toBe(true)
      expect(a.line).toMatch(/Hold the orb to talk\.$/)
    }
    const off = liveTalkStep(liveTalkStart(), { type: "note", text: "Live voice is off." })
    expect(liveTalkAfter(off, { why: "end", reason: "not_set_up", fallback: true })).toEqual({ turns: true, line: "Live voice is off. Hold the orb to talk.", bad: true })
    expect(liveTalkAfter(s, { why: "end", reason: "idle" }).turns).toBe(false)
    expect(liveTalkAfter(s, { why: "end", reason: "replaced" }).turns).toBe(false)
  })

  it("makes the address from the page's own, over TLS when the page is", () => {
    expect(liveTalkUrl("https://a.test", "ops team", "n/1")).toBe("wss://a.test/api/app/voice/live?agent=ops%20team&node=n%2F1")
    expect(liveTalkUrl("http://a.test", "ops", "")).toBe("ws://a.test/api/app/voice/live?agent=ops&node=")
  })

  it.each([48000, 44100, 16000])("sends 16 kHz from a %i Hz microphone, losing nothing between blocks", (rate) => {
    let left: number[] = [], n = 0
    for (let sent = 0; sent < rate; sent += 2048) {
      const r = liveTalkPcm(new Float32Array(Math.min(2048, rate - sent)).fill(0.5), rate, left)
      left = r.left; n += r.pcm.length
      for (const v of r.pcm) expect(Math.abs(v - 16383)).toBeLessThanOrEqual(1)
    }
    // Under 1 ms off over a second of sound.
    expect(Math.abs(n - 16000)).toBeLessThanOrEqual(16)
  })

  it("clips loud sound, and plays PCM16 back as samples", () => {
    expect([...liveTalkPcm(new Float32Array([2, -2]), 16000, []).pcm]).toEqual([32767, -32768])
    expect([...liveTalkSamples(new Int16Array([-32768, 0, 16384]).buffer)]).toEqual([-1, 0, 0.5])
  })
})

function rig(opts: { mic?: Error } = {}) {
  const log = { sent: [] as any[], sources: [] as any[], ctxs: [] as any[], tracks: [{ stop: vi.fn(), onended: null as any }] }
  let ws: any, tap: any
  class AC {
    state = "running"; currentTime = 0; destination = {}; sampleRate: number
    constructor(o?: { sampleRate: number }) { this.sampleRate = o?.sampleRate ?? 48000; log.ctxs.push(this) }
    createAnalyser() { return { connect() {}, getFloatTimeDomainData() {} } }
    createMediaStreamSource() { return { connect() {} } }
    createScriptProcessor() { return (tap = { connect() {}, onaudioprocess: null }) }
    createBuffer(_c: number, len: number, rate: number) { const d = new Float32Array(len); return { duration: len / rate, getChannelData: () => d } }
    createBufferSource() { const s = { connect() {}, disconnect() {}, start: vi.fn(), stop: vi.fn(), onended: null as any }; log.sources.push(s); return s }
    resume() { return Promise.resolve() }
    close() { this.state = "closed"; return Promise.resolve() }
  }
  class WS {
    readyState = 1; onmessage: any; onclose: any; closed = false
    constructor(readonly url: string) { ws = this }
    send(d: any) { log.sent.push(d) }
    close() { this.closed = true; this.readyState = 3 }
  }
  const window: any = { AudioContext: AC, WebSocket: WS }
  const navigator = { mediaDevices: { getUserMedia: async () => { if (opts.mic) throw opts.mic; return { getTracks: () => log.tracks } } } }
  new Function("window", "navigator", "location", "WebSocket", ...Object.keys(logic), APP_LIVE_TALK_SCRIPT)(
    window, navigator, { origin: "https://a.test" }, WS, ...Object.values(logic))
  const h = { agent: "ops", node: "studio", onChange: vi.fn(), onEnd: vi.fn(), onMicError: vi.fn() }
  const talk = window.AXLive.open(h)
  return {
    h, talk, log, get ws() { return ws },
    frame: (o: unknown) => ws.onmessage({ data: JSON.stringify(o) }),
    voice: (ms: number) => ws.onmessage({ data: new ArrayBuffer(ms * 48) }),
    mic: (fill = 0.5) => tap.onaudioprocess({ inputBuffer: { getChannelData: () => new Float32Array(2048).fill(fill) } }),
    closed: () => ws.closed && log.tracks[0].stop.mock.calls.length === 1 && log.ctxs.every((c) => c.state === "closed"),
  }
}
const settle = () => new Promise((r) => setTimeout(r, 0))
afterEach(() => { vi.useRealTimers() })

describe("the live talk's socket and sound", () => {
  it("keeps what is said before the voice is ready, then sends it first", async () => {
    const t = rig(); await settle()
    t.mic(0.25); expect(t.log.sent).toEqual([])
    t.frame({ type: "ready" }); t.mic(0.5)
    expect(t.log.sent.map((b) => new Int16Array(b).at(-1))).toEqual([8191, 16383])
  })

  it("muted, sends silence of the same length and still plays the voice (#3929)", async () => {
    const t = rig(); await settle()
    t.frame({ type: "ready" }); t.mic(); t.talk.mute(true); t.mic(); t.voice(100)
    const peaks = () => t.log.sent.map((b) => Math.max(...new Int16Array(b)))
    expect(peaks()).toEqual([16383, 0])
    // The part of a sample left between blocks may differ by one.
    expect(Math.abs(t.log.sent[1].byteLength - t.log.sent[0].byteLength)).toBeLessThanOrEqual(2)
    expect(t.log.sources).toHaveLength(1)
    expect(t.h.onChange.mock.lastCall![3]).toBe(true)
    t.talk.mute(false); t.mic()
    expect(peaks()).toEqual([16383, 0, 16383])
    expect(t.h.onChange.mock.lastCall![3]).toBe(false)
    expect(t.h.onEnd).not.toHaveBeenCalled()
  })

  it("muted before the voice is ready, what was said stays unsent; a new talk starts unmuted", async () => {
    const t = rig(); await settle()
    t.talk.mute(true); t.mic(); t.frame({ type: "ready" })
    expect(t.log.sent.map((b) => Math.max(...new Int16Array(b)))).toEqual([0])
    const next = rig(); await settle()
    next.frame({ type: "ready" }); next.mic()
    expect(new Int16Array(next.log.sent[0]).at(-1)).toBe(16383)
    expect(next.h.onChange.mock.lastCall![3]).toBe(false)
  })

  it("speaking over the voice stops it at once", async () => {
    const t = rig(); await settle()
    t.frame({ type: "ready" }); t.voice(100); t.voice(100)
    expect(t.h.onChange.mock.lastCall![1]).toBe(true)
    const [a, b] = t.log.sources
    expect(b.start.mock.calls[0][0]).toBeCloseTo(a.start.mock.calls[0][0] + 0.1, 6)
    t.frame({ type: "flush" })
    expect(a.stop).toHaveBeenCalled(); expect(b.stop).toHaveBeenCalled()
    expect(t.h.onChange.mock.lastCall![1]).toBe(false)
  })

  it("a stop tells the computer and closes the microphone, the socket and the sound", async () => {
    const t = rig(); await settle()
    t.frame({ type: "ready" }); t.talk.stop(); t.talk.stop()
    expect(t.log.sent).toEqual(['{"type":"stop"}'])
    expect(t.closed()).toBe(true)
    expect(t.h.onEnd).toHaveBeenCalledTimes(1)
    expect(t.h.onEnd.mock.lastCall![1]).toEqual({ why: "stopped" })
  })

  it("closes everything too when the computer ends it, the line drops, or the microphone goes away", async () => {
    const ends: Array<[(t: ReturnType<typeof rig>) => void, object]> = [
      [(t) => t.frame({ type: "end", reason: "idle" }), { why: "end", reason: "idle", fallback: false }],
      [(t) => t.ws.onclose(), { why: "lost" }],
      [(t) => t.log.tracks[0].onended(), { why: "lost" }],
    ]
    for (const [act, end] of ends) {
      const t = rig(); await settle()
      t.frame({ type: "ready" }); act(t)
      expect(t.closed()).toBe(true)
      expect(t.h.onEnd.mock.calls.map((c) => c[1])).toEqual([end])
    }
  })

  it("gives up when the voice is not ready in 15 s", async () => {
    vi.useFakeTimers()
    const t = rig(); await vi.advanceTimersByTimeAsync(15_000)
    expect(t.h.onEnd.mock.lastCall![1]).toEqual({ why: "timeout" })
    expect(t.closed()).toBe(true)
  })

  it("a refused microphone is its own message, not a failed talk", async () => {
    const no = Object.assign(new Error("no"), { name: "NotAllowedError" })
    const t = rig({ mic: no }); await settle()
    expect(t.h.onMicError).toHaveBeenCalledWith(no)
    expect(t.h.onEnd).not.toHaveBeenCalled()
    expect(t.ws.closed).toBe(true)
  })
})
