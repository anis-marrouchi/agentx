import { afterEach, describe, expect, it, vi } from "vitest"
import { mkdtempSync, rmSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { progressLine, progressLog, WAITING_STEP_MS, type WorkProgress } from "../src/voice/live/work-progress"
import { claimsAction, geminiInstructions } from "../src/voice/live/context"
import { TALK_MODEL_RULE } from "../src/voice/live/claude-voice"
import { GEMINI_LIVE_DUPLEX_MODEL } from "../src/voice/live/gemini-live"
import { LiveSession, type OrbSocket } from "../src/voice/live/session"
import { LiveUsageStore } from "../src/voice/live/usage-store"
import { claudeVoiceRuns, claudeVoiceWorkChat, liveSessionFactory, workAsStream } from "../src/daemon/voice-live-wiring"
import { daemonConfigSchema } from "../src/daemon/config"
import type { WsLike } from "../src/voice/live/qwen-live"

// #3524 (Anis 12-18: "the agent is saying things not true"): the talking
// voice states only what the background agent's steps confirmed. Gemini's
// hand-over runs in the agent's work chat, a queued one says so as a real
// step, and a claim with nothing behind it is flagged in the log.

const tick = () => new Promise((r) => setTimeout(r, 0))
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
async function until(cond: () => boolean, limit = 400): Promise<void> {
  for (let i = 0; i < limit && !cond(); i++) await tick()
  if (!cond()) throw new Error("condition not met")
}

class FakeOrb implements OrbSocket {
  out: Array<string | Buffer> = []
  send(d: string | Buffer) { this.out.push(d) }
  close() {}
  on() {}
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
const usage = () => { const d = mkdtempSync(join(tmpdir(), "cs-")); dirs.push(d); return new LiveUsageStore(join(d, "usage.jsonl")) }

const toolStart = { type: "stream_event", event: { type: "content_block_start", content_block: { type: "tool_use", id: "t1", name: "WebSearch" } } }

describe("the waiting step (#3524)", () => {
  it("work not started after WAITING_STEP_MS says so once, as a real step", async () => {
    vi.useFakeTimers()
    let go!: () => void
    const tasks: any[] = []
    const r = claudeVoiceRuns({
      registry: {
        execute: (task, _d, _t, onEvent) => { tasks.push(task); return new Promise((res) => { go = () => { onEvent?.(toolStart); res({ content: "Done." }) } }) },
        cancelChatTasks: () => 0,
      },
      append: () => "", owner: (c) => c, isQueued: () => false,
    })
    const got: WorkProgress[] = []
    const ac = new AbortController()
    const run = r.work!("a", "brief", undefined, undefined, (p) => got.push(p), ac.signal)
    await vi.advanceTimersByTimeAsync(WAITING_STEP_MS - 1)
    expect(got).toEqual([])
    await vi.advanceTimersByTimeAsync(1)
    expect(got).toEqual([{ kind: "waiting" }])
    go()
    expect(await run).toBe("Done.")
    await vi.advanceTimersByTimeAsync(WAITING_STEP_MS * 2)
    expect(got.filter((p) => p.kind === "waiting")).toHaveLength(1)
    // The talk's signal reaches the run, in the agent's work chat.
    expect(tasks[0].callerSignal).toBe(ac.signal)
    expect(tasks[0].context).toMatchObject(claudeVoiceWorkChat("a"))
  })

  it("work that starts at once never says it is waiting", async () => {
    vi.useFakeTimers()
    const r = claudeVoiceRuns({
      registry: { execute: async (_t, _d, _x, onEvent) => { onEvent?.(toolStart); await new Promise((res) => setTimeout(res, WAITING_STEP_MS * 2)); return { content: "Done." } }, cancelChatTasks: () => 0 },
      append: () => "", owner: (c) => c, isQueued: () => false,
    })
    const got: WorkProgress[] = []
    const run = r.work!("a", "brief", undefined, undefined, (p) => got.push(p))
    await vi.advanceTimersByTimeAsync(WAITING_STEP_MS * 3)
    await run
    expect(got.some((p) => p.kind === "waiting")).toBe(false)
  })

  it("reads as a plain line and logs without words", () => {
    // #3524 review: no claim of an earlier task, which the 5 s timer cannot know.
    expect(progressLine({ kind: "waiting" })).toBe("Not started yet.")
    expect(progressLog({ kind: "waiting" })).toBe("waiting for the agent, not started")
  })
})

describe("Gemini hands over to the agent's work run (#3524)", () => {
  it("workAsStream passes the steps, the signal, and a tool mark per step", async () => {
    const seen: any[] = []
    const work = async (...args: any[]) => { seen.push(args); args[2]?.("Searching the web"); args[4]?.({ kind: "step", doing: "Searching the web" }); return "Found." }
    const steps: WorkProgress[] = []
    let tools = 0
    const ac = new AbortController()
    const ask = workAsStream(work)
    expect(await ask("pm", "find it", { onText: () => {}, onTool: () => { tools++ }, onProgress: (p) => steps.push(p) }, ac.signal)).toBe("Found.")
    expect(seen[0][0]).toBe("pm")
    expect(seen[0][1]).toBe("find it")
    expect(seen[0][5]).toBe(ac.signal)
    expect(steps).toEqual([{ kind: "step", doing: "Searching the web" }])
    expect(tools).toBe(1)
  })

  it("a Gemini talk's hand-over runs as work, not as a turn in the talk chat", async () => {
    const cfg = daemonConfigSchema.parse({
      node: { id: "n", name: "n", defaultAgent: "pm" },
      agents: { pm: { name: "Pm", tier: "claude-code", workspace: "/tmp" } },
      voice: { jobs: { live: { provider: "gemini" } } },
    })
    const asked: string[] = [], worked: string[] = []
    const claude = {
      ask: async (_a: string, m: string) => { asked.push(m); return "from ask" },
      work: async (_a: string, m: string) => { worked.push(m); return "from work" },
      cancel: () => {},
    }
    let made!: FakeGemini
    const make = liveSessionFactory({ config: () => cfg, askUrl: "", usage: { record: () => {} } as any, log: () => {}, keyOf: () => "k", claude, ws: () => (made = new FakeGemini()) })
    const s = make(new FakeOrb(), { url: "/voice/live" }) as LiveSession
    expect(await s.start()).toBe(true)
    made.emit({ event_type: "function_call", call_id: "c1", name: "hand_over", arguments: { task: "open tldraw" } })
    await until(() => made.results("c1").length > 0)
    expect(worked).toHaveLength(1)
    expect(worked[0]).toContain("open tldraw")
    expect(asked).toHaveLength(0)
    expect(made.results("c1")[0].result).toContain("from work")
    s.stop("close_requested")
  })
})

describe("the voice says only confirmed steps (#3524)", () => {
  it("the Gemini rules forbid claims with nothing handed over; the Claude talk rule too", () => {
    const sys = geminiInstructions({ name: "Pm", persona: "" })
    expect(sys).toContain("Never say you are opening, checking or doing something unless you called hand_over for it")
    expect(sys).toContain("tell only the steps task_news gave you")
    expect(sys).not.toContain("say in a few natural words what you are doing")
    expect(TALK_MODEL_RULE).toContain("Say only what the work's own steps and answer have told you")
  })

  it("claimsAction finds the claims from the 12-18 talks, not plain answers", () => {
    expect(claimsAction("I'm pulling up the repo now.")).toBe(true)
    expect(claimsAction("I'm opening TL Draw right now. Still loading the canvas. Almost there.")).toBe(true)
    expect(claimsAction("Let me check that for you.")).toBe(true)
    expect(claimsAction("Two PRs wait for review.")).toBe(false)
    expect(claimsAction("Hi, good to hear you.")).toBe(false)
  })

  it("#3740: claimsAction finds any verb of doing, not plain talk", () => {
    for (const x of ["I'm adding the dome on top now.", "I’m now drawing the base.", "I'll put a dome on top.", "Let me add that."]) expect(claimsAction(x), x).toBe(true)
    for (const x of ["I'm doing well, thanks.", "I'm listening.", "I'll be here.", "Let me know.", "I'm hoping it helps.", "I'm not sure."]) expect(claimsAction(x), x).toBe(false)
  })

  it("a turn that claims work with nothing handed over is flagged; one with a hand-over is not", async () => {
    const logs: string[] = []
    let made!: FakeGemini
    let finish: (a: string) => void = () => {}
    const s = new LiveSession(new FakeOrb(), {
      gemini: { apiKey: "k", model: GEMINI_LIVE_DUPLEX_MODEL }, agent: "pm-agent", usage: usage(), log: (l) => logs.push(l),
      ask: async () => "",
      askStream: () => new Promise((r) => { finish = r }),
      ws: () => (made = new FakeGemini()),
    })
    expect(await s.start()).toBe(true)
    // Turn 1: "open up tldraw", the voice claims it, nothing handed over.
    made.emit({ event_type: "output.transcript.delta", source: "user", transcription_type: "final", text: "open up tldraw" })
    made.emit({ event_type: "output.transcript.delta", source: "model", transcription_type: "final", text: "I'm opening TL Draw right now." })
    // Turn 2: handed over, the same words are true.
    made.emit({ event_type: "output.transcript.delta", source: "user", transcription_type: "final", text: "check the repo" })
    made.emit({ event_type: "function_call", call_id: "c1", name: "hand_over", arguments: { task: "check the repo" } })
    made.emit({ event_type: "output.transcript.delta", source: "model", transcription_type: "final", text: "I'm checking the repo." })
    made.emit({ event_type: "output.transcript.delta", source: "user", transcription_type: "final", text: "thanks" })
    await wait(10)
    finish("Clean.")
    await wait(10)
    s.stop("close_requested")
    const text = logs.join("\n")
    expect(text).toMatch(/turn 1: heard "open up tldraw", said "I'm opening TL Draw right now\.", 0 handed over/)
    expect(text).toContain("turn 1: unconfirmed claim")
    expect(text).toMatch(/turn 2: heard "check the repo", said "I'm checking the repo\.", 1 handed over/)
    expect(text).not.toContain("turn 2: unconfirmed claim")
  })
})
