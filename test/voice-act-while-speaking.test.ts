import { afterEach, describe, expect, it, vi } from "vitest"
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"

const APPS = ["Calendar", "Google Chrome", "Google Chrome Canary", "Notes", "Safari"]
vi.mock("../src/computer-use/apps", async (real) => ({ ...(await real<object>()), macInstalledApps: () => APPS }))

import { aheadCommand, AheadListener, type AheadEar } from "../src/voice/live/ahead"
import { ClaudeVoiceSession, type ClaudeVoiceDeps } from "../src/voice/live/claude-voice"
import { Endpointer } from "../src/voice/live/endpointer"
import type { OrbSocket } from "../src/voice/live/session"
import { LiveUsageStore } from "../src/voice/live/usage-store"
import { ParakeetWorker, parakeetTool } from "../src/voice/parakeet-worker"

// #3894: a scroll or a named app is done while the person is still speaking,
// once, and the whole words settle it when they come.

const ms = (n: number, amp: number): Buffer => {
  const b = Buffer.alloc((n / 20) * 640)
  for (let i = 0; i < b.length / 2; i++) b.writeInt16LE(Math.round((i % 2 ? 1 : -1) * amp * 32767), i * 2)
  return b
}
const SPEECH = 0.2
const QUIET = 0.001
const tick = () => new Promise((r) => setTimeout(r, 0))
const settle = async () => { for (let i = 0; i < 20; i++) await tick() }
async function until(cond: () => boolean, limit = 400): Promise<void> {
  for (let i = 0; i < limit && !cond(); i++) await tick()
  if (!cond()) throw new Error("condition not met")
}

class FakeOrb implements OrbSocket {
  private handlers: Record<string, Function[]> = {}
  send() {}
  close() {}
  on(event: string, fn: Function) { (this.handlers[event] ??= []).push(fn) }
  mic(data: Buffer) { for (const f of this.handlers.message ?? []) f(data, true) }
}

const dirs: string[] = []
const open: ClaudeVoiceSession[] = []
afterEach(() => {
  for (const s of open.splice(0)) s.stop()
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})
const dir = () => { const d = mkdtempSync(join(tmpdir(), "aws-")); dirs.push(d); return d }

/** What the ear reads next, and what the whole turn is written down as. */
interface Said { soFar: string; whole: string }

async function talk(said: Said, over: Partial<ClaudeVoiceDeps> = {}, ear: Partial<AheadEar> = {}) {
  const orb = new FakeOrb()
  const did: string[] = []
  const asked: string[] = []
  const logs: string[] = []
  const heard: number[] = []
  const s = new ClaudeVoiceSession(orb, {
    agent: "pm-agent",
    transcribe: async () => said.whole,
    ask: async (_a, m, on) => { asked.push(m); on.onText("Done."); return "Done." },
    cancel: () => {},
    speak: async (_t, _s, onPcm) => { onPcm(Buffer.alloc(480)) },
    instant: async ([w]) => { did.push(w); return { what: w, error: null } },
    usage: new LiveUsageStore(join(dir(), "usage.jsonl")),
    log: (l) => logs.push(l),
    random: () => 0,
    endpointer: { endMs: 2_000 },
    ahead: { ready: true, start: () => {}, hear: async (wav) => { heard.push(wav.length); return said.soFar }, ...ear },
    ...over,
  })
  open.push(s)
  await s.start()
  orb.mic(ms(200, QUIET))
  /** The person speaks `n` steps of 120 ms, each heard before the next. */
  const speak = async (n: number) => { for (let i = 0; i < n; i++) { orb.mic(ms(120, SPEECH)); await settle() } }
  const quiet = async (n: number) => { orb.mic(ms(n, QUIET)); await settle() }
  const falseStarts = () => logs.filter((l) => l.startsWith("[voice-false-start]"))
  return { s, orb, did, asked, logs, heard, speak, quiet, falseStarts }
}

describe("which words may be acted on before the person stops (#3894)", () => {
  it("a scroll with its direction, and a named app", () => {
    expect(aheadCommand("Scroll down.")).toMatchObject({ kind: "scroll" })
    expect(aheadCommand("scroll up a page")).toMatchObject({ kind: "scroll" })
    expect(aheadCommand("Open Calendar.")).toMatchObject({ kind: "app", name: "Calendar" })
    expect(aheadCommand("ouvre Safari")).toMatchObject({ kind: "app", name: "Safari" })
  })

  it("nothing when the name or the direction may still come", () => {
    // "Scroll" may be the start of "scroll to the top"; Canary is installed too.
    for (const w of ["scroll", "open", "open the", "open Google Chrome", "open Cal", "Calendar"]) expect(aheadCommand(w), w).toBeNull()
  })

  it("nothing for a negation, a story or a correction", () => {
    for (const w of ["don't open Calendar", "do not scroll down", "I opened Calendar yesterday", "she said open Calendar", "n'ouvre pas Safari", "no, scroll up"]) expect(aheadCommand(w), w).toBeNull()
  })

  it("nothing that types, sends, clicks, closes or presses a key", () => {
    for (const w of ["type hello", "click Send", "close the window", "close Safari", "minimize Safari", "next tab", "undo", "stop", "open github.com", "delete it", "submit"]) expect(aheadCommand(w), w).toBeNull()
  })
})

describe("the two passes (#3894)", () => {
  const run = (reads: string[]) => {
    const acts: string[] = []
    const l = new AheadListener({ ready: true, start: () => {}, hear: async () => reads.shift() ?? "" }, (c) => acts.push(c.kind), () => {})
    return { acts, l }
  }

  it("acts only when two in a row read the same words, and once per speech", async () => {
    const { acts, l } = run(["scroll", "scroll down", "Scroll down.", "scroll down", "scroll down"])
    for (const [i, n] of [0, 0, 1, 1, 1].entries()) {
      l.push(1, ms(400 + 120 * i, SPEECH), () => 1)
      await settle()
      expect(acts).toHaveLength(n)
    }
  })

  it("waits for new speech, and drops a pass that comes after the speech ended", async () => {
    const { acts, l } = run(["scroll down", "scroll down", "scroll down"])
    l.push(1, ms(400, SPEECH), () => 1); await settle()
    l.push(1, ms(440, SPEECH), () => 1); await settle()
    expect(acts).toEqual([])
    l.push(1, ms(540, SPEECH), () => null); await settle()
    expect(acts).toEqual([])
  })

  it("does not carry words over from the speech before", async () => {
    const { acts, l } = run(["scroll down", "scroll down"])
    l.push(1, ms(400, SPEECH), () => 1); await settle()
    l.push(2, ms(400, SPEECH), () => 2); await settle()
    expect(acts).toEqual([])
  })

  it("goes on after a pass that failed", async () => {
    const logs: string[] = []
    const acts: string[] = []
    let n = 0
    const l = new AheadListener({ ready: true, start: () => {}, hear: async () => { if (!n++) throw new Error("gone"); return "scroll down" } }, (c) => acts.push(c.kind), (x) => logs.push(x))
    for (let i = 0; i < 3; i++) { l.push(1, ms(400 + 120 * i, SPEECH), () => 1); await settle() }
    expect(logs).toEqual(["hearing while speaking failed: gone"])
    expect(acts).toEqual(["scroll"])
  })
})

describe("the speech so far (#3894)", () => {
  it("is given from 300 ms of voice until a pause, and counted", () => {
    const ep = new Endpointer({ endMs: 2_000 })
    expect(ep.soFar()).toBeNull()
    ep.push(ms(200, QUIET)); ep.push(ms(200, SPEECH))
    expect(ep.soFar()).toBeNull()
    ep.push(ms(200, SPEECH))
    expect(ep.soFar()!.length).toBeGreaterThanOrEqual(400 * 32)
    expect(ep.speech).toBe(1)
    ep.push(ms(300, QUIET))
    expect(ep.soFar()).toBeNull()
  })
})

describe("a command done while the person speaks (#3894)", () => {
  it("opens the app before they stop, and not again at the pause or the end", async () => {
    const t = await talk({ soFar: "open Calendar", whole: "Open Calendar." })
    await t.speak(6)
    expect(t.did).toEqual(["open Calendar"])
    await t.quiet(700); await t.quiet(1_600)
    expect(t.did).toEqual(["open Calendar"])
    expect(t.asked).toEqual([])
    expect(t.falseStarts()).toEqual([])
    expect(t.logs.some((l) => /while speaking: done -?\d+ ms from the last word's end/.test(l))).toBe(true)
  })

  it("goes on after a pause: the second half never repeats the first", async () => {
    const said = { soFar: "open Calendar", whole: "Open Calendar and add a meeting" }
    const t = await talk(said)
    await t.speak(6)
    await t.quiet(300)
    said.soFar = said.whole
    await t.speak(4)
    await t.quiet(700); await t.quiet(1_600)
    await until(() => t.asked.length === 1)
    expect(t.did).toEqual(["open Calendar"])
    expect(t.asked[0]).toContain("Open Calendar and add a meeting")
    expect(t.asked[0]).toContain("Done on the screen already")
    expect(t.falseStarts()).toEqual([])
  })

  it("logs a false start when the sentence was not a command", async () => {
    const t = await talk({ soFar: "scroll down", whole: "Scroll down is what she said." })
    await t.speak(6); await t.quiet(700); await t.quiet(1_600)
    await until(() => t.asked.length === 1)
    expect(t.did).toEqual(["scroll down"])
    expect(t.falseStarts()).toHaveLength(1)
    expect(t.falseStarts()[0]).toMatch(/scroll .*done while the person was speaking; the whole words were another request/)
    expect(t.asked[0]).toContain("Done on the screen already")
  })

  it("scrolls only what is missing when more words come", async () => {
    const t = await talk({ soFar: "scroll down", whole: "Scroll down a page." })
    await t.speak(6); await t.quiet(700); await t.quiet(1_600)
    expect(t.did).toEqual(["scroll down", "scroll down 17 lines"])
    expect(t.falseStarts()).toEqual([])
  })

  it("takes the scroll back when they turn it round", async () => {
    const t = await talk({ soFar: "scroll down", whole: "Scroll down, no, scroll up." })
    await t.speak(6); await t.quiet(700); await t.quiet(1_600)
    if (t.did.length > 1) expect(t.did).toEqual(["scroll down", "scroll up 16 lines"])
    else expect(t.asked).toHaveLength(1)
    expect(t.falseStarts()).toHaveLength(1)
  })

  it("does another command once, after a false start", async () => {
    const t = await talk({ soFar: "open Notes", whole: "Open Safari." })
    await t.speak(6); await t.quiet(700); await t.quiet(1_600)
    expect(t.did).toEqual(["open Notes", "Open Safari."])
    expect(t.falseStarts()).toHaveLength(1)
  })

  it("does nothing for a negation or a story, however often it is heard", async () => {
    for (const w of ["Don't open Calendar.", "I opened Calendar yesterday."]) {
      const t = await talk({ soFar: w, whole: w })
      await t.speak(8); await t.quiet(700); await t.quiet(1_600)
      await until(() => t.asked.length === 1)
      expect(t.did).toEqual([])
      expect(t.falseStarts()).toEqual([])
    }
  })

  it("leaves \"stop\" to the pause, as before", async () => {
    const t = await talk({ soFar: "stop", whole: "Stop." })
    await t.speak(6)
    expect(t.did).toEqual([])
  })

  it("logs a false start when the turn turns out to be noise", async () => {
    const t = await talk({ soFar: "scroll down", whole: "" })
    await t.speak(6); await t.quiet(700); await t.quiet(1_600)
    await until(() => t.falseStarts().length === 1)
    expect(t.did).toEqual(["scroll down"])
  })

  it("does it at the pause when the first try failed", async () => {
    let n = 0
    const did: string[] = []
    const t = await talk({ soFar: "scroll down", whole: "Scroll down." }, {
      instant: async ([w]) => { did.push(w); return { what: w, error: n++ ? null : "no window" } },
    })
    await t.speak(6); await t.quiet(700); await t.quiet(1_600)
    expect(did).toEqual(["scroll down", "Scroll down."])
  })

  it("waits for the pause when the ear is not loaded, and starts it", async () => {
    let starts = 0
    const t = await talk({ soFar: "scroll down", whole: "Scroll down." }, {}, { ready: false, start: () => { starts++ } })
    await t.speak(6)
    expect(t.heard).toEqual([])
    expect(t.did).toEqual([])
    expect(starts).toBeGreaterThan(1)
    await t.quiet(700)
    await until(() => t.did.length === 1)
  })

  it("does not listen over the talk's own voice", async () => {
    const t = await talk({ soFar: "scroll down", whole: "why is the sky blue" }, {
      speak: async (_t, _s, onPcm) => { onPcm(Buffer.alloc(24_000 * 2 * 5)) },
    })
    t.orb.mic(ms(240, SPEECH)); await t.quiet(700); await t.quiet(1_600)
    await until(() => t.asked.length === 1); await settle()
    const before = t.heard.length
    await t.speak(8)
    expect(t.heard.length).toBe(before)
    expect(t.did).toEqual([])
  })

  it("off: the words wait for the pause", async () => {
    const t = await talk({ soFar: "scroll down", whole: "Scroll down." }, { ahead: undefined })
    await t.speak(6)
    expect(t.did).toEqual([])
    await t.quiet(700)
    await until(() => t.did.length === 1)
  })
})

describe("Parakeet kept loaded (#3894)", () => {
  /** A stand-in for the app's tool, run by this Node. */
  const tool = (body: string): string => {
    const p = join(dir(), "tool")
    writeFileSync(p, `#!${process.execPath}\n${body}`)
    chmodSync(p, 0o755)
    return p
  }
  const SERVE = `
    const say = (o) => process.stdout.write(JSON.stringify(o) + "\\n")
    if (process.argv[2] !== "serve") process.exit(1)
    say({ event: "loaded", ms: 5 })
    require("readline").createInterface({ input: process.stdin }).on("line", (file) => {
      const bytes = require("fs").readFileSync(file).length
      say(bytes === 3 ? { file, error: "bad file" } : { file, text: "read " + bytes, ms: 1 })
    })`
  const wait = async (cond: () => boolean) => { for (let i = 0; i < 500 && !cond(); i++) await new Promise((r) => setTimeout(r, 10)); expect(cond()).toBe(true) }

  it("writes a clip down and leaves no sound on disk", async () => {
    const logs: string[] = []
    const w = new ParakeetWorker(tool(SERVE), (l) => logs.push(l))
    await expect(w.hear(Buffer.alloc(10))).rejects.toThrow("not loaded")
    w.start(); w.start()
    await wait(() => w.ready)
    expect(await w.hear(Buffer.alloc(10))).toBe("read 10")
    await expect(w.hear(Buffer.alloc(3))).rejects.toThrow("bad file")
    const folder = (w as unknown as { dir: string }).dir
    expect(readdirSync(folder)).toEqual([])
    w.end()
    expect(existsSync(folder)).toBe(false)
    expect(w.ready).toBe(false)
    await settle()
    expect(logs).toEqual(["[voice-ahead] Parakeet loaded in 5 ms"])
  })

  it("says once that an older app cannot do it, and does not try again at once", async () => {
    const runs = join(dir(), "runs")
    const logs: string[] = []
    const w = new ParakeetWorker(tool(`require("fs").appendFileSync(${JSON.stringify(runs)}, "x"); console.error("usage: agentx-voice-local fetch"); process.exit(1)`), (l) => logs.push(l))
    w.start()
    await wait(() => logs.length === 1)
    expect(logs[0]).toBe("[voice-ahead] Parakeet is not available, commands wait for the pause: usage: agentx-voice-local fetch")
    w.start(); await settle()
    expect(readFileSync(runs, "utf8")).toBe("x")
    w.end()
  })

  it("ends when idle", async () => {
    const w = new ParakeetWorker(tool(SERVE), () => {}, 300)
    w.start()
    await wait(() => w.ready)
    await wait(() => !w.ready)
  })

  it("finds the tool the environment names, or none", () => {
    const p = tool("")
    expect(parakeetTool({ AGENTX_VOICE_LOCAL: p })).toBe(p)
    expect(parakeetTool({ AGENTX_VOICE_LOCAL: join(dir(), "none") })).toBeNull()
  })
})
