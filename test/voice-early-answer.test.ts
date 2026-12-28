import { afterEach, describe, expect, it } from "vitest"
import { mkdtempSync, rmSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { ClaudeVoiceSession, type ClaudeVoiceDeps } from "../src/voice/live/claude-voice"
import { earlyAnswers, earlyMessage, passes, type EarlyAnswers, type EarlyModel } from "../src/voice/live/early-answer"
import type { OrbSocket } from "../src/voice/live/session"
import { TalkRecordStore } from "../src/voice/live/talk-records"
import { LiveUsageStore } from "../src/voice/live/usage-store"
import { earlyModelOf } from "../src/daemon/voice-live-wiring"
import { daemonConfigSchema } from "../src/daemon/config"

// #3894: an answer prepared at the first pause, said only when the turn ends
// on the same words, and dropped without a trace when the person goes on.

const ms = (n: number, amp: number): Buffer => {
  const b = Buffer.alloc((n / 20) * 640)
  for (let i = 0; i < b.length / 2; i++) b.writeInt16LE(Math.round((i % 2 ? 1 : -1) * amp * 32767), i * 2)
  return b
}
const SPEECH = 0.2
const QUIET = 0.001

class FakeOrb implements OrbSocket {
  out: Array<string | Buffer> = []
  private handlers: Record<string, Function[]> = {}
  send(d: string | Buffer) { this.out.push(d) }
  close() {}
  on(event: string, fn: Function) { (this.handlers[event] ??= []).push(fn) }
  mic(data: Buffer) { for (const f of this.handlers.message ?? []) f(data, true) }
  say(text: string) { for (const f of this.handlers.message ?? []) f(Buffer.from(text), false) }
  /** Everything the person could see or hear, as one text. */
  get shown(): string { return this.out.filter((x) => typeof x === "string").join("\n") }
}
const tick = () => new Promise((r) => setTimeout(r, 0))
async function until(cond: () => boolean, limit = 400): Promise<void> {
  for (let i = 0; i < limit && !cond(); i++) await tick()
  if (!cond()) throw new Error("condition not met")
}
const settle = async () => { for (let i = 0; i < 20; i++) await tick() }

let dirs: string[] = []
let open: ClaudeVoiceSession[] = []
afterEach(() => {
  for (const s of open) s.stop()
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
  dirs = []; open = []
})
const dir = () => { const d = mkdtempSync(join(tmpdir(), "ea-")); dirs.push(d); return d }

/** A model whose answers the test writes. */
class FakeEarly implements EarlyAnswers {
  starts: Array<{ words: string; lines: string[]; signal: AbortSignal }> = []
  closed = false
  constructor(private answer: (words: string, signal: AbortSignal) => AsyncIterable<string>) {}
  start(lines: ReadonlyArray<{ name: string; text: string }>, words: string, signal: AbortSignal) {
    this.starts.push({ words, lines: lines.map((l) => `${l.name}: ${l.text}`), signal })
    return {
      text: this.answer(words, signal)[Symbol.asyncIterator](),
      usage: Promise.resolve({ inputTokens: 100, outputTokens: 20, cacheReadTokens: 0, cacheWriteTokens: 0 }),
    }
  }
  close() { this.closed = true }
}
const says = (...parts: string[]) => async function* () { yield* parts }
const never = (_w: string, signal: AbortSignal) => (async function* () {
  await new Promise<void>((r) => signal.addEventListener("abort", () => r()))
})()

async function session(words: string | (() => string), early: FakeEarly | undefined, over: Partial<ClaudeVoiceDeps> = {}) {
  const orb = new FakeOrb()
  const said: string[] = []
  const asked: string[] = []
  const logs: string[] = []
  const records = new TalkRecordStore(dir())
  const s = new ClaudeVoiceSession(orb, {
    agent: "pm-agent",
    transcribe: async () => (typeof words === "string" ? words : words()),
    ask: async (_a, m, on) => { asked.push(m); on.onText("The agent's answer."); return "The agent's answer." },
    cancel: () => {},
    speak: async (text, _sig, onPcm) => { said.push(text); onPcm(Buffer.alloc(4800)) },
    usage: new LiveUsageStore(join(dir(), "usage.jsonl")),
    records,
    log: (l) => logs.push(l),
    random: () => 0,
    endpointer: { endMs: 2_000 },
    ...(early ? { early } : {}),
    ...over,
  })
  open.push(s)
  await s.start()
  /** Ends the talk and gives its saved record, as text. */
  const saved = () => { s.stop(); return JSON.stringify(records.get(s.id)) }
  return { s, orb, said, asked, logs, saved }
}
const speak = (orb: FakeOrb) => orb.mic(Buffer.concat([ms(200, QUIET), ms(800, SPEECH)]))
const pause = (orb: FakeOrb) => orb.mic(ms(700, QUIET))
const endTurn = (orb: FakeOrb) => orb.mic(ms(1_500, QUIET))

describe("an early answer in a talk (#3894)", () => {
  it("is said when the turn ends on the same words, and the agent is not asked", async () => {
    const early = new FakeEarly(says("Blue light scatters ", "most. That is why."))
    const { orb, said, asked, logs, saved } = await session("why is the sky blue", early)
    speak(orb); pause(orb)
    await until(() => early.starts.length === 1)
    await settle()
    // Prepared, not yet confirmed: nothing is heard or shown.
    expect(said).toEqual([])
    expect(orb.shown).not.toContain("scatters")
    endTurn(orb)
    await until(() => said.length === 2)
    expect(said).toEqual(["Blue light scatters most.", "That is why."])
    await until(() => logs.some((l) => /early answer used: 100 tokens read, 20 written/.test(l)))
    expect(asked).toEqual([])
    expect(logs.some((l) => /timings after 2000 ms.*\(answered early\)/.test(l))).toBe(true)
    expect(saved()).toContain("Blue light scatters most.")
  })

  it("is dropped without a trace when the person goes on; the agent answers all the words", async () => {
    let words = "book a table"
    const early = new FakeEarly((w, sig) => w === "book a table" ? says("Which SECRET table?")() : never(w, sig))
    const { orb, said, asked, logs, saved } = await session(() => words, early)
    speak(orb); pause(orb)
    await until(() => early.starts.length === 1)
    await settle()
    words = "book a table is what my friend said"
    orb.mic(ms(400, SPEECH))
    expect(early.starts[0].signal.aborted).toBe(true)
    await until(() => logs.some((l) => /early answer dropped \(the person went on\): 100 tokens read, 20 written/.test(l)))
    // The second pause's answer never comes, so the agent takes the turn.
    pause(orb)
    await until(() => early.starts.length === 2)
    endTurn(orb)
    await new Promise((r) => setTimeout(r, 900))
    await until(() => said.length === 1)
    expect(asked).toHaveLength(1)
    expect(asked[0]).toContain("book a table is what my friend said")
    expect(said).toEqual(["The agent's answer."])
    const record = saved()
    expect(record).toContain("The agent's answer.")
    expect(orb.shown + logs.join() + asked.join() + record).not.toContain("SECRET")
  })

  it("speech that goes on before the words are written down prepares nothing", async () => {
    let write: ((s: string) => void) | null = null
    const early = new FakeEarly(says("No."))
    const { orb } = await session("x", early, { transcribe: () => new Promise((r) => { write = r }) })
    speak(orb); pause(orb)
    await until(() => !!write)
    orb.mic(ms(400, SPEECH))
    write!("what is a comet")
    await settle()
    expect(early.starts).toEqual([])
  })

  it("the agent answers when the model passes, fails, says nothing or is late", async () => {
    const broken = async function* () { throw new Error("no credit") } as () => AsyncIterable<string>
    for (const [answer, why] of [[says("PASS"), "it needs the agent"], [broken, "it failed: no credit"], [says(), "it was empty"], [never, "it came too late"]] as const) {
      const early = new FakeEarly(answer)
      const { orb, said, asked, logs, s } = await session("what is a comet", early)
      speak(orb); pause(orb)
      await until(() => early.starts.length === 1)
      endTurn(orb)
      await new Promise((r) => setTimeout(r, why.includes("late") ? 900 : 0))
      await until(() => said.length === 1)
      expect(said).toEqual(["The agent's answer."])
      expect(asked).toHaveLength(1)
      expect(asked[0]).not.toContain("Earlier in this talk")
      await until(() => logs.some((l) => l.includes(`early answer dropped (${why})`)))
      s.stop()
    }
  })

  it("the agent goes on from a part that was already said", async () => {
    const early = new FakeEarly(says("A comet is ice. ", "PASS"))
    const { orb, said, asked } = await session("what is a comet", early)
    speak(orb); pause(orb)
    await until(() => early.starts.length === 1)
    endTurn(orb)
    await until(() => said.length === 2)
    expect(said).toEqual(["A comet is ice.", "The agent's answer."])
    expect(asked[0]).toContain('You began to answer the words below and said: "A comet is ice."')
  })

  it("tells the agent once, with its next turn, what was answered early", async () => {
    const words = ["what is a comet", "add that to my list", "and the other one too"]
    let n = 0
    const early = new FakeEarly((w) => (w === words[0] ? says("A ball of ice and dust.") : says("PASS"))())
    const { orb, said, asked } = await session(() => words[n], early)
    for (n = 0; n < 3; n++) {
      speak(orb); pause(orb)
      await until(() => early.starts.length === n + 1)
      endTurn(orb)
      await until(() => said.length === n + 1)
      await settle()
    }
    expect(asked).toHaveLength(2)
    expect(asked[0]).toContain('the person said: "what is a comet" and you answered: "A ball of ice and dust."')
    expect(asked[1]).not.toContain("A ball of ice")
    // The talk so far goes into the next early answer.
    expect(early.starts[1].lines).toContain("You: what is a comet")
  })

  it("is not prepared for commands, stop, cut-off words, noise, or a reply to the agent's question", async () => {
    for (const words of ["scroll down", "stop", "I want to", "", "what's running"]) {
      const early = new FakeEarly(says("No."))
      const { orb, s } = await session(words, early, { instant: async () => ({ what: "x", error: null }) })
      speak(orb); pause(orb)
      await settle()
      expect(early.starts, words).toEqual([])
      s.stop()
    }
    const early = new FakeEarly(says("No."))
    const { orb, said } = await session("yes go ahead please", early, { ask: async (_a, _m, on) => { on.onText("Shall I send it?"); return "" } })
    speak(orb)
    orb.mic(ms(2_200, QUIET)) // the turn ends at once: no time to prepare
    await until(() => said.includes("Shall I send it?"))
    await settle()
    const before = early.starts.length
    speak(orb); pause(orb)
    await settle()
    expect(early.starts.length).toBe(before)
  })

  it("cutting in or ending the talk stops it, and the log has the totals", async () => {
    const early = new FakeEarly(never)
    const { orb, logs, s } = await session("what is a comet", early)
    speak(orb); pause(orb)
    await until(() => early.starts.length === 1)
    s.stop()
    expect(early.starts[0].signal.aborted).toBe(true)
    expect(early.closed).toBe(true)
    await until(() => logs.some((l) => /early answers: 0 used \(0 tokens\), 1 dropped \(120 extra tokens\)/.test(l)))
  })

  it("speech over it while it is said stops the voice, and it is not said again", async () => {
    const early = new FakeEarly(says("One is first. ", "Two is next."))
    let cut: AbortSignal | undefined
    const { orb, said, logs } = await session("count for me", early, {
      speak: (text, sig, onPcm) => { said0.push(text); cut = sig; onPcm(Buffer.alloc(4800)); return new Promise((r) => sig.addEventListener("abort", () => r(), { once: true })) },
    })
    const said0: string[] = said
    speak(orb); pause(orb)
    await until(() => early.starts.length === 1)
    endTurn(orb)
    await until(() => said.length === 1)
    orb.mic(ms(600, SPEECH))
    await until(() => !!cut?.aborted)
    await settle()
    expect(said).toEqual(["One is first."])
    expect(logs.some((l) => /early answer used/.test(l))).toBe(true)
  })

  it("off, nothing is prepared", async () => {
    const { orb, said, asked } = await session("what is a comet", undefined)
    speak(orb); pause(orb); endTurn(orb)
    await until(() => said.length === 1)
    expect(asked).toHaveLength(1)
  })
})

describe("the early answer's model (#3894)", () => {
  it("uses each process once, keeps one ready, and leaves none after the talk", async () => {
    const made: Array<{ closed: boolean; asked: string[]; system: string }> = []
    const answers = earlyAnswers({ persona: "You are Sam.", style: "calm", model: "opus", effort: "low", log: () => {} }, (o) => {
      const m = { closed: false, asked: [] as string[], system: o.system }
      made.push(m)
      return {
        reply(message: string) { m.asked.push(message); return says("Hi.")() },
        close() { m.closed = true },
        settled: async () => {},
        lastUsage: { inputTokens: 1, outputTokens: 2, cacheReadTokens: 0, cacheWriteTokens: 0 },
      } as unknown as EarlyModel
    })
    expect(made).toHaveLength(1)
    expect(made[0].system).toContain("You are Sam.")
    expect(made[0].system).toContain("calm")
    const run = answers.start([{ name: "You", text: "hello" }], "what is a comet", new AbortController().signal)
    expect(made).toHaveLength(2)
    expect(await run.usage).toMatchObject({ outputTokens: 2 })
    expect(made.map((m) => m.closed)).toEqual([true, false])
    expect(made[0].asked[0]).toBe(earlyMessage([{ name: "You", text: "hello" }], "what is a comet"))
    answers.close()
    expect(made.map((m) => m.closed)).toEqual([true, true])
  })

  it("PASS is the word alone, not part of another", () => {
    expect(["PASS", "PASS.", "Sure. PASS"].every(passes)).toBe(true)
    expect(["The passport office.", "You can pass it on.", "PASSAGE"].some(passes)).toBe(false)
  })

  it("is off by default and only for an agent on Claude", () => {
    const cfg = (live: object, tier = "claude-code") => daemonConfigSchema.parse({
      node: { id: "n", name: "n" }, agents: { "pm-agent": { name: "PM", tier, workspace: "/tmp/x", model: "sonnet" } }, voice: { live },
    })
    expect(earlyModelOf(cfg({}), "pm-agent")).toBeNull()
    expect(earlyModelOf(cfg({ earlyAnswer: true }), "pm-agent")).toBe("sonnet")
    expect(earlyModelOf(cfg({ earlyAnswer: true }, "codex-cli"), "pm-agent")).toBeNull()
  })
})
