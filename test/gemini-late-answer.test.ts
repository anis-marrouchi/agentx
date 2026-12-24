import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { WsLike } from "../src/voice/live/qwen-live"
import { CUE_FALLBACK_MS, cueRest, GEMINI_LIVE_DUPLEX_MODEL, GeminiLive, newsText, TOLD_DIRECT } from "../src/voice/live/gemini-live"
import { NEWS_CUE } from "../src/voice/live/news-cue"
import { ALREADY_RUNNING, formatScreenContext, LiveSession, staleWorking, STOPPED_RESULT, type OrbSocket } from "../src/voice/live/session"
import { isPrivateBrowserWindow, macScreenContext, PRIVATE_WINDOW_MARKER, safeTabUrl } from "../src/computer-use/screen-context"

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
  out: Array<string | Buffer> = []
  private handlers: Record<string, Function[]> = {}
  send(d: string | Buffer) { this.out.push(d) }
  close() {}
  on(event: string, fn: Function) { (this.handlers[event] ??= []).push(fn) }
  mic(pcm: Buffer) { for (const fn of this.handlers.message ?? []) fn(pcm, true) }
  get events(): any[] { return this.out.filter((x) => typeof x === "string").map((x) => JSON.parse(x as string)) }
  get audio(): Buffer[] { return this.out.filter((x) => Buffer.isBuffer(x)) as Buffer[] }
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

describe("Gemini Live: newest result first, missed-cue fallback, no stale 'still working', screen context (#3779)", () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it("four answers queued, a new action finishes: its result is delivered first, older merged/archived, no stale 'still working' follows", async () => {
    const orb = new FakeOrb()
    const logs: string[] = []
    const chatArchived: string[] = []
    const spokenFallback: string[] = []
    let made!: FakeGemini
    const resolvers: Array<(v: string) => void> = []
    const briefs: string[] = []

    const s = new LiveSession(orb, {
      agent: "pm",
      gemini: { apiKey: "k", model: GEMINI_LIVE_DUPLEX_MODEL },
      ask: (_a, msg) => { briefs.push(msg); return new Promise<string>((r) => { resolvers.push(r) }) },
      usage: { record: () => {} } as any,
      log: (l) => logs.push(l),
      ws: () => (made = new FakeGemini()),
      deliver: (_agent, answer, only) => { if (only === "chat") chatArchived.push(answer) },
      speakFallback: async (text, onPcm) => { spokenFallback.push(text); onPcm(Buffer.alloc(480)) },
      screenContext: async () => ({
        app: "Google Chrome",
        window: "Todo App - Google Chrome",
        tab: { title: "Todo App", url: "http://127.0.0.1:3000/" },
      }),
    })
    expect(await s.start()).toBe(true)

    const says = (source: "user" | "model", text: string) =>
      made.emit({ event_type: "output.transcript.delta", source, transcription_type: "final", text })
    const audio = () => made.emit({ event_type: "output.audio.append", data: Buffer.alloc(480).toString("base64") })
    const calls = (id: string, name: string, args = {}) =>
      made.emit({ event_type: "function_call", call_id: id, name, arguments: args })

    // Queue four earlier requests and finish them without Gemini calling task_news.
    const prompts = [
      "Check the staging deploy status please.",
      "Check the open pull requests please.",
      "Check the nightly build logs please.",
      "Check the email digest summary please.",
    ]
    for (let i = 0; i < prompts.length; i++) {
      await vi.advanceTimersByTimeAsync(1_000)
      says("user", prompts[i]!)
      audio()
      await vi.advanceTimersByTimeAsync(400)
      resolvers[i]!(`Old answer ${i + 1} finished.`)
      await vi.advanceTimersByTimeAsync(50)
    }
    expect(resolvers).toHaveLength(4)

    // Now the 5th request arrives: "Do close that to do, please."
    await vi.advanceTimersByTimeAsync(1_000)
    says("user", "Do close that to do, please.")
    audio()
    await vi.advanceTimersByTimeAsync(400)
    expect(briefs[4]).toContain("Do close that to do, please.")
    expect(briefs[4]).toContain('[On screen when the owner spoke: app "Google Chrome", window "Todo App - Google Chrome", active tab "Todo App" (http://127.0.0.1:3000/)]')

    // The 5th action finishes.
    resolvers[4]!("Closed the Todo App window at 127.0.0.1:3000.")
    await vi.advanceTimersByTimeAsync(50)

    // Case 1: Gemini tries to say a stale "still working" line AFTER guard-5 already answered.
    const flushesBefore = orb.events.filter((e) => e.type === "flush").length
    says("model", "Still working on closing that window for you. Still waiting for confirmation that it's closed.")
    await vi.advanceTimersByTimeAsync(50)

    // Stale "still working" was cut immediately with a flush, and the newest answer delivered first via fallback!
    const flushesAfter = orb.events.filter((e) => e.type === "flush").length
    expect(flushesAfter).toBeGreaterThan(flushesBefore)
    expect(logs.join("\n")).toContain('cut stale "still working" after work already answered')
    expect(spokenFallback).toEqual(["Closed the Todo App window at 127.0.0.1:3000."])
    expect(orb.events.some((e) => e.type === "said" && e.text === "Closed the Todo App window at 127.0.0.1:3000.")).toBe(true)
    // All 4 older answers were archived to chat rather than hijacking the voice.
    expect(chatArchived).toEqual([
      "Old answer 1 finished.",
      "Old answer 2 finished.",
      "Old answer 3 finished.",
      "Old answer 4 finished.",
    ])

    // If Gemini later calls task_news, nothing old is repeated.
    calls("n-late", "task_news")
    await vi.advanceTimersByTimeAsync(12_500)
    // Nothing to tell, only that the answer was already spoken (#3783).
    expect(made.results("n-late")).toEqual([`${TOLD_DIRECT}Closed the Todo App window at 127.0.0.1:3000.\nNothing new yet.`])
    s.stop("close_requested")
  })

  it("when task_news arrives with four queued answers plus a new action, the newest comes first and older are merged", async () => {
    let made!: FakeGemini
    const archived: Array<{ text: string; task?: string }> = []
    const g = new GeminiLive(
      { apiKey: "k", model: GEMINI_LIVE_DUPLEX_MODEL },
      { mergedOlder: (o) => archived.push(...o) },
      () => (made = new FakeGemini()),
    )
    await g.open()
    g.sendProgress("Clicking walkthrough tab", "guard-1")
    g.sendText("Answer of guard-1.", undefined, "guard-1")
    g.sendText("Answer of guard-2.", undefined, "guard-2")
    g.sendText("Answer of guard-3.", undefined, "guard-3")
    g.sendText("Answer of guard-4.", undefined, "guard-4")
    g.sendText("Closed the Todo App window.", undefined, "guard-5")

    made.emit({ event_type: "function_call", call_id: "n1", name: "task_news", arguments: {} })
    const res = made.results("n1")[0]!
    // Newest answer is first, before the older merged answers, and old steps of finished tasks were dropped.
    expect(res.indexOf("Closed the Todo App window.")).toBeLessThan(res.indexOf("Answer of guard-1."))
    expect(res).toContain("Newest result: tell the user this first.")
    expect(res).toContain("Earlier finished work")
    expect(res).not.toContain("Clicking walkthrough tab")
    expect(archived.map((a) => a.task)).toEqual(["guard-1", "guard-2", "guard-3", "guard-4"])
    g.close()
  })

  it("missed cue triggers short fallback after CUE_FALLBACK_MS instead of waiting 15-56 s", async () => {
    const orb = new FakeOrb()
    const logs: string[] = []
    const spoken: string[] = []
    let made!: FakeGemini
    let finish!: (v: string) => void
    const s = new LiveSession(orb, {
      agent: "pm",
      gemini: { apiKey: "k", model: GEMINI_LIVE_DUPLEX_MODEL },
      ask: () => new Promise<string>((r) => { finish = r }),
      usage: { record: () => {} } as any,
      log: (l) => logs.push(l),
      ws: () => (made = new FakeGemini()),
      speakFallback: async (text, onPcm) => { spoken.push(text); onPcm(Buffer.alloc(480)) },
    })
    expect(await s.start()).toBe(true)
    made.emit({ event_type: "output.transcript.delta", source: "user", transcription_type: "final", text: "Close that todo window please." })
    made.emit({ event_type: "output.audio.append", data: Buffer.alloc(480).toString("base64") })
    await vi.advanceTimersByTimeAsync(400)

    // Action finishes, Gemini never calls task_news and ignores Cue 1.
    finish("Todo window closed.")
    // Advance past CUE_GRACE_MS (1.5 s) + cue audio (~2.5 s) + CUE_FALLBACK_MS (6 s) = ~10 s (< 15 s).
    await vi.advanceTimersByTimeAsync(1_600)
    expect(cued(made)).toBe(true)
    // Drain cue audio chunks (~3 s), then wait CUE_FALLBACK_MS.
    await vi.advanceTimersByTimeAsync(CUE_FALLBACK_MS + 1_000)
    expect(spoken).toEqual(["Todo window closed."])
    expect(logs.join("\n")).toContain("delivered by missed-cue fallback")
    s.stop("close_requested")
  })

  it("staleWorking distinguishes stale waiting phrases from real outcomes and brief lead-ins", () => {
    expect(staleWorking("Still working on closing that window for you.")).toBe(true)
    expect(staleWorking("It's taking a moment, but I'm staying on it.")).toBe(true)
    expect(staleWorking("Still waiting for confirmation that it's closed.")).toBe(true)
    expect(staleWorking("Okay, scrolling")).toBe(false)
    expect(staleWorking("The window is closed and done.")).toBe(false)
    expect(staleWorking("Closed the Todo App at 127.0.0.1:3000.")).toBe(false)
  })

  it("macScreenContext reads app behind orb, window title, and safe browser tab URL; hides private apps", async () => {
    const ctx = await macScreenContext({
      call: async () => ({ error: null, out: { ok: true, app: "AgentX", behind: "Google Chrome", behindTitle: "Todo App - Google Chrome" } }),
      exec: async (_cmd, args) => args.some((a) => a.includes("active tab")) ? "Todo App\thttp://127.0.0.1:3000/board?token=secret#top" : null,
    })
    expect(ctx).toEqual({
      app: "Google Chrome",
      window: "Todo App - Google Chrome",
      tab: { title: "Todo App", url: "http://127.0.0.1:3000/board" },
    })
    expect(formatScreenContext(ctx)).toBe('[On screen when the owner spoke: app "Google Chrome", window "Todo App - Google Chrome", active tab "Todo App" (http://127.0.0.1:3000/board)]')
    expect(safeTabUrl("file:///Users/demo/walkthrough.html?x=1")).toBe("file:///Users/demo/walkthrough.html")

    // Private / excluded apps return null.
    expect(await macScreenContext({
      call: async () => ({ error: null, out: { ok: true, app: "1Password", title: "Vault" } }),
    })).toBeNull()
    expect(await macScreenContext({
      call: async () => ({ error: null, out: { ok: true, app: "Notes", title: "Private Note" } }),
    })).toBeNull()
  })

  it("macScreenContext returns null for private (incognito) browser windows and keeps normal pages mentioning 'private'", async () => {
    // Chrome incognito detected via AppleScript mode check even when the window title has no "(Incognito)" suffix.
    expect(await macScreenContext({
      call: async () => ({ error: null, out: { ok: true, app: "Google Chrome", title: "Todo App - Google Chrome" } }),
      exec: async () => PRIVATE_WINDOW_MARKER,
    })).toBeNull()

    // Private window title from front helper short-circuits without running AppleScript.
    let execCalled = false
    expect(await macScreenContext({
      call: async () => ({ error: null, out: { ok: true, app: "Firefox", title: "Bank — Mozilla Firefox (Private Browsing)" } }),
      exec: async () => { execCalled = true; return null },
    })).toBeNull()
    expect(execCalled).toBe(false)

    expect(await macScreenContext({
      call: async () => ({ error: null, out: { ok: true, app: "Microsoft Edge", title: "Dashboard - Microsoft Edge [InPrivate]" } }),
      exec: async () => null,
    })).toBeNull()

    expect(await macScreenContext({
      call: async () => ({ error: null, out: { ok: true, app: "Safari", title: "Start Page — Private" } }),
      exec: async () => null,
    })).toBeNull()

    // Normal browser window whose page title contains the word "Private" still returns context.
    expect(isPrivateBrowserWindow("Google Chrome", "My Private Repo - GitHub - Google Chrome")).toBe(false)
    const normal = await macScreenContext({
      call: async () => ({ error: null, out: { ok: true, app: "Google Chrome", title: "My Private Repo - GitHub - Google Chrome" } }),
      exec: async () => "My Private Repo\thttps://github.com/demo/private-repo?tab=readme",
    })
    expect(normal).toEqual({
      app: "Google Chrome",
      window: "My Private Repo - GitHub - Google Chrome",
      tab: { title: "My Private Repo", url: "https://github.com/demo/private-repo" },
    })
  })

  for (const cadenceMs of [4_000, 6_000]) {
    it(`answers every ${cadenceMs / 1000} s with no task_news call do not reset the fallback timer`, async () => {
      const orb = new FakeOrb()
      const chatArchived: string[] = []
      const spoken: Array<{ at: number; text: string }> = []
      let made!: FakeGemini
      let t = 0
      const startMs = Date.now()
      const s = new LiveSession(orb, {
        agent: "pm",
        gemini: { apiKey: "k", model: GEMINI_LIVE_DUPLEX_MODEL },
        ask: async (_a, msg) => {
          const n = /request (\d+)/i.exec(msg)?.[1] ?? "?"
          await new Promise((r) => setTimeout(r, 150))
          return `Answer ${n} ready.`
        },
        usage: { record: () => {} } as any,
        log: () => {},
        ws: () => (made = new FakeGemini()),
        deliver: (_agent, answer, only) => { if (only === "chat") chatArchived.push(answer) },
        speakFallback: async (text, onPcm) => {
          spoken.push({ at: Date.now() - startMs, text })
          onPcm(Buffer.alloc(480))
        },
      })
      expect(await s.start()).toBe(true)
      const says = (source: "user" | "model", text: string) =>
        made.emit({ event_type: "output.transcript.delta", source, transcription_type: "final", text })
      const audio = () => made.emit({ event_type: "output.audio.append", data: Buffer.alloc(480).toString("base64") })

      // 8 requests spaced cadenceMs apart; each answer is ready ~400 ms after the user speaks.
      for (let i = 1; i <= 8; i++) {
        says("user", `Please run request ${i} right now.`)
        audio()
        await vi.advanceTimersByTimeAsync(cadenceMs)
        t += cadenceMs
      }
      await vi.advanceTimersByTimeAsync(10_000)

      expect(spoken.length).toBeGreaterThanOrEqual(2)
      // First answer became ready at ~0.4 s; fallback must fire around ~8 s, never pushed to 40–56 s.
      expect(spoken[0]!.at).toBeLessThan(10_000)
      // Older answers merged behind the newest were archived to chat.
      expect(chatArchived.length).toBeGreaterThan(0)
      expect(t).toBe(8 * cadenceMs)
      s.stop("close_requested")
    })
  }

  it("Stop, cut-in and talk end abort fallback speech immediately and unblock Gemini audio", async () => {
    const runAbortScenario = async (trigger: "stop" | "cutIn" | "end") => {
      const orb = new FakeOrb()
      let made!: FakeGemini
      let finish!: (v: string) => void
      let capturedSignal: AbortSignal | undefined
      let pushChunk!: (pcm: Buffer) => void
      let resolveSpeak!: () => void

      const s = new LiveSession(orb, {
        agent: "pm",
        gemini: { apiKey: "k", model: GEMINI_LIVE_DUPLEX_MODEL },
        ask: () => new Promise<string>((r) => { finish = r }),
        usage: { record: () => {} } as any,
        log: () => {},
        ws: () => (made = new FakeGemini()),
        speakFallback: async (_text, onPcm, signal) => {
          capturedSignal = signal
          pushChunk = onPcm
          // Emit chunk 1 immediately, then stay open so we can simulate 19 more chunks.
          onPcm(Buffer.alloc(480, 1))
          await new Promise<void>((r) => { resolveSpeak = r })
        },
      })
      expect(await s.start()).toBe(true)
      made.emit({ event_type: "output.transcript.delta", source: "user", transcription_type: "final", text: "Close that todo window please." })
      made.emit({ event_type: "output.audio.append", data: Buffer.alloc(480).toString("base64") })
      await vi.advanceTimersByTimeAsync(400)
      finish("Todo window closed.")
      await vi.advanceTimersByTimeAsync(CUE_FALLBACK_MS + 2_000)

      expect(capturedSignal).toBeDefined()
      expect(capturedSignal!.aborted).toBe(false)
      const audioAtChunk1 = orb.audio.length
      expect(audioAtChunk1).toBeGreaterThanOrEqual(1)
      const flushesBefore = orb.events.filter((e) => e.type === "flush").length

      if (trigger === "stop") {
        made.emit({ event_type: "output.transcript.delta", source: "user", transcription_type: "final", text: "Stop." })
      } else if (trigger === "cutIn") {
        made.emit({ event_type: "output.transcript.delta", source: "user", transcription_type: "interim", text: "Wait" })
      } else {
        s.stop("close_requested")
      }

      // Abort signal fired immediately.
      expect(capturedSignal!.aborted).toBe(true)
      if (trigger !== "end") {
        expect(orb.events.filter((e) => e.type === "flush").length).toBeGreaterThan(flushesBefore)
      }

      // Even if the speaker ignores the signal and pushes 19 more chunks, ZERO reach the orb.
      for (let i = 0; i < 19; i++) pushChunk(Buffer.alloc(480, 2))
      expect(orb.audio.length).toBe(audioAtChunk1)

      // Gemini's own audio after stop/cut-in is NOT dropped while the old speaker unwinds.
      if (trigger !== "end") {
        const geminiPcm = Buffer.alloc(480, 7)
        made.emit({ event_type: "output.audio.append", data: geminiPcm.toString("base64") })
        expect(orb.audio.length).toBe(audioAtChunk1 + 1)
        expect(orb.audio.at(-1)!.equals(geminiPcm)).toBe(true)
      }

      resolveSpeak()
      await vi.advanceTimersByTimeAsync(10)
      s.stop("close_requested")
    }

    await runAbortScenario("stop")
    await runAbortScenario("cutIn")
    await runAbortScenario("end")
  })

  it("cutStaleWorking does not drop Gemini's spoken reply when the answer went to an open task_news call", async () => {
    const orb = new FakeOrb()
    const logs: string[] = []
    let made!: FakeGemini
    let finish!: (v: string) => void

    const s = new LiveSession(orb, {
      agent: "pm",
      gemini: { apiKey: "k", model: GEMINI_LIVE_DUPLEX_MODEL },
      ask: () => new Promise<string>((r) => { finish = r }),
      usage: { record: () => {} } as any,
      log: (l) => logs.push(l),
      ws: () => (made = new FakeGemini()),
      speakFallback: async (_t, onPcm) => { onPcm(Buffer.alloc(480)) },
    })
    expect(await s.start()).toBe(true)

    const says = (source: "user" | "model", text: string) =>
      made.emit({ event_type: "output.transcript.delta", source, transcription_type: "final", text })
    const calls = (id: string, name: string, args = {}) =>
      made.emit({ event_type: "function_call", call_id: id, name, arguments: args })

    says("user", "Close that todo window please.")
    made.emit({ event_type: "output.audio.append", data: Buffer.alloc(480).toString("base64") })
    await vi.advanceTimersByTimeAsync(400)

    // Gemini opens a task_news call waiting for news, then the task finishes.
    calls("n-open", "task_news")
    finish("Closed the Todo App window.")
    await vi.advanceTimersByTimeAsync(50)
    expect(made.results("n-open")[0]).toContain("Closed the Todo App window.")

    // A stale "Still working..." transcript arrives right after task_news was answered:
    // cutStaleWorking flushes the stale audio, but must NOT mute Gemini's upcoming real reply.
    const flushesBefore = orb.events.filter((e) => e.type === "flush").length
    says("model", "Still working on closing that window for you.")
    expect(orb.events.filter((e) => e.type === "flush").length).toBeGreaterThan(flushesBefore)
    expect(logs.join("\n")).toContain('cut stale "still working" after work already answered')

    // 100 ms later (well inside the 2 s STALE_MUTE_MS window), Gemini speaks the real answer.
    await vi.advanceTimersByTimeAsync(100)
    const replyPcm = Buffer.alloc(480, 9)
    const audioBefore = orb.audio.length
    made.emit({ event_type: "output.audio.append", data: replyPcm.toString("base64") })
    expect(orb.audio.length).toBe(audioBefore + 1)
    expect(orb.audio.at(-1)!.equals(replyPcm)).toBe(true)

    s.stop("close_requested")
  })

  describe("one voice at a time (#3783)", () => {
    const MS = 48 // bytes of 24 kHz PCM16 per ms
    const GEMINI = 7, FALLBACK = 1
    const from = (orb: FakeOrb, who: number) => orb.audio.filter((b) => b[0] === who).length

    /** A talk whose fallback has just sent `playsMs` of speech at once, so it
     *  is still playing though nothing more is being sent. */
    async function speaking(playsMs: number, speak?: (onPcm: (pcm: Buffer) => void) => Promise<void>) {
      const orb = new FakeOrb()
      const logs: string[] = []
      const finish: Array<(v: string) => void> = []
      const spoken: string[] = []
      let news!: (line: string) => void
      let made!: FakeGemini
      const s = new LiveSession(orb, {
        agent: "pm", gemini: { apiKey: "k", model: GEMINI_LIVE_DUPLEX_MODEL },
        ask: () => new Promise<string>((r) => { finish.push(r) }),
        usage: { record: () => {} } as any, log: (l) => logs.push(l), ws: () => (made = new FakeGemini()),
        otherRuns: (hear) => { news = hear; return () => {} },
        speakFallback: async (text, onPcm) => {
          spoken.push(text)
          if (speak) return speak(onPcm)
          onPcm(Buffer.alloc(playsMs * MS, FALLBACK))
        },
      })
      expect(await s.start()).toBe(true)
      const says = (source: "user" | "model", text: string) =>
        made.emit({ event_type: "output.transcript.delta", source, transcription_type: "final", text })
      const audio = () => made.emit({ event_type: "output.audio.append", data: Buffer.alloc(100 * MS, GEMINI).toString("base64") })
      const flushes = () => orb.events.filter((e) => e.type === "flush").length
      says("user", "Close that todo window please.")
      audio()
      await vi.advanceTimersByTimeAsync(400)
      finish[0]!("Todo window closed.")
      for (let i = 0; i < 200 && !spoken.length; i++) await vi.advanceTimersByTimeAsync(100)
      expect(spoken).toEqual(["Todo window closed."])
      return { s, orb, made, logs, news, says, audio, flushes }
    }

    it("a long answer sent faster than it plays keeps Gemini silent until it has played out", async () => {
      const t = await speaking(10_000)
      const gemini = from(t.orb, GEMINI), flushes = t.flushes()
      // Gemini goes on all the while, as in live-03b3ee52, and past the end.
      for (let i = 0; i < 27; i++) {
        t.says("model", i % 5 ? "and the board looks good. " : "Still working on that move. ")
        t.audio()
        await vi.advanceTimersByTimeAsync(400)
      }
      expect(from(t.orb, GEMINI)).toBe(gemini)
      expect(t.flushes()).toBe(flushes) // the fallback itself was not cut
      // Its next line, after a pause, is heard.
      await vi.advanceTimersByTimeAsync(1_000)
      t.says("model", "What should I do next?")
      t.audio()
      expect(from(t.orb, GEMINI)).toBe(gemini + 1)
      t.s.stop("close_requested")
      // Words nobody heard are not in the record.
      expect(t.logs.join("\n")).not.toContain("the board looks good")
      expect(t.logs.join("\n")).toContain("What should I do next?")
    })

    it("a stale \"still working\" after the fallback is not heard, and a real line after it is", async () => {
      const t = await speaking(1_000)
      await vi.advanceTimersByTimeAsync(3_000)
      const gemini = from(t.orb, GEMINI)
      t.says("model", "Still working on that window")
      t.audio()
      t.says("model", " for you.")
      t.audio()
      expect(from(t.orb, GEMINI)).toBe(gemini)
      await vi.advanceTimersByTimeAsync(1_000)
      t.says("model", "Anything else?")
      t.audio()
      expect(from(t.orb, GEMINI)).toBe(gemini + 1)
      t.s.stop("close_requested")
    })

    it("Gemini gets no new answer to speak while it is silenced, and gets it right after", async () => {
      const t = await speaking(5_000)
      t.made.emit({ event_type: "function_call", call_id: "n2", name: "task_news", arguments: {} })
      await vi.advanceTimersByTimeAsync(500)
      t.news("Notes is open.")
      await vi.advanceTimersByTimeAsync(3_000)
      expect(t.made.results("n2")).toEqual([])
      await vi.advanceTimersByTimeAsync(2_000)
      expect(t.made.results("n2").join()).toContain("Notes is open.")
      t.s.stop("close_requested")
    })

    it("tells Gemini on its next task_news call that the answer was already spoken", async () => {
      const t = await speaking(1_000)
      await vi.advanceTimersByTimeAsync(1_500)
      t.made.emit({ event_type: "function_call", call_id: "n1", name: "task_news", arguments: {} })
      await vi.advanceTimersByTimeAsync(15_000)
      expect(t.made.results("n1").join()).toContain("already heard this answer")
      expect(t.made.results("n1").join()).toContain("Todo window closed.")
      t.made.emit({ event_type: "function_call", call_id: "n2", name: "task_news", arguments: {} })
      await vi.advanceTimersByTimeAsync(15_000)
      expect(t.made.results("n2")).toEqual(["Nothing new yet."])
      t.s.stop("close_requested")
    })

    for (const [how, type, text] of [["\"Stop\"", "final", "Stop."], ["speaking over it", "interim", "Wait"]] as const) {
      it(`${how} silences the fallback once sent but still playing, and lets Gemini answer`, async () => {
        const t = await speaking(10_000)
        await vi.advanceTimersByTimeAsync(2_000)
        const gemini = from(t.orb, GEMINI), flushes = t.flushes()
        t.made.emit({ event_type: "output.transcript.delta", source: "user", transcription_type: type, text })
        expect(t.flushes()).toBeGreaterThan(flushes)
        t.audio()
        expect(from(t.orb, GEMINI)).toBe(gemini + 1)
        t.s.stop("close_requested")
      })
    }

    it("a fallback that fails, or never makes a sound, does not leave Gemini silenced", async () => {
      for (const speak of [() => Promise.reject(new Error("no voice")), () => new Promise<void>(() => {})]) {
        const t = await speaking(0, speak)
        await vi.advanceTimersByTimeAsync(11_000)
        const gemini = from(t.orb, GEMINI)
        t.says("model", "Anything else?")
        t.audio()
        expect(from(t.orb, GEMINI)).toBe(gemini + 1)
        expect(t.logs.join("\n")).toContain("missed-cue fallback speech failed")
        t.s.stop("close_requested")
      }
    })
  })

  it("newsText preserves order for taskless commentary and puts newest first for distinct tasks", () => {
    expect(newsText([
      { text: "One needs review." },
      { text: "Build is green." },
    ])).toBe("One needs review. Build is green.")
    const multi = newsText([
      { text: "Old A", task: "guard-1" },
      { text: "Old B", task: "guard-2" },
      { text: "Newest C", task: "guard-3" },
    ])
    expect(multi.startsWith("Newest C (Newest result: tell the user this first.)")).toBe(true)
    expect(multi).toContain("Old A; Old B")
  })
})
