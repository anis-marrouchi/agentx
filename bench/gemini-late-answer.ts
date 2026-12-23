/**
 * A late answer on a real Gemini Live talk (#3476): the real LiveSession on
 * the real service, with a scripted person (macOS `say`) and a scripted agent
 * whose answer comes after --wait seconds. It prints the session's own log and
 * what the voice said, each with its time in the talk.
 *
 *   GEMINI_API_KEY=… pnpm bench:voice:late
 *   pnpm bench:voice:late --wait 60
 *   pnpm bench:voice:late --no-call   # Gemini's own hand_over is closed at once,
 *                                     # with "already running", as 0.482.2 did
 *
 *   pnpm bench:voice:late --backlog   # the first answer waits: Gemini's first hand_over
 *                                     # and every task_news are closed at once; a second
 *                                     # question's answer has to bring both (live-95e667c7)
 *   pnpm bench:voice:late --five-actions  # five screen actions in a row in one Gemini talk (#3779)
 *
 * Without --no-call, the answer goes on Gemini's own open hand_over. With it,
 * no call is open, so the session has to cue Gemini for the news.
 *
 * Each run is one session: Duplex bills $0.09 a minute, and the free tier
 * allows 5 sessions a day.
 */
import { execFileSync } from "child_process"
import { mkdtempSync, readFileSync, rmSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { GEMINI_LIVE_DUPLEX_MODEL } from "../src/voice/live/gemini-live"
import { defaultWs, type WsFactory } from "../src/voice/live/qwen-live"
import { ALREADY_RUNNING, LiveSession, type OrbSocket } from "../src/voice/live/session"

const CHUNK_MS = 100
const IN_BYTES_PER_MS = 32 // 16 kHz PCM16 mono
const AFTER_MS = 25_000// time the voice has to tell the answer
const QUESTION = "How far is the recording on the old Mac now?"
const ANSWER = "The recording stands at sixty-two percent, and the kangaroo scene is missing."
const QUESTION_2 = "Please check whether the website is online."
const ANSWER_2 = "The website is online, and it answered in forty milliseconds."
const QUESTION_2_AT_MS = 14_000
const FIVE_ACTIONS = [
  "Scroll down a little.",
  "Scroll down again.",
  "Scroll up a little.",
  "Go to the top of the page.",
  "Zoom in on this page.",
]
const ACTION_GAP_MS = 4_500
const sleep =(ms: number) => new Promise((r) => setTimeout(r, ms))

/** A phrase spoken by macOS `say`, as raw 16 kHz PCM16 (the WAV header dropped). */
function spoken(text: string): Buffer {
  const dir = mkdtempSync(join(tmpdir(), "gemini-bench-"))
  try {
    const wav = join(dir, "q.wav")
    execFileSync("say", ["-o", wav, "--file-format=WAVE", "--data-format=LEI16@16000", text])
    const b = readFileSync(wav)
    return b.subarray(b.indexOf("data") + 8)
  } finally { rmSync(dir, { recursive: true, force: true }) }
}

async function main() {
  const args = process.argv.slice(2)
  const apiKey = process.env.GEMINI_API_KEY
  if (!apiKey) { console.error("Set GEMINI_API_KEY (a Google AI Studio key)."); process.exit(1) }
  const at = args.indexOf("--wait")
  const waitMs = (at >= 0 ? Number(args[at + 1]) : 30) * 1000
  const noCall = args.includes("--no-call")
  const backlog = args.includes("--backlog")
  const fiveActions = args.includes("--five-actions")
  const question = fiveActions
    ? Buffer.concat(FIVE_ACTIONS.flatMap((q, i) => [spoken(q), Buffer.alloc((i === FIVE_ACTIONS.length - 1 ? 8_000 : ACTION_GAP_MS) * IN_BYTES_PER_MS)]))
    : backlog
      ? Buffer.concat([spoken(QUESTION), Buffer.alloc(QUESTION_2_AT_MS * IN_BYTES_PER_MS), spoken(QUESTION_2)])
      : spoken(QUESTION)
  let handOvers = 0, asks = 0, instantCount = 0

  const t0 = Date.now()
  const line = (l: string) => console.log(`${((Date.now() - t0) / 1000).toFixed(1).padStart(6)} s  ${l}`)

  // The real socket, read on the way in: what the voice says, and which calls it makes.
  let voice = ""
  const modelIds = new Set<string>()
  const flush = () => { if (voice.trim()) line(`VOICE: ${voice.trim()}`); voice = "" }
  const ws: WsFactory = (url, headers) => {
    const real = defaultWs(url, headers)
    let handler: typeof real.onmessage = null
    real.onmessage = (ev: any) => {
      let e: any
      // Gemini's frames come as bytes.
      try { e = JSON.parse(typeof ev.data === "string" ? ev.data : Buffer.from(ev.data).toString()) } catch { /* not JSON: the client reads it */ }
      // Gemini names whose words they are on the start event only.
      if (e?.event_type === "output.transcript.start" && e.source === "model") modelIds.add(e.transcript_id)
      if (e?.event_type === "output.transcript.delta" && modelIds.has(e.transcript_id) && e.transcription_type === "final") {
        voice += e.text
        if (/[.?!]\s*$/.test(voice)) flush()
      }
      if (e?.event_type === "function_call") {
        if (e.name === "hand_over") handOvers++
        const close = e.name === "hand_over" ? noCall || (backlog && handOvers === 1) : backlog && e.name === "task_news"
        line(`GEMINI CALLS ${e.name} (${e.call_id})${close ? ", closed at once by the bench" : ""}`)
        if (close) {
          real.send(JSON.stringify({ event_type: "function_result", call_id: e.call_id, name: e.name, is_error: false, result: e.name === "hand_over" ? ALREADY_RUNNING : "Nothing new yet." }))
          return
        }
      }
      handler?.call(real, ev)
    }
    return new Proxy(real, {
      get: (o: any, k) => { const v = o[k]; return typeof v === "function" ? v.bind(o) : v },
      set: (o: any, k, v) => { if (k === "onmessage") handler = v; else o[k] = v; return true },
    })
  }

  const on: Record<string, Function[]> = {}
  const orb: OrbSocket = { send: () => {}, close: () => {}, on: (e: string, fn: Function) => { (on[e] ??= []).push(fn) } }
  const s = new LiveSession(orb, {
    agent: "coder", gemini: { apiKey, model: GEMINI_LIVE_DUPLEX_MODEL }, ws,
    usage: { record: () => {} } as any, log: line,
    ask: async (_a, msg) => {
      if (fiveActions) {
        const n = ++asks
        line(`AGENT starts action ${n}: ${msg.split("\n")[0]}`)
        await sleep(500)
        const ans = `Done action ${n}.`
        line(`AGENT answers action ${n}: ${ans}`)
        return ans
      }
      const answer = asks++ && backlog ? ANSWER_2 : ANSWER
      line("AGENT starts the work"); await sleep(waitMs); line(`AGENT answers: ${answer}`)
      return answer
    },
    ...(fiveActions ? {
      instant: async (words: string[]) => {
        const n = ++instantCount
        const cmd = words[0] ?? ""
        line(`INSTANT #${n}: ${cmd}`)
        await sleep(80)
        return `Done: ${cmd} (step ${n}).`
      },
      screenContext: async () => ({
        app: "Google Chrome",
        window: "Todo App - Google Chrome",
        tab: { title: "Todo App", url: "http://127.0.0.1:3000/" },
      }),
      speakFallback: async (text, onPcm) => {
        line(`FALLBACK SPOKEN: ${text}`)
        onPcm(Buffer.alloc(480))
      },
    } : {}),
  })
  if (!await s.start()) process.exit(1)

  // The microphone: the question, then silence, in real time.
  const step = CHUNK_MS * IN_BYTES_PER_MS
  const quiet = Buffer.alloc(step)
  const until = Date.now() + question.length / IN_BYTES_PER_MS + (fiveActions ? 8_000 : waitMs + AFTER_MS)
  line(`PERSON: ${fiveActions ? FIVE_ACTIONS.join(" | ") : QUESTION}`)
  for (let i = 0, next = Date.now(); Date.now() < until; i += step) {
    const pcm = i < question.length ? question.subarray(i, i + step) : quiet
    for (const fn of on.message ?? []) fn(pcm, true)
    next += CHUNK_MS
    await sleep(Math.max(0, next - Date.now()))
  }
  flush()
  for (const fn of on.close ?? []) fn()
  await sleep(500)
  process.exit(0)
}

main().catch((e) => { console.error(e?.message ?? e); process.exit(1) })
