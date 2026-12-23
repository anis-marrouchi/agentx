import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { WsLike } from "../src/voice/live/qwen-live"
import { cueRest, GEMINI_LIVE_DUPLEX_MODEL, GeminiLive } from "../src/voice/live/gemini-live"
import { NEWS_CUE } from "../src/voice/live/news-cue"
import { ALREADY_RUNNING, LiveSession, STOPPED_RESULT, type OrbSocket } from "../src/voice/live/session"

// #3476, talk live-ab8430e8 on 0.482.2: guard-3's answer was ready, but Gemini's
// own hand_over of the same words had been closed with "already running", so the
// answer waited 80 s for a task_news call while the voice said it was waiting.

class FakeGemini implements WsLike {
  readyState = 0
  sent: any[] = []
  onopen: WsLike["onopen"] = null
  onmessage: WsLike["onmessage"] = null
  onerror: WsLike["onerror"] = null
  onclose: WsLike["onclose"] = null
  constructor() { queueMicrotask(() => { this.readyState = 1; this.onopen?.({}) }) }
  send(data: string) {
    const ev = JSON.parse(data)
    this.sent.push(ev)
    if (ev.event_type === "interaction.create") this.emit({ event_type: "interaction.created", interaction: { id: "i-1" } })
  }
  close() { this.readyState = 3 }
  emit(ev: unknown) { this.onmessage?.({ data: JSON.stringify(ev) }) }
  results(id: string): string[] { return this.sent.filter((e) => e.event_type === "function_result" && e.call_id === id).map((e) => e.result) }
}

class FakeOrb implements OrbSocket {
  private handlers: Record<string, Function[]> = {}
  send() {}
  close() {}
  on(event: string, fn: Function) { (this.handlers[event] ??= []).push(fn) }
  mic(pcm: Buffer) { for (const fn of this.handlers.message ?? []) fn(pcm, true) }
}

/** Audio that is not silence went to Gemini: the cue. */
const cued = (g: FakeGemini) => g.sent.some((e) => e.event_type === "input.audio.append" && Buffer.from(e.data, "base64").some((b) => b))

const ASK ="How far is the recording on the old Mac now?"
const ANSWER = "The recording stands at sixty-two percent and the kangaroo scene is missing."

describe("Gemini Live: a finished answer reaches the voice without task_news (#3476)", () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  /** A talk where the session handed ASK over as guard-1, its run open. */
  async function guarded() {
    const orb = new FakeOrb()
    const logs: string[] = []
    let made!: FakeGemini
    let finish!: (v: string) => void
    let fail!: (e: Error) => void
    const s = new LiveSession(orb, {
      agent: "coder", gemini: { apiKey: "k", model: GEMINI_LIVE_DUPLEX_MODEL },
      ask: () => new Promise<string>((r, j) => { finish = r; fail = j }),
      usage: { record: () => {} } as any, log: (l) => logs.push(l), ws: () => (made = new FakeGemini()),
    })
    expect(await s.start()).toBe(true)
    const says = (source: "user" | "model", text: string) =>
      made.emit({ event_type: "output.transcript.delta", source, transcription_type: "final", text })
    const calls = (id: string, name: string, args = {}) => made.emit({ event_type: "function_call", call_id: id, name, arguments: args })
    says("user", ASK)
    made.emit({ event_type: "output.audio.append", data: Buffer.alloc(480).toString("base64") })
    await vi.advanceTimersByTimeAsync(400)
    expect(logs.join("\n")).toContain("task guard-1 handed over by the session")
    return { s, orb, made, logs, says, calls, finish: (v: string) => finish(v), fail: (e: Error) => fail(e) }
  }

  it("replays guard-3: the duplicate hand_over stays open and ends with the guard task's answer", async () => {
    const t = await guarded()
    t.calls("c1", "hand_over", { task: "Check how far the recording is" })
    t.says("model", "Checking on that recording...")
    // The work takes 80 s and Gemini never calls task_news.
    await vi.advanceTimersByTimeAsync(80_000)
    expect(t.made.results("c1")).toEqual([])
    t.finish(ANSWER)
    await vi.advanceTimersByTimeAsync(100)
    expect(t.made.results("c1")).toEqual([ANSWER])
    t.s.stop("close_requested")
  })

  it("a second duplicate is told the work runs, and the answer goes once, on the first", async () => {
    const t = await guarded()
    t.calls("c1", "hand_over", { task: "Check the recording" })
    t.calls("c2", "hand_over", { task: "Check the recording" })
    await vi.advanceTimersByTimeAsync(100)
    expect(t.made.results("c2")).toEqual([ALREADY_RUNNING])
    t.finish(ANSWER)
    await vi.advanceTimersByTimeAsync(100)
    expect(t.made.results("c1")).toEqual([ANSWER])
    expect(t.made.results("c2")).toHaveLength(1)
    t.s.stop("close_requested")
  })

  it("the open call also ends when the work fails or the person stops it", async () => {
    const a = await guarded()
    a.calls("c1", "hand_over", { task: "Check the recording" })
    a.fail(new Error("boom"))
    await vi.advanceTimersByTimeAsync(100)
    expect(a.made.results("c1")).toEqual([expect.stringContaining("The agent's run failed (boom)")])
    a.s.stop("close_requested")

    const b = await guarded()
    b.calls("c1", "hand_over", { task: "Check the recording" })
    b.says("user", "Stop.")
    b.calls("c2", "hand_over", { task: "Stop" })
    b.finish(ANSWER)
    await vi.advanceTimersByTimeAsync(20_000)
    expect(b.made.results("c1")).toEqual([STOPPED_RESULT])
    b.s.stop("close_requested")
  })

  describe("with no call open, a cue asks Gemini to call task_news", () => {
    it("the cue goes out at the voice's pause, over the person's sound, and the answer is delivered then", async () => {
      const t = await guarded()
      t.says("model", "I'm still waiting for that recording.")
      t.finish(ANSWER)
      await vi.advanceTimersByTimeAsync(1_000)
      expect(t.logs.join("\n")).toMatch(/task guard-1 answer ready \(\d+ chars\), queued for Gemini as news/)
      expect(t.logs.join("\n")).not.toContain("delivered to Gemini")
      expect(cued(t.made)).toBe(false)
      await vi.advanceTimersByTimeAsync(3_000)
      expect(cued(t.made)).toBe(true)
      t.calls("n1", "task_news")
      await vi.advanceTimersByTimeAsync(10)
      expect(t.made.results("n1")[0]).toContain(ANSWER)
      expect(t.logs.join("\n")).toMatch(/task guard-1 delivered to Gemini \d+ms after its answer was ready/)
      // Asked and told: no more cues.
      const n = t.logs.filter((l) => /cue \d+ sent/.test(l)).length
      await vi.advanceTimersByTimeAsync(30_000)
      expect(t.logs.filter((l) => /cue \d+ sent/.test(l))).toHaveLength(n)
      t.s.stop("close_requested")
    })

    it("a voice that never stops talking delays the cue 5 s at most; after three it goes out every 30 s", async () => {
      const t = await guarded()
      t.finish(ANSWER)
      for (let i = 0; i < 7; i++) { t.says("model", "Well. "); await vi.advanceTimersByTimeAsync(1_000) }
      expect(cued(t.made)).toBe(true)
      const cues = () => t.logs.filter((l) => /cue \d+ sent/.test(l)).length
      await vi.advanceTimersByTimeAsync(25_000)
      expect(cues()).toBe(3)
      await vi.advanceTimersByTimeAsync(60_000)
      expect(cues()).toBe(5)
      t.s.stop("close_requested")
      expect(t.logs.join("\n")).toMatch(/task guard-1 never delivered to Gemini: ready \d+ms before the end/)
    })

    it("a new answer behind an old one gets quick cues again", async () => {
      const notes: string[] = []
      const g = new GeminiLive({ apiKey: "k", model: GEMINI_LIVE_DUPLEX_MODEL }, { note: (l: string) => notes.push(l) } as any, () => new FakeGemini())
      await g.open()
      g.sendText(ANSWER)
      const run = async (ms: number) => { for (let i = 0; i < ms; i += 100) { await vi.advanceTimersByTimeAsync(100); g.sendAudio(Buffer.alloc(3200)) } }
      await run(25_000)
      const cues = () => notes.filter((l) => /cue \d+ sent/.test(l)).length
      expect(cues()).toBe(3)
      g.sendText("The build passed.")
      await run(9_000)
      expect(cues()).toBeGreaterThanOrEqual(4)
      g.close()
    })

    it("replays live-95e667c7: Gemini ignores the cues, and its next answered call brings every waiting answer", async () => {
      let made!: FakeGemini
      const told: string[] = []
      const g = new GeminiLive({ apiKey: "k", model: GEMINI_LIVE_DUPLEX_MODEL }, {}, () => (made = new FakeGemini()))
      await g.open()
      for (const id of ["guard-6", "guard-7", "guard-10"]) g.sendText(`Answer of ${id}.`, () => told.push(id))
      await vi.advanceTimersByTimeAsync(60_000)
      expect(told).toEqual([])
      made.emit({ event_type: "function_call", call_id: "c1", name: "hand_over", arguments: { task: "Check the deploy" } })
      // Held: nothing goes, and nothing is lost.
      g.hold(true)
      g.sendResult("c1", "Deployed.")
      expect(made.results("c1")).toEqual([])
      g.hold(false)
      expect(made.results("c1")).toHaveLength(1)
      expect(made.results("c1")[0]).toMatch(/^Deployed\.\n/)
      for (const id of ["guard-6", "guard-7", "guard-10"]) expect(made.results("c1")[0]).toContain(`Answer of ${id}.`)
      expect(told).toEqual(["guard-6", "guard-7", "guard-10"])
      // Told once: the next call's answer is its own only.
      made.emit({ event_type: "function_call", call_id: "c2", name: "hand_over", arguments: { task: "And the tests" } })
      g.sendResult("c2", "Tests pass.")
      expect(made.results("c2")).toEqual(["Tests pass."])
      g.close()
    })

    it("the hold ends 1.5 s after the voice's last word, though its audio never pauses", async () => {
      const t = await guarded()
      t.finish(ANSWER)
      t.says("user", "And another thing about that.")
      for (let ms = 0; ms < 6_000; ms += 100) {
        t.made.emit({ event_type: "output.audio.append", data: Buffer.alloc(480).toString("base64") })
        if (ms === 1_000 || ms === 2_000) t.says("model", "Let me think. ")
        await vi.advanceTimersByTimeAsync(100)
      }
      const held = Number(/other update\(s\) (\d+)ms while the person spoke/.exec(t.logs.join("\n"))?.[1])
      expect(held).toBeGreaterThan(2_900)
      expect(held).toBeLessThan(4_500)
      t.s.stop("close_requested")
    })

    it("no cue while the person has the floor, for a step, or while a task_news call waits", async () => {
      let made!: FakeGemini
      const g = new GeminiLive({ apiKey: "k", model: GEMINI_LIVE_DUPLEX_MODEL }, {}, () => (made = new FakeGemini()))
      await g.open()
      g.sendProgress("Step 1.", "t1")
      await vi.advanceTimersByTimeAsync(10_000)
      expect(cued(made)).toBe(false)
      g.hold(true)
      g.sendText(ANSWER)
      await vi.advanceTimersByTimeAsync(10_000)
      expect(cued(made)).toBe(false)
      g.hold(false)
      made.emit({ event_type: "function_call", call_id: "n1", name: "task_news", arguments: {} })
      await vi.advanceTimersByTimeAsync(10_000)
      expect(made.results("n1")[0]).toContain(ANSWER)
      expect(cued(made)).toBe(false)
      g.close()
    })

    it("the person's sound is kept under the cue, and speaking drops the rest of it", async () => {
      let made!: FakeGemini
      const g = new GeminiLive({ apiKey: "k", model: GEMINI_LIVE_DUPLEX_MODEL }, {}, () => (made = new FakeGemini()))
      await g.open()
      g.sendText(ANSWER)
      const mic = Buffer.alloc(3200)
      for (let i = 0; i < mic.length; i += 2) mic.writeInt16LE(1000, i)
      const last = () => Buffer.from(made.sent.filter((e) => e.event_type === "input.audio.append").at(-1).data, "base64")
      let mixed: Buffer | null = null
      for (let i = 0; i < 40 && !mixed; i++) {
        await vi.advanceTimersByTimeAsync(100)
        g.sendAudio(mic)
        if (!last().equals(mic)) mixed = last()
      }
      expect(mixed!.readInt16LE(200)).toBe(1000 + NEWS_CUE.readInt16LE(200))
      g.hold(true)
      g.sendAudio(mic)
      expect(last().equals(mic)).toBe(true)
      g.close()
    })

    it("the cue heard back is not the person speaking; their own words with it are", async () => {
      const t = await guarded()
      t.finish(ANSWER)
      await vi.advanceTimersByTimeAsync(3_000)
      expect(cued(t.made)).toBe(true)
      const heard = () => t.logs.filter((l) => / heard "/.test(l) && !/turn/.test(l)).length
      const before = heard()
      // One final word at a time, as in the real talk live-d0ac120d.
      for (const w of ["Call", " task", " news", " now.", " Call", " task", " news"]) t.says("user", w)
      await vi.advanceTimersByTimeAsync(2_000)
      expect(heard()).toBe(before)
      expect(t.logs.join("\n")).not.toContain("guard-2")
      // The answer is not held as if someone spoke.
      t.calls("n1", "task_news")
      expect(t.made.results("n1")[0]).toContain("sixty-two percent")
      t.s.stop("close_requested")
    })

    it("the person's words with the cue, or like its first word, stay theirs", async () => {
      const t = await guarded()
      t.finish(ANSWER)
      await vi.advanceTimersByTimeAsync(3_000)
      expect(cued(t.made)).toBe(true)
      for (const w of ["Call", " task", " news", " now", " and what about Sam?"]) t.says("user", w)
      expect(t.logs.join("\n")).toContain('heard "and what about Sam?"')
      for (const w of ["Call", " Sam"]) t.says("user", w)
      expect(t.logs.join("\n")).toContain('heard "Call Sam"')
      // One word alone is given back once no more of the cue comes.
      t.says("user", "News")
      expect(t.logs.join("\n")).not.toContain('heard "News"')
      await vi.advanceTimersByTimeAsync(2_000)
      expect(t.logs.join("\n")).toContain('heard "News"')
      t.s.stop("close_requested")
    })

    it("cueRest tells the cue from the person's words", () => {
      expect(cueRest("Call task news now.")).toBe("")
      expect(cueRest("Cool, task news no")).toBe("")
      expect(cueRest("Call")).toBe("")
      expect(cueRest("Call task news now. Call task news now.")).toBe("")
      expect(cueRest("Call task news call task news now stop")).toBe("stop")
      expect(cueRest("Call Sam now")).toBeNull()
      expect(cueRest("What now")).toBeNull()
      expect(cueRest("Call task news now stop it")).toBe("stop it")
    })
  })

  it("filler does not count as voiced, the answer's own words do", async () => {
    const t = await guarded()
    t.calls("c1", "hand_over", { task: "Check the recording" })
    t.finish(ANSWER)
    await vi.advanceTimersByTimeAsync(100)
    expect(t.logs.join("\n")).toContain("task guard-1 delivered to Gemini 0ms after its answer was ready")
    t.says("model", "I'm still waiting for the recording on the old Mac.")
    expect(t.logs.join("\n")).not.toMatch(/guard-1 voiced/)
    t.says("model", "It stands at sixty-two percent, and the kangaroo scene is missing.")
    expect(t.logs.join("\n")).toMatch(/task guard-1 voiced \d+ms after its part was sent/)
    t.s.stop("close_requested")
  })
})
