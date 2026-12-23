import { describe, expect, it } from "vitest"
import { LiveSession, type OrbSocket } from "../src/voice/live/session"
import { GEMINI_LIVE_DUPLEX_MODEL } from "../src/voice/live/gemini-live"
import type { WsLike } from "../src/voice/live/qwen-live"
import { claudeVoiceRuns, workAsStream, type VoiceRunner } from "../src/daemon/voice-live-wiring"

// #3767: the two talks of 12-23 again, with the words as they were said.
// Gemini live-82b89596: a new question waited behind a long review until the
// talk ended, and "what is running?" got a made-up "Everything is idle".
// Qwen live-374d9656: the voice said the agent had it, and no run started.
// Only what the code before the fix also had is imported here, so this file
// runs on the old code too (and fails there).

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))

class FakeOrb implements OrbSocket {
  send() {}
  close() {}
  on() {}
}

/** Either engine's socket, driven by the test. */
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

const REVIEW = "Review the open pull requests one by one"
const LIST = "1 job is running. Coder: Review the open pull requests one by one, running for 6 minutes."

/** The agent as the daemon runs it: one run at a time in a chat, and a
 *  message to a busy chat waits for the run there (it is never read). */
function agent() {
  const started: Array<{ chatId: string; message: string }> = []
  const busy = new Set<string>()
  const registry: VoiceRunner = {
    isChatBusy: (_a: string, _c: string, chatId: string) => busy.has(chatId),
    cancelChatTasks: () => 0,
    execute: (task: any) => {
      const chatId = task.context.chatId as string
      if (busy.has(chatId)) return new Promise(() => {})
      busy.add(chatId)
      started.push({ chatId, message: task.message })
      if (task.message.startsWith(REVIEW)) return new Promise(() => {})
      return Promise.resolve({ content: "Found it." }).finally(() => { busy.delete(chatId) })
    },
  } as VoiceRunner
  const runs = claudeVoiceRuns({ registry, append: () => "", owner: (c) => c, isQueued: () => false })
  return { started, runs }
}

describe("Gemini talk live-82b89596 again (#3767)", () => {
  const talk = async () => {
    const a = agent()
    let made!: FakeEngine
    const s = new LiveSession(new FakeOrb(), {
      gemini: { apiKey: "k", model: GEMINI_LIVE_DUPLEX_MODEL }, agent: "coder", usage: { record: () => {} } as any, log: () => {},
      ask: async () => "", askStream: workAsStream(a.runs.work!), runs: () => LIST,
      claimGuardMs: 10, claimEarlyMs: 10, earlyHandOverMs: 10,
      ws: () => (made = new FakeEngine()),
    } as ConstructorParameters<typeof LiveSession>[1])
    expect(await s.start()).toBe(true)
    const call = (id: string, task: string) => made.emit({ event_type: "function_call", call_id: id, name: "hand_over", arguments: { task } })
    const result = (id: string) => made.sent.find((e) => e.event_type === "function_result" && e.call_id === id)?.result as string | undefined
    const heard = (text: string) => made.emit({ event_type: "output.transcript.delta", source: "user", transcription_type: "final", text })
    return { ...a, s, call, result, heard }
  }

  it("a question starts its own run at once while the long review goes on", async () => {
    const t = await talk()
    t.call("c1", REVIEW)
    await wait(20)
    t.heard("Did you get my request? Open up the log that you are reading. Um.")
    t.call("c2", "Open the log of this talk and say whether the last request came in")
    await wait(40)
    expect(t.started).toHaveLength(2)
    expect(t.started[1].message).toMatch(/^Open the log of this talk/)
    expect(t.started[1].chatId).not.toBe(t.started[0].chatId)
    expect(t.result("c2")).toContain("Found it.")
    t.s.stop("close_requested")
  })

  it("what is running is answered from the daemon's list, with no run of its own", async () => {
    const t = await talk()
    t.call("c1", REVIEW)
    await wait(20)
    t.call("c2", "Check if there are any agents or jobs currently running in the background on the system or AgentX daemon, and report what is running.")
    await wait(40)
    expect(t.result("c2")).toContain(LIST)
    expect(t.started).toHaveLength(1)
    t.s.stop("close_requested")
  })
})

describe("Qwen talk live-374d9656 again (#3767)", () => {
  const talk = async (askStream?: (m: string) => Promise<string>) => {
    let made!: FakeEngine
    const asked: string[] = []
    const s = new LiveSession(new FakeOrb(), {
      qwen: { apiKey: "k", workspace: "ws-1", region: "ap-southeast-1", model: "qwen-audio-3.1-live" },
      agent: "coder", usage: { record: () => {} } as any, log: () => {}, claimGuardMs: 20,
      ask: async (_a, m) => { asked.push(m); return askStream ? askStream(m) : "Looked into it." },
      ws: () => (made = new FakeEngine()),
    })
    expect(await s.start()).toBe(true)
    return {
      s, asked,
      heard: (delta: string) => made.emit({ type: "session.input_transcript.delta", delta }),
      said: (delta: string) => made.emit({ type: "session.output_transcript.delta", delta }),
    }
  }

  const TURNS: Array<[turn: string, heard: string, said: string]> = [
    ["4", "For a point zero real time preview, I receive a refusal error or something. Can you have a look at it andt it fixedalso",
      "I'll have the agent look into that refusal error on the 4.0 real-time preview and fix it."],
    ["5", "The orb also freezes when the talk ends, please look at that.",
      "I've handed both issues over to the agent. I'll tell you the second I get word back on what's been done."],
    ["10", "What version are we are we right in right now? What's version are we in?",
      "I don't have the current version offhand, so I'll have the agent check it for you right now."],
    ["11", "And which model does the talk use on that version?", "I'm still waiting on the agent's report."],
    ["16", "Okay, one more thing. I don't know what this is a new issue when I when I the agent X desktop when I resize it.",
      "I'll have the agent look into that resizing issue with the AgentX desktop right now."],
  ]

  it.each(TURNS)("turn %s: the words reach the agent", async (_n, heard, said) => {
    const t = await talk()
    t.heard(heard); t.said(said)
    await wait(80)
    expect(t.asked).toHaveLength(1)
    expect(t.asked[0]).toContain(heard)
    t.s.stop("close_requested")
  })

  it("turn 10: a second line that only waits does not lose the words", async () => {
    const t = await talk()
    t.heard(TURNS[2][1]); t.said(TURNS[2][2])
    await wait(60)
    t.said(" I'm on it, waiting on the agent's check.")
    await wait(60)
    expect(t.asked).toHaveLength(1)
    t.s.stop("close_requested")
  })

  it("turn 16: the voice's line came before the words were heard", async () => {
    const t = await talk()
    t.said(TURNS[4][2])
    await wait(5)
    t.heard(TURNS[4][1])
    await wait(80)
    expect(t.asked).toHaveLength(1)
    t.s.stop("close_requested")
  })

  it("two asks run side by side: the second did not wait 44 s for the first", async () => {
    const t = await talk(() => new Promise(() => {}))
    t.heard(TURNS[0][1]); t.said(TURNS[0][2])
    await wait(60)
    t.heard(TURNS[4][1]); t.said(TURNS[4][2])
    await wait(80)
    expect(t.asked).toHaveLength(2)
    t.s.stop("close_requested")
  })

  it("\"I'm still waiting on the agent\" is true while its work runs: a question about it starts no second run", async () => {
    const t = await talk(() => new Promise(() => {}))
    t.heard(TURNS[0][1]); t.said(TURNS[0][2])
    await wait(60)
    t.heard("So what we are now, where we stand now."); t.said("I'm still waiting on the agent's report.")
    await wait(80)
    expect(t.asked).toHaveLength(1)
    t.s.stop("close_requested")
  })
})
