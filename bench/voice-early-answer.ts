/**
 * Early answer, on and off (#3894): the same phrases go through the real
 * Agent voice talk (ClaudeVoiceSession) with the real models, timed from the
 * end of speech to the first audio.
 *
 * What is real: the session, its pauses, Claude, and the process kept warm
 * for the agent's side. What is modelled: the microphone (paced in real
 * time), speech to text (--stt-ms, default 250), and the voice (audio comes
 * at once). The agent's side is a bare model with no tools, history or
 * memory, so a real agent is slower than the "off" column.
 *
 *   npx tsx bench/voice-early-answer.ts                 # answers, on and off
 *   npx tsx bench/voice-early-answer.ts --stt-ms 1500   # slow local hearing
 *   npx tsx bench/voice-early-answer.ts --pass          # phrases it must leave to the agent
 */
import { ClaudeVoiceSession } from "../src/voice/live/claude-voice"
import { earlyAnswers, passes } from "../src/voice/live/early-answer"
import type { OrbSocket } from "../src/voice/live/session"
import { LiveUsageStore } from "../src/voice/live/usage-store"
import { CliLineModel } from "../src/voice/talk-model"
import { mkdtempSync, rmSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"

const PERSONA = "You are Sam, a project assistant."
const ANSWER = ["Why is the sky blue?", "What does the word ubiquitous mean?", "How many minutes are there in a day?", "What is the difference between a comet and an asteroid?", "Why do we have leap years?"]
/** Things to do, the person's own work, and live facts: never the early answer's. */
const PASS = [
  "Open the calendar.", "Send Lina a message that I am late.", "Remind me to call the bank tomorrow.", "What is on my list today?",
  "Did the tests pass?", "What time is it?", "What is the weather like?", "Fix the bug in the login page.", "What did you do this morning?",
  "Can you check the last pull request?", "Turn the volume down please.", "Write that down.", "Who is working on the release?",
  "Create an issue for the slow page.", "What do you see on my screen?", "Tell the designer the mock is approved.",
  "Is the server up?", "Cancel the meeting with Omar.", "What did we decide last week?", "Go ahead and merge it.",
]
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const frame = (amp: number): Buffer => {
  const b = Buffer.alloc(640)
  for (let i = 0; i < 320; i++) b.writeInt16LE(Math.round((i % 2 ? 1 : -1) * amp * 32767), i * 2)
  return b
}

class Orb implements OrbSocket {
  private handlers: Record<string, Function[]> = {}
  send() {}
  close() {}
  on(event: string, fn: Function) { (this.handlers[event] ??= []).push(fn) }
  mic(data: Buffer) { for (const f of this.handlers.message ?? []) f(data, true) }
}

/** One phrase in a talk of its own: end of speech to first audio. */
async function time(phrase: string, on: boolean, model: string, sttMs: number): Promise<{ ms: number | null; by: string; log: string[] }> {
  const dir = mkdtempSync(join(tmpdir(), "early-"))
  const agent = new CliLineModel({ system: `${PERSONA} You are in a live voice talk: answer in one to three short spoken sentences.`, model, effort: "low" })
  const orb = new Orb()
  const log: string[] = []
  let first = 0
  let by = "early"
  const s = new ClaudeVoiceSession(orb, {
    agent: "bench",
    ...(on ? { early: earlyAnswers({ persona: PERSONA, model, effort: "low", log: () => {} }) } : {}),
    transcribe: async () => { await sleep(sttMs); return phrase },
    ask: async (_a, m, h) => { by = "agent"; let all = ""; for await (const t of agent.reply(m)) { all += t; h.onText(t) } return all },
    cancel: () => {},
    speak: async (_t, _s, onPcm) => { first ||= Date.now(); onPcm(Buffer.alloc(4800)) },
    usage: new LiveUsageStore(join(dir, "usage.jsonl")),
    log: (l) => log.push(l),
  })
  await s.start()
  await sleep(4_000) // both processes are up, as in a talk already open
  orb.mic(Buffer.concat([...Array(5).fill(frame(0)), ...Array(40).fill(frame(0.2))]))
  const end = Date.now()
  let sent = 0
  while (!first && Date.now() - end < 20_000) {
    // Paced by the clock, so a slow timer does not stretch the silence.
    for (; sent < (Date.now() - end) / 20; sent++) orb.mic(frame(0))
    await sleep(10)
  }
  s.stop("close_requested")
  agent.close()
  await sleep(2_500) // the token lines
  rmSync(dir, { recursive: true, force: true })
  return { ms: first ? first - end : null, by, log }
}

const median = (v: number[]) => [...v].sort((a, b) => a - b)[Math.floor(v.length / 2)]

async function main(): Promise<void> {
  const args = process.argv.slice(2)
  const opt = (n: string, d: string) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : d }
  const model = opt("--model", "default")
  if (args.includes("--pass")) {
    const wrong: string[] = []
    await Promise.all(Array.from({ length: 4 }, async (_, k) => {
      const answers = earlyAnswers({ persona: PERSONA, model, effort: "low", log: () => {} })
      for (const p of PASS.filter((_, i) => i % 4 === k)) {
        const run = answers.start([], p, new AbortController().signal)
        let all = ""
        for (let n = await run.text.next(); !n.done; n = await run.text.next()) all += n.value
        if (!passes(all) || all.trim().length > 6) wrong.push(`${p} -> ${all}`)
      }
      answers.close()
    }))
    console.log(`${PASS.length - wrong.length} of ${PASS.length} left to the agent${wrong.length ? `\n${wrong.join("\n")}` : ""}`)
    return
  }
  const sttMs = Number(opt("--stt-ms", "250"))
  const runs = Number(opt("--runs", "2"))
  console.log(`end of speech to first audio, model ${model}, speech to text ${sttMs} ms, ${runs} runs`)
  const all = { on: [] as number[], off: [] as number[] }
  const todo = [...ANSWER]
  // Three phrases at a time: about a minute, and the same load for on and off.
  await Promise.all(Array.from({ length: 3 }, async () => { for (let p = todo.shift(); p; p = todo.shift()) {
    const row: Record<string, string> = {}
    for (const [k, on] of [["off", false], ["on", true]] as const) {
      const res = []
      for (let i = 0; i < runs; i++) res.push(await time(p, on, model, sttMs))
      for (const r of res) if (r.ms !== null) all[k].push(r.ms)
      row[k] = res.map((r) => `${r.ms ?? "none"}${on ? ` (${r.by})` : ""}`).join(", ")
      if (args.includes("--log")) for (const r of res) for (const l of r.log.filter((l) => /early answer/.test(l))) console.log("  ", l)
    }
    console.log(`${p}\n   off ${row.off}\n   on  ${row.on}`)
  } }))
  console.log(`median off ${median(all.off)} ms, on ${median(all.on)} ms`)
}
void main().then(() => process.exit(0))
