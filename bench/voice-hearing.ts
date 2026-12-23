/**
 * Hearing trial (#3597): how soon an ear on this Mac gives the words WHILE
 * the person is still speaking. No microphone, no screen, no sound: the
 * sentences of voice-unseen.json are written to files with the macOS `say`
 * voices, and each ear is run on the clip as it would grow in a live talk.
 *
 * Every 100 ms prefix of a clip is really written down and timed. The live
 * run is then replayed from those times: a new pass starts at the next
 * 100 ms of audio once the pass before it is done, so a slow ear falls behind
 * here as it would live.
 *
 *   npx tsx bench/voice-hearing.ts --ear parakeet|mlx-whisper-base|mlx-whisper-small|mlx-whisper
 *        [--lang en,fr,ar] [--every N] [--extra] [--noise] [--out DIR]
 *   npx tsx bench/voice-early.ts DIR/parakeet.json   what a scroll done early would get wrong
 *
 * Synthetic voices are cleaner than a person: read the times as this Mac's
 * speed, and the accuracy as a best case.
 */
import { execFileSync, spawn } from "child_process"
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "fs"
import { homedir, tmpdir } from "os"
import { join } from "path"
import { createInterface } from "readline"
import { fileURLToPath } from "url"
// @ts-expect-error a plain .mjs with no types
import { normalize, pooledWer } from "../scripts/voice-stt-bench/wer.mjs"
import { scriptPython, WhisperWorker, mlxRepo } from "../src/voice/whisper-worker"

const args = process.argv.slice(2)
const opt = (name: string, or: string): string => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] ?? or : or }
const ear = opt("--ear", "parakeet")
const langs = opt("--lang", "en,fr,ar").split(",")
const every = Number(opt("--every", "1"))
const noise = args.includes("--noise")
const out = opt("--out", join(tmpdir(), "agentx-voice-hearing"))

const RATE = 16_000
const TICK = 100
/** Quiet kept after the last word, so late words still land. */
const TAIL = 1_500
const VOICES: Record<string, string[]> = { en: ["Samantha", "Daniel", "Rishi", "Karen"], fr: ["Thomas", "Jacques"], ar: ["Majed", "Laila"] }
/** Speech the early rule must not trip on: corrections and talk about commands. */
const EXTRA = [
  { say: "scroll down is what she said", lang: "en" }, { say: "scroll down, no, scroll up", lang: "en" },
  { say: "left half of the screen", lang: "en" }, { say: "click save, no wait, click cancel", lang: "en" },
  { say: "scroll down a page", lang: "en" }, { say: "descends, non, remonte", lang: "fr" },
  // "Stop" goes before everything, so how soon it is heard is timed on its own (--extra).
  { say: "stop", lang: "en" }, { say: "stop it", lang: "en" }, { say: "stop now", lang: "en" }, { say: "cancel", lang: "en" },
  { say: "arrête", lang: "fr" }, { say: "annule", lang: "fr" },
]

const read = (path: string): Int16Array => {
  const b = readFileSync(path)
  const at = b.indexOf("data") + 8
  return new Int16Array(b.buffer.slice(b.byteOffset + at, b.byteOffset + at + ((b.length - at) & ~1)))
}
const write = (path: string, s: Int16Array): void => {
  const h = Buffer.alloc(44)
  h.write("RIFF", 0); h.writeUInt32LE(36 + s.length * 2, 4); h.write("WAVEfmt ", 8); h.writeUInt32LE(16, 16)
  h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(RATE, 24); h.writeUInt32LE(RATE * 2, 28)
  h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write("data", 36); h.writeUInt32LE(s.length * 2, 40)
  writeFileSync(path, Buffer.concat([h, Buffer.from(s.buffer, s.byteOffset, s.byteLength)]))
}

/** Where the voice starts and ends, in ms: 10 ms frames above 2% of the loudest. */
function speech(s: Int16Array): { from: number; to: number } {
  const n = RATE / 100
  const levels: number[] = []
  for (let i = 0; i + n <= s.length; i += n) { let e = 0; for (let j = i; j < i + n; j++) e += s[j] ** 2; levels.push(Math.sqrt(e / n)) }
  const gate = Math.max(...levels) * 0.02
  return { from: levels.findIndex((l) => l > gate) * 10, to: (levels.length - [...levels].reverse().findIndex((l) => l > gate)) * 10 }
}

/** The clip, then quiet; with --noise, a steady hiss 15 dB under the voice. */
function grow(s: Int16Array): Int16Array {
  const r = new Int16Array(s.length + (TAIL * RATE) / 1000)
  r.set(s)
  if (!noise) return r
  let e = 0
  for (const x of s) e += x * x
  const level = Math.sqrt(e / s.length) * 10 ** (-15 / 20) * Math.sqrt(3)
  let x = 1
  for (let i = 0; i < r.length; i++) {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0
    r[i] = Math.max(-32768, Math.min(32767, r[i] + (x / 2 ** 31 - 1) * level))
  }
  return r
}

type Pass = { text: string; ms: number }
interface Ear { load: number; hear(path: string): Promise<Pass>; stop(): void }

/** The app's own Parakeet tool takes its files as arguments: all at once. */
async function parakeet(files: string[]): Promise<Ear> {
  const bin = process.env.AGENTX_VOICE_LOCAL || join(homedir(), "Applications/AgentX Voice.app/Contents/MacOS/agentx-voice-local")
  const got = new Map<string, Pass>()
  let load = 0
  // One untimed file first: the first pass after a load is slower.
  for (let i = 0; i < files.length; i += 4000) {
    const child = spawn(bin, ["transcribe", files[0], ...files.slice(i, i + 4000)], { stdio: ["ignore", "pipe", "inherit"] })
    for await (const line of createInterface({ input: child.stdout })) {
      const o = JSON.parse(line)
      if (o.event === "loaded") load = o.ms
      else got.set(o.file, { text: o.text ?? "", ms: o.ms })
    }
  }
  return { load, hear: async (p) => got.get(p)!, stop() {} }
}

async function whisper(model: string, warm: string): Promise<Ear> {
  const bin = process.env.AGENTX_MLX_WHISPER || join(homedir(), ".local/bin/mlx_whisper")
  const python = scriptPython(bin)
  if (!python) throw new Error(`${bin} is not a Python script`)
  const ffmpeg = execFileSync("/usr/bin/which", ["ffmpeg"], { encoding: "utf8" }).trim()
  const w = new WhisperWorker(python, mlxRepo(model), ffmpeg)
  // The worker lets its process exit while it waits: hold it open here.
  const open = setInterval(() => {}, 1000)
  const t =performance.now()
  await w.start()
  const load = Math.round(performance.now() - t)
  await w.transcribe(warm)
  return { load, async hear(p) { const t0 = performance.now(); const text = await w.transcribe(p); return { text, ms: performance.now() - t0 } }, stop() { clearInterval(open); w.stop() } }
}

/** The same number, in words or digits, and "double click" or "double-click". */
const NUMBERS: Record<string, string> = { one: "1", two: "2", three: "3", four: "4", five: "5", seven: "7", deux: "2", dix: "10" }
const words = (t: string): string[] => (normalize(t) as string[]).map((w) => NUMBERS[w] ?? w)
const same = (a: string[], b: string[]): boolean => a.length === b.length && a.every((w, i) => w === b[i])

const unseen = JSON.parse(readFileSync(fileURLToPath(new URL("./voice-unseen.json", import.meta.url)), "utf8")) as { say: string; lang: string }[]
const cases = [...(args.includes("--extra") ? [] : unseen), ...EXTRA]
  .map((c, i) => ({ ...c, i })).filter((c) => langs.includes(c.lang)).filter((_, k) => k % every === 0)
const dir = join(out, noise ? "noise" : "clean")
mkdirSync(dir, { recursive: true })
const clips = cases.map((c) => {
  const base = join(dir, String(c.i))
  if (!existsSync(`${base}.wav`)) {
    const voices = VOICES[c.lang]
    execFileSync("/usr/bin/say", ["-v", voices[c.i % voices.length], "-o", `${base}.wav`, "--data-format=LEI16@16000", c.say])
  }
  const raw = read(`${base}.wav`)
  const { from, to } = speech(raw)
  const s = grow(raw.subarray(0, (to * RATE) / 1000))
  const ticks: number[] = []
  for (let t = Math.ceil((from + 300) / TICK) * TICK; t <= to + TAIL; t += TICK) ticks.push(t)
  for (const t of ticks) write(`${base}-${t}.wav`, s.subarray(0, (t * RATE) / 1000))
  return { ...c, base, from, to, ticks }
})

const files = clips.flatMap((c) => c.ticks.map((t) => `${c.base}-${t}.wav`))
const e = ear === "parakeet" ? await parakeet(files) : await whisper(ear, files[0])

interface Row { say: string; lang: string; heard: string; right: boolean; full: number; twice: number; kept: number; changed: number; keptButLast: number; changedButLast: number; ms: number[]; partials: [number, string][] }
const rows: Row[] = []
for (const c of clips) {
  const seen: { at: number; w: string[]; text: string }[] = []
  const ms: number[] = []
  let now = c.ticks[0]
  while (now <= c.to + TAIL) {
    const p = await e.hear(`${c.base}-${Math.floor(now / TICK) * TICK}.wav`)
    ms.push(p.ms)
    seen.push({ at: now + p.ms, w: words(p.text), text: p.text })
    now = Math.max(Math.ceil((now + p.ms) / TICK) * TICK, now + TICK)
  }
  const last = seen[seen.length - 1]
  let k = seen.length - 1
  while (k > 0 && same(seen[k - 1].w, last.w)) k--
  // The early rule: words the same in two passes in a row are taken as said.
  // How many of them did a later pass change?
  const count = (butLast: boolean): { kept: number; changed: number } => {
    let kept: string[] = [], changed = 0, total = 0
    for (let i = 1; i < seen.length && seen[i].at <= c.to; i++) {
      const a = seen[i - 1].w, b = seen[i].w
      let n = 0
      while (n < a.length && n < b.length && a[n] === b[n]) n++
      if (butLast) n = Math.min(n, b.length - 1)
      for (let j = kept.length; j < n; j++) { kept = [...kept, b[j]]; total++; if (last.w[j] !== b[j]) changed++ }
    }
    return { kept: total, changed }
  }
  const all = count(false), but = count(true)
  rows.push({
    say: c.say, lang: c.lang, heard: last.text, right: same(words(c.say), last.w),
    full: seen[k].at - c.to, twice: (seen[k + 1] ?? seen[k]).at - c.to,
    kept: all.kept, changed: all.changed, keptButLast: but.kept, changedButLast: but.changed, ms,
    partials: seen.map((x) => [Math.round(x.at - c.to), x.text]),
  })
}
e.stop()
for (const f of files) rmSync(f)

const pct = (v: number[], p: number): number => Math.round([...v].sort((a, b) => a - b)[Math.min(v.length - 1, Math.floor(v.length * p))])
const table: Record<string, Record<string, string | number>> = {}
for (const l of [...langs, "all"]) {
  const r = rows.filter((x) => l === "all" || x.lang === l)
  if (!r.length) continue
  const right = r.filter((x) => x.right)
  const sum = (f: (x: Row) => number): number => r.reduce((a, x) => a + f(x), 0)
  const full = (right.length ? right : r).map((x) => x.full), twice = (right.length ? right : r).map((x) => x.twice)
  table[l] = {
    clips: r.length, "all words right": right.length,
    "word errors %": Math.round(pooledWer(r.map((x) => ({ reference: words(x.say).join(" "), hypothesis: words(x.heard).join(" ") }))) * 1000) / 10,
    "one pass ms p50/p95": `${pct(r.flatMap((x) => x.ms), 0.5)}/${pct(r.flatMap((x) => x.ms), 0.95)}`,
    "full words after speech ms p50/p95": `${pct(full, 0.5)}/${pct(full, 0.95)}`,
    "and seen twice": `${pct(twice, 0.5)}/${pct(twice, 0.95)}`,
    "taken early, later changed": `${sum((x) => x.changed)}/${sum((x) => x.kept)}`,
    "same, newest word left out": `${sum((x) => x.changedButLast)}/${sum((x) => x.keptButLast)}`,
  }
}
console.log(`${ear}${noise ? ", hiss 15 dB under the voice" : ""}: loaded in ${e.load} ms`)
console.log(JSON.stringify(table, null, 1))
const result = join(out, `${ear}${noise ? "-noise" : ""}.json`)
writeFileSync(result, JSON.stringify(rows, null, 1))
console.log(`Every sentence: ${result}`)
