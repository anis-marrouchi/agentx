import { describe, it, expect } from "vitest"
import { CaptionSession, captionText, captionTiming, CAPTION_MAX, LOOKING, type CaptionDeps, type CaptionSpeech } from "../src/voice/live/caption"
import { waitsForFullPause } from "../src/voice/live/caption-pause"
import { LiveTeach, type ScreenView, type TeachDeps } from "../src/voice/live-teach"
import { captionLines, CAPTION_WORDS } from "../src/voice/live/caption-lines"
import { END_HINT } from "../src/voice/live-teach-plan"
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
      goal, mode: "act", actionsAllowed: true, captions: true, waitMs: 400, pollMs: 5,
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
  it("panel text: the line alone, within the panel's limit; a long question keeps its end", () => {
    expect(captionText(" Done. ")).toBe("Done.")
    const long = captionText(`“${"x".repeat(300)}” would send. Yes?\n${END_HINT}`)
    expect(long.length).toBe(CAPTION_MAX)
    expect(long.endsWith(`would send. Yes?\n${END_HINT}`)).toBe(true)
  })

  it("one timing line, from the end of speech", () => {
    expect(captionTiming("live-1", "act", "open the settings", { heard: 410, caption: 2050, first: 2310, done: 5120 }, "goal reached"))
      .toBe('[voice-caption] live-1 act "open the settings": heard 410 ms, first caption 2050 ms, first action 2310 ms, done 5120 ms (goal reached)')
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
    expect(let_go[0][1]).toBe(1_000)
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
    expect(shown).toEqual(["Done: scroll down"])
    expect(logs.some((l) => /instant "scroll down": heard 300 ms, first caption \d+ ms, first action \d+ ms, done \d+ ms \(done\)/.test(l))).toBe(true)
  })

  it("a command that failed says so on the panel, and fades by itself", async () => {
    const shown: unknown[][] = []
    const { s } = session({ instant: async () => ({ what: "scroll down", error: "no window" }), show: (...a) => { shown.push(a) } })
    await s.handle("scroll down", 1_000, 300)
    expect(shown).toEqual([["Could not scroll down: no window", false]])
  })

  it("a loop that broke says so; one that stops short says why; both fade by themselves", async () => {
    const shown: unknown[][] = []
    const lesson = (agent: string, goal: string, sp: CaptionSpeech) => {
      const l = realLesson([])(agent, goal, sp)
      ;(l as any).deps.readScreen = async () => { throw new Error("the screen could not be read") }
      return l
    }
    const { s, logs } = session({ lesson, show: (...a) => { shown.push(a) } })
    await s.handle("open the draft", 1_000, 400)
    await until(() => logs.some((l) => l.includes(' act "open the draft"')))
    expect(shown.at(-1)).toEqual(["Could not finish: the screen could not be read", false])

    const refused = session({ lesson: realLesson([], "Open", "TARGET: none\nACTION: key\nTEXT: cmd+w\nSAY: Closing it."), show: (...a) => { shown.push(a) } })
    await refused.s.handle("open the draft", 1_000, 400)
    await until(() => refused.logs.some((l) => l.includes(' act "open the draft"')))
    await sleep(20)
    expect(shown.at(-1)).toEqual([captionLines("That would close a tab or window you didn't ask to close, so I'll stop here.")[0], false])
    refused.s.stop("close_requested")
  })

  it("other words go straight to the act loop; the panel has the agent's reply, never the person's words, and one timing line is logged", async () => {
    const acted: string[] = []
    const { s, orb, shown, logs } = session({ lesson: realLesson(acted, "Open") })
    await s.handle("open the draft", 1_000, 400)
    await until(() => logs.some((l) => l.includes(' act "open the draft"')))
    expect(acted).toEqual(["click"])
    expect(shown[0]).toBe(LOOKING)
    expect(shown[1]).toBe("Pressing it.")
    expect(shown.join("\n")).not.toMatch(/open the draft|You asked|Here:/)
    expect(orb.events.filter((e) => e.type === "working").map((e) => e.tasks)).toEqual([1, 0])
    expect(orb.out.every((o) => !o.includes("audio"))).toBe(true)
    const line = logs.find((l) => l.includes(' act "open the draft"'))!
    expect(line).toMatch(/heard 400 ms, first caption \d+ ms, first action \d+ ms, done \d+ ms \(/)
  })

  it("Send still waits for a yes: the question is on the panel and the next words answer it", async () => {
    const pressed: string[] = []
    const stays: Array<[string, boolean]> = []
    const { s, shown, logs } = session({ lesson: realLesson(pressed), show: (t, stay) => { shown.push(t); stays.push([t, stay]) } })
    await s.handle("send the draft", 1_000, 400)
    await until(() => shown.some((l) => l.includes("Yes?")))
    await sleep(20)
    expect(pressed).toEqual([])
    // It stays up for as long as it waits, longer than a panel's 30 s.
    expect(stays.at(-1)).toEqual(["“Send” would send. Yes?", true])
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
    expect(shown).toEqual(["Nothing is running."])
  })

  it("stop, or the end of the talk, takes the instruction off the panel", async () => {
    for (const end of [(s: CaptionSession) => s.handle("stop", 2_000, 300), (s: CaptionSession) => s.stop("close_requested")]) {
      const { s, shown } = session()
      await s.handle("send the draft", 1_000, 400)
      await until(() => shown.some((l) => l.includes("Yes?")))
      await end(s)
      expect(shown.at(-1)).toBe("")
    }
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

describe("captions are the agent's short reply (#3822)", () => {
  it("a sentence is a line, and no line has more than eight words", () => {
    expect(captionLines("Your build passed. Two tests were skipped.\nShall I merge it?")).toEqual(["Your build passed.", "Two tests were skipped.", "Shall I merge it?"])
    expect(captionLines("The build failed, because one of the four new tests timed out.")).toEqual(["The build failed,", "because one of the four", "new tests timed out."])
    expect(captionLines("Version 1.5 is out.")).toEqual(["Version 1.5 is out."])
    expect(captionLines("  ")).toEqual([])
    const long = Array.from({ length: 41 }, (_, i) => `w${i}`).join(" ")
    const lines = captionLines(long)
    expect(lines.join(" ")).toBe(long)
    expect(Math.max(...lines.map((l) => l.split(" ").length))).toBeLessThanOrEqual(CAPTION_WORDS)
    expect(captionLines("هل تريد أن أرسل الرسالة؟ نعم أو لا.")).toHaveLength(2)
  })

  it("names and digits stay as written: a caption is read, not heard", async () => {
    const { s, shown } = session({ lesson: realLesson([], "Open", "TARGET: none\nACTION: done\nSAY: `live-teach.test.ts` took 48 s.") })
    await s.handle("which test is slow", 1_000, 300)
    await until(() => shown.length > 1)
    expect(shown[1]).toBe("live-teach.test.ts took 48 s.")
  })

  it("lines come one after the other, each up long enough to read; the last one fades", async () => {
    const at: Array<[string, boolean, number]> = []
    const { s } = session({
      lesson: realLesson([], "Open", "TARGET: none\nACTION: done\nSAY: Your build passed. Two tests were skipped."),
      show: (t, stays) => { at.push([t, stays, performance.now()]) },
    })
    await s.handle("did the build pass", 1_000, 300)
    await sleep(60)
    expect(at.map((x) => x[0]).filter((t) => t === "Two tests were skipped.")).toEqual([])
    await sleep(1_300)
    expect(at.at(-1)!.slice(0, 2)).toEqual(["Two tests were skipped.", false])
    const first = at.find((x) => x[0] === "Your build passed.")!
    expect(at.at(-1)![2] - first[2]).toBeGreaterThan(1_100)
  })

  it("stop drops the lines still to come", async () => {
    const { s, shown } = session({ lesson: realLesson([], "Open", "TARGET: none\nACTION: done\nSAY: Your build passed. Two tests were skipped.") })
    await s.handle("did the build pass", 1_000, 300)
    await until(() => shown.includes("Your build passed."))
    s.stop("close_requested")
    await sleep(1_300)
    expect(shown).not.toContain("Two tests were skipped.")
  })

  it("the planner is asked for short lines in caption mode only", async () => {
    for (const captions of [true, false]) {
      const l = realLesson([], "Open")("a", "open the draft", { say: async () => true, cancel() {} } as CaptionSpeech)
      ;(l as any).opts.captions = captions
      await l.run()
      const asked = (l as any).deps.model.prompts.join("\n")
      expect(asked.includes("at most eight words")).toBe(captions)
      expect(asked.includes("Keep SAY under twelve words")).toBe(!captions)
    }
  })

  it("bigger during a question sizes the caption, and is no answer to it", async () => {
    const pressed: string[] = []
    const sized: string[] = []
    const { s, shown } = session({
      lesson: realLesson(pressed),
      instant: async (_a, w) => (w[0] === "bigger" ? (sized.push(w[0]), { what: "make it bigger", error: null }) : null),
    })
    await s.handle("send the draft", 1_000, 300)
    await until(() => shown.some((l) => l.includes("Yes?")))
    await sleep(20)
    await s.handle("bigger", 2_000, 300)
    expect(sized).toEqual(["bigger"])
    expect(shown.at(-1)).toBe("“Send” would send. Yes?")
    await s.handle("yes", 3_000, 300)
    await until(() => pressed.length > 0)
    expect(pressed).toEqual(["click"])
  })
})

describe("caption mode acts on a short pause (#3668)", () => {
  /** An orb whose speech is written down as `said`, one entry per transcription. */
  function talk(said: Array<string | Error>, over: Partial<CaptionDeps> = {}) {
    const goals: string[] = []
    let asked = 0
    const r = session({
      transcribe: async () => { const w = said[Math.min(asked++, said.length - 1)]; if (w instanceof Error) throw w; return w },
      lesson: (a, g, sp) => { goals.push(g); return realLesson(r.acted, "Open")(a, g, sp) },
      ...over,
    })
    const quiet = async (ms: number) => { r.orb.mic(pcm(ms, 0.001)); await sleep(15) }
    return { ...r, goals, quiet, speak: (ms = 600) => r.orb.mic(pcm(ms, 0.2)), asked: () => asked }
  }

  it("a whole request is acted on after 400 ms of quiet, once", async () => {
    const t = talk(["open the settings"])
    t.speak()
    await t.quiet(380)
    expect(t.goals).toEqual([])
    await t.quiet(20)
    expect(t.goals).toEqual(["open the settings"])
    await t.quiet(2_500)
    expect(t.goals).toEqual(["open the settings"])
    expect(t.asked()).toBe(1)
  })

  it("short speech is written down from the quick pause, acted on no sooner, and once (#3822)", async () => {
    const t = talk(["open the settings"], { endpointer: { quickPauseMs: 200 } })
    t.speak()
    await t.quiet(200)
    expect(t.asked()).toBe(1)
    await t.quiet(180)
    expect(t.goals).toEqual([])
    await t.quiet(20)
    expect(t.goals).toEqual(["open the settings"])
    await t.quiet(2_500)
    expect(t.goals).toHaveLength(1)
    expect(t.asked()).toBe(1)
  })

  it("longer speech is written down from 400 ms, acted on at 600 (#3822)", async () => {
    const t = talk(["open the settings and look for the sound page"], { endpointer: { quickPauseMs: 200, quickLongMs: 400 } })
    t.speak(2_000)
    await t.quiet(380)
    expect(t.asked()).toBe(0)
    await t.quiet(20)
    expect(t.asked()).toBe(1)
    await t.quiet(180)
    expect(t.goals).toEqual([])
    await t.quiet(20)
    expect(t.goals).toHaveLength(1)
    expect(t.asked()).toBe(1)
  })

  it("longer speech waits 600 ms", async () => {
    const t = talk(["open the settings and look for the sound page"])
    t.speak(2_000)
    await t.quiet(580)
    expect(t.goals).toEqual([])
    await t.quiet(20)
    expect(t.goals).toHaveLength(1)
  })

  it("a pause the owner set is kept; only stop is sooner", async () => {
    const t = talk(["open the settings"], { fullPause: true })
    t.speak()
    await t.quiet(1_900)
    expect(t.goals).toEqual([])
    await t.quiet(100)
    expect(t.goals).toEqual(["open the settings"])
    const s = talk(["stop"], { fullPause: true })
    s.speak()
    await s.quiet(400)
    expect(s.shown.at(-1)).toContain("Nothing is running.")
  })

  it("half a sentence is not acted on: the rest joins it", async () => {
    const t = talk(["open the", "open the settings"])
    t.speak()
    await t.quiet(700)
    expect(t.goals).toEqual([])
    t.speak()
    await t.quiet(700)
    expect(t.goals).toEqual(["open the settings"])
  })

  it("speech that goes on while the words are written down is not cut", async () => {
    let done: (w: string) => void = () => {}
    let n = 0
    const t = talk([], { transcribe: () => (n++ ? Promise.resolve("open the settings page") : new Promise<string>((r) => { done = r })) })
    t.speak()
    await t.quiet(400)
    t.speak(200)
    done("open the settings")
    await sleep(15)
    expect(t.goals).toEqual([])
    await t.quiet(600)
    expect(t.goals).toEqual(["open the settings page"])
  })

  it("send waits the full pause, then still asks; so does the yes", async () => {
    const pressed: string[] = []
    const t = talk(["send the draft", "yes"], { lesson: realLesson(pressed) })
    t.speak()
    await t.quiet(1_900)
    expect(t.shown).toEqual([])
    await t.quiet(100)
    await until(() => t.shown.some((l) => l.includes("Yes?")))
    await sleep(20)
    expect(pressed).toEqual([])
    t.speak()
    await t.quiet(1_900)
    expect(pressed).toEqual([])
    await t.quiet(100)
    await until(() => pressed.length > 0)
    expect(pressed).toEqual(["click"])
  })

  it("a pause that could not be written down is tried again at the end", async () => {
    const t = talk([new Error("busy"), "open the settings"])
    t.speak()
    await t.quiet(400)
    expect(t.goals).toEqual([])
    await t.quiet(1_600)
    expect(t.goals).toEqual(["open the settings"])
  })

  it("nothing is done after the talk ended", async () => {
    let done: (w: string) => void = () => {}
    const t = talk([], { transcribe: () => new Promise<string>((r) => { done = r }) })
    t.speak()
    await t.quiet(400)
    t.s.stop("close_requested")
    done("open the settings")
    await sleep(15)
    expect(t.goals).toEqual([])
  })

  it("which words wait", () => {
    for (const w of ["open the settings", "scroll down", "stop", "zoom in", "ouvre les réglages", "افتح الإعدادات"]) expect([w, waitsForFullPause(w)]).toEqual([w, null])
    for (const w of ["open the", "ouvre la", "افتح في", "write to Sam and", "open mail,", "look in"]) expect([w, waitsForFullPause(w)]).toEqual([w, "open"])
    for (const w of ["send the draft", "delete this file", "pay the bill", "post it", "envoie le message", "احذف الملف", "yes", "go ahead", "press enter"]) expect([w, waitsForFullPause(w)]).toEqual([w, "risky"])
    for (const w of ["type hello world", "write thanks for your help", "écris bonjour Sami"]) expect([w, waitsForFullPause(w)]).toEqual([w, "typing"])
    expect(waitsForFullPause("Open.")).toBe("one word")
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

  it("knows a pause the owner wrote from the default, also when they are the same", () => {
    expect(cfg({ engine: "caption" }).voice.live).toMatchObject({ turnPauseMs: 2000 })
    expect(cfg({ engine: "caption" }).voice.live.turnPauseSet).toBeUndefined()
    expect(cfg({ engine: "caption", turnPauseMs: 2000 }).voice.live.turnPauseSet).toBe(true)
    const open = (live: any) => liveSessionFactory({ config: () => cfg(live), askUrl: "http://x/ask", usage: usage(), log: () => {}, caption, keyOf: () => "xi" })(new FakeOrb(), { url: "/voice/live" }) as any
    expect(open({ engine: "caption" }).d.fullPause).toBeUndefined()
    expect(open({ engine: "caption", turnPauseMs: 900 }).d.fullPause).toBe(true)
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
