import { describe, it, expect } from "vitest"
import { EventEmitter } from "events"
import type { ChildProcess } from "child_process"
import { VoiceTalkService, talkSpeaker } from "../src/daemon/voice-talk-api"
import { VoiceIntroTracker } from "../src/voice/agent-voice"
import { SpeechOut } from "../src/voice/speaking-queue"
import { Channel, type LineModel } from "../src/voice/talk-model"

const agents: any = {
  "secretary-agent": { name: "Secretary", systemPrompt: "You are Anis's personal secretary.\n\nRules: …", voice: { elevenlabsVoiceId: "sarah" } },
  "marketing-agent": { name: "Nadia", systemPrompt: "You are Nadia, the marketing agent for Noqta.", voice: { elevenlabsVoiceId: "jessica", narrate: "on" } },
}

class Model implements LineModel {
  constructor(private text: string) {}
  reply(_m: string, signal?: AbortSignal) {
    const c = new Channel<string>()
    setTimeout(() => { c.push(this.text); c.end() }, 5)
    return c.read(signal)
  }
  close() {}
}

function service() {
  const play = () => { const p = new EventEmitter() as ChildProcess; setTimeout(() => p.emit("close", 0), 10); (p as any).kill = () => p.emit("close", null); return p }
  const speech = new SpeechOut(async () => null, play)
  const intros = new VoiceIntroTracker()
  const svc = new VoiceTalkService(() => agents, intros, () => {}, { speech, model: () => new Model("Short and sweet. DONE"), stopSpeakers: () => {} })
  return { svc, intros }
}

describe("talkSpeaker", () => {
  it("takes the persona's first paragraph, the agent's voice, and the intro rule", () => {
    const s = talkSpeaker("secretary-agent", agents, true)
    expect(s).toMatchObject({ name: "Secretary", voice: { elevenlabs: "sarah" }, persona: "You are Anis's personal secretary." })
    expect(s.introLine).toContain("[VOICE INTRO]")
    expect(talkSpeaker("secretary-agent", agents, false).introLine).toContain("[VOICE CASUAL]")
  })
})

describe("the lesson planner started in advance (#3833)", () => {
  it("is used while the model and effort stay the same, and closed when either changes", () => {
    const talk: { model?: string; effort?: "low" | "high" } = { model: "opus" }
    const made: Array<LineModel & { closed: boolean }> = []
    const svc = new VoiceTalkService(() => agents, new VoiceIntroTracker(), () => {}, {
      speech: new SpeechOut(async () => null), stopSpeakers: () => {}, voiceSettings: () => ({ talk }),
      model: () => { const m = Object.assign(new Model("x"), { closed: false, close() { this.closed = true } }); made.push(m); return m },
    })
    const id = "marketing-agent"
    const take = () => (svc as any).takeModel(svc.presence.lessonSystem(id))

    svc.warmLesson(id)
    svc.warmLesson(id)
    expect(made).toHaveLength(1)
    expect(take()).toBe(made[0])

    svc.warmLesson(id)
    talk.model = "sonnet"
    expect(take()).toBe(made[2])
    expect(made[1].closed).toBe(true)

    svc.warmLesson(id)
    talk.effort = "high"
    svc.warmLesson(id)
    expect(made[3].closed).toBe(true)
    expect(take()).toBe(made[4])
  })
})

describe("VoiceTalkService", () => {
  it("validates, runs one talk at a time, and records introductions", async () => {
    const { svc, intros } = service()
    expect(svc.handle("POST", "/talk", { agents: ["secretary-agent"], topic: "x" }).status).toBe(400)
    expect(svc.handle("POST", "/talk", { agents: ["secretary-agent", "nobody"], topic: "x" }).status).toBe(404)
    expect(svc.handle("POST", "/talk/door", { text: "hi" }).status).toBe(409)
    expect(svc.handle("GET", "/talk", {}).body).toEqual({ active: false })

    expect(svc.handle("POST", "/talk", { agents: ["secretary-agent", "marketing-agent"], topic: "the demo" }).status).toBe(201)
    expect(svc.handle("POST", "/talk", { agents: ["secretary-agent", "marketing-agent"], topic: "again" }).status).toBe(409)
    for (let i = 0; i < 100 && !(svc.handle("GET", "/talk", {}).body as any).transcript.length; i++) await new Promise((r) => setTimeout(r, 2))
    // Speaking a line counts as the introduction.
    expect(intros.needsIntro("talk", "secretary-agent")).toBe(false)
    expect(svc.handle("POST", "/talk/hush", {}).body).toEqual({ active: true, kind: "talk", agentId: null })
    expect(svc.handle("POST", "/talk/door", { text: "stop" }).status).toBe(200)
    expect((svc.handle("GET", "/talk", {}).body as any).active).toBe(false)
  })

  it("a spoken stop and both stop buttons let go of what is held, a talk running or not (#3718)", () => {
    const how: string[] = []
    const svc = new VoiceTalkService(() => agents, new VoiceIntroTracker(), () => {}, { speech: new SpeechOut(async () => null), model: () => new Model("x"), stopSpeakers: () => {}, onStop: (h) => how.push(h) })
    svc.handle("POST", "/voice/stop", {})
    svc.handle("POST", "/talk/stop", {})
    svc.handle("POST", "/talk", { agents: ["secretary-agent", "marketing-agent"], topic: "the demo" })
    svc.handle("POST", "/talk/door", { text: "stop" })
    expect(how).toEqual(["the voice stop", "the voice stop", "stop said"])
  })

  it("says the pointer's line only in a live talk with nothing else to say (#3397)", () => {
    const { svc } = service()
    expect(svc.sayPointed("secretary-agent", "Here")).toBe(false)
    svc.handle("POST", "/talk", { agents: ["secretary-agent", "marketing-agent"], topic: "the demo" })
    expect(svc.sayPointed("secretary-agent", "Here")).toBe(true)
    expect(svc.sayPointed("secretary-agent", "And here")).toBe(false)
    svc.close()
  })

  it("switches narration per agent or task", () => {
    const { svc } = service()
    expect(svc.handle("POST", "/narration", { agentId: "marketing-agent" }).status).toBe(400)
    expect(svc.handle("POST", "/narration", { agentId: "nobody", on: true }).status).toBe(404)
    expect(svc.handle("POST", "/narration", { agentId: "secretary-agent", on: true }).body).toEqual({ agents: { "secretary-agent": true }, tasks: {} })
    expect(svc.handle("POST", "/narration", { taskId: "t1", on: false }).body).toEqual({ agents: { "secretary-agent": true }, tasks: { t1: false } })
    expect(svc.narrator.enabled("marketing-agent", "gitlab", "t2")).toBe(true)
    expect(svc.narrator.enabled("secretary-agent", "gitlab", "t1")).toBe(false)
  })
})

// #2734 review B1: a turn's early first line is not said once the listener
// stopped or spoke over the turn; the app drops that turn's answer then.
describe("a running turn's early line (turnLine)", () => {
  function host() {
    const play = () => { const p = new EventEmitter() as ChildProcess; setTimeout(() => p.emit("close", 0), 10); (p as any).kill = () => p.emit("close", null); return p }
    const speech = new SpeechOut(async () => null, play)
    const svc = new VoiceTalkService(() => agents, new VoiceIntroTracker(), () => {}, { speech, model: () => new Model("x"), stopSpeakers: () => {} })
    const played: Array<Promise<boolean>> = []
    const enqueue = speech.enqueue.bind(speech)
    speech.enqueue = (u, front) => { const r = enqueue(u, front); played.push(r.done); return r }
    return { svc, speech, played }
  }
  const line = { voice: { elevenlabs: "sarah" }, text: "I'll check your calendar.", agentId: "secretary-agent", kind: "answer" as const }

  it("is said when nothing cut the turn", async () => {
    const { svc, played } = host()
    expect(svc.turnLine(line, svc.cuts)).toBe(true)
    expect(await played[0]).toBe(true)
  })

  it("is not queued after a stop or a hush since the turn began", () => {
    const { svc, speech } = host()
    const mark = svc.cuts
    svc.handle("POST", "/voice/stop", {})
    expect(svc.turnLine(line, mark)).toBe(false)
    const hushed = svc.cuts
    svc.handle("POST", "/voice/hush", {})
    expect(svc.turnLine(line, hushed)).toBe(false)
    expect(speech.view().waiting).toEqual([])
    expect(speech.view().playing).toBeNull()
  })

  it("already queued, is dropped by the next hush and does not play again on resume", async () => {
    const { svc, speech, played } = host()
    expect(svc.turnLine(line, svc.cuts)).toBe(true)
    svc.handle("POST", "/voice/hush", {})
    svc.handle("POST", "/voice/door", { text: "what about tomorrow" })
    expect(await played[0]).toBe(false)
    expect(speech.view().waiting).toEqual([])
    expect(speech.view().playing).toBeNull()
  })
})
