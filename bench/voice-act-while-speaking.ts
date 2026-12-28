/**
 * Act while I speak, on and off (#3894): the same spoken phrases go through
 * the real Agent voice talk (ClaudeVoiceSession), timed from the end of
 * speech to the moment the screen action starts. A minus is before the end.
 *
 * What is real: the session, its pauses and rules, and Parakeet kept loaded
 * by the app's own tool. What is modelled: the microphone (macOS `say`
 * voices, sent in 64 ms pieces in real time), the words of the whole turn
 * (known, given after --stt-ms, default 250) and the action (only noted:
 * nothing scrolls or opens). Synthetic voices are clearer than a person.
 *
 *   npx tsx bench/voice-act-while-speaking.ts [--stt-ms 250] [--both]
 *   --both: each phrase in both voices, not in turn
 *   AGENTX_VOICE_LOCAL=/path/agentx-voice-local  another build of the tool
 */
import { execFileSync } from "child_process"
import { mkdtempSync, readFileSync, rmSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { ClaudeVoiceSession } from "../src/voice/live/claude-voice"
import type { OrbSocket } from "../src/voice/live/session"
import { LiveUsageStore } from "../src/voice/live/usage-store"
import { ParakeetWorker, parakeetTool } from "../src/voice/parakeet-worker"

/** Phrases that are one safe command, then ones where nothing, or not only that, is asked. */
const DO = ["Scroll down.", "Scroll up.", "Scroll down a page.", "Open Calendar.", "Open Notes.", "Switch to Safari.", "Scroll down a little.", "Launch Calculator."]
const NOT = ["Don't open Calendar.", "I opened Calendar yesterday.", "Do not scroll down.", "Scroll to the top.", "Close the window.", "She said open Notes.", "Scroll down is what she said.", "Scroll down, no, scroll up."]
const VOICES = ["Samantha", "Daniel"]
const at = process.argv.indexOf("--stt-ms")
const STT = at > 0 ? Number(process.argv[at + 1]) : 250
const PIECE = 64 * 32

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const dir = mkdtempSync(join(tmpdir(), "act-while-"))

class Orb implements OrbSocket {
  private handlers: Record<string, Function[]> = {}
  send() {}
  close() {}
  on(event: string, fn: Function) { (this.handlers[event] ??= []).push(fn) }
  mic(data: Buffer) { for (const f of this.handlers.message ?? []) f(data, true) }
}

/** The phrase as 16 kHz PCM, cut to where the voice starts and ends. */
function clip(phrase: string, voice: string, n: number): Buffer {
  const file = join(dir, `${n}.wav`)
  execFileSync("say", ["-v", voice, "-o", file, "--data-format=LEI16@16000", phrase])
  const b = readFileSync(file)
  const pcm = b.subarray(b.indexOf("data") + 8)
  const loud = (i: number) => { let s = 0; for (let j = 0; j < 320; j++) s += Math.abs(pcm.readInt16LE(i + j * 2)); return s / 320 > 150 }
  let from = 0
  let to = Math.floor(pcm.length / 640) * 640
  while (from < to && !loud(from)) from += 640
  while (to > from && !loud(to - 640)) to -= 640
  return pcm.subarray(from, to)
}

interface Result { acts: Array<{ words: string; ms: number }>; agent: boolean; falseStart: boolean }

async function time(phrase: string, pcm: Buffer, on: ParakeetWorker | null): Promise<Result> {
  const orb = new Orb()
  const acts: Array<{ words: string; at: number }> = []
  let agent = false
  let falseStart = false
  const s = new ClaudeVoiceSession(orb, {
    agent: "bench",
    ...(on ? { ahead: on } : {}),
    transcribe: async () => { await sleep(STT); return phrase },
    ask: async () => { agent = true; return "Done." },
    cancel: () => {},
    speak: async (_t, _s, onPcm) => { onPcm(Buffer.alloc(480)) },
    instant: async ([w]) => { acts.push({ words: w, at: Date.now() }); return { what: w, error: null } },
    usage: new LiveUsageStore(join(dir, "usage.jsonl")),
    log: (l) => { if (l.startsWith("[voice-false-start]")) falseStart = true },
  })
  await s.start()
  const lead = 320 * 32
  const audio = Buffer.concat([Buffer.alloc(lead), pcm, Buffer.alloc(3_200 * 32)])
  const t0 = Date.now()
  // A piece arrives when its last sound has been made; paced by the clock.
  for (let i = 0; i + PIECE <= audio.length; i += PIECE) {
    const due = t0 + (i + PIECE) / 32
    while (Date.now() < due) await sleep(Math.max(0, Math.min(5, due - Date.now())))
    orb.mic(audio.subarray(i, i + PIECE))
  }
  s.stop("close_requested")
  const end = t0 + (lead + pcm.length) / 32
  return { acts: acts.map((a) => ({ words: a.words, ms: Math.round(a.at - end) })), agent, falseStart }
}

const median = (v: number[]) => [...v].sort((a, b) => a - b)[Math.floor(v.length / 2)]
const show = (r: Result) => `${r.acts.map((a) => `${a.ms} ms "${a.words}"`).join(" + ") || "nothing"}${r.agent ? ", then the agent" : ""}${r.falseStart ? " [false start]" : ""}`

async function main(): Promise<void> {
  const tool = parakeetTool()
  if (!tool) throw new Error("agentx-voice-local is not on this Mac")
  const ear = new ParakeetWorker(tool, console.log)
  ear.start()
  for (const t0 = Date.now(); !ear.ready; await sleep(100)) if (Date.now() - t0 > 90_000) throw new Error("Parakeet did not load")
  const rows = [...DO, ...NOT].flatMap((p, i) => (process.argv.includes("--both") ? VOICES : [VOICES[i % 2]]).map((v) => ({ p, v })))
  const clips = rows.map((r, i) => clip(r.p, r.v, i))
  const off = [] as Result[]
  const on = [] as Result[]
  // Off runs side by side: it uses no model. On runs one at a time, as one person speaks.
  await Promise.all([
    ...rows.map(async (r, i) => { off[i] = await time(r.p, clips[i], null) }),
  ])
  for (const [i, r] of rows.entries()) on[i] = await time(r.p, clips[i], ear)
  for (const [i, r] of rows.entries()) console.log(`${r.p} (${r.v}, ${Math.round(clips[i].length / 32)} ms)\n   off ${show(off[i])}\n   on  ${show(on[i])}`)
  const firsts = (all: Result[]) => all.filter((_, i) => DO.includes(rows[i].p)).flatMap((r) => r.acts.slice(0, 1).map((a) => a.ms))
  const before = firsts(on).filter((m) => m < 0).length
  console.log(`commands, end of speech to action: median off ${median(firsts(off))} ms, on ${median(firsts(on))} ms; ${before} of ${firsts(on).length} before the last word ended`)
  console.log(`false starts: ${on.filter((r) => r.falseStart).length} of ${rows.length} phrases with it on`)
  ear.end()
}
void main().catch((e) => { console.error(e); process.exitCode = 1 }).finally(() => { rmSync(dir, { recursive: true, force: true }); process.exit() })
