import { describe, it, expect } from "vitest"
import { EventEmitter } from "events"
import { VoiceTalkService } from "../src/daemon/voice-talk-api"
import { VoiceIntroTracker } from "../src/voice/agent-voice"
import { Narrator } from "../src/voice/narrator"
import { isStop } from "../src/voice/talk"
import { Channel, type LineModel } from "../src/voice/talk-model"
import type { Presence } from "../src/voice/presence"

// One door (Option-Space) for everything spoken: talk, live lesson
// and narration.

const agents: any = {
  "secretary-agent": { name: "Secretary", systemPrompt: "You are the secretary.", voice: { narrate: "on" } },
  "coder-agent": { name: "Coder", systemPrompt: "You are Coder.", voice: { narrate: "on" } },
}

class Lines implements LineModel {
  constructor(private text: string, private ms = 5, private prompts: string[] = []) {}
  reply(m: string, signal?: AbortSignal) {
    this.prompts.push(m)
    const c = new Channel<string>()
    setTimeout(() => { c.push(this.text); c.end() }, this.ms)
    return c.read(signal)
  }
  close() {}
}

function setup(model: () => LineModel = () => new Lines("Hi there.")) {
  const log: string[] = []
  const said: string[] = []
  const speech = {
    get busy() { return false },
    say: async (u: { text: string }) => { said.push(u.text); await new Promise((r) => setTimeout(r, 20)); return true },
    view: () => ({ paused: false, playing: null, waiting: [], recent: [] }),
    pause: () => log.push("speech pause"),
    resume: () => log.push("speech resume"),
    cancel: (kind: string) => log.push(`speech cancel ${kind}`),
    stop: () => log.push("speech stop"),
    events: {},
  } as any
  const overlay = (look: any): Presence => ({
    moveTo: () => {}, clear: () => {}, park: () => {}, ping: () => {},
    say: (t) => log.push(`${look.name} say ${t}`), close: () => log.push(`${look.name} close`),
  })
  const svc = new VoiceTalkService(() => agents, new VoiceIntroTracker(), (m) => log.push(m), {
    speech, model, stopSpeakers: () => { log.push("stop speakers") },
    presence: {
      overlay,
      screen: {
        readScreen: async () => ({ app: "Safari", window: null, candidates: [{ id: 1, role: "AXButton", label: "Reload" }], rectOf: () => ({ x: 1, y: 2, width: 3, height: 4 }) }),
        act: async () => ({ error: null }),
      },
    },
  })
  return { svc, log, said }
}

const hush = (svc: VoiceTalkService) => svc.handle("POST", "/voice/hush", {})
const door = (svc: VoiceTalkService, text: string) => svc.handle("POST", "/voice/door", { text })

describe("the door", () => {
  it("with nothing speaking: hush says so, the words go to /ask", () => {
    const { svc, log } = setup()
    expect(hush(svc)).toEqual({ status: 200, body: { active: false, kind: null, agentId: null } })
    expect(door(svc, "what's on my calendar").status).toBe(409)
    expect(log).toContain("[door] hush → nothing was speaking")
    expect(log.some((l) => l.startsWith('[door] "what\'s on my calendar" → nothing'))).toBe(true)
    expect(svc.handle("POST", "/voice/door", {}).status).toBe(400)
  })

  it("holds a live lesson: the words that follow reach its next plan", async () => {
    const prompts: string[] = []
    const { svc, log } = setup(() => new Lines("TARGET: 1\nACTION: highlight\nSAY: Let's reload.", 5, prompts))
    svc.startLesson("secretary-agent", "open the merge request", "teach")
    await new Promise((r) => setTimeout(r, 30))
    expect(hush(svc).body).toEqual({ active: true, kind: "lesson", agentId: "secretary-agent" })
    expect(log).toContain("speech cancel lesson")
    expect(log).toContain("speech pause")
    expect(log).toContain("[door] hush → lesson (secretary-agent)")
    // Held, not ended: the screen is still the lesson's.
    expect(log).not.toContain("Secretary close")
    expect(svc.live).not.toBeNull()
    const before = prompts.length
    expect(door(svc, "it's not having any effect").body).toEqual({ active: true, kind: "lesson", handled: true })
    await new Promise((r) => setTimeout(r, 30))
    expect(svc.live).not.toBeNull()
    expect(prompts.slice(before).join("\n")).toContain(`said: "it's not having any effect"`)
    // #3525 review: "go on" reaches the running screen session through the
    // door; the presence seat's screen-ask check never sees it.
    expect(door(svc, "go on").body).toEqual({ active: true, kind: "lesson", handled: true })
    await new Promise((r) => setTimeout(r, 30))
    expect(svc.live).not.toBeNull()
    expect(prompts.join("\n")).toContain(`said: "go on"`)
    svc.close()
  })

  it("a stop word after the hush ends the lesson, once", async () => {
    const { svc, log } = setup(() => new Lines("TARGET: 1\nACTION: highlight\nSAY: Let's reload.", 5))
    svc.startLesson("secretary-agent", "open the merge request", "teach")
    await new Promise((r) => setTimeout(r, 30))
    hush(svc)
    expect(door(svc, "stop").body).toEqual({ active: false, kind: "lesson", handled: true })
    expect(log).toContain('[door] "stop" → lesson (ended)')
    expect(log).toContain("Secretary close")
    expect(svc.live).toBeNull()
    // The next "stop" is ordinary again.
    expect(door(svc, "stop").status).toBe(409)
  })

  it.each(["Okay, stop now.", "please stop", "stop it"])("a stop said with filler ends the lesson and empties the queue: %s", async (words) => {
    const { svc, log } = setup(() => new Lines("TARGET: 1\nACTION: highlight\nSAY: Let's reload.", 5))
    svc.startLesson("secretary-agent", "open the merge request", "teach")
    await new Promise((r) => setTimeout(r, 30))
    hush(svc)
    expect(door(svc, words).body).toEqual({ active: false, kind: "lesson", handled: true })
    expect(log).toContain("speech stop")
    expect(log).toContain("Secretary close")
    expect(svc.live).toBeNull()
  })

  it("a question that contains the word stop goes to the lesson", async () => {
    const prompts: string[] = []
    const { svc, log } = setup(() => new Lines("TARGET: 1\nACTION: highlight\nSAY: Let's reload.", 5, prompts))
    svc.startLesson("secretary-agent", "open the merge request", "teach")
    await new Promise((r) => setTimeout(r, 30))
    hush(svc)
    const before = prompts.length
    expect(door(svc, "how do I stop the recording in this app").body).toEqual({ active: true, kind: "lesson", handled: true })
    expect(log).toContain("speech resume")
    await new Promise((r) => setTimeout(r, 30))
    expect(prompts.slice(before).join("\n")).toContain(`said: "how do I stop the recording in this app"`)
    svc.close()
  })

  it("stamps each lesson line with the time, and a step with its screen read and plan", async () => {
    const { svc, log } = setup(() => new Lines("TARGET: 1\nACTION: highlight\nSAY: Let's reload.", 5))
    svc.startLesson("secretary-agent", "open the merge request", "teach", "Safari")
    await new Promise((r) => setTimeout(r, 30))
    const stamp = String.raw`\[teach\] \d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z`
    expect(log.some((l) => new RegExp(`^${stamp} secretary-agent \\(teach\\): open the merge request$`).test(l))).toBe(true)
    expect(log.some((l) => new RegExp(`^${stamp} 1\\. highlight "Reload": Let's reload\\. \\(screen \\d+ ms, plan \\d+ ms\\)$`).test(l))).toBe(true)
    // On screen from the start, before the first plan is back.
    expect(log.findIndex((l) => l.startsWith("Secretary say Looking at Safari…\nYou asked: open the merge request"))).toBe(log.findIndex((l) => l.startsWith("Secretary say")))
    svc.handle("POST", "/voice/stop", {})
    expect(log.some((l) => new RegExp(`^${stamp} ended \\(stopped\\)$`).test(l))).toBe(true)
  })

  it("/voice/stop ends a lesson too", async () => {
    const { svc, log } = setup(() => new Lines("TARGET: 1\nACTION: highlight\nSAY: Let's reload.", 5))
    svc.startLesson("secretary-agent", "open the merge request", "teach")
    await new Promise((r) => setTimeout(r, 30))
    expect(svc.handle("POST", "/voice/stop", {}).body).toMatchObject({ active: false, kind: "lesson" })
    expect(log).toContain("Secretary close")
    expect(svc.live).toBeNull()
  })

  it("reaches a talk the same way, also through the old /talk routes", async () => {
    const { svc, log } = setup()
    svc.handle("POST", "/talk", { agents: ["secretary-agent", "coder-agent"], topic: "the release" })
    await new Promise((r) => setTimeout(r, 10))
    expect(svc.handle("POST", "/talk/hush", {}).body).toMatchObject({ active: true, kind: "talk" })
    expect(svc.handle("POST", "/talk/door", { text: "stop" }).body).toMatchObject({ handled: true, active: false })
    expect(log).toContain('[door] "stop" → talk (ended)')
  })

  it("/voice/stop ends a talk rather than leaving it paused", async () => {
    const { svc } = setup()
    svc.handle("POST", "/talk", { agents: ["secretary-agent", "coder-agent"], topic: "the release" })
    await new Promise((r) => setTimeout(r, 10))
    svc.handle("POST", "/voice/stop", {})
    expect(svc.live).toBeNull()
  })
})

describe("the door and narration", () => {
  function narrated() {
    const { svc, log, said } = setup(() => new Lines("Reading the release notes now."))
    const bus = new EventEmitter() as any
    svc.narrator.attach(bus)
    bus.emit("task:started", { agentId: "coder-agent", channel: "telegram", chatId: "c", messagePreview: "", at: "", taskId: "t1" })
    return { svc, log, said, bus }
  }

  it("hush names the narrated task and holds narration; stop turns it off for that task", async () => {
    const { svc, log, said } = narrated()
    const step = { taskId: "t1", agentId: "coder-agent", name: "tool_use", action: "Read", inputSummary: "{}", at: "" }
    svc.narrator.onStep(step as any)
    expect(await svc.narrator.flush("t1")).toBe("Reading the release notes now.")
    expect(hush(svc).body).toEqual({ active: false, kind: "narration", agentId: "coder-agent" })
    expect(log).toContain("[door] hush → narration (coder-agent)")
    // Held: nothing more is said until the listener has spoken.
    svc.narrator.onStep(step as any)
    expect(await svc.narrator.flush("t1")).toBeNull()
    expect(door(svc, "stop").body).toMatchObject({ handled: true, kind: "narration" })
    expect(svc.narrator.enabled("coder-agent", "telegram", "t1")).toBe(false)
    expect(log).toContain('[door] "stop" → narration of t1 off')
    expect(said).toEqual(["Reading the release notes now."])
  })

  it("anything else goes to /ask and narration carries on", async () => {
    const { svc } = narrated()
    svc.narrator.onStep({ taskId: "t1", agentId: "coder-agent", name: "tool_use", action: "Read", inputSummary: "{}", at: "" } as any)
    await svc.narrator.flush("t1")
    hush(svc)
    expect(door(svc, "how long will it take?").status).toBe(409)
    expect(svc.narrator.enabled("coder-agent", "telegram", "t1")).toBe(true)
    svc.narrator.onStep({ taskId: "t1", agentId: "coder-agent", name: "tool_use", action: "Edit", inputSummary: "{}", at: "" } as any)
    expect(await svc.narrator.flush("t1")).toBe("Reading the release notes now.")
  })

  it("hush silences every speaker on the host, AgentX Voice's lines included", () => {
    const { svc, log } = setup()
    hush(svc)
    expect(log).toContain("speech pause")
    expect(log).toContain("stop speakers")
  })

  it("/voice/stop silences everything and keeps nothing waiting for the door", async () => {
    const { svc, log } = narrated()
    svc.narrator.onStep({ taskId: "t1", agentId: "coder-agent", name: "tool_use", action: "Read", inputSummary: "{}", at: "" } as any)
    await svc.narrator.flush("t1")
    expect(svc.handle("POST", "/voice/stop", {}).body).toEqual({ active: false, kind: "narration", agentId: "coder-agent" })
    expect(log).toContain("speech stop")
    expect(log).toContain("stop speakers")
    // Unlike the door, a stop does not hand the next words to the task.
    expect(door(svc, "stop").status).toBe(409)
  })

  it("an old narration line is not what the listener heard", () => {
    const n = new Narrator({ speech: { busy: false, say: async () => true } as any, model: () => new Lines(""), voiceOf: () => null })
    expect(n.hush()).toBeNull()
  })
})

describe("isStop", () => {
  it.each(["stop", "Stop.", "that's enough", "that\u2019s enough", "end the lesson", "enough!", "Okay, stop now.", "ok stop", "wait, stop",
    "stop stop stop", "please stop", "stop it", "no, stop the lesson", "cancel", "stop talking", "end the narration"])("%s", (s) => expect(isStop(s)).toBe(true))
  it.each(["stop the deploy after tests", "how do I stop the recording in this app", "wait", "no", "okay", "",
    "cancel the order", "that's not enough", "ok ok please stop it right now thanks"])("not a stop: %s", (s) => expect(isStop(s)).toBe(false))
})
