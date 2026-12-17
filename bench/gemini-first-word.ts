/**
 * Gemini Live Duplex first-word time (#3449): how long from the end of a
 * spoken question to the voice's first audio, on the real GeminiLive client.
 *
 * The question is spoken by macOS `say` straight to 16 kHz PCM16 (no
 * encoding step) and streamed in real time, 100 ms a chunk, then silence.
 * With --cut, a second phrase is spoken over the answer and the bench says
 * how long the voice kept sending audio after the person started.
 * The voice's answer is saved as a WAV (24 kHz PCM16) for listening.
 *
 *   GEMINI_API_KEY=… pnpm bench:voice:gemini
 *   pnpm bench:voice:gemini --runs 1 --cut --out /tmp/gemini-talk
 *   pnpm bench:voice:gemini --model gemini-live-1 --json
 *
 * Each run is one session: Duplex bills $0.09 a minute, and the free tier
 * allows 5 sessions a day.
 */
import { execFileSync } from "child_process"
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { GEMINI_LIVE_DUPLEX_MODEL, GeminiLive } from "../src/voice/live/gemini-live"

const CHUNK_MS = 100
const IN_BYTES_PER_MS = 32 // 16 kHz PCM16 mono
const OUT_BYTES_PER_MS = 48 // 24 kHz PCM16 mono
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** A phrase spoken by macOS `say`, as raw 16 kHz PCM16 (the WAV header dropped). */
function spoken(text: string): Buffer {
  const dir = mkdtempSync(join(tmpdir(), "gemini-bench-"))
  const wav = join(dir, "q.wav")
  execFileSync("say", ["-o", wav, "--file-format=WAVE", "--data-format=LEI16@16000", text])
  const b = readFileSync(wav)
  const at = b.indexOf("data")
  return b.subarray(at + 8)
}

function wavOf(pcm: Buffer, rate: number): Buffer {
  const h = Buffer.alloc(44)
  h.write("RIFF", 0); h.writeUInt32LE(36 + pcm.length, 4); h.write("WAVE", 8)
  h.write("fmt ", 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22)
  h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34)
  h.write("data", 36); h.writeUInt32LE(pcm.length, 40)
  return Buffer.concat([h, pcm])
}

async function stream(g: GeminiLive, pcm: Buffer): Promise<void> {
  const step = CHUNK_MS * IN_BYTES_PER_MS
  for (let i = 0; i < pcm.length; i += step) {
    g.sendAudio(pcm.subarray(i, i + step))
    await sleep(CHUNK_MS)
  }
}

interface Run { firstWordMs: number | null; cutStopMs: number | null; answerMs: number; heard: string; said: string; wav?: string }

async function run(n: number, o: { key: string; model: string; question: Buffer; cut: Buffer | null; out: string | null }): Promise<Run> {
  const audio: Buffer[] = []
  const at: number[] = []
  let heard = "", said = ""
  const g = new GeminiLive({ apiKey: o.key, model: o.model, instructions: "You are a helpful voice assistant. Answer in two or three short sentences." }, {
    audio: (b) => { audio.push(b); at.push(Date.now()) },
    userSpeech: (t) => { heard += t },
    voiceSpeech: (t) => { said += t },
    error: (m) => console.error(`  run ${n}: ${m}`),
  })
  await g.open()
  await stream(g, o.question)
  const asked = Date.now()
  // Wait for the first audio (up to 15 s), the silence keepalive runs meanwhile.
  while (!at.length && Date.now() - asked < 15_000) await sleep(20)
  const firstWordMs = at.length ? at[0] - asked : null
  let cutStopMs: number | null = null
  if (o.cut && at.length) {
    await sleep(1500)
    const cutAt = Date.now()
    await stream(g, o.cut)
    await sleep(3000)
    // The last audio chunk that came after the cut started.
    const after = at.filter((t) => t >= cutAt)
    cutStopMs = after.length ? after.at(-1)! - cutAt : 0
  } else {
    // Let the answer finish: no audio for 1.5 s, or 20 s in all.
    while (Date.now() - asked < 20_000 && !(at.length && Date.now() - at.at(-1)! > 1500)) await sleep(50)
  }
  g.close()
  const pcm = Buffer.concat(audio)
  const r: Run = { firstWordMs, cutStopMs, answerMs: Math.round(pcm.length / OUT_BYTES_PER_MS), heard: heard.trim(), said: said.trim() }
  if (o.out && pcm.length) {
    mkdirSync(o.out, { recursive: true })
    r.wav = join(o.out, `gemini-run-${n}.wav`)
    writeFileSync(r.wav, wavOf(pcm, 24_000))
  }
  return r
}

async function main() {
  const args = process.argv.slice(2)
  const val = (flag: string) => { const i = args.indexOf(flag); return i >= 0 ? args[i + 1] : undefined }
  const key = process.env.GEMINI_API_KEY
  if (!key) { console.error("Set GEMINI_API_KEY (a Google AI Studio key)."); process.exit(1) }
  const runs = Number(val("--runs") ?? 3)
  const model = val("--model") ?? GEMINI_LIVE_DUPLEX_MODEL
  const question = spoken(val("--question") ?? "What is the capital of Tunisia, and what is it known for?")
  const cut = args.includes("--cut") ? spoken("Wait, stop. Tell me only the name.") : null
  const out = val("--out") ?? null
  const json = args.includes("--json")
  const firsts: number[] = []
  for (let n = 1; n <= runs; n++) {
    const r = await run(n, { key, model, question, cut, out })
    if (r.firstWordMs !== null) firsts.push(r.firstWordMs)
    if (json) console.log(JSON.stringify({ run: n, model, ...r }))
    else console.log(`run ${n}: first word ${r.firstWordMs ?? "none"} ms${cut ? `, audio kept coming ${r.cutStopMs} ms after the cut-in` : ""}, answer ${(r.answerMs / 1000).toFixed(1)} s${r.wav ? `, saved ${r.wav}` : ""}\n  heard: ${r.heard}\n  said:  ${r.said}`)
  }
  if (!json && firsts.length) {
    const s = [...firsts].sort((a, b) => a - b)
    console.log(`${model}: first word median ${s[Math.floor(s.length / 2)]} ms, best ${s[0]} ms, worst ${s.at(-1)} ms (${s.length}/${runs} runs)`)
  }
}

main().catch((e) => { console.error(e?.message ?? e); process.exit(1) })
