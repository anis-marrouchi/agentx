import { afterEach, describe, expect, it, vi } from "vitest"
import { mkdtempSync, rmSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { Endpointer, wavOf } from "../src/voice/live/endpointer"
import { isLiveNoise } from "../src/voice/noise"
import { ClaudeVoiceSession, CLAUDE_VOICE_MODEL, unfinished, FILLER_LINES, HandoffTap, openerCarried, pickFiller, runningNote, TALK_MODEL_RULE, UNHEARD_LINE, type ClaudeVoiceDeps, type LiveLine } from "../src/voice/live/claude-voice"
import { elevenLabsPcmSpeaker } from "../src/voice/live/elevenlabs-stream"
import type { OrbSocket } from "../src/voice/live/session"
import { LiveUsageStore } from "../src/voice/live/usage-store"
import { DROPPED } from "../src/voice/instant-queue"
import { TalkRecordStore } from "../src/voice/live/talk-records"
import { bridgeOf, urgentOf } from "../src/voice/live/late-results"
import { CALL_GONE, claudeVoiceChat, claudeVoiceRuns, claudeVoiceWorkChat, liveCallOf, liveSessionFactory, talkModelOf, testLive } from "../src/daemon/voice-live-wiring"
import { daemonConfigSchema } from "../src/daemon/config"
import { InstantQueue } from "../src/voice/instant-queue"

// #2796: the Claude voice engine — hands-free turns, the agent's answer
// said sentence by sentence as it is written, and cut-in.

/** 20 ms of 16 kHz PCM16 at `amp` (0..1), a square wave. */
const frame = (amp: number): Buffer => {
  const b = Buffer.alloc(640)
  for (let i = 0; i < 320; i++) b.writeInt16LE(Math.round((i % 2 ? 1 : -1) * amp * 32767), i * 2)
  return b
}
const ms = (n: number, amp: number): Buffer => Buffer.concat(Array.from({ length: n / 20 }, () => frame(amp)))
const SPEECH = 0.2
const QUIET = 0.001

class FakeOrb implements OrbSocket {
  out: Array<string | Buffer> = []
  closed = false
  private handlers: Record<string, Function[]> = {}
  send(d: string | Buffer) { this.out.push(d) }
  close() { this.closed = true }
  on(event: string, fn: Function) { (this.handlers[event] ??= []).push(fn) }
  mic(data: Buffer) { for (const f of this.handlers.message ?? []) f(data, true) }
  say(text: string) { for (const f of this.handlers.message ?? []) f(Buffer.from(text), false) }
  get events(): any[] { return this.out.filter((x) => typeof x === "string").map((x) => JSON.parse(x as string)) }
  get audio(): Buffer[] { return this.out.filter((x) => Buffer.isBuffer(x)) as Buffer[] }
}

const tick = () => new Promise((r) => setTimeout(r, 0))
async function until(cond: () => boolean, limit = 200): Promise<void> {
  for (let i = 0; i < limit && !cond(); i++) await tick()
  if (!cond()) throw new Error("condition not met")
}

let dirs: string[] = []
afterEach(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); dirs = [] })
const usage = () => { const d = mkdtempSync(join(tmpdir(), "cv-")); dirs.push(d); return new LiveUsageStore(join(d, "usage.jsonl")) }
const talks = () => { const d = mkdtempSync(join(tmpdir(), "cvt-")); dirs.push(d); return new TalkRecordStore(d) }

/** The 800 ms end and no early pause, which the tests before #3312 were written for. */
const OLD_END = { endMs: 800, pauseMs: 0 }

describe("Endpointer", () => {
  it("finds a turn: start after speech, end after 800 ms of quiet, with the pre-roll", () => {
    const ep = new Endpointer(OLD_END)
    expect(ep.push(ms(400, QUIET))).toEqual([])
    const start = ep.push(ms(100, SPEECH))
    expect(start.map((e) => e.type)).toEqual(["start"])
    expect(ep.push(ms(500, SPEECH))).toEqual([])
    expect(ep.push(ms(700, QUIET))).toEqual([])
    const end = ep.push(ms(120, QUIET))
    expect(end).toHaveLength(1)
    const e = end[0] as { type: "end"; audio: Buffer; voicedMs: number }
    expect(e.voicedMs).toBeGreaterThanOrEqual(560)
    // At least 300 ms before the speech + 600 ms speech + 800 ms quiet.
    expect(e.audio.length).toBeGreaterThanOrEqual((300 + 600 + 800) / 20 * 640)
    expect(e.audio.length).toBeLessThanOrEqual((400 + 600 + 800) / 20 * 640)
  })

  describe("a thinking pause does not end the owner's turn (#3312, Anis 12-10: \"You cut me off a lot\")", () => {
    it("a 1.5 s pause mid-sentence does not end it; 2.5 s of quiet does", () => {
      const ep = new Endpointer()
      ep.push(ms(200, QUIET))
      expect(ep.push(ms(600, SPEECH)).map((e) => e.type)).toEqual(["start"])
      // "We have a pr-" … thinking for 1.5 s … "the Stripe one."
      expect(ep.push(ms(1500, QUIET)).map((e) => e.type)).toEqual(["pause"])
      expect(ep.speaking).toBe(true)
      expect(ep.push(ms(600, SPEECH))).toEqual([])
      const end = ep.push(ms(2500, QUIET))
      expect(end.map((e) => e.type)).toEqual(["pause", "end"])
      const e = end[1] as { type: "end"; voicedMs: number; early: boolean }
      // Both parts are one turn.
      expect(e.voicedMs).toBeGreaterThanOrEqual(1100)
      expect(e.early).toBe(true)
      expect(ep.endMs).toBe(2000)
    })

    it("#3597: short speech gets its pause after 400 ms, longer speech after 600 ms; the end stays at 2 s", () => {
      const short = new Endpointer({})
      short.push(Buffer.concat([ms(200, QUIET), ms(400, SPEECH)]))
      expect(short.push(ms(380, QUIET)).map((e) => e.type)).toEqual([])
      expect(short.push(ms(20, QUIET)).map((e) => e.type)).toEqual(["pause"])
      expect(short.push(ms(1_600, QUIET)).map((e) => e.type)).toEqual(["end"])
      const long = new Endpointer({})
      long.push(Buffer.concat([ms(200, QUIET), ms(1_600, SPEECH)]))
      expect(long.push(ms(400, QUIET)).map((e) => e.type)).toEqual([])
      expect(long.push(ms(200, QUIET)).map((e) => e.type)).toEqual(["pause"])
    })

    it("#3615: a quick pause comes first for short speech, rounded up to whole frames; both pauses of one silence share `at`", () => {
      const short = new Endpointer({ quickPauseMs: 150 })
      short.push(Buffer.concat([ms(200, QUIET), ms(400, SPEECH)]))
      expect(short.push(ms(140, QUIET))).toEqual([])
      const [quick] = short.push(ms(20, QUIET)) as Array<{ type: string; quick?: boolean; at: number }>
      expect(quick).toMatchObject({ type: "pause", quick: true })
      const [normal] = short.push(ms(240, QUIET)) as Array<{ type: string; quick?: boolean; at: number }>
      expect(normal.type).toBe("pause")
      expect(normal.quick).toBeUndefined()
      expect(normal.at).toBe(quick.at)
      // Longer speech, or none set: no quick pause.
      const long = new Endpointer({ quickPauseMs: 150 })
      long.push(Buffer.concat([ms(200, QUIET), ms(1_600, SPEECH)]))
      expect(long.push(ms(580, QUIET))).toEqual([])
      const off = new Endpointer({})
      off.push(Buffer.concat([ms(200, QUIET), ms(400, SPEECH)]))
      expect(off.push(ms(380, QUIET))).toEqual([])
    })

    it("#3476: endNow ends a turn only on a pause with no speech after it", () => {
      const ep = new Endpointer({})
      ep.push(Buffer.concat([ms(200, QUIET), ms(400, SPEECH), ms(200, QUIET)]))
      expect(ep.endNow()).toBeNull()
      ep.push(ms(200, QUIET))
      expect(ep.quietMs).toBe(400)
      expect(ep.endNow()?.type).toBe("end")
      expect(ep.speaking).toBe(false)
      expect(ep.push(ms(2_000, QUIET))).toEqual([])
    })

    it("the pause that ends a turn is set in voice settings", () => {
      const ep = new Endpointer({ endMs: 1200 })
      ep.push(ms(200, QUIET))
      ep.push(ms(600, SPEECH))
      expect(ep.push(ms(1100, QUIET)).map((e) => e.type)).toEqual(["pause"])
      expect(ep.push(ms(120, QUIET)).map((e) => e.type)).toEqual(["end"])
    })

    it("speech after a pause gives a new pause with all of it, so the end's words are the latest pause's", () => {
      const ep = new Endpointer()
      ep.push(ms(200, QUIET))
      ep.push(ms(600, SPEECH))
      const first = ep.push(ms(700, QUIET))
      ep.push(ms(400, SPEECH))
      const out = ep.push(ms(2000, QUIET))
      expect(out.map((e) => e.type)).toEqual(["pause", "end"])
      const a = (first[0] as { audio: Buffer }).audio.length
      expect((out[0] as { audio: Buffer }).audio.length).toBeGreaterThan(a)
      expect((out[1] as { early: boolean }).early).toBe(true)
    })
  })

  it("drops a click shorter than the least speech", () => {
    const ep = new Endpointer(OLD_END)
    expect(ep.push(ms(100, SPEECH)).map((e) => e.type)).toEqual(["start"])
    expect(ep.push(ms(1000, QUIET))).toEqual([])
  })

  it("needs louder and longer speech while the voice plays (echo is not a cut-in)", () => {
    const ep = new Endpointer(OLD_END)
    ep.push(ms(200, QUIET))
    expect(ep.push(ms(200, 0.02), true)).toEqual([]) // echo level
    expect(ep.push(ms(300, SPEECH), true).map((e) => e.type)).toEqual(["start"])
  })

  it("the voice's own echo does not raise the cut-in gate (#2839)", () => {
    // 12-01 05:0xZ: Anis spoke over the voice and it went on. The quiet level
    // followed the echo while the voice played, so the cut-in gate climbed
    // to 9 times the echo and normal speech no longer passed it.
    const ep = new Endpointer(OLD_END)
    ep.push(ms(400, QUIET))
    expect(ep.push(ms(3000, 0.03), true)).toEqual([]) // 3 s of echo, under the cut-in gate
    expect(ep.push(ms(300, 0.1), true).map((e) => e.type)).toEqual(["start"])
  })

  it("keeps the loudest microphone level heard while the voice played, for the log", () => {
    const ep = new Endpointer(OLD_END)
    ep.push(ms(400, QUIET))
    expect(ep.takePlayPeak()).toBeNull()
    ep.push(ms(200, 0.02), true)
    const p = ep.takePlayPeak()!
    expect(p.peak).toBeCloseTo(0.02, 3)
    expect(p.gate).toBeCloseTo(0.036, 3)
    expect(p).toMatchObject({ runMs: 0, needMs: 240 }) // never above the gate
    expect(ep.takePlayPeak()).toBeNull() // taken once
  })

  it("a person speaking over the voice cuts in though the level dips between syllables (#2839)", () => {
    // 12-01 08:0x–08:2xZ: mic peaks of 0.099, 0.095 and 0.181 against a gate
    // of 0.036 while the voice played, and no cut-in. One 20 ms frame under
    // the gate restarted the 240 ms count, and speech dips that often.
    const ep = new Endpointer(OLD_END)
    ep.push(ms(400, QUIET))
    const evs = []
    for (let i = 0; i < 5; i++) evs.push(...ep.push(ms(80, 0.1), true), ...ep.push(ms(40, 0.01), true))
    expect(evs.map((e) => e.type)).toEqual(["start"])
  })

  it("short loud sounds far apart while the voice plays are still no cut-in", () => {
    const ep = new Endpointer(OLD_END)
    ep.push(ms(400, QUIET))
    const evs = []
    for (let i = 0; i < 12; i++) evs.push(...ep.push(ms(60, 0.1), true), ...ep.push(ms(200, 0.01), true))
    expect(evs).toEqual([])
    const p = ep.takePlayPeak()!
    expect(p.runMs).toBeLessThan(240)
    expect(p).toMatchObject({ needMs: 240, allMs: 720 })
  })

  describe("a person over the voice cuts in word by word, gaps between words and all (#2839, talk live-c2cecaa4)", () => {
    // 12-01 10:08–10:25Z: three times Anis spoke over the voice and the count
    // stopped short, "loud for 160 / 220 / 180 of 240 ms". A gap over 100 ms
    // set it back to 0, and every gap between two words is that long, so each
    // word started again from nothing. Echo in the same talk: 0 or 40 ms.
    const overVoice = (onMs: number, peak: number, gapMs: number) => {
      const ep = new Endpointer(OLD_END)
      ep.push(ms(400, QUIET))
      const evs = []
      for (let i = 0; i < 4; i++) evs.push(...ep.push(ms(onMs, peak), true), ...ep.push(ms(gapMs, 0.01), true))
      return evs.map((e) => e.type)
    }
    it("10:18:26Z: words of 160 ms at 0.185, 140 ms apart", () => expect(overVoice(160, 0.185, 140)).toEqual(["start"]))
    it("10:23:53Z: words of 220 ms at 0.189, 200 ms apart", () => expect(overVoice(220, 0.189, 200)).toEqual(["start"]))
    it("10:24:10Z: words of 180 ms at 0.124, 160 ms apart", () => expect(overVoice(180, 0.124, 160)).toEqual(["start"]))

    it("echo as loud as in that talk (40 ms over the gate now and then) is still no cut-in", () => {
      const ep = new Endpointer(OLD_END)
      ep.push(ms(400, QUIET))
      const evs = []
      for (let i = 0; i < 20; i++) evs.push(...ep.push(ms(40, 0.04), true), ...ep.push(ms(160, 0.034), true))
      expect(evs).toEqual([])
      expect(ep.takePlayPeak()!.runMs).toBeLessThan(240)
    })
  })

  it("speech that began before the voice cuts in once the voice plays over it (#2839)", () => {
    // A line said after the longest hold started over the person: their turn
    // had already started, so no second start came and nothing could cut in.
    const ep = new Endpointer(OLD_END)
    ep.push(ms(400, QUIET))
    expect(ep.push(ms(200, SPEECH)).map((e) => e.type)).toEqual(["start"])
    expect(ep.push(ms(200, SPEECH), true)).toEqual([])
    expect(ep.push(ms(60, SPEECH), true).map((e) => e.type)).toEqual(["start"])
    // Once per stretch of voice, and the turn still ends as one recording.
    expect(ep.push(ms(400, SPEECH), true)).toEqual([])
    const end = ep.push(ms(900, QUIET))
    expect(end.map((e) => e.type)).toEqual(["end"])
  })

  it("a turn under way with only the voice's echo over it is no cut-in", () => {
    const ep = new Endpointer(OLD_END)
    ep.push(ms(400, QUIET))
    ep.push(ms(200, SPEECH))
    expect(ep.push(ms(600, 0.03), true)).toEqual([])
  })

  it("accepts audio in uneven chunks", () => {
    const ep = new Endpointer(OLD_END)
    const all = Buffer.concat([ms(200, QUIET), ms(400, SPEECH), ms(900, QUIET)])
    const evs = []
    for (let i = 0; i < all.length; i += 333) evs.push(...ep.push(all.subarray(i, i + 333)))
    expect(evs.map((e) => e.type)).toEqual(["start", "end"])
  })

  describe("near voice only (#2848, Anis 12-01: children in the room)", () => {
    const OWNER = 0.2
    const FAR = 0.06 // above the room gate (3 × quiet), under half the owner's level
    const turn = (ep: Endpointer, amp: number, loud = false) =>
      ep.push(Buffer.concat([ms(200, QUIET), ms(400, amp), ms(900, QUIET)]), loud)

    it("a first turn before any level is learned still opens, and reports its level", () => {
      const ep = new Endpointer(OLD_END)
      const evs = turn(ep, FAR)
      expect(evs.map((e) => e.type)).toEqual(["start", "end"])
      expect((evs[1] as any).level).toBeCloseTo(FAR, 3)
    })

    it("once the owner's level is learned, a far voice opens no turn; the owner still does", () => {
      const ep = new Endpointer(OLD_END)
      ep.learnOwner(OWNER)
      expect(turn(ep, FAR)).toEqual([])
      expect(turn(ep, OWNER).map((e) => e.type)).toEqual(["start", "end"])
      expect(ep.stats.farStarts).toBe(1)
      expect(ep.stats.owner).toBeCloseTo(OWNER, 3)
    })

    it("a far voice is no cut-in while the voice plays; the owner's is", () => {
      const ep = new Endpointer(OLD_END)
      ep.push(ms(400, QUIET))
      ep.learnOwner(OWNER)
      expect(ep.push(ms(400, FAR), true)).toEqual([])
      ep.push(ms(200, QUIET), true)
      expect(ep.push(ms(300, OWNER), true).map((e) => e.type)).toEqual(["start"])
    })

    it("the owner's quieter syllables do not end a turn under way", () => {
      const ep = new Endpointer(OLD_END)
      ep.learnOwner(OWNER)
      ep.push(ms(200, QUIET))
      expect(ep.push(ms(200, OWNER)).map((e) => e.type)).toEqual(["start"])
      expect(ep.push(ms(1000, FAR))).toEqual([]) // softer, but still speech
      const end = ep.push(ms(900, QUIET))
      expect(end.map((e) => e.type)).toEqual(["end"])
      expect((end[0] as any).voicedMs).toBeGreaterThanOrEqual(1100)
    })
  })

  it("wraps PCM as a 16 kHz mono WAV", () => {
    const w = wavOf(Buffer.alloc(320))
    expect(w.subarray(0, 4).toString()).toBe("RIFF")
    expect(w.readUInt32LE(24)).toBe(16000)
    expect(w.readUInt32LE(40)).toBe(320)
  })
})

type Ask = ClaudeVoiceDeps["ask"]
function session(over: Partial<ClaudeVoiceDeps> = {}) {
  const orb = new FakeOrb()
  const said: string[] = []
  const cancelled: string[] = []
  const logs: string[] = []
  const store = usage()
  const s = new ClaudeVoiceSession(orb, {
    agent: "pm-agent",
    transcribe: async () => "what is on my list",
    ask: async (_a, _m, on) => { on.onText("Two things. "); on.onText("The release and the review."); return "Two things. The release and the review." },
    cancel: (a) => cancelled.push(a),
    speak: async (text, _sig, onPcm) => { said.push(text); onPcm(Buffer.alloc(4800)) },
    usage: store,
    log: (l) => logs.push(l),
    random: () => 0, // fillers in list order, so tests can name them
    // The talks below were written for the old 800 ms end; #3312's own tests set theirs.
    endpointer: { endMs: 800 },
    ...over,
  })
  return { s, orb, said, cancelled, logs, store }
}
const talk = (orb: FakeOrb) => orb.mic(Buffer.concat([ms(200, QUIET), ms(400, SPEECH), ms(900, QUIET)]))

describe("ClaudeVoiceSession", () => {
  it("gives the agent what the drawing on the screen shows, before the words (#3980)", async () => {
    const asked: string[] = []
    let seen = "The ball is rolling down."
    const { s, orb } = session({ onScreen: () => seen, ask: async (_a, m, on) => { asked.push(m); on.onText("Done."); return "Done." } })
    await s.start()
    talk(orb)
    await until(() => asked.length === 1)
    expect(asked[0]).toContain("On their screen now")
    expect(asked[0].indexOf("The ball is rolling down.")).toBeLessThan(asked[0].indexOf("what is on my list"))
    s.stop("closed")
    seen = ""
    const again = session({ onScreen: () => seen, ask: async (_a, m, on) => { asked.push(m); on.onText("Done."); return "Done." } })
    await again.s.start()
    talk(again.orb)
    await until(() => asked.length === 2)
    expect(asked[1]).toBe("what is on my list")
  })

  it("says each sentence as the agent writes it, in order, and logs the timings", async () => {
    const asked: string[] = []
    const { s, orb, said, logs } = session({ ask: async (a, m, on) => { asked.push(`${a}:${m}`); on.onStart?.(); on.onText("Two things. The rel"); on.onText("ease and the review."); return "" } })
    await s.start()
    expect(orb.events[0]).toEqual({ type: "ready" })
    talk(orb)
    await until(() => said.length === 2)
    expect(asked).toEqual(["pm-agent:what is on my list"])
    expect(said).toEqual(["Two things.", "The release and the review."])
    expect(orb.audio.length).toBe(2)
    await until(() => logs.some((l) => l.includes("timings")))
    expect(logs.find((l) => l.includes("timings"))).toMatch(/timings after 800 ms of silence: written down \d+ ms, agent started \d+ ms, first words \d+ ms, first audio \d+ ms/)
  })

  it("shows the phone's Chat both sides as text, and sends the orb no such frame (#3269)", async () => {
    for (const via of ["phone", "orb"] as const) {
      const { s, orb, said } = session({ via })
      await s.start()
      talk(orb)
      await until(() => said.length === 2)
      const turns = orb.events.filter((e) => e.type === "turn")
      s.stop()
      expect(turns).toEqual(via === "orb" ? [] : [
        { type: "turn", n: 1, you: "what is on my list" },
        { type: "turn", n: 1, agent: "Two things." },
        { type: "turn", n: 1, agent: "Two things. The release and the review." },
      ])
    }
  })

  it("starts the agent's process when the talk opens and lets it go at the end (#3410)", async () => {
    const seen: unknown[] = []
    const { s } = session({ talkModel: "claude-haiku-5-5", warm: (a, o) => { seen.push([a, o]); return () => seen.push("let go") } })
    await s.start()
    expect(seen).toEqual([["pm-agent", { model: "claude-haiku-5-5" }]])
    s.stop()
    s.stop()
    expect(seen.slice(1)).toEqual(["let go"])
  })

  it("puts the time to the first tool call on the timings line, once (#3410)", async () => {
    const { s, orb, logs } = session({ ask: async (_a, _m, on) => { on.onTool("Drawing"); on.onTool("Drawing more"); on.onText("Done."); return "Done." } })
    await s.start()
    talk(orb)
    await until(() => logs.some((l) => l.includes("timings")))
    expect(logs.find((l) => l.includes("timings"))!.match(/first tool call \d+ ms/g)).toHaveLength(1)
  })

  it("sends each line's words just before its first audio, never a filler's (#2950)", async () => {
    const { s, orb, said } = session({ ask: async (_a, _m, on) => { on.onTool("Checking GitLab"); on.onText("Two issues are open."); return "" } })
    await s.start()
    talk(orb)
    await until(() => said.length === 2)
    // The order on the socket: each said frame right before that line's audio.
    const seq = orb.out.filter((x) => Buffer.isBuffer(x) || JSON.parse(x as string).type === "said")
      .map((x) => (Buffer.isBuffer(x) ? "audio" : JSON.parse(x as string).text))
    expect(said).toEqual([FILLER_LINES[0], "Two issues are open."])
    expect(seq).toEqual(["audio", "Two issues are open.", "audio"])
  })

  it("the opener of an answered call is shown as it is said (#2950)", async () => {
    const { s, orb } = session({ opener: "[Call answered] why", ask: async (_a, _m, on) => { on.onText("Hi Anis. The release needs your yes."); return "" } })
    await s.start()
    await until(() => orb.events.filter((e) => e.type === "said").length === 2)
    expect(orb.events.filter((e) => e.type === "said").map((e) => e.text)).toEqual(["Hi Anis.", "The release needs your yes."])
  })

  it("puts the tokens the run read on the timings line (#2902)", async () => {
    const { s, orb, logs } = session({ ask: async (_a, _m, on) => { on.onText("Done."); on.onRead?.(14_200); return "Done." } })
    await s.start()
    talk(orb)
    await until(() => logs.some((l) => l.includes("timings")))
    expect(logs.find((l) => l.includes("timings"))).toMatch(/first words \d+ ms, read 14200 tokens/)
  })

  it("speaks the whole answer when the run streams no text", async () => {
    const { s, orb, said } = session({ ask: async () => "Done. It is merged." })
    await s.start()
    talk(orb)
    await until(() => said.length === 2)
    expect(said).toEqual(["Done.", "It is merged."])
  })

  it("shows the agent working while it calls tools", async () => {
    const { s, orb, said } = session({ ask: async (_a, _m, on) => { on.onTool(); on.onText("Found it."); return "Found it." } })
    await s.start()
    talk(orb)
    await until(() => said.length === 1)
    await until(() => orb.events.some((e) => e.type === "working" && e.tasks === 0))
    expect(orb.events.filter((e) => e.type === "working").map((e) => e.tasks)).toEqual([1, 0])
  })

  it("sends the step line on the working frame, only when it changes (#2838)", async () => {
    const { s, orb, said } = session({ ask: async (_a, _m, on) => {
      on.onTool("Searching the web"); on.onTool("Searching the web"); on.onTool(); on.onTool("Reading a web page")
      on.onText("Found it."); return "Found it."
    } })
    await s.start()
    talk(orb)
    await until(() => said.length === 2)
    await until(() => orb.events.some((e) => e.type === "working" && e.tasks === 0))
    expect(orb.events.filter((e) => e.type === "working").map((e) => e.doing ?? null))
      .toEqual(["Searching the web", "Reading a web page", null])
    // A filler is said for the first call; the quick second call only shows (#2838).
    expect(said).toEqual([FILLER_LINES[0], "Found it."])
  })

  describe("says a human filler line while the voice is quiet, the step stays on the pill (#2838, Anis 12-01)", () => {
    const sleep = (n: number) => new Promise((r) => setTimeout(r, n))

    it("says a filler, the pill shows the step, and logs how soon", async () => {
      const { s, orb, said, logs } = session({ ask: async (_a, _m, on) => { on.onTool("Checking GitHub"); await sleep(20); on.onText("Two PRs are open."); return "" } })
      await s.start()
      talk(orb)
      await until(() => said.length === 2)
      const pill = orb.events.find((e) => e.type === "working" && e.doing)?.doing
      expect(pill).toBe("Checking GitHub")
      expect(said).toEqual([FILLER_LINES[0], "Two PRs are open."])
      expect(logs.some((l) => /turn 1 said a filler line \d+ ms after the call/.test(l))).toBe(true)
    })

    it("never speaks a tool name, command, path or id, only filler lines", async () => {
      const steps = ["Running a command", "Bash: git status", "Reading /Users/x/.env", "mcp__agentx__agentx_send_agent", "Checking PR #2857"]
      const { s, orb, said } = session({
        random: Math.random,
        ask: async (_a, _m, on) => { for (const st of steps) { on.onTool(st); await sleep(10) } on.onText("Done."); return "" },
        now: (() => { let t = 0; return () => (t += 5_000) })(), // every call is past the gap
      })
      await s.start()
      talk(orb)
      await until(() => orb.events.some((e) => e.type === "working" && e.tasks === 0), 2000)
      expect(orb.events.filter((e) => e.type === "working" && e.doing).map((e) => e.doing)).toEqual(steps)
      await until(() => said.includes("Done."), 2000)
      const fillers = said.slice(0, -1)
      expect(fillers.length).toBeGreaterThan(1)
      for (const line of fillers) {
        expect(FILLER_LINES).toContain(line)
        for (const st of steps) expect(line).not.toContain(st)
        expect(line).not.toMatch(/git|bash|mcp|agentx|\/|#\d|command|tool/i)
      }
      for (let i = 1; i < fillers.length; i++) expect(fillers[i]).not.toBe(fillers[i - 1])
    })

    it("pickFiller never repeats the last line and only gives filler lines", () => {
      let last = ""
      for (let i = 0; i < 200; i++) {
        const next = pickFiller(last)
        expect(FILLER_LINES).toContain(next)
        expect(next).not.toBe(last)
        last = next
      }
      expect(pickFiller(FILLER_LINES[0], () => 0.9999)).toBe(FILLER_LINES[FILLER_LINES.length - 1])
    })

    it("not said while an answer sentence is still queued or playing", async () => {
      const { s, orb, said } = session({
        ask: async (_a, _m, on) => { on.onText("Let me check GitHub. "); on.onTool("Checking GitHub"); on.onText("Two PRs are open."); return "" },
        speak: async (text, _sig, onPcm) => { said.push(text); await sleep(5); onPcm(Buffer.alloc(48)) },
      })
      await s.start()
      talk(orb)
      await until(() => said.length === 2)
      await sleep(30)
      expect(said).toEqual(["Let me check GitHub.", "Two PRs are open."])
    })

    it("back-to-back calls: one filler, not another within 3 s", async () => {
      const { s, orb, said } = session({
        ask: async (_a, _m, on) => {
          on.onTool("Checking GitHub"); await sleep(20)
          on.onTool("Reading a file"); await sleep(20)
          on.onTool("Checking GitHub"); await sleep(20)
          on.onText("Done."); return ""
        },
      })
      await s.start()
      talk(orb)
      await until(() => said.includes("Done."))
      expect(said).toEqual([FILLER_LINES[0], "Done."])
    })

    it("held while the person speaks, said once they stop", async () => {
      let go!: () => void
      let n = 0
      const { s, orb, said } = session({
        transcribe: async () => (++n === 1 ? "what is open" : ""),
        ask: async (_a, _m, on, signal) => {
          await new Promise<void>((r) => { go = r; signal.addEventListener("abort", () => r()) })
          on.onTool("Checking GitHub")
          await new Promise((r) => setTimeout(r, 400))
          on.onText("Two PRs.")
          return ""
        },
      })
      await s.start()
      talk(orb)
      await until(() => typeof go === "function")
      orb.mic(ms(400, SPEECH)) // the person speaks, the voice is quiet
      go() // the tool call starts while they speak
      await sleep(100)
      expect(said).toEqual([])
      orb.mic(ms(900, QUIET)) // they stop (a sound with no words)
      await until(() => said.length >= 1, 2000)
      expect(said[0]).toBe(FILLER_LINES[0])
    })

    it("cut-in over the filler line stops it, and the words go with the next turn", async () => {
      const asked: string[] = []
      let n = 0
      const { s, orb, said, cancelled } = session({
        transcribe: async () => (++n === 1 ? "book a meeting" : "with Hakim"),
        ask: async (_a, m, on, signal) => {
          asked.push(m)
          if (asked.length > 1) return "Booked."
          on.onTool("Checking the calendar")
          await new Promise((r) => signal.addEventListener("abort", r))
          return ""
        },
        speak: async (text, _sig, onPcm) => { said.push(text); onPcm(Buffer.alloc(48_000 * 2)) }, // 2 s of voice
      })
      await s.start()
      talk(orb)
      await until(() => said.length === 1)
      orb.mic(ms(400, SPEECH)) // the person speaks over the filler line
      expect(orb.events.some((e) => e.type === "flush")).toBe(true)
      expect(cancelled).toEqual(["pm-agent"])
      orb.mic(ms(900, QUIET))
      await until(() => asked.length === 2)
      expect(asked[1]).toBe("book a meeting with Hakim") // a filler line is not an answer
    })
  })

  describe("onLine: what the voice says, for a screen", () => {
    it("each line starts when its audio does, one after the other, and ends with its length; fillers are left out", async () => {
      const lines: LiveLine[] = []
      const { s, orb } = session({
        now: () => 1_000_000,
        onLine: (l) => lines.push(l),
        ask: async (_a, _m, on) => { on.onTool("Checking GitHub"); on.onText("Two things. "); on.onText("The review."); return "" },
        speak: async (_t, _sig, onPcm) => { onPcm(Buffer.alloc(2401)); onPcm(Buffer.alloc(2399)) }, // 100 ms, cut mid-sample
      })
      await s.start()
      talk(orb)
      await until(() => lines.filter((l) => l.state === "end").length === 2, 2000)
      expect(lines.map((l) => l.state)).toEqual(["start", "end", "start", "end"])
      const [a, aEnd, b] = lines as any[]
      expect(a).toMatchObject({ talk: s.id, line: 1, agentId: "pm-agent", text: "Two things." })
      expect(aEnd).toEqual({ state: "end", talk: s.id, line: 1, ms: 100 })
      expect(b).toMatchObject({ line: 2, text: "The review." })
      expect(b.startsAt - a.startsAt).toBe(100)
    })

    it("a cut-in says cut, with no end after it for the line; a listener that throws does not stop the voice", async () => {
      const lines: LiveLine[] = []
      const { s, orb, said, logs } = session({
        onLine: (l) => { lines.push(l); throw new Error("screen gone") },
        ask: async (_a, _m, on, signal) => { on.onText("First sentence. "); await new Promise((r) => signal.addEventListener("abort", r)); return "" },
        speak: async (text, sig, onPcm) => { said.push(text); onPcm(Buffer.alloc(48_000 * 2)); await new Promise((r) => sig.addEventListener("abort", r)) },
      })
      await s.start()
      talk(orb)
      await until(() => said.length === 1)
      orb.mic(ms(400, SPEECH))
      await tick()
      expect(lines.map((l) => l.state)).toEqual(["start", "cut"])
      expect(logs.some((l) => l.includes("line not reported: screen gone"))).toBe(true)
    })

    it("a speech failure after the first audio still ends the line, once, with the audio sent", async () => {
      const lines: LiveLine[] = []
      const { s, orb } = session({
        onLine: (l) => lines.push(l),
        ask: async (_a, _m, on) => { on.onText("First sentence. "); return "" },
        speak: async (_t, _sig, onPcm) => { onPcm(Buffer.alloc(4800)); throw new Error("tts broke") },
      })
      await s.start()
      talk(orb)
      await until(() => lines.some((l) => l.state === "end"), 2000)
      await tick()
      expect(lines.map((l) => l.state)).toEqual(["start", "end"])
      expect(lines[1]).toMatchObject({ line: 1, ms: 100 })
    })

    it("an aborted turn ends its open line once; a cut after it adds no second ending", async () => {
      const lines: LiveLine[] = []
      const { s, orb, said } = session({
        onLine: (l) => lines.push(l),
        ask: async (_a, _m, on, signal) => { on.onText("First sentence. "); await new Promise((r) => signal.addEventListener("abort", r)); return "" },
        speak: async (text, sig, onPcm) => { said.push(text); onPcm(Buffer.alloc(4800)); await new Promise((r) => sig.addEventListener("abort", r)) },
      })
      await s.start()
      talk(orb)
      await until(() => said.length === 1)
      s.stop("close_requested") // aborts the turn, then the talk's cut
      await tick()
      const states = lines.map((l) => l.state)
      expect(states[0]).toBe("start")
      expect(states.filter((x) => x === "end").length + states.filter((x) => x === "cut").length).toBeGreaterThanOrEqual(1)
      expect(states.filter((x) => x === "end").length).toBeLessThanOrEqual(1)
    })
  })

  describe("drawings follow the spoken answer (#3967)", () => {
    const DRAW = '```agentx:ui\n{"draw":{"kind":"steps","items":[{"t":"Boil","at":"boil"},{"t":"Pour","at":"pour"}]}}\n```'
    const shown = (lines: LiveLine[]) => lines.filter((l) => l.state === "draw") as Array<Extract<LiveLine, { state: "draw" }>>

    it("sends the drawing for the answer's first line while the run is still going, and never says it", async () => {
      const lines: LiveLine[] = []
      let end!: () => void
      const { s, orb, said, logs } = session({
        onLine: (l) => lines.push(l),
        ask: async (_a, _m, on) => { on.onText("First boil it. "); on.onText("Then pour it.\n```agent"); on.onText(DRAW.slice(8)); await new Promise<void>((r) => { end = r }); return "" },
      })
      await s.start()
      talk(orb)
      await until(() => shown(lines).length === 1 && said.length === 2, 2000)
      expect(shown(lines)[0]).toMatchObject({ talk: s.id, line: 1, draw: [{ kind: "steps" }] })
      expect(lines.findIndex((l) => l.state === "start")).toBeLessThan(lines.findIndex((l) => l.state === "draw"))
      expect(logs.some((l) => l.includes("drawing sent for line 1: steps"))).toBe(true)
      end()
      await until(() => logs.some((l) => l.includes("timings after")))
      expect(said).toEqual(["First boil it.", "Then pour it."])
      expect(shown(lines)).toHaveLength(1)
    })

    // As it is streamed: the line break comes with the first words after the tool.
    it.each([["Let me look. ", "Boil it. "], ["Let me look.", "\n\nBoil it. "]])("after a tool the drawing belongs to the answer, not to the words before the tool (%j)", async (before, after) => {
      const lines: LiveLine[] = []
      const { s, orb, said } = session({
        onLine: (l) => lines.push(l),
        ask: async (_a, _m, on) => {
          on.onText(before)
          on.onTool("Reading")
          await until(() => said.length === 1, 2000) // heard while the tool runs
          on.onText(after)
          on.onText("Pour it.\n" + DRAW)
          return ""
        },
      })
      await s.start()
      talk(orb)
      await until(() => shown(lines).length === 1, 2000)
      const first = lines.find((l) => l.state === "start" && l.text === "Boil it.") as any
      expect(shown(lines)[0].line).toBe(first.line)
      expect(said[0]).toBe("Let me look.")
    })

    it("an answer that comes whole is treated the same", async () => {
      const lines: LiveLine[] = []
      const { s, orb, said } = session({ onLine: (l) => lines.push(l), ask: async () => `Boil it. Pour it.\n${DRAW}` })
      await s.start()
      talk(orb)
      await until(() => shown(lines).length === 1 && said.length === 2, 2000)
      expect(said).toEqual(["Boil it.", "Pour it."])
    })

    it("a drawing that is not valid is left out with its reason in the log; the words are said", async () => {
      const lines: LiveLine[] = []
      const { s, orb, said, logs } = session({ onLine: (l) => lines.push(l), ask: async (_a, _m, on) => { on.onText("Pour it.\n" + DRAW.replace("steps", "nosuch")); return "" } })
      await s.start()
      talk(orb)
      await until(() => logs.some((l) => l.includes("timings after")))
      expect(said).toEqual(["Pour it."])
      expect(shown(lines)).toEqual([])
      expect(logs.some((l) => l.includes("drawing of pm-agent left out:"))).toBe(true)
    })

    const CARD = '```agentx:ui\n{"draw":{"kind":"card","ref":"https://github.com/acme/shop/issues/12","items":[{"row":"title","at":"issue"}]}}\n```'

    it("a card is filled in before it is sent; one that cannot be read is left out with its reason (#3982)", async () => {
      for (const ok of [true, false]) {
        const lines: LiveLine[] = []
        const { s, orb, logs } = session({
          onLine: (l) => lines.push(l),
          fillCards: async (draw) => ok ? { draw: draw.map((d) => ({ ...d, card: { title: "Prices" } })), refused: [] } : { draw: [], refused: ["card: not found"] },
          ask: async (_a, _m, on) => { on.onText("This issue is open.\n" + CARD); return "" },
        })
        await s.start()
        talk(orb)
        if (ok) {
          await until(() => shown(lines).length === 1, 2000)
          expect(shown(lines)[0]).toMatchObject({ line: 1, draw: [{ kind: "card", card: { title: "Prices" } }] })
        } else {
          await until(() => logs.some((l) => l.includes("left out: card: not found")), 2000)
          expect(shown(lines)).toEqual([])
        }
      }
    })

    it("an answer cut while its card is read shows no card (#3982)", async () => {
      const lines: LiveLine[] = []
      let give: (() => void) | undefined
      const { s, orb } = session({
        onLine: (l) => lines.push(l),
        fillCards: (draw) => new Promise((r) => { give = () => r({ draw, refused: [] }) }),
        ask: async (_a, _m, on, signal) => { on.onText("This issue is open.\n" + CARD); await new Promise((r) => signal.addEventListener("abort", r)); return "" },
      })
      await s.start()
      talk(orb)
      await until(() => !!give, 2000)
      s.stop("close_requested")
      give!()
      await tick()
      expect(shown(lines)).toEqual([])
    })

    it("a turn cut before its first line was heard sends no drawing", async () => {
      const lines: LiveLine[] = []
      let asked = false
      const { s, orb } = session({
        onLine: (l) => lines.push(l),
        ask: async (_a, _m, on, signal) => { on.onText("Pour it.\n" + DRAW); asked = true; await new Promise((r) => signal.addEventListener("abort", r)); return "" },
        speak: async (_t, sig) => { await new Promise((r) => sig.addEventListener("abort", r)) },
      })
      await s.start()
      talk(orb)
      await until(() => asked)
      s.stop("close_requested")
      await tick()
      expect(shown(lines)).toEqual([])
    })

    it("work that was handed over brings its drawing when its result is said; the chat gets the words", async () => {
      const lines: LiveLine[] = []
      const delivered: string[] = []
      const { s, orb, said } = session({
        talkModel: "claude-haiku-5-5",
        latePauseMs: 0,
        onLine: (l) => lines.push(l),
        ask: async (_a, _m, on) => { on.onText("On it. HANDOFF: About the tea | explain tea"); return "" },
        work: async () => `Boil it, then pour it.\n${DRAW}`,
        deliver: (_a, text) => { delivered.push(text) },
      })
      await s.start()
      talk(orb)
      await until(() => shown(lines).length === 1, 3000)
      const bridge = lines.find((l) => l.state === "start" && l.text === "About the tea:") as any
      expect(shown(lines)[0].line).toBe(bridge.line)
      await until(() => said.includes("Boil it, then pour it."), 3000)
      expect(delivered.map((d) => d.trim())).toEqual(["Boil it, then pour it."])
    })
  })

  it("cut-in: speech over the voice flushes the orb, stops the turn and cancels its run", async () => {
    let release!: () => void
    const { s, orb, said, cancelled } = session({
      ask: async (_a, _m, on, signal) => {
        on.onText("First sentence. ")
        await new Promise<void>((r) => { release = r; signal.addEventListener("abort", () => r()) })
        on.onText("Second sentence.")
        return ""
      },
      speak: async (text, _sig, onPcm) => { said.push(text); onPcm(Buffer.alloc(48_000 * 2)) }, // 2 s of voice
    })
    await s.start()
    talk(orb)
    await until(() => said.length === 1)
    orb.mic(ms(400, SPEECH)) // the person speaks over it
    expect(orb.events.some((e) => e.type === "flush")).toBe(true)
    expect(cancelled).toEqual(["pm-agent"])
    release()
    await tick()
    expect(said).toEqual(["First sentence."])
  })

  it("a whole short command is pressed before the talk model, its line said while it happens (#3410, #3437)", async () => {
    let press!: () => void
    const pressed: string[][] = []
    const asked: string[] = []
    const { s, orb, said, logs } = session({
      transcribe: async () => "Scroll down.",
      ask: async (_a, m) => { asked.push(m); return "" },
      instant: async (words) => { pressed.push(words); await new Promise<void>((r) => { press = r }); return { what: "scroll down", error: null } },
    })
    await s.start()
    talk(orb)
    await until(() => said.length === 1 && !!press)
    expect(said).toEqual(["Scroll down."]) // said before the press is done
    press()
    await until(() => logs.some((l) => l.includes("instant scroll down")))
    expect(pressed).toEqual([["Scroll down."]])
    expect(asked).toEqual([])
    expect(said).toEqual(["Scroll down."])
    expect(logs.find((l) => l.includes("instant scroll down"))).toMatch(/timings after 800 ms of silence: written down \d+ ms, first audio \d+ ms, pressed \d+ ms/)
  })

  it("#3590, #3476: a screen command is pressed on the pause and its line said then, not after the 2 s end; no second press", async () => {
    const pressed: string[][] = []
    const asked: string[] = []
    const { s, orb, said, logs } = session({
      endpointer: { endMs: 2_000 },
      transcribe: async () => "Minimize this window.",
      ask: async (_a, m) => { asked.push(m); return "" },
      instant: async (words) => { pressed.push(words); return { what: "minimize the window", error: null } },
    })
    await s.start()
    orb.mic(Buffer.concat([ms(200, QUIET), ms(400, SPEECH), ms(900, QUIET)]))
    await until(() => said.length === 1)
    // Said within the 900 ms of quiet: the turn ended on the pause.
    expect(said).toEqual(["Minimize the window."])
    const log = logs.join("\n")
    expect(log).toMatch(/instant minimize the window done at once on the pause in \d+ ms, \d+ms after the last words/)
    expect(log).toMatch(/screen command at the pause: turn ended after \d+ ms of silence, not 2000/)
    expect(logs.find((l) => l.includes("turn 1 instant minimize"))).not.toMatch(/after 2000 ms of silence/)
    // The rest of the quiet makes no second turn and no second press.
    orb.mic(ms(2_000, QUIET))
    await tick(); await tick()
    expect(said).toHaveLength(1)
    expect(pressed).toHaveLength(1)
    expect(asked).toEqual([])
  })

  it("#3476: words that are no screen command keep the whole 2 s silence wait", async () => {
    const asked: string[] = []
    const { s, orb } = session({
      endpointer: { endMs: 2_000 },
      transcribe: async () => "what is on my list",
      ask: async (_a, m) => { asked.push(m); return "" },
      instant: async () => null,
    })
    await s.start()
    orb.mic(Buffer.concat([ms(200, QUIET), ms(400, SPEECH), ms(900, QUIET)]))
    await tick(); await tick(); await tick()
    expect(asked).toEqual([])
    orb.mic(ms(1_200, QUIET))
    await until(() => asked.length === 1)
  })

  it("#3590: speech that goes on after the pause presses nothing on it", async () => {
    const pressed: string[][] = []
    let write!: (w: string) => void
    const { s, orb } = session({
      endpointer: { endMs: 2_000 },
      transcribe: () => new Promise<string>((r) => { write = r }),
      instant: async (words) => { pressed.push(words); return { what: "minimize the window", error: null } },
    })
    await s.start()
    orb.mic(Buffer.concat([ms(200, QUIET), ms(400, SPEECH), ms(700, QUIET)]))
    await until(() => !!write)
    orb.mic(ms(300, SPEECH)) // "… and then open Safari"
    write("Minimize this window.")
    await tick(); await tick()
    expect(pressed).toEqual([])
    s.stop("close_requested")
  })

  describe("#3615: the quick pause", () => {
    const quick = (words: string, write?: () => Promise<string>) => {
      const pressed: string[][] = []
      let heard = 0
      const x = session({
        endpointer: { endMs: 2_000, quickPauseMs: 100 },
        transcribe: async () => { heard++; return write ? write() : words },
        instant: async (w) => { pressed.push(w); return { what: w[0], error: null } },
      })
      return { ...x, pressed, heard: () => heard }
    }

    it("a simple command is pressed after the quick pause, written down once", async () => {
      const { s, orb, pressed, heard, logs } = quick("Next tab.")
      await s.start()
      orb.mic(Buffer.concat([ms(200, QUIET), ms(400, SPEECH), ms(200, QUIET)]))
      await until(() => pressed.length === 1)
      expect(logs.join("\n")).toMatch(/turn ended after (1[0-9]{2}|200) ms of silence, not 2000/)
      orb.mic(ms(2_000, QUIET))
      await tick(); await tick()
      expect(pressed).toEqual([["Next tab."]])
      expect(heard()).toBe(1)
    })

    it("stop lets go of held keys at the quick pause, and so does the end of the talk (#3718)", async () => {
      const letGo: unknown[][] = []
      const held = { active: true, heard() {}, release: async (...a: unknown[]) => { letGo.push(a); return { released: ["w"], error: null } } }
      const { s, orb } = session({
        endpointer: { endMs: 2_000, quickPauseMs: 100 }, transcribe: async () => "Stop.", instant: async () => null,
        held: held as ClaudeVoiceDeps["held"],
      })
      await s.start()
      orb.mic(Buffer.concat([ms(200, QUIET), ms(400, SPEECH), ms(200, QUIET)]))
      await until(() => letGo.length > 0)
      // The full pause has not passed: it did not wait for the turn's end.
      expect(letGo[0][0]).toBe("stop said")
      expect(letGo[0][1]).toBeTypeOf("number")
      s.stop("close_requested")
      expect(letGo.at(-1)).toEqual(["the talk ended"])
    })

    it("typing waits for the normal pause, and uses the quick pause's words", async () => {
      const { s, orb, pressed, heard } = quick("Type hello world.")
      await s.start()
      orb.mic(Buffer.concat([ms(200, QUIET), ms(400, SPEECH), ms(300, QUIET)]))
      await tick(); await tick(); await tick()
      expect(pressed).toEqual([])
      orb.mic(ms(120, QUIET))
      await until(() => pressed.length === 1)
      expect(pressed).toEqual([["Type hello world."]])
      expect(heard()).toBe(1)
    })

    it("speech after the quick pause presses nothing on it", async () => {
      let write!: (w: string) => void
      const { s, orb, pressed } = quick("", () => new Promise<string>((r) => { write = r }))
      await s.start()
      orb.mic(Buffer.concat([ms(200, QUIET), ms(400, SPEECH), ms(120, QUIET)]))
      await until(() => !!write)
      orb.mic(ms(300, SPEECH)) // "Next… tab over there"
      write("Next tab.")
      await tick(); await tick()
      expect(pressed).toEqual([])
      s.stop("close_requested")
    })

    it("#3597: speech right after a command done on the quick pause logs a false start", async () => {
      const { s, orb, pressed, logs } = quick("Next tab.")
      await s.start()
      orb.mic(Buffer.concat([ms(200, QUIET), ms(400, SPEECH), ms(200, QUIET)]))
      await until(() => pressed.length === 1)
      expect(logs.join("\n")).not.toContain("[voice-false-start]")
      orb.mic(ms(300, SPEECH)) // "… on the right"
      expect(logs.find((l) => l.startsWith("[voice-false-start]"))).toMatch(/^\[voice-false-start\] claude \S+ key "next tab": done \d+ ms after the last loud mic audio \(quick pause\); speech again \d+ ms after the action$/)
      s.stop("close_requested")
    })
  })

  it("a key is said once pressed; a refused one says so; one the agent may not press goes to the talk model (#3410)", async () => {
    const run = async (r: { what: string; error: string | null } | null) => {
      const asked: string[] = []
      const x = session({ transcribe: async () => "next tab", ask: async (_a, m, on) => { asked.push(m); on.onText("Sure."); return "Sure." }, instant: async () => r })
      await x.s.start()
      talk(x.orb)
      await until(() => x.said.length === 1)
      await tick()
      return { said: x.said, asked }
    }
    expect(await run({ what: "next tab", error: null })).toEqual({ said: ["Next tab."], asked: [] })
    expect(await run({ what: "next tab", error: "the app in front could not be read" })).toEqual({ said: ["I couldn't next tab."], asked: [] })
    expect(await run(null)).toEqual({ said: ["Sure."], asked: ["next tab"] })
  })

  it("other words are no instant command: the talk model answers (#3410)", async () => {
    const pressed: string[][] = []
    const { s, orb, said } = session({ instant: async (w) => { pressed.push(w); return null } })
    await s.start()
    talk(orb)
    await until(() => said.length === 2)
    expect(pressed).toEqual([])
  })

  it("sayNow: an action's line is said during the turn, never over a line playing (#3437)", async () => {
    let release!: () => void
    const events: string[] = []
    let gate: (() => void) | null = null
    const { s, orb, said, logs } = session({
      ask: async (_a, _m, on, signal) => {
        on.onText("Let me show you. ")
        await new Promise<void>((r) => { release = r; signal.addEventListener("abort", () => r()) })
        on.onText("Done.")
        return ""
      },
      speak: async (text, _sig, onPcm) => {
        events.push(`start ${text}`)
        if (text === "Let me show you.") await new Promise<void>((r) => { gate = r })
        said.push(text); onPcm(Buffer.alloc(4800))
        events.push(`end ${text}`)
      },
    })
    await s.start()
    talk(orb)
    await until(() => !!gate)
    expect(s.sayNow("Opening Files changed")).toBe(true)
    await tick()
    expect(events).toEqual(["start Let me show you."]) // waits for the line playing
    gate!()
    await until(() => said.length === 2)
    // The same words as the pointer's bubble.
    expect(said).toEqual(["Let me show you.", "Opening Files changed"])
    expect(events).toEqual(["start Let me show you.", "end Let me show you.", "start Opening Files changed", "end Opening Files changed"])
    expect(orb.events.filter((e) => e.type === "said").map((e) => e.text)).toContain("Opening Files changed")
    expect(logs.some((l) => l.includes("action line said"))).toBe(true)
    release()
    await until(() => said.length === 3)
    expect(said[2]).toBe("Done.")
    s.stop("test")
    expect(s.sayNow("Too late")).toBe(false)
  })

  it("cut-in works after the turn has sent all its audio but the orb still plays it", async () => {
    const { s, orb, said } = session({
      ask: async () => "Short answer.",
      speak: async (text, _sig, onPcm) => { said.push(text); onPcm(Buffer.alloc(48_000 * 4)) }, // 4 s of voice
    })
    await s.start()
    talk(orb)
    await until(() => said.length === 1)
    await new Promise((r) => setTimeout(r, 20)) // the turn is over, the orb still plays
    orb.mic(ms(400, SPEECH))
    expect(orb.events.some((e) => e.type === "flush")).toBe(true)
  })

  it("cut-in after seconds of echo while the voice plays (#2839)", async () => {
    const { s, orb, said, logs } = session({
      ask: async () => "Long answer.",
      speak: async (text, _sig, onPcm) => { said.push(text); onPcm(Buffer.alloc(48_000 * 20)) }, // 10 s of voice
    })
    await s.start()
    talk(orb)
    await until(() => said.length === 1)
    orb.mic(ms(3000, 0.03)) // the voice's echo
    orb.mic(ms(300, 0.1)) // the person speaks over it
    expect(orb.events.some((e) => e.type === "flush")).toBe(true)
    expect(logs.find((l) => l.includes("cut in"))).toMatch(/cut in \(mic peak 0\.\d+, gate 0\.\d+, loud for 240 of 240 ms \(240 ms in all\)\)/)
  })

  it("the voice starts a line over a person already speaking: they still cut in (#2839)", async () => {
    let release!: () => void
    const held = new Promise<void>((r) => { release = r })
    const { s, orb, said, cancelled } = session({
      ask: async (_a, _m, on) => { on.onText("A long answer. "); return new Promise<string>(() => {}) },
      speak: async (text, _sig, onPcm) => { said.push(text); await held; onPcm(Buffer.alloc(48_000 * 20)) }, // 10 s of voice
    })
    await s.start()
    talk(orb)
    await until(() => said.length === 1)
    orb.mic(ms(200, SPEECH)) // the person starts while the voice is still quiet
    release()
    await until(() => orb.audio.length === 1) // the voice plays over them
    orb.mic(ms(300, SPEECH)) // and they keep speaking
    expect(orb.events.some((e) => e.type === "flush")).toBe(true)
    expect(cancelled).toEqual(["pm-agent"])
  })

  it("speech right after the voice with no cut-in logs the loudest level heard while it played", async () => {
    let t = 10_000 // not 0: the play slack would count as playing
    const { s, orb, said, logs } = session({
      now: () => t,
      ask: async () => "Short.",
      speak: async (text, _sig, onPcm) => { said.push(text); onPcm(Buffer.alloc(48_000)) }, // 1 s of voice
    })
    await s.start()
    talk(orb)
    await until(() => said.length === 1)
    orb.mic(ms(600, 0.02)) // under the cut-in gate while it plays
    t += 5000 // the voice has ended
    orb.mic(ms(200, SPEECH))
    expect(orb.events.some((e) => e.type === "flush")).toBe(false)
    // The gate is half the owner's level learned from the first turn (#2848).
    expect(logs.find((l) => l.includes("no cut-in"))).toMatch(/voice played, no cut-in: mic peak 0\.020, gate 0\.100, loud for 0 of 240 ms \(0 ms in all\)/)
  })

  describe("a sentence cut mid-way waits for the rest (#3312, Anis 12-10 talk)", () => {
    it("tells words that stop mid-sentence from a finished sentence", () => {
      for (const w of ["We have a pr-", "so we can send them a little 15...", "And what else? I think we have the Stripe and", "the review, and the.", "um"]) expect(unfinished(w), w).toBe(true)
      for (const w of ["I think we have the Stripe.", "What is on my list?", "Book a meeting with Hakim", ""]) expect(unfinished(w), w).toBe(false)
    })

    it("words ending on \"and\" are not answered; the rest said after the pause goes with them", async () => {
      const asked: string[] = []
      let n = 0
      const { s, orb, logs } = session({
        transcribe: async () => (++n === 1 ? "we have the Stripe and" : "the review"),
        ask: async (_a, m) => { asked.push(m); return "Got it." },
      })
      await s.start()
      talk(orb)
      await new Promise((r) => setTimeout(r, 200))
      expect(asked).toEqual([])
      talk(orb)
      await until(() => asked.length === 1)
      expect(asked).toEqual(["we have the Stripe and the review"])
      expect(logs.some((l) => /turn 1 stopped: new words in turn 2/.test(l))).toBe(true)
    })

    it("a finished sentence is not held: it is written down during the pause and answered", async () => {
      const asked: string[] = []
      const { s, orb, logs } = session({ ask: async (_a, m) => { asked.push(m); return "Two things." }, endpointer: {} })
      await s.start()
      orb.mic(Buffer.concat([ms(200, QUIET), ms(400, SPEECH), ms(2100, QUIET)]))
      await until(() => asked.length === 1)
      await until(() => logs.some((l) => l.includes("timings")))
      expect(logs.find((l) => l.includes("timings"))).toMatch(/after 2000 ms of silence: written down \d+ ms.*\(written down during the pause\)/)
    })
  })

  it("speech to text fails: earlier unanswered words still go with the next turn", async () => {
    const asked: string[] = []
    let n = 0
    const { s, orb, said } = session({
      transcribe: async () => {
        n++
        if (n === 2) throw new Error("speech to text 500")
        return n === 1 ? "book a meeting" : "with Hakim tomorrow"
      },
      ask: async (_a, m, _on, signal) => { asked.push(m); if (asked.length === 1) await new Promise((r) => signal.addEventListener("abort", r)); return "Booked." },
    })
    await s.start()
    talk(orb)
    await until(() => asked.length === 1)
    talk(orb) // this one is not written down
    await until(() => said.some((l) => /didn't catch that/.test(l)))
    await new Promise((r) => setTimeout(r, 20)) // let the apology finish playing
    talk(orb)
    await until(() => asked.length === 2)
    expect(asked[1]).toBe("book a meeting with Hakim tomorrow")
  })

  it("a failed run after a cancel logs how long after the cancel it came", async () => {
    let n = 0
    const { s, orb, logs } = session({
      ask: async (_a, _m, _on, signal) => {
        if (++n === 1) { await new Promise((r) => signal.addEventListener("abort", r)); return "" }
        throw new Error("the agent is busy with another turn")
      },
    })
    await s.start()
    talk(orb)
    await until(() => n === 1)
    talk(orb)
    await until(() => logs.some((l) => l.includes("agent run failed")))
    expect(logs.find((l) => l.includes("agent run failed"))).toMatch(/failed, \d+ ms after the last cancel: the agent is busy/)
  })

  it("words said while the agent still thinks go with the next turn", async () => {
    const asked: string[] = []
    let n = 0
    const { s, orb, cancelled } = session({
      transcribe: async () => (++n === 1 ? "book a meeting" : "with Hakim tomorrow"),
      ask: async (_a, m, _on, signal) => { asked.push(m); if (asked.length === 1) await new Promise((r) => signal.addEventListener("abort", r)); return "Booked." },
    })
    await s.start()
    talk(orb)
    await until(() => asked.length === 1)
    talk(orb)
    await until(() => asked.length === 2)
    expect(asked[1]).toBe("book a meeting with Hakim tomorrow")
    expect(cancelled).toEqual(["pm-agent"])
  })

  describe("no self cut-off, no talking over the person (#2839, Anis 12-01)", () => {
    const sleep = (n: number) => new Promise((r) => setTimeout(r, n))
    /** An answer in two parts with a quiet gap between (a tool call). */
    function twoPart(heardAfter: string) {
      let gap!: () => void
      let n = 0
      const asked: string[] = []
      const said: string[] = []
      const t = session({
        transcribe: async () => (++n === 1 ? "what is on my list" : heardAfter),
        ask: async (_a, m, on, signal) => {
          asked.push(m)
          if (asked.length > 1) return "Sure."
          on.onText("First sentence. ")
          await new Promise<void>((r) => { gap = r; signal.addEventListener("abort", () => r()) })
          on.onText("Second sentence.")
          return ""
        },
        speak: async (text, _sig, onPcm) => { said.push(text); await sleep(5); onPcm(Buffer.alloc(48)) },
      })
      return { ...t, said, asked, gap: () => gap() }
    }

    it("a sound with no words between two sentences leaves the answer going", async () => {
      const { s, orb, said, cancelled, logs, gap } = twoPart("")
      await s.start()
      talk(orb)
      await until(() => said.length === 1)
      await sleep(320) // the voice is quiet: the agent runs a tool
      talk(orb) // a cough
      await until(() => logs.some((l) => l.includes("dropped: empty")))
      gap()
      await until(() => said.length === 2)
      expect(said).toEqual(["First sentence.", "Second sentence."])
      expect(cancelled).toEqual([])
      expect(logs.find((l) => l.includes("dropped: empty"))).toMatch(/turn 2 dropped: empty, turn 1 goes on/)
    })

    it("agent mid-sentence when the next part arrives: the sentence finishes, the next comes after", async () => {
      let mid!: () => void
      const order: string[] = []
      const { s, orb } = session({
        ask: async (_a, _m, on) => { on.onText("First sentence. "); await new Promise<void>((r) => { mid = r }); on.onText("Then the result."); return "" },
        speak: async (text, _sig, onPcm) => {
          order.push(`start ${text}`)
          if (text === "First sentence.") { mid(); await sleep(20) } // the result arrives mid-sentence
          onPcm(Buffer.alloc(48))
          order.push(`end ${text}`)
        },
      })
      await s.start()
      talk(orb)
      await until(() => order.length === 4)
      expect(order).toEqual(["start First sentence.", "end First sentence.", "start Then the result.", "end Then the result."])
    })

    it("the person is speaking when a line is ready: nothing is said until they stop", async () => {
      const { s, orb, said, logs, gap } = twoPart("")
      await s.start()
      talk(orb)
      await until(() => said.length === 1)
      await sleep(320)
      const before = orb.audio.length
      orb.mic(ms(400, SPEECH)) // the person starts speaking, the voice is quiet
      gap() // the second part arrives while they speak
      await sleep(100)
      expect(said).toEqual(["First sentence."])
      expect(orb.audio.length).toBe(before)
      orb.mic(ms(900, QUIET)) // they stop (no words came out of it)
      await until(() => said.length === 2)
      expect(said[1]).toBe("Second sentence.")
      expect(logs.some((l) => /turn 1 held a line \d+ ms while the person spoke/.test(l))).toBe(true)
    })

    it("new words while an answer is being said: it goes on to its end, then they are answered (#2902)", async () => {
      const { s, orb, said, asked, cancelled, logs, gap } = twoPart("and the budget")
      await s.start()
      talk(orb)
      await until(() => said.length === 1)
      await sleep(320)
      talk(orb)
      await until(() => logs.some((l) => l.includes("turn 1 goes on, turn 2 is answered after it")))
      await sleep(30)
      expect(asked).toHaveLength(1) // turn 2 waits; turn 1 is not stopped
      gap()
      await until(() => said.length === 3)
      expect(said).toEqual(["First sentence.", "Second sentence.", "Sure."])
      expect(asked[1]).toBe("and the budget") // turn 1 already spoke: its words were answered
      expect(cancelled).toEqual([])
      expect(logs.some((l) => l.includes("stopped: new words"))).toBe(false)
      await until(() => logs.filter((l) => l.includes("timings")).length === 2)
      expect(logs.filter((l) => l.includes("timings"))[1]).toMatch(/waited for the answer before \d+ ms/)
    })

    it("new words before anything was said: one answer to the whole question", async () => {
      let n = 0
      const asked: string[] = []
      const { s, orb, said, cancelled, logs } = session({
        transcribe: async () => (++n === 1 ? "what is on my list" : "and the budget"),
        ask: async (_a, m, on, signal) => {
          asked.push(m)
          if (asked.length === 1) { await new Promise<void>((r) => signal.addEventListener("abort", () => r())); throw new Error("aborted") }
          on.onText("Two things and the budget."); return ""
        },
      })
      await s.start()
      talk(orb)
      await until(() => asked.length === 1)
      talk(orb)
      await until(() => said.length === 1)
      expect(asked[1]).toBe("what is on my list and the budget")
      expect(said).toEqual(["Two things and the budget."])
      expect(cancelled).toEqual(["pm-agent"])
      expect(logs.some((l) => l.includes("turn 1 stopped: new words in turn 2, answered together"))).toBe(true)
    })
  })

  it("says out loud when the agent run fails, and when speech to text fails", async () => {
    const a = session({ ask: async () => { throw new Error("boom") } })
    await a.s.start()
    talk(a.orb)
    await until(() => a.said.length === 1)
    expect(a.said[0]).toMatch(/run failed/)
    const b = session({ transcribe: async () => { throw new Error("ElevenLabs speech to text 401") } })
    await b.s.start()
    talk(b.orb)
    await until(() => b.said.length === 1)
    expect(b.said[0]).toMatch(/didn't catch that/)
  })

  describe("room noise is dropped quietly (#2848)", () => {
    it("tells noise tags and filler from words", () => {
      for (const w of ["", "Hmm.", "um, uh...", "[noise]", "(children talking)", "*cough*", "[BLANK_AUDIO]", "(laughs) mm"]) expect(isLiveNoise(w)).toBe(true)
      for (const w of ["yes", "(laughs) yes please", "what is on my list", "Hmm, check GitHub"]) expect(isLiveNoise(w)).toBe(false)
    })

    it("a noise transcript runs no agent, says nothing, and is counted in the talk's log", async () => {
      let asked = 0
      const { s, orb, said, logs } = session({ transcribe: async () => "(children talking)", ask: async () => { asked++; return "" } })
      await s.start()
      talk(orb)
      await until(() => logs.some((l) => l.includes("dropped: noise")))
      expect(asked).toBe(0)
      expect(said).toEqual([])
      orb.say(JSON.stringify({ type: "stop" }))
      const room = logs.find((l) => l.includes(" room: "))!
      expect(room).toMatch(/floor \d\.\d{4}, owner not learned, far voices kept out 0, dropped turns 0 empty \+ 1 noise/)
      expect(room).not.toMatch(/children/)
    })

    it("two noise turns in a row in a quiet room: asked once to say it again", async () => {
      const { s, orb, said, logs } = session({ transcribe: async () => "Hmm." })
      await s.start()
      talk(orb)
      await until(() => logs.some((l) => l.includes("turn 1 dropped: noise")))
      expect(said).toEqual([])
      talk(orb)
      await until(() => said.length === 1)
      expect(said).toEqual(["I didn't catch that."])
      expect(logs.some((l) => l.includes("turn 2: two dropped turns in a quiet room"))).toBe(true)
    })

    it("words between two noise turns: nothing said", async () => {
      const heard = ["Hmm.", "what is on my list", "Hmm."]
      const { s, orb, said, logs } = session({ transcribe: async () => heard.shift() ?? "" })
      await s.start()
      talk(orb)
      await until(() => logs.some((l) => l.includes("turn 1 dropped")))
      talk(orb)
      await until(() => logs.some((l) => l.includes("timings")))
      talk(orb)
      await until(() => logs.some((l) => l.includes("turn 3 dropped")))
      expect(said).not.toContain("I didn't catch that.")
    })

    it("two noise turns in a noisy room: dropped quietly", async () => {
      const noisy = (orb: FakeOrb) => orb.mic(Buffer.concat([ms(200, 0.008), ms(400, SPEECH), ms(900, 0.008)]))
      const { s, orb, said, logs } = session({ transcribe: async () => "(children talking)" })
      await s.start()
      noisy(orb)
      await until(() => logs.some((l) => l.includes("turn 1 dropped")))
      noisy(orb)
      await until(() => logs.some((l) => l.includes("turn 2 dropped")))
      await new Promise((r) => setTimeout(r, 20))
      expect(said).toEqual([])
    })

    it("words teach the owner's level, so a far voice after them opens no turn", async () => {
      let heardN = 0
      const { s, orb, logs } = session({ transcribe: async () => { heardN++; return "what is on my list" } })
      await s.start()
      talk(orb) // the owner, at SPEECH
      await until(() => logs.some((l) => l.includes("timings")))
      orb.mic(Buffer.concat([ms(200, QUIET), ms(400, SPEECH / 4), ms(900, QUIET)])) // a voice across the room
      await new Promise((r) => setTimeout(r, 20))
      expect(heardN).toBe(1)
      orb.say(JSON.stringify({ type: "stop" }))
      expect(logs.find((l) => l.includes(" room: "))).toMatch(/owner 0\.2000, far voices kept out 1/)
    })
  })

  it("nothing heard: no agent run", async () => {
    let asked = 0
    const { s, orb } = session({ transcribe: async () => "", ask: async () => { asked++; return "" } })
    await s.start()
    talk(orb)
    await new Promise((r) => setTimeout(r, 20))
    expect(asked).toBe(0)
  })

  it("stop ends the talk, keeps only whole samples, and records usage under claude-voice", async () => {
    const { s, orb, store } = session({ speak: async (_t, _s, onPcm) => { onPcm(Buffer.alloc(3)); onPcm(Buffer.alloc(1)) } })
    await s.start()
    talk(orb)
    await until(() => orb.audio.length >= 2)
    expect(orb.audio.slice(0, 2).map((b) => b.length)).toEqual([2, 2])
    orb.say(JSON.stringify({ type: "stop" }))
    expect(orb.events.at(-1)).toEqual({ type: "end", reason: "close_requested", fallback: false })
    expect(orb.closed).toBe(true)
    const row = store.list()[0]
    expect(row.model).toBe(CLAUDE_VOICE_MODEL)
    expect(row.agent).toBe("pm-agent")
    expect(row.via).toBe("orb")
    expect(s.open).toBe(false)
  })

  it("saves each answered turn's first words and tokens read with the usage, for the speed count (#2902)", async () => {
    const { s, orb, said, logs, store } = session({ ask: async (_a, _m, on) => { on.onRead?.(21_000); on.onText("Two things."); return "" } })
    await s.start()
    talk(orb)
    await until(() => said.length === 1)
    await until(() => logs.some((l) => l.includes("timings")))
    orb.say(JSON.stringify({ type: "stop" }))
    const turns = store.list()[0].turns!
    expect(turns).toHaveLength(1)
    expect(turns[0].tokens).toBe(21_000)
    expect(turns[0].firstWordsMs).toBeGreaterThanOrEqual(0)
    const speed = store.speed(0, Date.now() + 1000)
    expect(speed).toMatchObject({ turns: 1, readTokensMedian: 21_000, firstWordsMedianMs: turns[0].firstWordsMs })
  })

  it("the speed count gives the median, 90th percentile and share within 3 s of the window's turns (#2902)", () => {
    const store = usage()
    const row = (endedAt: string, turns: Array<{ firstWordsMs: number; tokens?: number }>) =>
      store.record({ id: endedAt, startedAt: endedAt, endedAt, seconds: 1, model: CLAUDE_VOICE_MODEL, agent: "pm-agent", reason: "close_requested", turns })
    row(new Date().toISOString(), [{ firstWordsMs: 1000, tokens: 20_000 }, { firstWordsMs: 2000, tokens: 30_000 }, { firstWordsMs: 4000 }])
    row(new Date().toISOString(), [{ firstWordsMs: 3000, tokens: 40_000 }, { firstWordsMs: 20_000, tokens: 50_000 }])
    store.record({ id: "old", startedAt: "2026-01-01T00:00:00Z", endedAt: new Date(Date.now() - 10 * 86_400_000).toISOString(), seconds: 1, model: "m", agent: "a", reason: "r", turns: [{ firstWordsMs: 99_000 }] })
    expect(store.speed(Date.now() - 7 * 86_400_000, Date.now() + 1000)).toEqual({
      turns: 5, firstWordsMedianMs: 3000, firstWordsP90Ms: 20_000, within3sPercent: 60, readTokensMedian: 30_000,
    })
    expect(store.speed(0, 1)).toEqual({ turns: 0, firstWordsMedianMs: null, firstWordsP90Ms: null, within3sPercent: null, readTokensMedian: null })
  })

  it("stop saves the talk: who spoke, in order, with times, and logs its Hub link (#2979)", async () => {
    const records = talks()
    const { s, orb, said, logs } = session({ records, name: "Hakim" })
    await s.start()
    talk(orb)
    await until(() => said.length === 2)
    orb.say(JSON.stringify({ type: "stop" }))
    const r = records.get(s.id)!
    expect(r).toMatchObject({ agent: "pm-agent", via: "orb", reason: "close_requested", members: [{ id: "pm-agent", name: "Hakim" }] })
    expect(r.lines.map((l) => `${l.name}: ${l.text}`)).toEqual(["You: what is on my list", "Hakim: Two things. The release and the review."])
    expect(Date.parse(r.lines[0].at)).toBeLessThanOrEqual(Date.parse(r.lines[1].at))
    expect(logs).toContain(`[voice-live] ${s.id} talk saved: /hub#page=home&pane=talks&open=${s.id}`)
  })

  it("a talk with no words is listed as not heard, and a failed save never stops the end (#2979, #3911)", async () => {
    const records = talks()
    const quiet = session({ records })
    await quiet.s.start()
    quiet.orb.say(JSON.stringify({ type: "stop" }))
    expect(records.list()).toMatchObject([{ id: quiet.s.id, lines: 0, heard: false }])
    const broken = { save: () => { throw new Error("disk full") } } as unknown as TalkRecordStore
    const t = session({ records: broken })
    await t.s.start()
    talk(t.orb)
    await until(() => t.said.length === 2)
    t.orb.say(JSON.stringify({ type: "stop" }))
    expect(t.orb.closed).toBe(true)
    expect(t.store.list()).toHaveLength(1)
    expect(t.logs).toContain(`[voice-live] ${t.s.id} talk not saved: disk full`)
  })

  it("a talk the phone relay opened is counted under phone (#2823)", async () => {
    const { s, orb, store } = session({ via: "phone" })
    await s.start()
    orb.say(JSON.stringify({ type: "stop" }))
    expect(store.list()[0].via).toBe("phone")
    expect(store.total(0, "phone")).toBe(store.list()[0].seconds)
  })
})

// #3911: a talk stayed open ten minutes with nobody heard, and nothing said so.
describe("ClaudeVoiceSession when nobody is heard", () => {
  const notices = (said: string[]): number => said.filter((x) => x === UNHEARD_LINE).length
  const wait = (n: number): Promise<void> => new Promise((r) => setTimeout(r, n))

  it("a silent microphone: says so once, and the log shows no sound", async () => {
    const records = talks()
    const { s, orb, said, logs } = session({ records, unheardMs: 40 })
    await s.start()
    orb.mic(ms(1000, 0))
    await until(() => notices(said) === 1)
    await wait(200)
    expect(notices(said)).toBe(1)
    expect(orb.events).toContainEqual({ type: "said", text: UNHEARD_LINE })
    orb.say(JSON.stringify({ type: "stop" }))
    expect(logs.some((l) => /noise, mic peak 0\.0000$/.test(l))).toBe(true)
    expect(records.list()).toMatchObject([{ lines: 1, heard: false }])
  })

  it("quiet speech under the gate: says so, and the log shows its level", async () => {
    const { s, orb, said, logs } = session({ unheardMs: 40 })
    await s.start()
    orb.mic(ms(1000, 0.008))
    await until(() => notices(said) === 1)
    orb.say(JSON.stringify({ type: "stop" }))
    const peak = Number(logs.map((l) => /noise, mic peak ([\d.]+)/.exec(l)?.[1]).find(Boolean))
    expect(peak).toBeGreaterThan(0)
    expect(peak).toBeLessThan(0.012)
  })

  it("one empty turn, then nothing: says so, and the log shows both levels", async () => {
    const { s, orb, said, logs } = session({ unheardMs: 40, transcribe: async () => "" })
    await s.start()
    talk(orb)
    await until(() => logs.some((l) => l.includes("dropped: empty")))
    orb.mic(ms(1000, 0))
    await until(() => notices(said) === 1)
    orb.say(JSON.stringify({ type: "stop" }))
    const room = logs.map((l) => /mic peak ([\d.]+), ([\d.]+) after the last turn$/.exec(l)).find(Boolean)!
    expect(Number(room[1])).toBeGreaterThan(0.012)
    expect(Number(room[2])).toBe(0)
  })

  it("words were heard, or the talk ended: never says it", async () => {
    const heard = session({ unheardMs: 150 })
    await heard.s.start()
    talk(heard.orb)
    await until(() => heard.said.length === 2)
    const ended = session({ unheardMs: 40 })
    await ended.s.start()
    ended.orb.say(JSON.stringify({ type: "stop" }))
    await wait(400)
    expect(notices(heard.said) + notices(ended.said)).toBe(0)
    heard.orb.say(JSON.stringify({ type: "stop" }))
  })
})

// req-01M8R223P80M9HCC81BYYAEPJ1: an agent's call answered on the orb or the
// phone is the same live talk as one the owner starts, with the agent first.
describe("ClaudeVoiceSession answering an agent's call", () => {
  const OPENER = "[Call answered] The owner just picked up the voice call you asked for."

  it("the agent speaks first: its opener is the first run, with no microphone needed", async () => {
    const asked: string[] = []
    const { s, orb, said, logs } = session({ opener: OPENER, ask: async (_a, m, on) => { asked.push(m); on.onText("Hi Anis. The release needs your yes."); return "" } })
    await s.start()
    expect(orb.events[0]).toEqual({ type: "ready" })
    await until(() => said.length === 2)
    expect(asked).toEqual([OPENER])
    expect(said).toEqual(["Hi Anis.", "The release needs your yes."])
    expect(logs.some((l) => l.includes("answering a call"))).toBe(true)
  })

  it("the owner cuts in on the opener: the orb flushes and the opener's run is cancelled", async () => {
    let release!: () => void
    const { s, orb, said, cancelled } = session({
      opener: OPENER,
      ask: async (_a, _m, on, signal) => {
        on.onText("Hi Anis. ")
        await new Promise<void>((r) => { release = r; signal.addEventListener("abort", () => r()) })
        on.onText("Here is the long story.")
        return ""
      },
      speak: async (text, _sig, onPcm) => { said.push(text); onPcm(Buffer.alloc(48_000 * 2)) }, // 2 s of voice
    })
    await s.start()
    await until(() => said.length === 1)
    orb.mic(ms(400, SPEECH))
    expect(orb.events.some((e) => e.type === "flush")).toBe(true)
    expect(cancelled).toEqual(["pm-agent"])
    release()
    await tick()
    expect(said).toEqual(["Hi Anis."])
  })

  it("the owner speaks before any of the opener was said: it goes ahead of their words, so the call's item is answered (call-21e7e2e5)", async () => {
    const asked: string[] = []
    const { s, orb } = session({
      opener: OPENER,
      ask: async (_a, m, _on, signal) => { asked.push(m); if (asked.length === 1) await new Promise((r) => signal.addEventListener("abort", r)); return "Sure." },
    })
    await s.start()
    await until(() => asked.length === 1)
    talk(orb) // the owner speaks before the agent said anything
    await until(() => asked.length === 2)
    expect(asked[1]).toBe(`${openerCarried(OPENER)} what is on my list`)
  })

  it("an opener already said is not carried into the owner's words", async () => {
    const asked: string[] = []
    const { s, orb, said } = session({
      opener: OPENER,
      ask: async (_a, m, on) => { asked.push(m); on.onText(asked.length === 1 ? "Hi Anis, the release is done." : "Sure."); return "" },
    })
    await s.start()
    await until(() => said.length === 1)
    await tick()
    talk(orb)
    await until(() => asked.length === 2)
    expect(asked[1]).toBe("what is on my list")
  })

  // #2854: another run of the same agent calls while this talk is open.
  it("relay: a call of the same agent becomes a turn of the open talk, said in its voice", async () => {
    const asked: string[] = []
    const { s, said, logs } = session({ ask: async (_a, m, on) => { asked.push(m); on.onText("Also, the deploy is done."); return "" } })
    await s.start()
    expect(s.agent).toBe("pm-agent")
    expect(s.relay("[Call during this talk] deploy done")).toBe(true)
    await until(() => said.length === 1)
    expect(asked).toEqual(["[Call during this talk] deploy done"])
    expect(said).toEqual(["Also, the deploy is done."])
    expect(logs.some((l) => l.includes("is said in this talk"))).toBe(true)
  })

  it("relay waits for the answer under way to finish, never cutting it off", async () => {
    const asked: string[] = []
    let release!: () => void
    const { s, orb, said } = session({
      ask: async (_a, m, on) => {
        asked.push(m)
        if (asked.length === 1) { on.onText("First answer. "); await new Promise<void>((r) => { release = r }) }
        else on.onText("Relayed.")
        return ""
      },
    })
    await s.start()
    talk(orb)
    await until(() => said.length === 1)
    s.relay("[Call during this talk] x")
    await new Promise((r) => setTimeout(r, 120))
    expect(asked).toHaveLength(1) // still answering the owner
    release()
    for (let i = 0; i < 100 && said.length < 2; i++) await new Promise((r) => setTimeout(r, 20))
    expect(asked[1]).toBe("[Call during this talk] x")
    expect(said).toEqual(["First answer.", "Relayed."])
  })

  it("relay: an answer that runs past the 60 s room-noise limit is still waited out (#2854 review)", async () => {
    let t = 0
    const asked: string[] = []
    let release!: () => void
    const { s, orb, said } = session({
      now: () => t,
      ask: async (_a, m, on) => {
        asked.push(m)
        if (asked.length === 1) { on.onText("Long answer. "); await new Promise<void>((r) => { release = r }) }
        else on.onText("Relayed.")
        return ""
      },
    })
    await s.start()
    talk(orb)
    await until(() => said.length === 1)
    let saidIt: boolean | undefined
    s.relay("[Call during this talk] x", (v) => { saidIt = v })
    t += 5 * 60_000 // a tool call keeps the first answer going for minutes
    await new Promise((r) => setTimeout(r, 150))
    expect(asked).toHaveLength(1) // no second turn talks over it
    release()
    await until(() => saidIt !== undefined)
    expect(saidIt).toBe(true)
    expect(said).toEqual(["Long answer.", "Relayed."])
  })

  it("relay: the talk ends before it is said, so it reports not said (#2854 review)", async () => {
    const asked: string[] = []
    const { s, orb, said } = session({
      ask: async (_a, m, on, signal) => {
        asked.push(m)
        on.onText("First answer. ")
        await new Promise((r) => signal.addEventListener("abort", r))
        return ""
      },
    })
    await s.start()
    talk(orb)
    await until(() => said.length === 1)
    let saidIt: boolean | undefined
    expect(s.relay("[Call during this talk] x", (v) => { saidIt = v })).toBe(true)
    orb.say(JSON.stringify({ type: "stop" }))
    await until(() => saidIt !== undefined)
    expect(saidIt).toBe(false)
    expect(asked).toHaveLength(1)
  })

  it("relay on an ended talk says no", async () => {
    const { s, orb } = session()
    await s.start()
    orb.say(JSON.stringify({ type: "stop" }))
    expect(s.relay("x")).toBe(false)
  })

  it("without an opener nothing runs until the owner speaks", async () => {
    const asked: string[] = []
    const { s } = session({ ask: async (_a, m) => { asked.push(m); return "x" } })
    await s.start()
    await new Promise((r) => setTimeout(r, 10))
    expect(asked).toEqual([])
  })
})

describe("ElevenLabs PCM speaker", () => {
  it("asks for 24 kHz PCM with flash in the agent's voice and streams the chunks", async () => {
    let url = "", body: any = null, headers: any = null
    const fetcher = (async (u: string, init: any) => {
      url = u; body = JSON.parse(init.body); headers = init.headers
      return new Response(new ReadableStream({ start(c) { c.enqueue(new Uint8Array([1, 2])); c.enqueue(new Uint8Array([3, 4])); c.close() } }))
    }) as unknown as typeof fetch
    const got: number[] = []
    await elevenLabsPcmSpeaker("xi-key", { id: "mark-voice", rate: 1.1 }, fetcher)("Hello.", new AbortController().signal, (b) => got.push(...b))
    expect(url).toContain("/text-to-speech/mark-voice/stream?output_format=pcm_24000")
    expect(body).toMatchObject({ text: "Hello.", model_id: "eleven_flash_v2_5", voice_settings: { speed: 1.1 } })
    expect(headers["xi-api-key"]).toBe("xi-key")
    expect(got).toEqual([1, 2, 3, 4])
  })
})

describe("wiring", () => {
  const cfg = (engine: string) => daemonConfigSchema.parse({
    node: { id: "n", name: "n", defaultAgent: "pm-agent" },
    agents: { "pm-agent": { name: "Hakim", tier: "claude-code", workspace: "/tmp", voice: { provider: "elevenlabs", elevenlabsVoiceId: "mark" } } },
    voice: { live: { engine } },
  } as any)
  const runs = { ask: async () => "", cancel: () => {} }

  it("engine claude opens a Claude voice session for the orb's agent", () => {
    const f = liveSessionFactory({ config: () => cfg("claude"), askUrl: "http://x/ask", usage: usage(), log: () => {}, claude: runs, keyOf: () => "xi" })
    const s = f(new FakeOrb(), { url: "/voice/live?agent=pm-agent" })
    expect(s).toBeInstanceOf(ClaudeVoiceSession)
  })

  it("?call= opens the talk with the calling agent, whatever ?agent= says, and it speaks the opener first", async () => {
    const c = daemonConfigSchema.parse({
      node: { id: "n", name: "n", defaultAgent: "pm-agent" },
      agents: { "pm-agent": { name: "Hakim", tier: "claude-code", workspace: "/tmp" }, "coder-agent": { name: "Coder", tier: "claude-code", workspace: "/tmp" } },
      voice: { live: { engine: "claude" } },
    } as any)
    const asked: string[] = []
    const logs: string[] = []
    const f = liveSessionFactory({
      config: () => c, askUrl: "http://x/ask", usage: usage(), log: (l) => logs.push(l), keyOf: () => "xi",
      claude: { ask: async (a, m) => { asked.push(`${a}:${m}`); return "" }, cancel: () => {} },
      callOpener: (id) => (id === "call-1234" ? { agentId: "coder-agent", opener: "[Call answered] why" } : null),
    })
    const s = f(new FakeOrb(), { url: "/voice/live?agent=pm-agent&call=call-1234&via=phone" }) as ClaudeVoiceSession
    expect(s).toBeInstanceOf(ClaudeVoiceSession)
    await s.start()
    await until(() => asked.length === 1)
    expect(asked).toEqual(["coder-agent:[Call answered] why"])
    expect(logs.some((l) => l.includes("answering call call-1234 live (agent coder-agent)"))).toBe(true)
  })

  it("a talk shows only on its own device: the Mac's talk reports its lines, a phone's does not, and its runs are the phone's (#3930)", async () => {
    vi.stubGlobal("fetch", async () => new Response(new Uint8Array(4800)))
    try {
      const talkOn = async (query: string) => {
        const lines: LiveLine[] = []
        const ran: string[] = []
        const runsOf = (where: string) => ({
          ask: async (_a: string, _m: string, on: any) => { ran.push(where); on.onText("Hello there. "); return "" },
          cancel: () => {},
        })
        const orb = new FakeOrb()
        const s = liveSessionFactory({
          config: () => cfg("claude"), askUrl: "http://x/ask", usage: usage(), log: () => {}, keyOf: () => "xi",
          claude: { ...runsOf("mac"), onPhone: runsOf("phone") },
          callOpener: () => ({ agentId: "pm-agent", opener: "why" }),
          onLine: (l) => lines.push(l),
        })(orb, { url: `/voice/live?call=call-1234${query}` }) as ClaudeVoiceSession
        await s.start()
        await until(() => orb.audio.length > 0, 2000)
        s.stop("close_requested")
        await tick()
        return { ran, states: lines.map((l) => l.state), heard: orb.events.filter((e) => e.type === "said").map((e) => e.text) }
      }
      const mac = await talkOn("")
      expect(mac).toMatchObject({ ran: ["mac"], heard: ["Hello there."] })
      expect(mac.states[0]).toBe("start")
      expect(await talkOn("&via=phone")).toEqual({ ran: ["phone"], states: [], heard: ["Hello there."] })
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it("a phone talk's turns and handed-over work are marked, the Mac's are not (#3930)", async () => {
    const seen: any[] = []
    const r = claudeVoiceRuns({
      registry: { execute: async (task) => { seen.push(task); return { content: "" } }, cancelChatTasks: () => 0 },
      append: () => "", owner: (c) => c, isQueued: () => false,
    })
    const on = { onText: () => {}, onTool: () => {} }
    for (const runs of [r, r.onPhone!]) {
      await runs.ask("pm-agent", "hello", on, new AbortController().signal)
      await runs.work!("pm-agent", "do it")
    }
    expect(seen.map((t) => t.onPhone)).toEqual([undefined, undefined, true, true])
  })

  it("asks for a drawing only where one can be shown: not on the phone, not for a voice with its own words, not with no screen (#3967)", async () => {
    const seen: any[] = []
    let screen = true
    const r = claudeVoiceRuns({
      registry: { execute: async (task) => { seen.push(task); return { content: "" } }, warmChat: (t: any) => { seen.push(t); return () => {} }, cancelChatTasks: () => 0 } as any,
      append: () => "voice rules", owner: (c) => c, isQueued: () => false, draws: () => screen,
    })
    const asked = async (runs: typeof r) => {
      seen.length = 0
      runs.warm!("pm-agent")
      await runs.ask("pm-agent", "hello", { onText: () => {}, onTool: () => {} }, new AbortController().signal)
      await runs.work!("pm-agent", "do it")
      return seen.map((t) => t.systemPromptAppend as string)
    }
    const on = await asked(r)
    expect(on).toHaveLength(3)
    for (const p of on) expect(p).toMatch(/^voice rules\n\[Show it while you say it\]/)
    expect(on[0]).toBe(on[1]) // or the early start could not be used
    for (const runs of [r.onPhone!, r.wordsOnly!]) expect(await asked(runs)).toEqual(["voice rules", "voice rules", "voice rules"])
    screen = false
    expect(await asked(r)).toEqual(["voice rules", "voice rules", "voice rules"])
  })

  it("a call that is not on (unknown, ended, or no call service) is refused, so the app goes turn by turn", () => {
    const base = { config: () => cfg("claude"), askUrl: "http://x/ask", usage: usage(), log: () => {}, claude: runs, keyOf: () => "xi" }
    expect(liveSessionFactory({ ...base, callOpener: () => null })(new FakeOrb(), { url: "/voice/live?call=call-1234" })).toEqual({ refuse: CALL_GONE })
    expect(liveSessionFactory(base)(new FakeOrb(), { url: "/voice/live?call=call-1234" })).toEqual({ refuse: CALL_GONE })
    // An agent this node no longer has.
    expect(liveSessionFactory({ ...base, callOpener: () => ({ agentId: "gone-agent", opener: "x" }) })(new FakeOrb(), { url: "/voice/live?call=call-1234" })).toEqual({ refuse: CALL_GONE })
    expect(liveCallOf("/voice/live?call=a/b")).toBeNull()
    expect(liveCallOf("/voice/live")).toBeNull()
  })

  it("engine claude with no ElevenLabs key is refused with a reason", async () => {
    const f = liveSessionFactory({ config: () => cfg("claude"), askUrl: "http://x/ask", usage: usage(), log: () => {}, claude: runs, keyOf: () => null })
    expect(f(new FakeOrb(), { url: "/voice/live" })).toEqual({ refuse: expect.stringContaining("ElevenLabs key") })
    expect(await testLive(cfg("claude"), undefined, () => null)).toEqual({ ok: false, error: expect.stringContaining("ElevenLabs") })
    expect(await testLive(cfg("claude"), undefined, () => "xi")).toEqual({ ok: true })
  })

  it("the agent run is the owner's, in the agent's voice chat, with the voice rules; a cut-in cancels that chat", async () => {
    const seen: any[] = []
    const cancels: string[] = []
    const r = claudeVoiceRuns({
      registry: {
        execute: async (task, onDelta, _t, onEvent) => {
          seen.push(task)
          onEvent?.({ type: "system", subtype: "init" })
          onEvent?.({ type: "tool_call", name: "Read" })
          onEvent?.({ type: "assistant", message: { content: [{ type: "tool_use", name: "WebSearch", input: { query: "x" } }] } })
          onDelta?.("Hi.")
          return { content: "Hi." }
        },
        cancelChatTasks: (a, ch, id) => { cancels.push(`${a} ${ch} ${id}`); return 1 },
      },
      append: (a) => `voice rules for ${a}`,
      owner: (ctx) => ({ ...ctx, owner: true }),
      isQueued: (e) => e === "__queued__",
    })
    const text: string[] = []
    let tools = 0
    const doing: Array<string | undefined> = []
    let starts = 0
    const ac = new AbortController()
    expect(await r.ask("pm-agent", "hello", { onText: (t) => text.push(t), onTool: (d) => { tools++; doing.push(d) }, onStart: () => starts++ }, ac.signal)).toBe("Hi.")
    expect(seen[0]).toMatchObject({ agentId: "pm-agent", message: "hello", systemPromptAppend: "voice rules for pm-agent", context: { ...claudeVoiceChat("pm-agent"), owner: true }, callerSignal: ac.signal })
    // #2839: low effort, and a cut-in keeps the warm process.
    expect(seen[0]).toMatchObject({ effort: "low", keepProcessOnCancel: true })
    // A live talk turn runs in its own lane (#2902 step 5).
    expect(seen[0]).toMatchObject({ liveTalk: true })
    expect(seen[0].extraSlot).toBeUndefined()
    expect(text).toEqual(["Hi."])
    // Each tool call; the one the line table knows carries its line (#2838).
    expect(tools).toBe(2)
    expect(doing).toEqual([undefined, "Searching the web"])
    expect(starts).toBe(1)
    r.cancel("pm-agent")
    expect(cancels).toEqual(["pm-agent voice voice:pm-agent"])
  })

  it("hands what the run read, input and cache, to onRead (#2902)", async () => {
    const r = claudeVoiceRuns({
      registry: { execute: async () => ({ content: "Hi.", usage: { inputTokens: 10, cacheReadTokens: 9_000, cacheCreateTokens: 900 } }), cancelChatTasks: () => 0 },
      append: () => "", owner: (ctx) => ctx, isQueued: () => false,
    })
    const read: number[] = []
    await r.ask("pm-agent", "hi", { onText: () => {}, onTool: () => {}, onRead: (n) => read.push(n) }, new AbortController().signal)
    expect(read).toEqual([9_910])
  })

  it("a busy agent or a failed run throws, so the voice says so", async () => {
    const mk = (out: { content?: string; error?: string }) => claudeVoiceRuns({
      registry: { execute: async () => out, cancelChatTasks: () => 0 },
      append: () => "", owner: (c) => c, isQueued: (e) => e === "__queued__",
    })
    const on = { onText: () => {}, onTool: () => {} }
    await expect(mk({ error: "__queued__" }).ask("a", "m", on, new AbortController().signal)).rejects.toThrow(/busy/)
    await expect(mk({ error: "spawn failed" }).ask("a", "m", on, new AbortController().signal)).rejects.toThrow(/spawn failed/)
  })
})

describe("a lighter talk model hands real work to the agent's model (#2902)", () => {
  it("HandoffTap: says what comes before HANDOFF:, keeps the brief, even split across pieces", () => {
    const t = new HandoffTap()
    expect(t.push("On it. HAND")).toBe("On it. ")
    expect(t.push("OFF: check the")).toBe("")
    expect(t.push(" release notes")).toBe("")
    expect(t.flush()).toBe("")
    expect(t.work).toBe("check the release notes")
  })

  it("HandoffTap: a hand-over written first is whole at SAY:, and only the SAY: line is said (#3623)", () => {
    const t = new HandoffTap()
    expect(t.push("HANDOFF: About the deploy | Check the deploy.\n")).toBe("")
    expect(t.briefDone).toBe(false)
    expect(t.push("REPLACES: 2\nSA")).toBe("")
    expect(t.push("Y: On it, ch")).toBe("On it, ch")
    expect(t.briefDone).toBe(true)
    expect(t.work).toBe("About the deploy | Check the deploy.")
    expect(t.replaces).toEqual([2])
    expect(t.push("ecking.\nTOLD: 1")).toBe("ecking.\n")
    expect(t.told).toEqual([1])
    expect(t.flush()).toBe("")
  })

  it("HandoffTap: the old order (lead-in, then HANDOFF:) still works and is not briefDone", () => {
    const t = new HandoffTap()
    expect(t.push("On it.\nHANDOFF: X | do x")).toBe("On it.\n")
    expect(t.briefDone).toBe(false)
    expect(t.work).toBe("X | do x")
  })

  it("HandoffTap: text that only looks like the marker's start is said in the end", () => {
    const t = new HandoffTap()
    expect(t.push("Ask HA")).toBe("Ask ")
    expect(t.push("kim.")).toBe("HAkim.")
    expect(t.push(" H")).toBe(" ")
    expect(t.flush()).toBe("H")
    expect(t.work).toBe("")
  })

  it("HandoffTap: flush says the end of a SAY: line that ends like a marker's start (#3623)", () => {
    const t = new HandoffTap()
    const said = t.push("HANDOFF: Check PR | Check PR 3684\nSAY: On it, checking the PR")
    expect(said).toBe("On it, checking the P")
    expect(said + t.flush()).toBe("On it, checking the PR")
    expect(t.flush()).toBe("")
  })

  it("starts the work when the brief's block ends, once, and logs the hand-off timings (#3410)", async () => {
    const briefs: string[] = []
    let endTalk: () => void = () => {}
    const { s, orb, said, logs } = session({
      talkModel: "claude-haiku-5-5",
      ask: async (_a, _m, on) => {
        on.onTextEnd?.() // a thinking block ends first: nothing to hand over
        on.onText("On it. HANDOFF: open the page")
        on.onTextEnd?.()
        await new Promise<void>((r) => { endTalk = r })
        return ""
      },
      work: async (_a, brief, _step, onMark) => {
        briefs.push(brief)
        onMark?.("ready"); onMark?.("tool"); onMark?.("computer"); onMark?.("computer"); onMark?.("wheel")
        return ""
      },
    })
    await s.start()
    talk(orb)
    // The talk run is still going.
    await until(() => logs.some((l) => l.includes("hand-off timings")))
    expect(briefs).toEqual(["open the page"])
    expect(logs.find((l) => l.includes("hand-off timings"))).toMatch(/from end of speech: handed off \d+ ms, agent process ready \d+ ms, first tool call \d+ ms, first computer action \d+ ms, wheel turned \d+ ms/)
    endTalk()
    await until(() => logs.some((l) => l.includes("timings after")))
    expect(briefs).toHaveLength(1)
    expect(said).toEqual(["On it."])
  })

  it("a cut-in after the hand-off, before any word is said, does not send the request again (#3410)", async () => {
    const asks: string[] = []
    const briefs: string[] = []
    let n = 0
    const { s, orb } = session({
      talkModel: "claude-haiku-5-5",
      transcribe: async () => (++n === 1 ? "open the page" : "and the budget"),
      ask: async (_a, m, on, signal) => {
        asks.push(m)
        if (asks.length > 1) return "Okay."
        on.onTextEnd?.()
        // Handed over, then nothing said until the owner cuts in.
        on.onText("HANDOFF: open the page")
        on.onTextEnd?.()
        await new Promise<void>((r) => signal.addEventListener("abort", () => r()))
        throw new Error("aborted")
      },
      work: async (_a, brief) => { briefs.push(brief); return new Promise<string>(() => {}) },
    })
    await s.start()
    talk(orb)
    await until(() => briefs.length === 1)
    talk(orb)
    await until(() => asks.length === 2)
    expect(asks[1]).not.toContain("open the page and the budget")
    expect(asks[1].split("\n").pop()).toBe("and the budget")
    expect(briefs).toEqual(["open the page"])
  })

  it("a turn that asks what is running gets the computer's own run list (#3767)", async () => {
    const asks: string[] = []
    let words = "what is running right now?"
    const { s, orb } = session({
      transcribe: async () => words,
      ask: async (_a, m) => { asks.push(m); return "Okay." },
      runs: () => "1 job is running. Coder: Review the open pull requests, running for 6 minutes.",
    })
    await s.start()
    talk(orb)
    await until(() => asks.length === 1)
    expect(asks[0]).toContain("Coder: Review the open pull requests, running for 6 minutes.")
    expect(asks[0].split("\n").pop()).toBe("what is running right now?")
    words = "and the budget"
    talk(orb)
    await until(() => asks.length === 2)
    expect(asks[1]).not.toContain("1 job is running")
  })

  it("tells the text block's end and the work's first steps from the run's events (#3410)", async () => {
    const tool = (name: string) => ({ type: "stream_event", event: { type: "content_block_start", content_block: { type: "tool_use", name } } })
    const r = claudeVoiceRuns({
      registry: {
        execute: async (_task, _onDelta, _t, onEvent) => {
          onEvent?.({ type: "system", subtype: "init" })
          onEvent?.({ type: "stream_event", event: { type: "content_block_stop" } })
          onEvent?.(tool("Read"))
          onEvent?.(tool("mcp__agentx__agentx_computer"))
          return { content: "" }
        },
        cancelChatTasks: () => 0,
      },
      append: () => "", owner: (c) => c, isQueued: () => false,
    })
    let ends = 0
    await r.ask("a", "m", { onText: () => {}, onTool: () => {}, onTextEnd: () => ends++ }, new AbortController().signal)
    expect(ends).toBe(1)
    const marks: string[] = []
    await r.work!("a", "brief", undefined, (m) => marks.push(m))
    expect(marks).toEqual(["ready", "ready", "ready", "tool", "ready", "tool", "computer"])
  })

  it("the spoken turn runs on the talk model; the brief is never said, runs as work, and its answer is said then told to the next turn", async () => {
    const asks: Array<{ m: string; model?: string }> = []
    const briefs: string[] = []
    let finish: (a: string) => void = () => {}
    const { s, orb, said, logs } = session({
      talkModel: "claude-haiku-5-5",
      ask: async (_a, m, on, _sig, opts) => {
        asks.push({ m, model: opts?.model })
        if (asks.length === 1) { on.onText("Sure, I'm on it. HANDOFF: About the PRs | list"); on.onText(" the open PRs"); return "" }
        on.onText("Yes."); return "Yes."
      },
      work: (_a, brief) => { briefs.push(brief); return new Promise((r) => { finish = r }) },
    })
    await s.start()
    talk(orb)
    await until(() => briefs.length === 1)
    expect(asks[0]).toEqual({ m: "what is on my list", model: "claude-haiku-5-5" })
    expect(briefs).toEqual(["About the PRs | list the open PRs"])
    await until(() => said.length === 1)
    expect(said).toEqual(["Sure, I'm on it."])
    await until(() => logs.some((l) => l.includes("timings")))
    expect(logs.find((l) => l.includes("timings"))).toMatch(/handed work over \d+ ms/)
    finish("Three PRs are open. All green.")
    // Held until a pause, then said after its bridge (#3346).
    await until(() => said.length === 4, 3_000)
    expect(said.slice(1)).toEqual(["About the PRs:", "Three PRs are open.", "All green."])
    expect(logs.some((l) => l.includes("handed-over work done"))).toBe(true)
    talk(orb)
    await until(() => asks.length === 2)
    expect(asks[1].m).toBe("[Hand-over 1 is done; the person was told its answer: Three PRs are open. All green.]\nwhat is on my list")
    expect(asks[1].model).toBe("claude-haiku-5-5")
  })

  describe("the agent ends an idle talk, its handed-over work goes on (#3076)", () => {
    const handing = (over: Partial<ClaudeVoiceDeps>) => {
      let finish: (a: string) => void = () => {}
      const t = session({
        talkModel: "claude-haiku-5-5",
        ask: async (_a, _m, on) => { on.onText("On it. HANDOFF: list the open PRs"); return "" },
        work: () => new Promise((r) => { finish = r }),
        ...over,
      })
      return { ...t, finish: (a: string) => finish(a) }
    }

    it("owner quiet with work running: the talk ends as agent_ended and the work's answer is delivered, not said", async () => {
      const delivered: string[] = []
      const t = handing({ deliver: (agent, a) => delivered.push(`${agent}: ${a}`), idleEndMs: 60 })
      await t.s.start()
      talk(t.orb)
      await until(() => t.said.length === 1)
      await until(() => !t.s.open, 2_000)
      expect(t.orb.events.find((e) => e.type === "end")).toEqual({ type: "end", reason: "agent_ended", fallback: false })
      expect(t.orb.events.find((e) => e.type === "note")?.text).toMatch(/carrying on with the work/)
      t.finish("Three PRs are open.")
      await until(() => delivered.length === 1)
      expect(delivered).toEqual(["pm-agent: Three PRs are open."])
      expect(t.said).toEqual(["On it."])
      expect(t.store.list()[0]).toMatchObject({ reason: "agent_ended" })
    })

    it("an idle talk the agent ends is saved too, with why it ended (#2979)", async () => {
      const records = talks()
      const t = handing({ deliver: () => {}, idleEndMs: 60, records })
      await t.s.start()
      talk(t.orb)
      await until(() => t.said.length === 1)
      await until(() => !t.s.open, 2_000)
      const r = records.get(t.s.id)!
      expect(r.reason).toBe("agent_ended")
      expect(r.lines.map((l) => l.speaker)).toEqual(["owner", "pm-agent"])
      t.finish("Done.")
    })

    it("no talk model, the agent's own turn still working: the talk ends as agent_ended, the turn is not stopped and its answer is delivered", async () => {
      const delivered: string[] = []
      const cancels: string[] = []
      let finish: (a: string) => void = () => {}
      let signal: AbortSignal | undefined
      const t = session({
        ask: (_a, _m, on, s) => { signal = s; on.onTool("Reading the PRs"); return new Promise((r) => { finish = r }) },
        cancel: (a) => cancels.push(a),
        deliver: (agent, a) => delivered.push(`${agent}: ${a}`),
        idleEndMs: 60,
      })
      await t.s.start()
      talk(t.orb)
      await until(() => !t.s.open, 2_000)
      expect(t.orb.events.find((e) => e.type === "end")).toEqual({ type: "end", reason: "agent_ended", fallback: false })
      expect(signal?.aborted).toBe(false)
      expect(cancels).toEqual([])
      finish("Three PRs are open.")
      await until(() => delivered.length === 1)
      expect(delivered).toEqual(["pm-agent: Three PRs are open."])
      expect(t.store.list()[0]).toMatchObject({ reason: "agent_ended" })
    })

    it("no work running: an idle talk stays open", async () => {
      const t = session({ deliver: () => {}, idleEndMs: 20 })
      await t.s.start()
      await new Promise((r) => setTimeout(r, 100))
      expect(t.s.open).toBe(true)
      t.s.stop("close_requested")
    })

    it("the owner's end: work finishing after it goes to the chat and as a push (#3346)", async () => {
      const delivered: string[] = []
      const t = handing({ deliver: (_a, a) => delivered.push(a), idleEndMs: 10_000 })
      await t.s.start()
      talk(t.orb)
      await until(() => t.said.length === 1)
      t.orb.say(JSON.stringify({ type: "stop" }))
      t.finish("Three PRs are open.")
      await until(() => delivered.length === 1)
      expect(delivered).toEqual(["Three PRs are open."])
      expect(t.said).toEqual(["On it."])
      expect(t.orb.events.find((e) => e.type === "end")).toEqual({ type: "end", reason: "close_requested", fallback: false })
    })
  })

  describe("late results wait for a pause and name their thread (#3346)", () => {
    const late = (over: Partial<ClaudeVoiceDeps> & { answers?: string[] } = {}) => {
      const asks: string[] = []
      const delivered: string[] = []
      let finish: (a: string) => void = () => {}
      const answers = over.answers ?? ["On it. HANDOFF: About the PRs | list the open PRs", "Sure."]
      const t = session({
        talkModel: "claude-haiku-5-5",
        ask: async (_a, m, on) => { asks.push(m); const a = answers[Math.min(asks.length, answers.length) - 1]; on.onText(a); return "" },
        work: () => new Promise((r) => { finish = r }),
        deliver: (_a, a, only) => delivered.push(`${only ?? "both"}: ${a}`),
        latePauseMs: 0,
        ...over,
      })
      return { ...t, asks, delivered, finish: (a: string) => finish(a) }
    }

    it("bridgeOf: a short name before | is the bridge; a pipe in a command or a long or odd one is not", () => {
      expect(bridgeOf("About the deploy | check it")).toBe("About the deploy:")
      expect(bridgeOf("À propos du déploiement | vérifie")).toBe("À propos du déploiement:")
      expect(bridgeOf("ps aux | grep node")).toBeNull()
      expect(bridgeOf("Check the logs | grep the errors")).toBe("Check the logs:")
      expect(bridgeOf("Run ps; then | grep")).toBeNull()
      expect(bridgeOf("About " + "x ".repeat(40) + "| y")).toBeNull()
      expect(bridgeOf("Deploy | y")).toBeNull()
      expect(bridgeOf("list the open PRs")).toBeNull()
    })

    it("the tap hides everything after HANDOFF: or TOLD:, read line by line in any order", () => {
      const tap = new HandoffTap()
      const said = tap.push("Three are open. TO") + tap.push("LD: 2\nHANDOFF: About X | do") + tap.push(" it\nmore of it") + tap.flush()
      expect(said).toBe("Three are open. ")
      expect(tap.told).toEqual([2])
      expect(tap.work).toBe("About X | do it\nmore of it")
      const none = new HandoffTap()
      expect(none.push("TOLD is a word") + none.flush()).toBe("TOLD is a word")
      expect(none.work).toBe("")
      expect(none.told).toEqual([])
    })

    it("a result is written to the chat when it lands and held while a turn runs; then said after its bridge", async () => {
      let release!: () => void
      const t = late({
        ask: async (_a, m, on) => {
          t.asks.push(m)
          if (t.asks.length === 1) { on.onText("On it. HANDOFF: About the PRs | list the open PRs"); return "" }
          await new Promise<void>((r) => { release = r })
          on.onText("The weather is fine."); return ""
        },
      })
      await t.s.start()
      talk(t.orb)
      await until(() => t.said.length === 1)
      talk(t.orb)
      await until(() => t.asks.length === 2)
      t.finish("Three PRs are open.")
      await until(() => t.delivered.length === 1)
      expect(t.delivered).toEqual(["chat: Three PRs are open."])
      await new Promise((r) => setTimeout(r, 60))
      expect(t.said).toEqual(["On it."])
      release()
      await until(() => t.said.length === 4, 3_000)
      expect(t.said).toEqual(["On it.", "The weather is fine.", "About the PRs:", "Three PRs are open."])
      expect(t.logs.some((l) => /turn 1 late result said after \d+ ms held/.test(l))).toBe(true)
      t.s.stop("close_requested")
      expect(t.delivered).toHaveLength(1) // said in full: no push
    })

    it("no pause: the result waits; the next turn is told it by number and answers it with TOLD, so it is never said", async () => {
      const t = late({ latePauseMs: 60_000, answers: ["On it. HANDOFF: About the PRs | list the open PRs", "Three PRs are open.\nTOLD: 1"] })
      await t.s.start()
      talk(t.orb)
      await until(() => t.said.length === 1)
      t.finish("Three PRs are open.")
      await until(() => t.logs.some((l) => l.includes("late result held for a pause")))
      talk(t.orb)
      await until(() => t.said.length === 2)
      expect(t.asks[1]).toContain("[Hand-over 1 finished, not said yet: answer the person first; it will be said after. Its answer: Three PRs are open.. If your answer gives it, end with a line \"TOLD: 1\".]")
      expect(t.said).toEqual(["On it.", "Three PRs are open."])
      await until(() => t.logs.some((l) => l.includes("told hand-over 1")))
      t.s.stop("close_requested")
      expect(t.delivered).toEqual(["chat: Three PRs are open."])
    })

    it("the talk closed with a result held: it is pushed, not written to the chat twice", async () => {
      const t = late({ latePauseMs: 60_000 })
      await t.s.start()
      talk(t.orb)
      await until(() => t.said.length === 1)
      t.finish("Three PRs are open.")
      await until(() => t.delivered.length === 1)
      t.orb.say(JSON.stringify({ type: "stop" }))
      expect(t.delivered).toEqual(["chat: Three PRs are open.", "push: Three PRs are open."])
      expect(t.logs.some((l) => /turn 1 late result held when the talk ended: pushed/.test(l))).toBe(true)
    })

    it("no bridge from the talk model: the fallback is said first", async () => {
      const t = late({ answers: ["On it. HANDOFF: ps aux | grep node"] })
      await t.s.start()
      talk(t.orb)
      await until(() => t.said.length === 1)
      t.finish("Node runs.")
      await until(() => t.said.length === 3, 3_000)
      expect(t.said.slice(1)).toEqual(["About what you asked earlier:", "Node runs."])
    })

    const cutOn = (line: string) => {
      let first = true
      return late({
        speak: async (text, sig, onPcm) => {
          // The cut line plays a long while the first time; the rest is short.
          if (text === line && first) { first = false; onPcm(Buffer.alloc(48_000 * 4)); await new Promise((r) => sig.addEventListener("abort", r)) } else onPcm(Buffer.alloc(4800))
          t.said.push(text)
        },
      })
    }
    let t: ReturnType<typeof late>

    it("cut in on its bridge, nothing of it heard: held again and said in full later", async () => {
      t = cutOn("About the PRs:")
      await t.s.start()
      talk(t.orb)
      await until(() => t.said.length === 1)
      t.finish("Three PRs are open.")
      await until(() => t.orb.audio.length === 2, 3_000)
      talk(t.orb)
      await until(() => t.logs.some((l) => l.includes("late result cut before it was heard: held again")), 3_000)
      await until(() => t.said.filter((l) => l === "Three PRs are open.").length === 1, 3_000)
      expect(t.said.slice(-2)).toEqual(["About the PRs:", "Three PRs are open."])
    })

    it("cut in partway: not said again, the next turn is told it was cut", async () => {
      t = cutOn("Three PRs are open.")
      await t.s.start()
      talk(t.orb)
      await until(() => t.said.length === 1)
      t.finish("Three PRs are open. All green.")
      await until(() => t.orb.audio.length === 3, 3_000)
      talk(t.orb)
      await until(() => t.asks.length === 2, 3_000)
      expect(t.asks[1]).toContain("[Hand-over 1 is done; its answer was cut off after \"About the PRs: Three PRs are open.\". Do not repeat it unless asked")
      await new Promise((r) => setTimeout(r, 100))
      expect(t.said).not.toContain("All green.")
      t.s.stop("close_requested")
      expect(t.delivered).toEqual(["chat: Three PRs are open. All green."])
    })

    // PR 2: batches, stale results, urgent results, the work cap.
    /** A talk whose hand-overs each wait for their own finish. */
    const many = (answers: string[], over: Partial<ClaudeVoiceDeps> = {}) => {
      const works: Array<{ ok: (a: string) => void; no: (e: Error) => void }> = []
      const t = late({ answers, work: () => new Promise((ok, no) => { works.push({ ok, no }) }), ...over })
      return { ...t, works }
    }

    it("the tap reads REPLACES and CANCELS; a number line with no number is ignored; urgentOf takes the first line off", () => {
      const tap = new HandoffTap()
      expect(tap.push("Sure.\nHANDOFF: About the merged PRs | list them\nREPLACES: 1\nCANCELS: 2, 3\nTOLD: none") + tap.flush()).toBe("Sure.\n")
      expect(tap.work).toBe("About the merged PRs | list them")
      expect([tap.replaces, tap.cancels, tap.told]).toEqual([[1], [2, 3], []])
      expect(urgentOf("URGENT: the deploy is failing\nRoll back now.")).toEqual({ why: "the deploy is failing", text: "Roll back now." })
      expect(urgentOf("URGENT: the deploy is failing")).toEqual({ why: "the deploy is failing", text: "the deploy is failing" })
      expect(urgentOf("All fine. URGENT: no")).toEqual({ why: null, text: "All fine. URGENT: no" })
    })

    it("two results land at once: said at one pause, back to back, oldest first, each after its own bridge", async () => {
      const t = many(["On it. HANDOFF: About the PRs | list the open PRs", "Sure. HANDOFF: About the deploy | check the deploy"], {
        // Each result line plays 2 s: without a batch the second would wait for it.
        speak: async (text, _sig, onPcm) => { t.said.push(text); onPcm(Buffer.alloc(text.startsWith("About") || text.endsWith("open.") || text.endsWith("done.") ? 48_000 * 2 : 4800)) },
      })
      await t.s.start()
      talk(t.orb)
      await until(() => t.works.length === 1)
      talk(t.orb)
      await until(() => t.works.length === 2 && t.said.length === 2)
      t.works[0].ok("Three PRs are open.")
      t.works[1].ok("The deploy is done.")
      await until(() => t.said.length === 6, 3_000)
      expect(t.said.slice(2)).toEqual(["About the PRs:", "Three PRs are open.", "About the deploy:", "The deploy is done."])
    })

    it("cut in during 1 of 3: 2 and 3 stay held and are said at the next pause; 1 is not said again", async () => {
      let first = true
      const t = many(["A. HANDOFF: About A | a", "B. HANDOFF: About B | b", "C. HANDOFF: About C | c", "Okay."], {
        speak: async (text, sig, onPcm) => {
          if (text === "A done." && first) { first = false; onPcm(Buffer.alloc(48_000 * 4)); await new Promise((r) => sig.addEventListener("abort", r)) } else onPcm(Buffer.alloc(4800))
          t.said.push(text)
        },
        latePauseMs: 300,
      })
      await t.s.start()
      for (let i = 1; i <= 3; i++) { talk(t.orb); await until(() => t.works.length === i) }
      await until(() => t.said.length === 3)
      t.works[0].ok("A done.")
      t.works[1].ok("B done.")
      t.works[2].ok("C done.")
      await until(() => t.said.includes("About A:"), 3_000)
      await until(() => t.orb.audio.length >= 5, 3_000)
      talk(t.orb)
      await until(() => t.logs.some((l) => l.includes("cut after part of it was heard")), 3_000)
      await until(() => t.said.includes("C done."), 5_000)
      expect(t.said.slice(3)).toEqual(["About A:", "A done.", "Okay.", "About B:", "B done.", "About C:", "C done."])
      expect(t.asks[3]).toContain("[Hand-over 1 is done; its answer was cut off")
    })

    it("the person cancels running work: its result goes to the chat and is never said", async () => {
      const t = many(["On it. HANDOFF: About the PRs | list the open PRs", "Okay, I will drop it.\nCANCELS: 1"])
      await t.s.start()
      talk(t.orb)
      await until(() => t.works.length === 1)
      talk(t.orb)
      await until(() => t.logs.some((l) => l.includes("cancels hand-over 1: its result will not be said")))
      expect(t.asks[1]).toContain(`If they no longer want it, end with a line "CANCELS: 1".`)
      t.works[0].ok("Three PRs are open.")
      await until(() => t.logs.some((l) => l.includes("late result not said: it was cancelled or replaced")))
      await new Promise((r) => setTimeout(r, 50))
      expect(t.said).toEqual(["On it.", "Okay, I will drop it."])
      t.s.stop("close_requested")
      expect(t.delivered).toEqual(["chat: Three PRs are open."])
    })

    it("the person cancels a held result: not said, not pushed when the talk ends", async () => {
      const t = many(["On it. HANDOFF: About the PRs | list the open PRs", "Okay.\nCANCELS: 1"], { latePauseMs: 60_000 })
      await t.s.start()
      talk(t.orb)
      await until(() => t.works.length === 1)
      t.works[0].ok("Three PRs are open.")
      await until(() => t.logs.some((l) => l.includes("late result held for a pause")))
      talk(t.orb)
      await until(() => t.logs.some((l) => l.includes("cancels hand-over 1: its held result is not said")))
      t.s.stop("close_requested")
      expect(t.delivered).toEqual(["chat: Three PRs are open."])
    })

    it("a newer hand-over REPLACES a held one: the old is not said, and is dropped once the new one answers", async () => {
      const t = many(["On it. HANDOFF: About the PRs | list the open PRs", "Sure. HANDOFF: About the merged PRs | list the merged PRs\nREPLACES: 1"])
      await t.s.start()
      talk(t.orb)
      await until(() => t.works.length === 1)
      talk(t.orb)
      await until(() => t.works.length === 2)
      t.works[0].ok("Three PRs are open.")
      await until(() => t.delivered.length === 1)
      await new Promise((r) => setTimeout(r, 50))
      expect(t.said).not.toContain("About the PRs:")
      t.works[1].ok("Two PRs were merged.")
      await until(() => t.said.includes("Two PRs were merged."), 3_000)
      expect(t.said).toEqual(["On it.", "Sure.", "About the merged PRs:", "Two PRs were merged."])
      expect(t.logs.some((l) => l.includes("turn 2 answered: hand-over 1 it replaces is not said"))).toBe(true)
      t.s.stop("close_requested")
      expect(t.delivered).toEqual(["chat: Three PRs are open.", "chat: Two PRs were merged."])
    })

    it("the replacing work fails: the old result is said after all, then the failure with its bridge", async () => {
      const t = many(["On it. HANDOFF: About the PRs | list the open PRs", "Sure. HANDOFF: About the merged PRs | list the merged PRs\nREPLACES: 1"])
      await t.s.start()
      talk(t.orb)
      await until(() => t.works.length === 1)
      talk(t.orb)
      await until(() => t.works.length === 2)
      t.works[0].ok("Three PRs are open.")
      await until(() => t.delivered.length === 1)
      t.works[1].no(new Error("boom"))
      await until(() => t.said.length === 7, 3_000)
      expect(t.said.slice(2)).toEqual(["About the PRs:", "Three PRs are open.", "About the merged PRs:", "Sorry, the work I started failed.", "Ask me again."])
    })

    it("an URGENT result is said after the sentence being said, then the answer carries on", async () => {
      let release!: () => void
      const gate = new Promise<void>((r) => { release = r })
      const t = many(["On it. HANDOFF: About the deploy | watch the deploy", "One. Two."], {
        speak: async (text, _sig, onPcm) => { onPcm(Buffer.alloc(4800)); if (text === "One.") await gate; t.said.push(text) },
      })
      await t.s.start()
      talk(t.orb)
      await until(() => t.works.length === 1 && t.said.length === 1)
      talk(t.orb)
      await until(() => t.asks.length === 2)
      await new Promise((r) => setTimeout(r, 20))
      t.works[0].ok("URGENT: the deploy is failing\nThe deploy is failing now.")
      await until(() => t.logs.some((l) => l.includes("late result is urgent (the deploy is failing)")))
      release()
      await until(() => t.said.length === 5, 3_000)
      expect(t.said).toEqual(["On it.", "One.", "About the deploy:", "The deploy is failing now.", "Two."])
      expect(t.delivered).toEqual(["chat: The deploy is failing now."])
    })

    it("work that runs past the cap is stopped and said as failed, after its bridge", async () => {
      let stopped = false
      const t = late({ workCapMs: 30, work: (_a, _b, _s, _m, _p, signal) => new Promise(() => { signal!.addEventListener("abort", () => { stopped = true }) }) })
      await t.s.start()
      talk(t.orb)
      await until(() => t.said.length === 4, 3_000)
      expect(t.said.slice(1)).toEqual(["About the PRs:", "Sorry, the work I started ran over zero seconds, so I stopped it.", "Ask me again."])
      expect(stopped).toBe(true)
      expect(t.logs.some((l) => l.includes("handed-over work stopped at the cap"))).toBe(true)
    })
  })

  it("a turn while handed-over work runs is told the work is still running, with its last step (step 5)", async () => {
    const asks: string[] = []
    let finish: (a: string) => void = () => {}
    let step: (d: string) => void = () => {}
    const { s, orb, said } = session({
      talkModel: "claude-haiku-5-5",
      ask: async (_a, m, on) => {
        asks.push(m)
        if (asks.length === 1) { on.onText("On it. HANDOFF: open the release PR"); return "" }
        on.onText("Still on it, the PR is in CI."); return "Still on it, the PR is in CI."
      },
      work: (_a, _b, onStep) => { step = onStep!; return new Promise((r) => { finish = r }) },
    })
    await s.start()
    talk(orb)
    await until(() => said.length === 1)
    step("Checking CI")
    talk(orb)
    await until(() => asks.length === 2)
    expect(asks[1]).toMatch(/^\[Work you handed over \(hand-over 1\) is still running \(\d+ s so far\): open the release PR\. Its last step: Checking CI\. .*do not hand it over again\. If they no longer want it, end with a line "CANCELS: 1"\.\]\nwhat is on my list$/)
    await until(() => said.length === 2)
    // Once it ends, the next turn is told its answer, not that it runs.
    finish("The PR is open.")
    await until(() => said.length === 4, 3_000)
    talk(orb)
    await until(() => asks.length === 3)
    expect(asks[2]).not.toContain("still running")
    expect(asks[2]).toContain("is done")
  })

  it("runningNote: no step yet, and a long brief is cut", () => {
    expect(runningNote("list PRs", 4_400)).toBe("[Work you handed over is still running (4 s so far): list PRs. No step yet. If the person asks about it, say where it is; do not hand it over again.]")
    expect(runningNote("list PRs", 4_400, undefined, 2)).toBe("[Work you handed over (hand-over 2) is still running (4 s so far): list PRs. No step yet. If the person asks about it, say where it is; do not hand it over again. If they no longer want it, end with a line \"CANCELS: 2\".]")
    expect(runningNote("x".repeat(900), 0).length).toBeLessThan(450)
  })

  it("with no talk model, nothing changes: no model, no hand-over", async () => {
    const opts: any[] = []
    const work: string[] = []
    const { s, orb, said } = session({
      ask: async (_a, _m, on, _sig, o) => { opts.push(o); on.onText("Done."); return "Done." },
      work: async (_a, b) => { work.push(b); return "" },
    })
    await s.start()
    talk(orb)
    await until(() => said.length === 1)
    expect(opts).toEqual([{ words: "what is on my list" }])
    expect(work).toEqual([])
  })

  it("talkModelOf: only a picked Claude voice model other than the agent's own", () => {
    const c = (live: any) => daemonConfigSchema.parse({
      node: { id: "n", name: "n" }, agents: {}, voice: { jobs: { live } },
    } as any)
    expect(talkModelOf(c({ provider: "claude" }))).toBeUndefined()
    expect(talkModelOf(c({ provider: "claude", model: "agent" }))).toBeUndefined()
    expect(talkModelOf(c({ provider: "claude", model: "claude-sonnet-5-5" }))).toBe("claude-sonnet-5-5")
    expect(talkModelOf(c({ provider: "qwen", model: "qwen3-omni" }))).toBeUndefined()
  })

  it("the talk run gets the model and the hand-over rule; work runs on the agent's model in its own chat", async () => {
    const seen: any[] = []
    const r = claudeVoiceRuns({
      registry: { execute: async (task) => { seen.push(task); return { content: "ok" } }, cancelChatTasks: () => 0 },
      append: () => "voice rules", owner: (ctx) => ({ ...ctx, owner: true }), isQueued: () => false,
    })
    await r.ask("pm-agent", "hi", { onText: () => {}, onTool: () => {} }, new AbortController().signal, { model: "claude-haiku-5-5" })
    expect(seen[0]).toMatchObject({ model: "claude-haiku-5-5", systemPromptAppend: `voice rules\n${TALK_MODEL_RULE}`, talkOnly: true })
    expect(await r.work!("pm-agent", "list the PRs")).toBe("ok")
    expect(seen[1].liveTalk).toBeUndefined()
    // The work keeps its tools (#3410): only the talk run is talk-only.
    expect(seen[1].talkOnly).toBeUndefined()
    expect(seen[1]).toMatchObject({ message: "list the PRs", systemPromptAppend: "voice rules", context: { ...claudeVoiceWorkChat("pm-agent"), owner: true }, voiceWork: true })
    expect(seen[1].model).toBeUndefined()
    expect(seen[1].effort).toBeUndefined()
  })

  it("voice.live.workEffort sets the agent's effort in the talk and for handed-over work, not a talk model's", async () => {
    const seen: any[] = []
    let effort: "max" | undefined = "max"
    const r = claudeVoiceRuns({
      registry: { execute: async (task) => { seen.push(task); return { content: "ok" } }, cancelChatTasks: () => 0 },
      append: () => "", owner: (ctx) => ctx, isQueued: () => false, workEffort: () => effort,
    })
    const ask = (opts?: { model: string }) => r.ask("ops", "hi", { onText: () => {}, onTool: () => {} }, new AbortController().signal, opts)
    await ask()
    await r.work!("ops", "do it")
    await ask({ model: "claude-haiku-5-5" })
    effort = undefined
    await ask()
    expect(seen.map((t) => t.effort)).toEqual(["max", "max", "low", "low"])
  })

  it("work passes its steps on, in plain words, while it runs", async () => {
    const r = claudeVoiceRuns({
      registry: {
        execute: async (_task, _d, _t, onEvent) => {
          onEvent?.({ type: "assistant", message: { content: [{ type: "tool_use", name: "WebSearch", input: { query: "x" } }] } })
          onEvent?.({ type: "assistant", message: { content: [{ type: "text", text: "hm" }] } })
          return { content: "ok" }
        },
        cancelChatTasks: () => 0,
      },
      append: () => "", owner: (ctx) => ctx, isQueued: () => false,
    })
    const steps: string[] = []
    await r.work!("pm-agent", "look it up", (d) => steps.push(d))
    expect(steps).toEqual(["Searching the web"])
  })
})

describe("#3612: instructions that pile up (Claude voice)", () => {
  const nap = (n: number) => new Promise((r) => setTimeout(r, n))

  it("logs one timing line per command against the 300 ms bar", async () => {
    const { s, orb, logs } = session({
      transcribe: async () => "Next tab.",
      instant: async () => ({ what: "next tab", error: null }),
    })
    await s.start()
    talk(orb)
    await until(() => logs.some((l) => l.startsWith("[voice-timing]")))
    expect(logs.find((l) => l.startsWith("[voice-timing]"))).toMatch(/^\[voice-timing\] claude \S+ key "next tab": (\d+) ms word to action, \1 ms mic to action \(bar 300 ms: (within|over)\)/)
  })

  it("\"what's queued\" is answered from the talk, with no press and no agent run", async () => {
    const queue = new InstantQueue()
    let hold!: () => void
    void queue.run("scroll down", () => new Promise<void>((r) => { hold = r }))
    void queue.run("next tab", async () => {})
    const asked: string[] = []
    const pressed: string[][] = []
    const { s, orb, said } = session({
      transcribe: async () => "What's queued?",
      ask: async (_a, m) => { asked.push(m); return "" },
      instant: async (w) => { pressed.push(w); return null },
      instantQueue: queue,
    })
    await s.start()
    talk(orb)
    await until(() => said.length === 1)
    expect(said).toEqual(["Doing scroll down, then next tab."])
    expect(asked).toEqual([])
    expect(pressed).toEqual([])
    hold()
  })

  it("\"cancel all\" drops the screen commands still waiting", async () => {
    const queue = new InstantQueue()
    let hold!: () => void
    void queue.run("scroll down", () => new Promise<void>((r) => { hold = r }))
    const left = queue.run("next tab", async () => {})
    const { s, orb, said, logs } = session({ transcribe: async () => "Cancel all.", instant: async () => null, instantQueue: queue })
    await s.start()
    talk(orb)
    await until(() => said.length === 1)
    expect(said).toEqual(["Stopped."])
    expect(logs.some((l) => /1 waiting screen command\(s\) dropped/.test(l))).toBe(true)
    hold()
    expect(await left).toEqual({ dropped: true })
  })

  it("a correction drops what waits from earlier words; the new command runs", async () => {
    const queue = new InstantQueue()
    let hold!: () => void
    void queue.run("scroll down", () => new Promise<void>((r) => { hold = r }))
    const stale = queue.run("next tab", async () => {})
    const pressed: string[][] = []
    const { s, orb, logs } = session({
      transcribe: async () => "No, scroll up.",
      instant: async (w) => { pressed.push(w); return { what: "scroll up", error: null } },
      instantQueue: queue,
    })
    await s.start()
    talk(orb)
    await until(() => pressed.length === 1)
    expect(pressed).toEqual([["No, scroll up."]])
    expect(logs.some((l) => /newest words win on the (pause|turn): 1 waiting screen command\(s\) \(next tab\)/.test(l))).toBe(true)
    hold()
    expect(await stale).toEqual({ dropped: true })
  })

  it("a screen command said over an answer is done at once; the answer goes on", async () => {
    let gap!: () => void
    let n = 0
    const asked: string[] = []
    const said: string[] = []
    const pressed: string[][] = []
    const { s, orb, logs } = session({
      transcribe: async () => (++n === 1 ? "what is on my list" : "Scroll down."),
      ask: async (_a, m, on, signal) => {
        asked.push(m)
        on.onText("First sentence. ")
        await new Promise<void>((r) => { gap = r; signal.addEventListener("abort", () => r()) })
        on.onText("Second sentence.")
        return ""
      },
      speak: async (text, _sig, onPcm) => { said.push(text); await nap(5); onPcm(Buffer.alloc(48)) },
      instant: async (w) => { pressed.push(w); return { what: "scroll down", error: null } },
    })
    await s.start()
    talk(orb)
    await until(() => said.length === 1)
    await nap(320)
    talk(orb)
    await until(() => pressed.length === 1)
    // Pressed while turn 1 still has its second sentence to say.
    expect(said).toEqual(["First sentence."])
    expect(logs.some((l) => /instant scroll down done over turn 1's answer, which goes on/.test(l))).toBe(true)
    gap()
    await until(() => said.length === 2)
    expect(said).toEqual(["First sentence.", "Second sentence."])
    expect(asked).toHaveLength(1)
  })

  it("a command the person cancelled is not said as a failure (#3613 review, N1)", async () => {
    const { s, orb, said, logs } = session({
      transcribe: async () => "Next tab.",
      instant: async () => ({ what: "next tab", error: DROPPED }),
    })
    await s.start()
    talk(orb)
    await until(() => logs.some((l) => /instant next tab failed: dropped/.test(l)))
    await nap(50)
    expect(said.filter((x) => /couldn't/.test(x))).toEqual([])
  })
})
