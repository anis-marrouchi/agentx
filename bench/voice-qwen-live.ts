/**
 * Spoken commands on the real Qwen Live engine (#3597), or on Gemini Live for
 * the same test side by side (#3756): one [voice-timing] line per command, the
 * way it went (the voice's screen call, or its words), and what was done. The
 * macOS `say` voices speak each command to a file, and the file goes out as
 * microphone audio, 20 ms at a time, into a real
 * LiveSession. Nothing plays, and nothing on this Mac's screen is touched: the
 * action is a stand-in that only notes the command, so the times leave out
 * the key press itself.
 *
 *   QWEN_LIVE_API_KEY=… QWEN_LIVE_WORKSPACE=… npx tsx bench/voice-qwen-live.ts
 *        [--voice Samantha] [--only zoom] [--pause 300 [--model mlx-whisper-base]]
 *                                          with --pause, the short pause and this Mac's own speech to text
 *        [--part 1/2]                      every second sentence from the first, to run the parts at the same time
 *        [--raw]                           every message Qwen refused, as it came
 *   GEMINI_API_KEY=… npx tsx bench/voice-qwen-live.ts --engine gemini
 *
 * "ms after the speech ended" counts from the last sample of the clip, which
 * ends in a short silence. Costs about 5 seconds of a live talk per command.
 */
import { execFileSync } from "child_process"
import { mkdtempSync, readFileSync, rmSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { instantCommand } from "../src/voice/instant"
import { geminiInstructions, liveInstructions } from "../src/voice/live/context"
import { LiveSession, type OrbSocket } from "../src/voice/live/session"
import { LiveUsageStore } from "../src/voice/live/usage-store"
import { localTranscriber } from "../src/voice/providers/system"

const SAY = [
  // The voice's screen tool (#3756), the last two with a sentence that goes on.
  "Click Submit.", "Type hello world.", "Click Cancel.", "Type see you tomorrow.",
  "Click the name field, and then type Sam Lee.", "Scroll down, and then tell me what the page says.",
  "Zoom in.", "Reset the zoom.", "Scroll down.", "Next tab.", "First tab.",
  // As said in live-aa1894bc.
  "Zoom into this.", "Okay, let's give it a try. Zoom in.", "Okay, just zoom, reset the zoom.",
  "Okay, switch tab to the very first one.",
]

const args = process.argv.slice(2)
const opt = (name: string, or: string): string => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] ?? or : or }
const raw = args.includes("--raw")
const pause = Number(opt("--pause", "0"))
const [part, parts] = opt("--part", "1/1").split("/").map(Number)
const only = opt("--only", "").toLowerCase()
const FRAME = 640 // 20 ms at 16 kHz, PCM16
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

class Mic implements OrbSocket {
  private heard: Function[] = []
  private queue: Buffer[] = []
  private open = true
  private last = 0
  /** Since the last frame of the spoken clip; negative while it still plays. */
  sinceSpeech() { return Date.now() - this.last - this.queue.length * 20 }
  send() {}
  close() {}
  on(event: string, fn: Function) { if (event === "message") this.heard.push(fn) }
  play(pcm: Buffer) { for (let i = 0; i + FRAME <= pcm.length; i += FRAME) this.queue.push(pcm.subarray(i, i + FRAME)) }
  async run() {
    const t0 = Date.now()
    for (let n = 1; this.open; n++) {
      const spoken = this.queue.shift(), frame = spoken ?? Buffer.alloc(FRAME)
      if (spoken) this.last = Date.now()
      for (const f of this.heard) f(frame, true)
      await sleep(Math.max(0, t0 + n * 20 - Date.now()))
    }
  }
  stop() { this.open = false }
}

async function main(): Promise<void> {
  const gemini = opt("--engine", "qwen") === "gemini"
  const apiKey = (gemini ? process.env.GEMINI_API_KEY : process.env.QWEN_LIVE_API_KEY) ?? "", workspace = process.env.QWEN_LIVE_WORKSPACE ?? ""
  if (!apiKey || (!gemini && !workspace)) throw new Error(gemini ? "Set GEMINI_API_KEY." : "Set QWEN_LIVE_API_KEY and QWEN_LIVE_WORKSPACE.")
  const who = { name: "Coder", persona: "You are Coder, a helpful agent." }
  const dir = mkdtempSync(join(tmpdir(), "voice-qwen-live-"))
  const clip = (text: string): Buffer => {
    const f = join(dir, "clip.wav")
    execFileSync("say", ["-v", opt("--voice", "Samantha"), "-o", f, "--data-format=LEI16@16000", text])
    const b = readFileSync(f)
    return b.subarray(b.indexOf("data") + 8)
  }
  // The same ears "This computer" gives a talk.
  const transcribe = pause ? localTranscriber(undefined, opt("--model", "mlx-whisper")) : null
  const logs: string[] = []
  const mic = new Mic()
  let lastSent = ""
  const acts: string[] = [], told: string[] = []
  const s = new LiveSession(mic, {
    ...(gemini ? { gemini: { apiKey, model: "gemini-live-duplex-1", instructions: geminiInstructions(who) } }
      : { qwen: { apiKey, workspace, region: "ap-southeast-1" as const, model: "qwen-audio-3.1-live", instructions: liveInstructions(who) } }),
    agent: "bench-agent",
    usage: new LiveUsageStore(join(dir, "usage.jsonl")),
    log: (l) => { logs.push(l); if (args.includes("--verbose")) console.error(l) },
    ask: async (_a, m) => { acts.push(`agent run: ${m.replace(/\s+/g, " ").slice(0, 160)}`); return "The page shows a list of three orders." },
    instant: async (words) => { const c = words.map((w) => instantCommand(w)).find(Boolean); if (!c || !("what" in c)) return null; acts.push(`${c.what} (${mic.sinceSpeech()} ms after the speech ended)`); return `Done: ${c.what}.` },
    ...(transcribe ? { ear: { quickPauseMs: pause, transcribe } } : {}),
    ws: (url, headers) => {
      const ws = new WebSocket(url, { headers } as never)
      if (gemini) return ws as never // its words are in the "turn" lines
      const send = ws.send.bind(ws)
      ws.send = (d) => { const e = JSON.parse(String(d)); if (e.type !== "session.input_audio.append") lastSent = String(d).slice(0, 300); send(d) }
      ws.addEventListener("message", (m) => { const e = JSON.parse(String(m.data)); if (e.type === "session.output_transcript.delta") told.push(e.delta) })
      if (raw) ws.addEventListener("message", (m) => {
        const e = JSON.parse(String(m.data))
        if (e.type === "error") console.log("refused:", JSON.stringify(e).split(apiKey).join("[key]"), "\n  last sent:", lastSent)
      })
      return ws as never
    },
  })
  if (!(await s.start())) throw new Error("The talk did not open.")
  void mic.run()
  await sleep(transcribe ? 12_000 : 1_500) // the model loads first
  let missed = 0
  for (const text of SAY.filter((t) => t.toLowerCase().includes(only)).filter((_, i) => i % parts === part - 1)) {
    const from = logs.length
    mic.play(clip(text))
    // Done, then 3 s for the voice's answer; 8 s when nothing came.
    const timed = () => logs.slice(from).some((l) => l.startsWith("[voice-timing]"))
    for (let i = 0; i < 80 && !timed(); i++) await sleep(100)
    if (timed()) await sleep(3_000)
    const lines = logs.slice(from).filter((l) => l.startsWith("[voice-timing]"))
    if (!lines.length) missed++
    console.log(`${text}\n  ${lines.join("\n  ") || "NOT DIRECT: no timing line"}`)
    // Which way it went, and what was done, each once.
    for (const l of logs.slice(from)) if (/ screen call| handed over| done at once| not run/.test(l)) console.log(`    ${l.replace(/^\[voice-live\] \S+ /, "")}`)
    if (acts.length) console.log(`    did: ${acts.splice(0).join(" | ")}`)
    if (told.length) console.log(`    voice: ${told.splice(0).join("")}`)
  }
  s.stop("close_requested")
  mic.stop()
  await sleep(300)
  rmSync(dir, { recursive: true, force: true })
  process.exit(missed ? 1 : 0)
}

void main().catch((e) => { console.error(String(e?.message ?? e)); process.exit(1) })
