import { afterEach, describe, expect, it, vi } from "vitest"
import { asksWhatRuns, runLines, runsSaid, RUNS_SAID, type AgentRuns } from "../src/voice/live/running"
import { asksAboutRun, LiveSession, runMeant, WAITING_PREFIX, type OrbSocket } from "../src/voice/live/session"
import { GEMINI_LIVE_DUPLEX_MODEL } from "../src/voice/live/gemini-live"
import { WAITING_STEP_MS, type WorkProgress } from "../src/voice/live/work-progress"
import { claudeVoiceRuns, claudeVoiceWorkChat } from "../src/daemon/voice-live-wiring"
import type { WsLike } from "../src/voice/live/qwen-live"

// #3767 (Anis 12-23: "the conversation always comes first"): work asked for
// in a talk starts beside the agent's other runs, and what the voice says of
// the runs comes from the daemon. The two talks replayed:
// voice-conversation-first-replay-3767.test.ts.

afterEach(() => { vi.useRealTimers() })

const NOW = Date.UTC(2026, 11, 23, 7, 0)
const run = (message: string, minutes: number, over: Partial<AgentRuns["runningTasks"][number]> = {}) =>
  ({ message, messagePreview: message, channel: "a2a", chatId: "a2a:x", startedAt: new Date(NOW - minutes * 60_000), ...over })
const agentOf = (id: string, name: string, ...runningTasks: AgentRuns["runningTasks"][number][]): AgentRuns => ({ id, name, runningTasks })

describe("the run list, in words", () => {
  it("names each run, whose it is and for how long, oldest first; the talk's own turns are left out", () => {
    const agents = [
      agentOf("coder", "Coder", run("Review the open pull requests", 6), run("what is running?", 0, { channel: "voice", chatId: "voice:coder" })),
      agentOf("ops", "Ops", run("Check the backups", 125, { channel: "voice", chatId: "voice-work:ops" })),
    ]
    const said = runsSaid(agents, NOW)
    expect(said).toMatch(/^2 jobs are running\. Ops: .*Check the backups.*running for 2 hours 5 minutes.* Coder: .*Review the open pull requests.*running for 6 minutes/)
    expect(said).not.toContain("what is running")
    expect(runLines(agents, NOW, "coder")).toHaveLength(1)
  })

  it("says so when nothing runs, and counts what it does not name", () => {
    expect(runsSaid([agentOf("coder", "Coder")], NOW)).toBe("Nothing is running right now.")
    const many = Array.from({ length: RUNS_SAID + 2 }, (_, i) => run(`Job ${i}`, i + 1))
    expect(runsSaid([agentOf("coder", "Coder", ...many)], NOW)).toMatch(/And 2 more\.$/)
  })

  it.each([
    "What is running?", "what's running right now", "Which agents are running?", "Is anything running?", "Are there any jobs still running?",
    "Check if there are any agents or jobs currently running in the background on the system or AgentX daemon, and report what is running.",
  ])("takes %j as a question about the runs", (w) => { expect(asksWhatRuns(w)).toBe(true) })

  it.each([
    "Make sure the agent is running the tests", "Which pipelines are running on GitLab?", "Is the staging server running?",
    "Stop the jobs that are running", "Why is the agent running so slowly?", "Did you get my request?",
  ])("leaves %j to the agent", (w) => { expect(asksWhatRuns(w)).toBe(false) })

  it("\"where we stand\" asks about the running work", () => {
    expect(asksAboutRun("So what we are now, where we stand now.")).toBe(true)
    expect(asksAboutRun("Where is the invoice for the client?")).toBe(false)
  })
})

describe("each hand-over takes a free lane", () => {
  const setup = (over: Record<string, unknown> = {}) => {
    const tasks: any[] = []
    const ends: Array<() => void> = []
    const r = claudeVoiceRuns({
      registry: {
        execute: (task: any) => { tasks.push(task); return new Promise((res) => ends.push(() => res({ content: "ok" }))) },
        cancelChatTasks: () => 0,
        ...over,
      },
      append: () => "", owner: (c) => c, isQueued: () => false,
    })
    return { r, tasks, ends }
  }
  const LANE = claudeVoiceWorkChat("coder").chatId

  it("side by side in #2, #3; a lane is free again once its run ends", async () => {
    const { r, tasks, ends } = setup()
    const chats: string[] = []
    const go = (m: string) => r.work!("coder", m, undefined, undefined, undefined, undefined, undefined, undefined, (c) => chats.push(c))
    const one = go("one")
    void go("two")
    expect(tasks.map((t) => t.context.chatId)).toEqual([LANE, `${LANE}#2`])
    expect(chats).toEqual([LANE, `${LANE}#2`])
    expect(tasks.every((t) => t.voiceWork === true && !t.extraSlot)).toBe(true)
    ends[0]()
    await one
    void go("three")
    expect(tasks[2].context.chatId).toBe(LANE)
  })

  it("passes a chat another run already works in, and tells the run what else goes", () => {
    const review = { ...run("Review the open pull requests", 6), startedAt: new Date(Date.now() - 6 * 60_000) }
    const { r, tasks } = setup({
      isChatBusy: (_a: string, _c: string, chatId: string) => chatId === LANE,
      list: () => [agentOf("coder", "Coder", review), agentOf("ops", "Ops", run("Check the backups", 1))],
    })
    void r.work!("coder", "what version are we in?")
    expect(tasks[0].context.chatId).toBe(`${LANE}#2`)
    expect(tasks[0].message).toMatch(/^what version are we in\?\n\n\[Note from the voice session/)
    expect(tasks[0].message).toContain("Review the open pull requests")
    expect(tasks[0].message).toContain("use your own git worktree")
    expect(tasks[0].message).not.toContain("Check the backups")
  })

  it("Qwen's streamed hand-over takes one too; a Claude voice talk turn keeps the talk's chat", () => {
    const { r, tasks } = setup({ isChatBusy: (_a: string, _c: string, chatId: string) => chatId === LANE })
    const on = { onText: () => {}, onTool: () => {} }
    void r.ask("coder", "look", on, new AbortController().signal, { lane: true })
    void r.ask("coder", "hi", on, new AbortController().signal)
    expect(tasks.map((t) => t.context.chatId)).toEqual([`${LANE}#2`, "voice:coder"])
  })

  it("held by the machine: the reason is said once, not the bare waiting line", async () => {
    vi.useFakeTimers()
    const { r, tasks } = setup()
    const got: WorkProgress[] = []
    void r.work!("coder", "look", undefined, undefined, (p) => got.push(p))
    expect(tasks[0].heldNoticeMs).toBeLessThan(WAITING_STEP_MS)
    tasks[0].onHeld({ blockedBy: ["memory: 2% free"] })
    await vi.advanceTimersByTimeAsync(WAITING_STEP_MS * 2)
    expect(got).toEqual([{ kind: "waiting", behind: "the machine that runs me is short of free memory" }])
  })

  it("held behind a run: that job is named", () => {
    const { r, tasks } = setup({ list: () => [agentOf("coder", "Coder", run("Review the open pull requests", 6))] })
    const got: any[] = []
    void r.work!("coder", "look", undefined, undefined, (p) => got.push(p))
    tasks[0].onHeld({ blockedBy: ["agent busy (1/1)"] })
    expect(got[0].behind).toContain("Review the open pull requests")
  })
})

describe("in the talk", () => {
  class FakeOrb implements OrbSocket { send() {} close() {} on() {} }
  class FakeEngine implements WsLike {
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
      if (ev.type === "session.update") this.emit({ type: "session.updated", session: ev.session })
    }
    close() { if (this.readyState === 3) return; this.readyState = 3; queueMicrotask(() => this.onclose?.({ code: 1000, reason: "" })) }
    emit(ev: unknown) { this.onmessage?.({ data: JSON.stringify(ev) }) }
  }
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

  it("Qwen is told that work waits and behind what, never as its result", async () => {
    let made!: FakeEngine
    const s = new LiveSession(new FakeOrb(), {
      qwen: { apiKey: "k", workspace: "ws-1", region: "ap-southeast-1", model: "qwen-audio-3.1-live" },
      agent: "coder", usage: { record: () => {} } as any, log: () => {}, ask: async () => "",
      askStream: (_a, _m, on) => { on.onProgress?.({ kind: "waiting", behind: "the machine that runs me is short of free memory" }); return new Promise(() => {}) },
      ws: () => (made = new FakeEngine()),
    })
    expect(await s.start()).toBe(true)
    made.emit({ type: "session.delegation.created", delegation_id: "d1", summary: "Check the version" })
    await wait(30)
    const sent = JSON.stringify(made.sent)
    expect(sent).toContain(JSON.stringify(WAITING_PREFIX).slice(1, -1) + "Not started yet: the machine that runs me is short of free memory.")
    s.stop("close_requested")
  })

  it("a message for the running work goes to the job it is about, else to the newest", async () => {
    const jobs = [{ asked: "Review the open pull requests" }, { asked: "Resize the desktop window" }]
    const about = (j: { asked: string }) => j.asked
    expect(runMeant(jobs, about, "Skip the draft pull requests in the review")).toBe(jobs[0])
    expect(runMeant(jobs, about, "Never mind the colours")).toBe(jobs[1])
    expect(runMeant([], about, "x")).toBeUndefined()

    let made!: FakeEngine
    const told: Array<string | undefined> = []
    let n = 0
    const s = new LiveSession(new FakeOrb(), {
      gemini: { apiKey: "k", model: GEMINI_LIVE_DUPLEX_MODEL }, agent: "coder", usage: { record: () => {} } as any, log: () => {}, ask: async () => "",
      askStream: (_a, _m, on) => { on.onChat?.(`lane-${++n}`); return new Promise(() => {}) },
      tellRun: (_a, _m, chatId) => { told.push(chatId); return { taken: () => true, withdraw: () => {} } },
      ws: () => (made = new FakeEngine()),
    })
    expect(await s.start()).toBe(true)
    jobs.forEach((j, i) => made.emit({ event_type: "function_call", call_id: `c${i}`, name: "hand_over", arguments: { task: j.asked } }))
    await wait(20)
    made.emit({ event_type: "function_call", call_id: "t1", name: "tell_run", arguments: { message: "Skip the draft pull requests in the review" } })
    await wait(20)
    expect(told).toEqual(["lane-1"])
    s.stop("close_requested")
  })
})
