import { afterEach, describe, expect, it, vi } from "vitest"
import { mkdtempSync, rmSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { ProgressFeed, progressLine, progressLog, safeResult, SAFE_RESULT_MAX, withoutPaths, type WorkProgress } from "../src/voice/live/work-progress"
import { GeminiLive, GEMINI_LIVE_DUPLEX_MODEL, GEMINI_TOOL_RULES } from "../src/voice/live/gemini-live"
import { LiveSession, type OrbSocket } from "../src/voice/live/session"
import { ClaudeVoiceSession, type ClaudeVoiceDeps } from "../src/voice/live/claude-voice"
import { LiveUsageStore } from "../src/voice/live/usage-store"
import { claudeVoiceRuns } from "../src/daemon/voice-live-wiring"
import type { WsLike } from "../src/voice/live/qwen-live"

/** A task_news answer without the time each update opens with (#3565). */
const untimed = (s: unknown) => String(s ?? "").replace(/\[\d\d:\d\d:\d\d\] /g, "")

// #3476 (Anis 12-17: "the stream of the agent response while it's acting"):
// handed-over work streams each step to the live voice as it lands, on
// Gemini Live and on Claude voice mode.

const start = (id: string, name: string) => ({ type: "stream_event", event: { type: "content_block_start", content_block: { type: "tool_use", id, name } } })
const snapshot = (id: string, name: string, input: Record<string, unknown> = {}) => ({ type: "assistant", message: { content: [{ type: "tool_use", id, name, input }] } })
const result = (id: string, isError = false) => ({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, is_error: isError, content: "secret /Users/x/.env" }] } })

const tick = () => new Promise((r) => setTimeout(r, 0))
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
async function until(cond: () => boolean, limit = 400): Promise<void> {
  for (let i = 0; i < limit && !cond(); i++) await tick()
  if (!cond()) throw new Error("condition not met")
}

class FakeOrb implements OrbSocket {
  out: Array<string | Buffer> = []
  private handlers: Record<string, Function[]> = {}
  send(d: string | Buffer) { this.out.push(d) }
  close() {}
  on(event: string, fn: Function) { (this.handlers[event] ??= []).push(fn) }
  mic(data: Buffer) { for (const f of this.handlers.message ?? []) f(data, true) }
  get events(): any[] { return this.out.filter((x) => typeof x === "string").map((x) => JSON.parse(x as string)) }
}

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
  close() { if (this.readyState === 3) return; this.readyState = 3; queueMicrotask(() => this.onclose?.({ code: 1000, reason: "" })) }
  emit(ev: unknown) { this.onmessage?.({ data: JSON.stringify(ev) }) }
  results(callId: string) { return this.sent.filter((e) => e.event_type === "function_result" && e.call_id === callId) }
}

let dirs: string[] = []
afterEach(() => { vi.useRealTimers(); for (const d of dirs) rmSync(d, { recursive: true, force: true }); dirs = [] })
const usage = () => { const d = mkdtempSync(join(tmpdir(), "wp-")); dirs.push(d); return new LiveUsageStore(join(d, "usage.jsonl")) }

describe("ProgressFeed", () => {
  it("gives each step once, its end, and the text written before it; never a tool's input or output", () => {
    const got: WorkProgress[] = []
    const f = new ProgressFeed((p) => got.push(p))
    f.delta("Opening the game ")
    f.delta("now.")
    f.event(start("t1", "mcp__agentx__agentx_computer"))
    f.event(snapshot("t1", "mcp__agentx__agentx_computer", { url: "https://secret.example/key=abc" }))
    f.event(result("t1"))
    f.event(start("t2", "WebFetch"))
    f.event(result("t2", true))
    // A sub-agent's steps are its own.
    f.event({ ...start("t3", "Bash"), parent_tool_use_id: "t9" })
    // The text after the last call is the answer: not a step.
    f.delta("The game is open.")
    expect(got).toEqual([
      { kind: "text", text: "Opening the game now." },
      { kind: "step", doing: "Working on it" },
      { kind: "done", doing: "Working on it", failed: false },
      { kind: "step", doing: "Reading a web page" },
      { kind: "done", doing: "Reading a web page", failed: true },
    ])
    expect(JSON.stringify(got)).not.toMatch(/secret|key=|\.env/)
  })

  it("a finished screen action says its own safe summary; a path, command, id or link in it is never said (#2838 kept)", () => {
    const screen = "mcp__agentx__agentx_computer"
    const done = (id: string, content: unknown, isError = false) => ({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, is_error: isError, content }] } })
    const got: WorkProgress[] = []
    const f = new ProgressFeed((p) => got.push(p))
    const run = (id: string, tool: string, content: unknown, isError = false) => {
      f.event(snapshot(id, tool))
      f.event(done(id, content, isError))
    }
    run("a", screen, [{ type: "text", text: 'Clicked "New game" (find 40 ms, click 12 ms).' }])
    run("b", screen, "Pressed left.")
    run("c", screen, 'Opened https://secret.example/login.')
    run("d", screen, 'Clicked "/Users/x/.env".')
    run("e", screen, 'Clicked "rm -rf $HOME; echo".')
    run("f", screen, 'Clicked "sess_9f8e7d6c5b4a".')
    run("g", screen, 'Typed into "Password".')
    run("h", screen, "Screenshot of the window at 0,0 800x600:\n/tmp/shot.png\nOpen it with your Read tool.")
    run("i", screen, 'Clicked "Save" (click 12 ms).', true)
    run("j", "Bash", "Clicked done")
    const said = got.filter((p) => p.kind === "done").map((p) => (p as any).said)
    expect(said).toEqual(["Clicked New game", "Pressed left", undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined])
    const lines = got.filter((p) => p.kind === "done").map(progressLine)
    expect(lines.slice(0, 3)).toEqual(["Clicked New game.", "Pressed left.", "Working on it: done."])
    expect(lines[8]).toBe("Working on it did not work.")
    expect(lines.join(" ")).not.toMatch(/secret|\.env|rm -rf|sess_|Password|shot\.png|Save/)
    expect(safeResult(screen, 'Scrolled down over "Board".')).toBe("Scrolled down over Board")
    expect(safeResult(screen, "Clicked " + "x".repeat(SAFE_RESULT_MAX))).toBeNull()
  })

  it("the agent's own words lose the paths and links it wrote, not its plain words", () => {
    const cases: Array<[string, string]> = [
      ["Reading /Users/anis/.env now.", "Reading a file now."],
      ["Saved to ~/Desktop/notes.md.", "Saved to a file."],
      ["Opening ./scripts/run.sh", "Opening a file"],
      ["Looking in src/voice/live for it.", "Looking in a file for it."],
      ["Editing app/page.tsx next.", "Editing a file next."],
      ["See https://x.example/a?b=1 for it.", "See a link for it."],
      ["Yes and/or no, 3/4 done.", "Yes and/or no, 3/4 done."],
    ]
    for (const [text, said] of cases) expect(withoutPaths(text)).toBe(said)
    const got: WorkProgress[] = []
    const f = new ProgressFeed((p) => got.push(p))
    f.delta("Checking /etc/hosts first.")
    f.event(start("t1", "Read"))
    expect(got[0]).toEqual({ kind: "text", text: "Checking a file first." })
  })

  it("a skill's step waits for its name; the lines read as plain words", () => {
    const got: WorkProgress[] = []
    const f = new ProgressFeed((p) => got.push(p))
    f.event(start("s1", "Skill"))
    f.event(snapshot("s1", "Skill", { skill: "web-research" }))
    expect(got).toEqual([{ kind: "step", doing: "Using the web-research skill" }])
    expect(progressLine(got[0])).toBe("Using the web-research skill.")
    expect(progressLine({ kind: "done", doing: "Reading a web page", failed: true })).toBe("Reading a web page did not work.")
  })
})

describe("Gemini Live hears each step at once (#3476)", () => {
  it("a step answers a waiting task_news call at once; older steps are summed up, never dropped (#3510)", async () => {
    let made!: FakeGemini
    const g = new GeminiLive({ apiKey: "k", model: GEMINI_LIVE_DUPLEX_MODEL }, {}, () => (made = new FakeGemini()))
    await g.open()
    made.emit({ event_type: "function_call", call_id: "n1", name: "task_news", arguments: {} })
    g.sendProgress("Reading a web page.")
    expect(made.results("n1")[0]).toMatchObject({ name: "task_news" })
    expect(untimed(made.results("n1")[0].result)).toBe("Reading a web page.")
    for (let i = 1; i <= 9; i++) g.sendProgress(`Step ${i}.`)
    g.sendCommentary("More of the answer.")
    made.emit({ event_type: "function_call", call_id: "n2", name: "task_news", arguments: {} })
    expect(untimed(made.results("n2")[0].result)).toBe("Earlier steps: Step 1; Step 2; Step 3. Step 4. Step 5. Step 6. Step 7. Step 8. Step 9. More of the answer.")
    expect(GEMINI_TOOL_RULES).toMatch(/keep calling task_news/)
    g.close()
  })

  it("steps reach Gemini while it is still talking, not held for the floor, and each is logged with its time", async () => {
    let made!: FakeGemini
    const logs: string[] = []
    let finish: (a: string) => void = () => {}
    let on!: { onProgress?: (p: WorkProgress) => void }
    const s = new LiveSession(new FakeOrb(), {
      gemini: { apiKey: "k", model: GEMINI_LIVE_DUPLEX_MODEL }, agent: "pm-agent", usage: usage(), log: (l) => logs.push(l),
      ask: async () => "",
      askStream: (_a, _m, o) => { on = o; return new Promise((r) => { finish = r }) },
      ws: () => (made = new FakeGemini()),
    })
    expect(await s.start()).toBe(true)
    made.emit({ event_type: "function_call", call_id: "c1", name: "hand_over", arguments: { task: "open 2048" } })
    await until(() => !!on)
    expect(on.onProgress).toBeTypeOf("function")
    // 10 s of the voice's speech is queued: a result part would wait for it.
    made.emit({ event_type: "output.audio.append", data: Buffer.alloc(480_000).toString("base64") })
    made.emit({ event_type: "function_call", call_id: "n1", name: "task_news", arguments: {} })
    on.onProgress!({ kind: "step", doing: "Using the browser" })
    expect(untimed(made.results("n1")[0]?.result)).toBe("Using the browser.")
    // A finished screen action's safe result reaches Gemini as its line.
    on.onProgress!({ kind: "done", doing: "Using the screen", failed: false, said: "Clicked New game" })
    made.emit({ event_type: "function_call", call_id: "n2", name: "task_news", arguments: {} })
    expect(untimed(made.results("n2")[0]?.result)).toBe("Clicked New game.")
    expect(logs.some((l) => /task c1 step \+\d+ms: start "Using the browser"/.test(l))).toBe(true)
    // A step that went fine is logged, not sent; a failed one is sent.
    made.emit({ event_type: "function_call", call_id: "n3", name: "task_news", arguments: {} })
    on.onProgress!({ kind: "done", doing: "Using the browser", failed: false })
    expect(made.results("n3")).toHaveLength(0)
    expect(logs.some((l) => /task c1 step \+\d+ms: done "Using the browser"/.test(l))).toBe(true)
    on.onProgress!({ kind: "done", doing: "Reading a web page", failed: true })
    expect(untimed(made.results("n3")[0]?.result)).toBe("Reading a web page did not work.")
    finish("The game is open.")
    await wait(10)
    s.stop("close_requested")
  })

  it("#3510: the person speaks mid-stream: steps and the answer wait until the voice answered them, then all go", async () => {
    let made!: FakeGemini
    const logs: string[] = []
    let t = 1_000
    let finish: (a: string) => void = () => {}
    let on!: { onProgress?: (p: WorkProgress) => void }
    const s = new LiveSession(new FakeOrb(), {
      gemini: { apiKey: "k", model: GEMINI_LIVE_DUPLEX_MODEL }, agent: "pm-agent", usage: usage(), log: (l) => logs.push(l),
      ask: async () => "",
      askStream: (_a, _m, o) => { on = o; return new Promise((r) => { finish = r }) },
      ws: () => (made = new FakeGemini()), now: () => t,
    })
    expect(await s.start()).toBe(true)
    made.emit({ event_type: "function_call", call_id: "c1", name: "hand_over", arguments: { task: "fix the build" } })
    await until(() => !!on)
    // The hold ends on a timer, not a poll (#3590): time moves on the clock and the timers together.
    vi.useFakeTimers()
    const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms)
    made.emit({ event_type: "function_call", call_id: "n1", name: "task_news", arguments: {} })
    // The person cuts in: the voice hears them first, nothing reaches it.
    made.emit({ event_type: "output.transcript.delta", source: "user", transcription_type: "interim", text: "wait, what" })
    on.onProgress!({ kind: "step", doing: "Running a command" })
    on.onProgress!({ kind: "step", doing: "Reading a file" })
    on.onProgress!({ kind: "done", doing: "Running a command", failed: true })
    finish("The build is green.")
    await wait(150)
    expect(made.results("n1")).toHaveLength(0)
    expect(made.results("c1")).toHaveLength(0)
    // Quiet now, but the voice has not answered yet: still held.
    t += 1_000
    await wait(1_000)
    expect(made.results("n1")).toHaveLength(0)
    // The voice answers the person, then stops.
    made.emit({ event_type: "output.audio.append", data: Buffer.alloc(48 * 300).toString("base64") })
    await wait(150)
    expect(made.results("c1")).toHaveLength(0)
    t += 1_000
    await wait(1_000)
    // The held updates go: the task's newest step as news (the older ones are
    // stale by now, live-25cfd3e1), the answer as its call's result.
    expect(untimed(made.results("n1")[0]?.result)).toBe("Running a command did not work.")
    expect(made.results("c1")[0]?.result).toContain("The build is green.")
    expect(logs.some((l) => /held 1 step\(s\) and 1 other update\(s\) \d+ms while the person spoke \(answered \d+ms after the last words\), now sent; 2 older step\(s\) dropped/.test(l))).toBe(true)
    s.stop("close_requested")
    vi.useRealTimers()
  })

  it("#3570: a question about the run gets what was held as the question ends, before the voice answers it", async () => {
    let made!: FakeGemini
    const logs: string[] = []
    let finish: (a: string) => void = () => {}
    let on!: { onProgress?: (p: WorkProgress) => void }
    const s = new LiveSession(new FakeOrb(), {
      gemini: { apiKey: "k", model: GEMINI_LIVE_DUPLEX_MODEL }, agent: "pm-agent", usage: usage(), log: (l) => logs.push(l),
      ask: async () => "",
      askStream: (_a, _m, o) => { on = o; return new Promise((r) => { finish = r }) },
      ws: () => (made = new FakeGemini()), now: () => 1_000,
    })
    expect(await s.start()).toBe(true)
    made.emit({ event_type: "function_call", call_id: "c1", name: "hand_over", arguments: { task: "look up the closed issues" } })
    await until(() => !!on)
    on.onProgress!({ kind: "step", doing: "Running a command" })
    made.emit({ event_type: "function_call", call_id: "n1", name: "task_news", arguments: {} })
    expect(untimed(made.results("n1")[0]?.result)).toBe("Running a command.")
    // The talk of live-3bd1068f: the step ends and the answer comes while the person asks.
    const say = (text: string) => made.emit({ event_type: "output.transcript.delta", source: "user", transcription_type: "final", text })
    say("Quick question while it works: what is the run doing right now,")
    made.emit({ event_type: "function_call", call_id: "n2", name: "task_news", arguments: {} })
    on.onProgress!({ kind: "done", doing: "Running a command", failed: false, found: "5 issues closed" })
    finish("Five issues were closed.")
    await wait(50)
    expect(made.results("n2")).toHaveLength(0)
    expect(made.results("c1")).toHaveLength(0)
    say(" which step is it on?")
    // No voice audio yet: the latest step and the answer are there for it.
    expect(untimed(made.results("n2")[0]?.result)).toBe("Running a command returned: 5 issues closed")
    expect(made.results("c1")[0]?.result).toContain("Five issues were closed.")
    expect(logs.some((l) => /held 1 step\(s\) and 1 other update\(s\) \d+ms while the person spoke \(the person asked about the run\), now sent/.test(l))).toBe(true)
    s.stop("close_requested")
  })

  it("#3570: a question that is not about the run keeps the hold", async () => {
    let made!: FakeGemini
    let on!: { onProgress?: (p: WorkProgress) => void }
    const s = new LiveSession(new FakeOrb(), {
      gemini: { apiKey: "k", model: GEMINI_LIVE_DUPLEX_MODEL }, agent: "pm-agent", usage: usage(), log: () => {},
      ask: async () => "",
      askStream: (_a, _m, o) => { on = o; return new Promise(() => {}) },
      ws: () => (made = new FakeGemini()), now: () => 1_000,
    })
    expect(await s.start()).toBe(true)
    made.emit({ event_type: "function_call", call_id: "c1", name: "hand_over", arguments: { task: "fix the build" } })
    await until(() => !!on)
    made.emit({ event_type: "function_call", call_id: "n1", name: "task_news", arguments: {} })
    made.emit({ event_type: "output.transcript.delta", source: "user", transcription_type: "final", text: "What time is it in Tunis?" })
    on.onProgress!({ kind: "step", doing: "Running a command" })
    await wait(50)
    expect(made.results("n1")).toHaveLength(0)
    s.stop("close_requested")
  })

  it("#3510: a voice that never answers does not hold the news for long", async () => {
    let made!: FakeGemini
    let t = 1_000
    let on!: { onProgress?: (p: WorkProgress) => void }
    const s = new LiveSession(new FakeOrb(), {
      gemini: { apiKey: "k", model: GEMINI_LIVE_DUPLEX_MODEL }, agent: "pm-agent", usage: usage(), log: () => {},
      ask: async () => "",
      askStream: (_a, _m, o) => { on = o; return new Promise(() => {}) },
      ws: () => (made = new FakeGemini()), now: () => t,
    })
    expect(await s.start()).toBe(true)
    made.emit({ event_type: "function_call", call_id: "c1", name: "hand_over", arguments: { task: "fix the build" } })
    await until(() => !!on)
    vi.useFakeTimers()
    made.emit({ event_type: "function_call", call_id: "n1", name: "task_news", arguments: {} })
    made.emit({ event_type: "output.transcript.delta", source: "user", transcription_type: "final", text: "hello?" })
    on.onProgress!({ kind: "step", doing: "Running a command" })
    t += 8_001
    await vi.advanceTimersByTimeAsync(8_001)
    expect(untimed(made.results("n1")[0]?.result)).toBe("Running a command.")
    s.stop("close_requested")
    vi.useRealTimers()
  })

  it("#3510: the talk ends while a result is held: the answer reaches the owner another way, a relayed call rings instead", async () => {
    for (const how of ["stop", "drop"] as const) {
      let made!: FakeGemini
      let t = 1_000
      const delivered: string[] = []
      const relayed: boolean[] = []
      let finish: (a: string) => void = () => {}
      let on!: { onProgress?: (p: WorkProgress) => void }
      const s = new LiveSession(new FakeOrb(), {
        gemini: { apiKey: "k", model: GEMINI_LIVE_DUPLEX_MODEL }, agent: "pm-agent", usage: usage(), log: () => {},
        ask: async () => "",
        askStream: (_a, _m, o) => { on = o; return new Promise((r) => { finish = r }) },
        deliver: (_a, text) => delivered.push(text),
        ws: () => (made = new FakeGemini()), now: () => t, reconnects: 0, // a dropped line ends this talk; reconnecting is #3797's own test
      })
      expect(await s.start()).toBe(true)
      made.emit({ event_type: "function_call", call_id: "c1", name: "hand_over", arguments: { task: "fix the build" } })
      await until(() => !!on)
      // The person has the floor: the answer and a call from another run wait.
      made.emit({ event_type: "output.transcript.delta", source: "user", transcription_type: "interim", text: "wait, what" })
      finish("The build is green.")
      expect(s.relay("Another run wants you.", (said) => relayed.push(said))).toBe(true)
      await wait(150)
      expect(made.results("c1")).toHaveLength(0)
      expect(relayed).toEqual([])
      // The talk ends inside the hold: nothing held is lost.
      if (how === "stop") s.stop("close_requested")
      else made.close()
      await until(() => !s.open)
      expect(delivered, how).toEqual(["The build is green."])
      expect(relayed, how).toEqual([false])
    }
  })

  it("#3510: a cut-in drops audio still playing though it arrived earlier, so the turn does not wait it out", async () => {
    let made!: FakeGemini
    let t = 1_000
    const orb = new FakeOrb()
    const s = new LiveSession(orb, {
      gemini: { apiKey: "k", model: GEMINI_LIVE_DUPLEX_MODEL }, agent: "pm-agent", usage: usage(), log: () => {},
      ask: async () => "", ws: () => (made = new FakeGemini()), now: () => t,
    })
    expect(await s.start()).toBe(true)
    // 10 s of speech arrives at once, faster than it plays.
    made.emit({ event_type: "output.audio.append", data: Buffer.alloc(480_000).toString("base64") })
    t += 2_000
    made.emit({ event_type: "output.transcript.delta", source: "user", transcription_type: "interim", text: "stop" })
    expect(orb.events.filter((e) => e.type === "flush")).toHaveLength(1)
    expect((s as any).playsUntil).toBe(t)
    s.stop("close_requested")
  })

  it("Qwen gets no step stream: its first sentence already goes at once", async () => {
    const { QwenLive } = await import("../src/voice/live/qwen-live")
    expect("sendProgress" in QwenLive.prototype).toBe(false)
  })
})

describe("Claude voice says each step of handed-over work (#3476)", () => {
  const SPEECH = (): Buffer => {
    const b = Buffer.alloc(640)
    for (let i = 0; i < 320; i++) b.writeInt16LE(Math.round((i % 2 ? 1 : -1) * 0.2 * 32767), i * 2)
    return b
  }
  const quiet = (n: number) => Buffer.alloc(640 * (n / 20))
  const talk = (orb: FakeOrb) => orb.mic(Buffer.concat([quiet(200), ...Array.from({ length: 20 }, SPEECH), quiet(900)]))

  function session(over: Partial<ClaudeVoiceDeps>) {
    const orb = new FakeOrb()
    const said: string[] = []
    const logs: string[] = []
    const s = new ClaudeVoiceSession(orb, {
      agent: "pm-agent", talkModel: "claude-haiku-5-5",
      transcribe: async () => "open a 2048 game",
      ask: async (_a, _m, on) => { on.onText("On it. HANDOFF: open a 2048 game"); return "" },
      cancel: () => {},
      speak: async (text, _sig, onPcm) => { said.push(text); onPcm(Buffer.alloc(480)) },
      usage: usage(), log: (l) => logs.push(l), random: () => 0,
      endpointer: { endMs: 800 },
      // The answer still waits for the voice to be quiet (#3346).
      latePauseMs: 0,
      ...over,
    })
    return { s, orb, said, logs }
  }

  it("says the work's steps and text as they land, a failed step too, then the answer; a finished step is not said", async () => {
    let progress!: (p: WorkProgress) => void
    let finish: (a: string) => void = () => {}
    const { s, orb, said, logs } = session({
      work: (_a, _b, _step, _mark, onProgress) => { progress = onProgress!; return new Promise((r) => { finish = r }) },
    })
    await s.start()
    talk(orb)
    await until(() => said.length === 1 && !!progress)
    progress({ kind: "text", text: "Opening the game now." })
    await until(() => said.length === 2)
    progress({ kind: "step", doing: "Using the browser" })
    await until(() => said.length === 3)
    progress({ kind: "done", doing: "Using the browser", failed: false })
    progress({ kind: "step", doing: "Reading a web page" })
    await until(() => said.length === 4)
    progress({ kind: "done", doing: "Reading a web page", failed: true })
    await until(() => said.length === 5)
    finish("The game is open.")
    await until(() => said.length === 7)
    expect(said).toEqual(["On it.", "Opening the game now.", "Using the browser.", "Reading a web page.", "Reading a web page did not work.", "About what you asked earlier:", "The game is open."])
    expect(orb.events).toContainEqual({ type: "working", tasks: 1, doing: "Using the browser" })
    expect(logs.filter((l) => /turn \d+ work step \+\d+ ms: /.test(l))).toHaveLength(5)
    expect(logs.some((l) => /work step said \d+ ms after it landed/.test(l))).toBe(true)
    // The agent's own words are not logged, only their length.
    expect(logs.join("\n")).not.toContain("Opening the game now.")
  })

  it("#3597: \"stop\" cancels the handed-over work and its steps, says \"Stopped.\", and no failure line follows", async () => {
    let signal!: AbortSignal
    let heard = "open a 2048 game"
    const asked: string[] = []
    const { s, orb, said, logs } = session({
      transcribe: async () => heard,
      ask: async (_a, m, on) => { asked.push(m); on.onText("On it. HANDOFF: open a 2048 game"); return "" },
      instant: async () => null,
      work: (_a, _b, _step, _mark, _p, sig) => {
        signal = sig!
        return new Promise((_r, rej) => sig!.addEventListener("abort", () => rej(new Error("aborted"))))
      },
    })
    await s.start()
    talk(orb)
    await until(() => said.length === 1 && !!signal)
    heard = "Stop."
    talk(orb)
    await until(() => said.length === 2)
    expect(signal.aborted).toBe(true)
    expect(said).toEqual(["On it.", "Stopped."])
    expect(asked).toHaveLength(1)
    await wait(20)
    expect(said).toHaveLength(2)
    expect(logs.some((l) => /stop on the (pause|turn): 1 handed-over job\(s\) cancelled/.test(l))).toBe(true)
    expect(logs.some((l) => /handed-over work stopped by the person/.test(l))).toBe(true)
  })

  it("says a finished step's safe result; a finished step without one stays unsaid, and the log keeps only its length", async () => {
    let progress!: (p: WorkProgress) => void
    let finish: (a: string) => void = () => {}
    const { s, orb, said, logs } = session({
      work: (_a, _b, _step, _mark, onProgress) => { progress = onProgress!; return new Promise((r) => { finish = r }) },
    })
    await s.start()
    talk(orb)
    await until(() => said.length === 1 && !!progress)
    progress({ kind: "step", doing: "Using the screen" })
    await until(() => said.length === 2)
    progress({ kind: "done", doing: "Using the screen", failed: false, said: "Clicked New game" })
    await until(() => said.length === 3)
    progress({ kind: "step", doing: "Running a command" })
    await until(() => said.length === 4)
    progress({ kind: "done", doing: "Running a command", failed: false })
    finish("The game is open.")
    await until(() => said.length === 6)
    expect(said).toEqual(["On it.", "Using the screen.", "Clicked New game.", "Running a command.", "About what you asked earlier:", "The game is open."])
    expect(logs.some((l) => l.includes('done "Using the screen" (result 16 chars)'))).toBe(true)
    expect(logs.join("\n")).not.toContain("Clicked New game")
    expect(progressLog({ kind: "done", doing: "Running a command", failed: false })).toBe('done "Running a command"')
  })

  it("a newer step replaces one not said yet, so the voice never falls behind the work", async () => {
    let progress!: (p: WorkProgress) => void
    let finish: (a: string) => void = () => {}
    let release: () => void = () => {}
    const said: string[] = []
    const { s, orb } = session({
      speak: async (text, _sig, onPcm) => {
        said.push(text)
        onPcm(Buffer.alloc(480))
        // The first step's line plays a while.
        if (text === "Using the browser.") await new Promise<void>((r) => { release = r })
      },
      work: (_a, _b, _step, _mark, onProgress) => { progress = onProgress!; return new Promise((r) => { finish = r }) },
    })
    await s.start()
    talk(orb)
    await until(() => said.length === 1 && !!progress)
    progress({ kind: "step", doing: "Using the browser" })
    await until(() => said.length === 2)
    progress({ kind: "step", doing: "Reading a web page" })
    progress({ kind: "step", doing: "Searching the web" })
    release()
    await until(() => said.length === 3)
    finish("Done.")
    await until(() => said.length === 5)
    expect(said).toEqual(["On it.", "Using the browser.", "Searching the web.", "About what you asked earlier:", "Done."])
  })

  it("#3572: asks for step detail, says a step with what it acts on unless that is a command or pattern, and the next turn hears the last steps with what they found", async () => {
    let progress!: (p: WorkProgress) => void
    let finish: (a: string) => void = () => {}
    let detail: boolean | undefined
    let heard = "open a 2048 game"
    const asked: string[] = []
    const { s, orb, said } = session({
      transcribe: async () => heard,
      ask: async (_a, m, on) => { asked.push(m); on.onText(asked.length === 1 ? "On it. HANDOFF: open a 2048 game" : "It is running the tests."); return "" },
      work: (_a, _b, _step, _mark, onProgress, _sig, d) => { detail = d; progress = onProgress!; return new Promise((r) => { finish = r }) },
    })
    await s.start()
    talk(orb)
    await until(() => said.length === 1 && !!progress)
    expect(detail).toBe(true)
    progress({ kind: "step", doing: "Running a command", detail: "Run the tests" })
    await until(() => said.length === 2)
    progress({ kind: "done", doing: "Running a command", failed: false, detail: "Run the tests", found: "12 passed" })
    progress({ kind: "step", doing: "Searching files", detail: "for foo|bar" })
    await until(() => said.length === 3)
    expect(said.slice(1)).toEqual(["Running a command: Run the tests.", "Searching files."])
    heard = "what is it doing now"
    talk(orb)
    await until(() => asked.length === 2)
    expect(asked[1]).toMatch(/Its last steps: \(\d+ s\) Running a command: Run the tests\. \(\d+ s\) Running a command \(Run the tests\) returned: 12 passed \(\d+ s\) Searching files: for foo\|bar\./)
    finish("Done.")
  })

  it("#3572: the owner's other runs reach the next turn once, and the feed is dropped when the talk ends", async () => {
    let push!: (line: string) => void
    let unsubscribed = false
    const asked: string[] = []
    const { s, orb } = session({
      ask: async (_a, m, on) => { asked.push(m); on.onText("Fine."); return "" },
      otherRuns: (on) => { push = on; return () => { unsubscribed = true } },
    })
    await s.start()
    push("Nadia finished: the invoice is sent.")
    talk(orb)
    await until(() => asked.length === 1)
    expect(asked[0]).toContain("[News of the owner's other work since the last turn: Nadia finished: the invoice is sent.")
    await wait(20)
    talk(orb)
    await until(() => asked.length === 2)
    expect(asked[1]).not.toContain("News of the owner's other work")
    s.stop("close_requested")
    expect(unsubscribed).toBe(true)
  })

  it("#3572: a TELL line passes the message to the running work, unsaid, and the next turn hears that it was read", async () => {
    let finish: (a: string) => void = () => {}
    let heard = "check the deploy"
    const asked: string[] = []
    const told: Array<[string, string]> = []
    let taken = false
    let onTaken: () => void = () => {}
    const { s, orb, said } = session({
      transcribe: async () => heard,
      ask: async (_a, m, on) => {
        asked.push(m)
        on.onText(asked.length === 1 ? "On it.\nHANDOFF: About the deploy | Check the deploy" : asked.length === 2 ? "I will tell it.\nTELL: Also check the staging deploy." : "Fine.")
        return ""
      },
      work: () => new Promise((r) => { finish = r }),
      tellRun: (agent, message) => { told.push([agent, message]); return { taken: () => taken, withdraw: () => {}, onTaken: (fn) => { onTaken = fn; return () => {} } } },
    })
    await s.start()
    talk(orb)
    await until(() => said.length === 1)
    heard = "and staging too"
    talk(orb)
    await until(() => told.length === 1)
    expect(told[0]).toEqual(["pm-agent", "Also check the staging deploy."])
    await until(() => said.length === 2)
    expect(said.join(" ")).not.toContain("staging")
    taken = true
    onTaken()
    heard = "is it done"
    talk(orb)
    await until(() => asked.length === 3)
    expect(asked[2]).toContain("[The running work read your message; its answer comes with its next steps.]")
    finish("Done.")
  })

  it("#3572: a TELL the run never read is withdrawn when the run ends, and one with no work running is not passed", async () => {
    let finish: (a: string) => void = () => {}
    const asked: string[] = []
    let withdrawn = 0
    let passed = 0
    const { s, orb } = session({
      ask: async (_a, m, on) => {
        asked.push(m)
        on.onText(asked.length === 1 ? "On it.\nHANDOFF: About the deploy | Check the deploy" : asked.length === 2 ? "Sure.\nTELL: Skip staging." : asked.length === 3 ? "Ok." : "Ok.\nTELL: One more thing.")
        return ""
      },
      work: () => new Promise((r) => { finish = r }),
      tellRun: () => { passed++; return { taken: () => false, withdraw: () => { withdrawn++ } } },
    })
    await s.start()
    talk(orb)
    await until(() => asked.length === 1)
    await wait(20)
    talk(orb)
    await until(() => passed === 1)
    finish("Deployed.")
    await until(() => withdrawn === 1)
    await wait(20)
    talk(orb)
    await until(() => asked.length === 3)
    expect(asked[2]).toContain("[The work ended before it read your message.")
    await wait(20)
    talk(orb)
    await until(() => asked.length === 4)
    await wait(20)
    talk(orb)
    await until(() => asked.length === 5)
    expect(passed).toBe(1)
    expect(asked[4]).toContain("No work was running, so your message did not reach it: \"One more thing.\"")
  })

  it("the wiring feeds the work run's events and text to its steps", async () => {
    const r = claudeVoiceRuns({
      registry: {
        execute: async (_task, onDelta, _t, onEvent) => {
          onDelta?.("Let me look.")
          onEvent?.(start("t1", "WebSearch"))
          onEvent?.(snapshot("t1", "WebSearch", { query: "q" }))
          onEvent?.(result("t1"))
          onDelta?.("Found it.")
          return { content: "Found it." }
        },
        cancelChatTasks: () => 0,
      },
      append: () => "", owner: (c) => c, isQueued: () => false,
    })
    const got: WorkProgress[] = []
    expect(await r.work!("a", "brief", undefined, undefined, (p) => got.push(p))).toBe("Found it.")
    expect(got).toEqual([
      { kind: "text", text: "Let me look." },
      { kind: "step", doing: "Searching the web" },
      { kind: "done", doing: "Searching the web", failed: false },
    ])
    const fromAsk: WorkProgress[] = []
    await r.ask("a", "m", { onText: () => {}, onTool: () => {}, onProgress: (p) => fromAsk.push(p) }, new AbortController().signal)
    expect(fromAsk).toEqual(got)
  })
})
