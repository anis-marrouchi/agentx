import { describe, it, expect } from "vitest"
import { CaptionSession, captionText, captionTiming, CAPTION_MAX, type CaptionDeps, type CaptionSpeech } from "../src/voice/live/caption"
import { LiveTeach, type ScreenView, type TeachDeps } from "../src/voice/live-teach"
import { Channel, type LineModel } from "../src/voice/talk-model"
import type { Presence } from "../src/voice/presence"
import type { OrbSocket } from "../src/voice/live/session"
import { liveSessionFactory, testLive } from "../src/daemon/voice-live-wiring"
import { daemonConfigSchema } from "../src/daemon/config"
import { liveJob } from "../src/voice/providers/jobs"
import { LiveUsageStore } from "../src/voice/live/usage-store"
import { mkdtempSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"

// #3668: caption mode — no talking model; speech goes to the act loop and
// every line to the text panel.

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const until = async (ok: () => boolean) => { for (let i = 0; i < 200 && !ok(); i++) await sleep(5) }

class FakeOrb implements OrbSocket {
  out: string[] = []
  closed = false
  private handlers: Record<string, Function[]> = {}
  send(d: string | Buffer) { this.out.push(String(d)) }
  close() { this.closed = true }
  on(event: string, fn: Function) { (this.handlers[event] ??= []).push(fn) }
  mic(data: Buffer) { for (const f of this.handlers.message ?? []) f(data, true) }
  text(t: string) { for (const f of this.handlers.message ?? []) f(Buffer.from(t), false) }
  get events(): any[] { return this.out.map((x) => JSON.parse(x)) }
}

/** 20 ms frames of 16 kHz PCM16 at `amp`. */
const pcm = (msLong: number, amp: number): Buffer => {
  const b = Buffer.alloc((msLong / 20) * 640)
  for (let i = 0; i < b.length / 2; i++) b.writeInt16LE(Math.round((i % 2 ? 1 : -1) * amp * 32767), i * 2)
  return b
}

class Plans implements LineModel {
  prompts: string[] = []
  constructor(private replies: string[]) {}
  reply(message: string, signal?: AbortSignal): AsyncIterable<string> {
    this.prompts.push(message)
    const c = new Channel<string>()
    const text = this.replies.shift() ?? "TARGET: none\nACTION: done\nSAY: Done."
    setTimeout(() => { c.push(text); c.end() }, 2)
    return c.read(signal)
  }
  close() {}
}

/** A real act loop on a fake screen with one Send button. */
function realLesson(acted: string[], label = "Send", reply = "TARGET: 1\nACTION: click\nSAY: Pressing it.") {
  return (_agent: string, goal: string, speech: CaptionSpeech) => {
    const view: ScreenView = {
      app: "Mail", window: "Draft",
      candidates: [{ id: 1, role: "AXButton", label }],
      rectOf: () => ({ x: 1, y: 2, width: 30, height: 10 }),
    }
    const presence: Presence = { moveTo() {}, say() {}, clear() {}, park() {}, close() {} }
    const deps: TeachDeps = {
      readScreen: async () => view, presence, model: new Plans([reply]), speech: speech as TeachDeps["speech"],
      act: async (s) => { acted.push(s.action); return { error: null } },
      risky: async () => false,
    }
    return new LiveTeach({
      goal, mode: "act", actionsAllowed: true, waitMs: 400, pollMs: 5,
      speaker: { name: "Coder", voice: { provider: "system", elevenlabs: "roger", system: null, fallback: true } },
    }, deps)
  }
}

function session(over: Partial<CaptionDeps> = {}) {
  const orb = new FakeOrb()
  const shown: string[] = []
  const logs: string[] = []
  const acted: string[] = []
  let t = 1_000
  const s = new CaptionSession(orb, {
    agent: "coder-agent",
    transcribe: async () => "",
    lesson: realLesson(acted),
    show: (text) => { shown.push(text) },
    log: (l) => logs.push(l),
    now: () => (t += 10),
    ...over,
  })
  return { s, orb, shown, logs, acted }
}

describe("caption mode (#3668)", () => {
  it("panel text: the words heard, then the line, within the panel's limit", () => {
    expect(captionText("open mail", "Opening it.")).toBe("“open mail”\nOpening it.")
    expect(captionText("", "Done.")).toBe("Done.")
    expect(captionText("x".repeat(300), "y").length).toBe(CAPTION_MAX)
  })

  it("one timing line, from the end of speech", () => {
    expect(captionTiming("live-1", "act", "open the settings", { heard: 410, first: 2310, done: 5120 }, "goal reached"))
      .toBe('[voice-caption] live-1 act "open the settings": heard 410 ms, first action 2310 ms, done 5120 ms (goal reached)')
    expect(captionTiming("live-1", "answer", "yes", { heard: 300 }, "to the running loop")).toContain("first action none, done none")
  })

  it("opens with ready and ends on the orb's stop with no fallback", async () => {
    const { s, orb } = session()
    expect(await s.start()).toBe(true)
    expect(orb.events[0]).toEqual({ type: "ready" })
    orb.text(JSON.stringify({ type: "stop" }))
    expect(orb.events.at(-1)).toEqual({ type: "end", reason: "close_requested", fallback: false })
    expect(orb.closed).toBe(true)
    expect(s.open).toBe(false)
  })

  it("stop and the end of the talk let go of held keys, timed from the end of speech (#3718)", async () => {
    const let_go: unknown[][] = []
    const heard: unknown[][] = []
    const held = { active: true, heard: (...a: unknown[]) => { heard.push(a) }, release: async (...a: unknown[]) => { let_go.push(a); return { released: ["w"], error: null } } }
    const { s, shown } = session({ held: held as CaptionDeps["held"] })
    await s.handle("stop", 1_000, 300)
    expect(let_go).toHaveLength(1)
    expect(let_go[0][0]).toBe("stop said")
    expect(let_go[0][1]).toBeLessThan(1_000)
    expect(shown.at(-1)).toContain("Stopped.")
    expect(heard).toEqual([])
    s.stop("close_requested")
    expect(let_go.at(-1)).toEqual(["the talk ended"])
  })

  it("a screen command runs at once, with no loop, and its result is on the panel", async () => {
    const lessons: string[] = []
    const { s, shown, logs } = session({
      instant: async (_a, words) => (words[0] === "scroll down" ? { what: "scroll down", error: null } : null),
      lesson: (a, g, sp) => { lessons.push(g); return realLesson([])(a, g, sp) },
    })
    await s.handle("scroll down", 1_000, 300)
    expect(lessons).toEqual([])
    expect(shown.at(-1)).toBe("“scroll down”\nDone: scroll down")
    expect(logs.some((l) => /instant "scroll down": heard 300 ms, first action \d+ ms, done \d+ ms \(done\)/.test(l))).toBe(true)
  })

  it("other words go straight to the act loop; its lines are shown, never spoken, and one timing line is logged", async () => {
    const acted: string[] = []
    const { s, orb, shown, logs } = session({ lesson: realLesson(acted, "Open") })
    await s.handle("open the draft", 1_000, 400)
    await until(() => logs.some((l) => l.includes(' act "open the draft"')))
    expect(acted).toEqual(["click"])
    expect(shown).toContain("“open the draft”\nPressing it.")
    expect(orb.events.filter((e) => e.type === "working").map((e) => e.tasks)).toEqual([1, 0])
    expect(orb.out.every((o) => !o.includes("audio"))).toBe(true)
    const line = logs.find((l) => l.includes(' act "open the draft"'))!
    expect(line).toMatch(/heard 400 ms, first action \d+ ms, done \d+ ms \(/)
  })

  it("Send still waits for a yes: the question is on the panel and the next words answer it", async () => {
    const pressed: string[] = []
    const { s, shown, logs } = session({ lesson: realLesson(pressed) })
    await s.handle("send the draft", 1_000, 400)
    await until(() => shown.some((l) => l.includes("Yes?")))
    await sleep(20)
    expect(pressed).toEqual([])
    await s.handle("yes", 2_000, 300)
    await until(() => pressed.length > 0)
    expect(pressed).toEqual(["click"])
    expect(logs.some((l) => l.includes('answer "yes"'))).toBe(true)
  })

  it("no yes, no send: other words to the question press nothing", async () => {
    const pressed: string[] = []
    const { s, shown, logs } = session({ lesson: realLesson(pressed) })
    await s.handle("send the draft", 1_000, 400)
    await until(() => shown.some((l) => l.includes("Yes?")))
    await s.handle("no wait", 2_000, 300)
    await until(() => logs.some((l) => l.includes(' act "send the draft"')))
    expect(pressed).toEqual([])
  })

  it("stop with nothing running starts nothing", async () => {
    const lessons: string[] = []
    const { s, shown } = session({ lesson: (a, g, sp) => { lessons.push(g); return realLesson([])(a, g, sp) } })
    await s.handle("stop", 1_000, 300)
    expect(lessons).toEqual([])
    expect(shown.at(-1)).toBe("“stop”\nNothing is running.")
  })

  it("speech from the orb is written down and handled; a panel that fails is logged, not thrown", async () => {
    const heard: string[] = []
    const { s, orb, logs } = session({
      transcribe: async () => "scroll down",
      instant: async (_a, w) => { heard.push(w[0]); return { what: "scroll down", error: null } },
      show: () => { throw new Error("no overlay") },
      endpointer: { endMs: 200 },
    })
    await s.start()
    orb.mic(pcm(600, 0.2))
    orb.mic(pcm(400, 0.001))
    await until(() => heard.length > 0)
    expect(heard).toEqual(["scroll down"])
    expect(logs.some((l) => l.includes("panel not shown: no overlay"))).toBe(true)
  })
})

describe("caption mode wiring (#3668)", () => {
  const cfg = (live: any, jobs?: any) => daemonConfigSchema.parse({
    node: { id: "n", name: "n", defaultAgent: "coder-agent" },
    agents: { "coder-agent": { name: "Coder", tier: "claude-code", workspace: "/tmp" } },
    voice: { live, ...(jobs ? { jobs } : {}) },
  } as any)
  const usage = () => new LiveUsageStore(join(mkdtempSync(join(tmpdir(), "caption-")), "u.db"))
  const caption = { lesson: realLesson([]), show: () => {} }

  it("engine caption opens a caption session, even when voice.jobs.live names a talking engine", () => {
    const f = liveSessionFactory({ config: () => cfg({ engine: "caption" }, { live: { provider: "claude" } }), askUrl: "http://x/ask", usage: usage(), log: () => {}, caption, keyOf: () => "xi" })
    expect(f(new FakeOrb(), { url: "/voice/live?agent=coder-agent" })).toBeInstanceOf(CaptionSession)
  })

  it("is refused with a reason without its ears' key or without the daemon's loop", async () => {
    const base = { config: () => cfg({ engine: "caption" }), askUrl: "http://x/ask", usage: usage(), log: () => {} }
    expect(liveSessionFactory({ ...base, caption, keyOf: () => null })(new FakeOrb(), { url: "/voice/live" })).toEqual({ refuse: expect.stringContaining("Caption mode needs the ElevenLabs key") })
    expect(liveSessionFactory({ ...base, keyOf: () => "xi" })(new FakeOrb(), { url: "/voice/live" })).toEqual({ refuse: expect.stringContaining("not available") })
    expect(await testLive(cfg({ engine: "caption" }), undefined, () => null)).toEqual({ ok: false, error: expect.stringContaining("ElevenLabs") })
    expect(await testLive(cfg({ engine: "caption" }), undefined, () => "xi")).toEqual({ ok: true })
  })

  it("hearing on this computer needs no key", () => {
    const f = liveSessionFactory({ config: () => cfg({ engine: "caption" }, { stt: { provider: "system" } }), askUrl: "http://x/ask", usage: usage(), log: () => {}, caption, keyOf: () => null })
    expect(f(new FakeOrb(), { url: "/voice/live" })).toBeInstanceOf(CaptionSession)
  })

  it("the live job reads as this computer, not an unknown provider", () => {
    expect(liveJob(cfg({ engine: "caption" }).voice).provider).toBe("system")
  })
})
