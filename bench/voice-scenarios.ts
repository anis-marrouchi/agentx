/**
 * Voice scenarios and long-session soak (#3612). Seven spoken scenarios run
 * on the three voice engines, Agent voice (Claude), Gemini and Qwen, and
 * each command is timed from the last word to the action, against the bars
 * of #3612: 300 ms for a simple command, 1 s for a click (it looks at the
 * screen first). The soak then runs hundreds of commands in ONE talk per
 * engine and checks that nothing grows: latency at the start vs the end,
 * the command queue, the Whisper worker's waiting requests, the talk's own
 * lists and maps, listeners, timers and memory.
 *
 * What is real: the talk sessions (ClaudeVoiceSession with its endpointer
 * and pause path; LiveSession with its quick path), the command parser, the
 * shared command queue (InstantQueue + queuedInstant, as the daemon wires
 * them). With --audio, the speech is recorded audio (macOS `say`) written
 * down by the real Whisper worker (mlx-whisper, model --model, default base).
 *
 * What is modelled, so it runs with no Mac screen and no cloud voice:
 *   - the action: ACTION_MS of the speed gate, per kind (estimates, except
 *     the window one, measured);
 *   - Agent voice's speech to text without --audio: --stt-ms (default 150,
 *     the warm Whisper base time measured on an M2 on 2026-12-20, #3613);
 *   - Gemini and Qwen: the provider's transcript events, sent by a fake
 *     socket. The time is from the last transcript word reaching AgentX:
 *     the provider's own delay before it sends the words is not in it.
 *
 *   pnpm voice:bench                       # the seven scenarios, 3 runs each
 *   pnpm voice:bench --soak 300            # plus a 300-command talk per engine
 *   pnpm voice:bench --soak 300 --audio    # Agent voice on recorded audio + Whisper
 *   pnpm voice:bench --engines claude --json
 *   pnpm voice:bench --engines claude --quick-pause 150   # voice.live.quickPauseMs (#3615)
 *   pnpm voice:bench --engines gemini --words-ms 950 --quick-pause 150
 *                                         # from the last microphone sound: the provider's words come
 *                                         # --words-ms later, the side ear (#3615) after --stt-ms
 *   pnpm voice:bench --parity             # one row per #3457 parity item instead of the seven
 *   pnpm voice:bench --hold              # how long an aborted turn holds Whisper
 */
import { ClaudeVoiceSession, type ClaudeVoiceDeps } from "../src/voice/live/claude-voice"
import { LiveSession, type OrbSocket } from "../src/voice/live/session"
import type { WsLike } from "../src/voice/live/qwen-live"
import { GEMINI_LIVE_DUPLEX_MODEL } from "../src/voice/live/gemini-live"
import { LiveUsageStore } from "../src/voice/live/usage-store"
import { instantCommand } from "../src/voice/instant"
import { InstantQueue } from "../src/voice/instant-queue"
import { barOf, type Engine } from "../src/voice/live/command-timing"
import { queuedInstant } from "../src/daemon/voice-live-wiring"
import { WhisperWorker, mlxRepo, scriptPython } from "../src/voice/whisper-worker"
import { detectSttHost } from "../src/voice/transcribe"
import { ACTION_MS } from "./voice-speed-gate"
import { execFileSync } from "child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"
import { setFlagsFromString } from "v8"
import { runInNewContext } from "vm"

export const ENGINES: Engine[] = ["claude", "gemini", "qwen"]

export interface Scenario { name: string; lines: string[]; gapMs: number }

/** The seven scenarios pm-agent listed (#3612, 2026-12-20). `gapMs`: the
 *  quiet between one line's last word and the next line's first. */
export const SCENARIOS: Scenario[] = [
  { name: "simple key", lines: ["Next tab."], gapMs: 0 },
  { name: "type text", lines: ["Type hello world."], gapMs: 0 },
  { name: "click target", lines: ["Click Send."], gapMs: 0 },
  { name: "scroll page", lines: ["Scroll down."], gapMs: 0 },
  { name: "minimize window", lines: ["Minimize the window."], gapMs: 0 },
  // Three steps, each said once the one before is heard.
  { name: "multi-step", lines: ["Scroll down.", "Next tab.", "Copy."], gapMs: 1_200 },
  // Five presses as fast as a talk tells them apart (just over the longest pause, 600 ms).
  { name: "rapid burst", lines: ["Press left.", "Press left.", "Press left.", "Press left.", "Press left."], gapMs: 650 },
]

/** One row per #3457 parity item (the mouse and keyboard by voice, Anis 2026-12-20).
 *  `pnpm voice:bench --parity`. A line the short path does not take shows
 *  path "agent" or "none": it goes to the planner, and its time is not
 *  modelled here (the live walkthrough measures it). */
export const PARITY_SCENARIOS: Scenario[] = [
  { name: "double-click", lines: ["Double-click Send."], gapMs: 0 },
  { name: "right-click", lines: ["Right-click the file."], gapMs: 0 },
  { name: "modifier-click", lines: ["Command click the link."], gapMs: 0 },
  { name: "middle-click", lines: ["Middle click the tab."], gapMs: 0 },
  { name: "hover", lines: ["Hover over Send."], gapMs: 0 },
  { name: "move pointer", lines: ["Move the mouse left."], gapMs: 0 },
  { name: "press and hold", lines: ["Press and hold the mouse."], gapMs: 0 },
  { name: "hold modifier", lines: ["Hold the shift key."], gapMs: 0 },
  { name: "page down", lines: ["Press page down."], gapMs: 0 },
  { name: "home / end", lines: ["Press home."], gapMs: 0 },
  { name: "forward delete", lines: ["Press forward delete."], gapMs: 0 },
  { name: "F key", lines: ["Press F5."], gapMs: 0 },
  { name: "zoom in", lines: ["Press command plus."], gapMs: 0 },
  { name: "zoom out", lines: ["Press command minus."], gapMs: 0 },
  { name: "dictate at cursor", lines: ["Dictate hello there."], gapMs: 0 },
  { name: "scroll top", lines: ["Scroll to the top."], gapMs: 0 },
  { name: "scroll a little", lines: ["Scroll down a little."], gapMs: 0 },
  { name: "app switcher", lines: ["Switch app."], gapMs: 0 },
  { name: "Spotlight", lines: ["Open Spotlight."], gapMs: 0 },
  { name: "Mission Control", lines: ["Mission Control."], gapMs: 0 },
  { name: "next space", lines: ["Next space."], gapMs: 0 },
  { name: "drag window", lines: ["Drag the window left."], gapMs: 0 },
]

/** One spoken line, timed. `ms`: last word to action done; `startMs`: to the
 *  action's start (what the voice path alone costs). */
export interface Timed { engine: Engine; say: string; kind: string; bar: number; ms: number | null; startMs: number | null; path: "short" | "agent" | "none" | "merged" }

const FRAME_BYTES = 640 // 20 ms at 16 kHz, PCM16
const FRAME_MS = 20
const SPEECH_FRAMES = 30 // 600 ms of speech per line
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : NaN }
const pct = (xs: number[], p: number) => { const s = [...xs].sort((a, b) => a - b); return s.length ? s[Math.min(s.length - 1, Math.floor(s.length * p))] : NaN }

// --- The modelled screen: actions through the daemon's queue ----------------

interface Said { id: number; say: string; lastWordAt: number; startAt?: number; doneAt?: number; agent?: boolean; merged?: boolean }

/** The Mac's screen as the talk sees it: one queue shared by the talk, as
 *  in the daemon; each action sleeps its ACTION_MS. Actions are matched to
 *  the oldest line not yet done whose words they carry. */
class Screen {
  readonly queue = new InstantQueue()
  pending: Said[] = []
  readonly instant: (words: string[]) => Promise<{ what: string; error: string | null } | null>

  constructor(private readonly actionScale = 1) {
    this.instant = queuedInstant(this.queue, async (_agent, words) => {
      const cmd = instantCommand(words.join(" "), () => null)
      if (!cmd || cmd.kind === "stop" || cmd.kind === "queue") return null
      const startAt = Date.now()
      const lines = this.match(words.join(" "))
      for (const l of lines) l.startAt ??= startAt
      await sleep(ACTION_MS[cmd.kind] * this.actionScale)
      const at = Date.now()
      lines.forEach((l, i) => { l.doneAt ??= at; if (i > 0) l.merged = true })
      this.pending = this.pending.filter((p) => p.doneAt === undefined && !p.agent)
      return { what: cmd.what, error: null }
    }, "bench-agent")
  }

  heard(id: number, say: string, at: number): Said { const s: Said = { id, say, lastWordAt: at }; this.pending.push(s); return s }

  /** The lines these words carry, oldest first (two lines heard as one turn both count). */
  private match(words: string): Said[] {
    const w = norm(words)
    const hit: Said[] = []
    let rest = w
    for (const p of this.pending) {
      if (p.startAt !== undefined) continue
      const k = rest.indexOf(norm(p.say))
      if (k < 0) { if (hit.length) break; continue }
      hit.push(p)
      rest = rest.slice(0, k) + rest.slice(k + norm(p.say).length)
    }
    return hit
  }

  /** An agent turn took these words: the short path missed them. */
  agentTook(words: string): void {
    const w = norm(words)
    for (const p of this.pending) if (p.startAt === undefined && w.includes(norm(p.say))) p.agent = true
    this.pending = this.pending.filter((p) => !p.agent)
  }
}

const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N} ]+/gu, " ").replace(/\s+/g, " ").trim()

const timedOf = (engine: Engine, s: Said): Timed => {
  const cmd = instantCommand(s.say, () => null)
  const kind = cmd?.kind ?? "none"
  const bar = cmd ? barOf(cmd.kind) : 0
  const path = s.agent ? "agent" : s.doneAt === undefined ? "none" : s.merged ? "merged" : "short"
  return { engine, say: s.say, kind, bar, ms: s.doneAt !== undefined ? s.doneAt - s.lastWordAt : null, startMs: s.startAt !== undefined ? s.startAt - s.lastWordAt : null, path }
}

// --- Agent voice: speech frames into the real endpointer ---------------------

class Orb implements OrbSocket {
  private handlers: Record<string, Function[]> = {}
  send() {}
  close() {}
  on(event: string, fn: Function) { (this.handlers[event] ??= []).push(fn) }
  mic(data: Buffer) { for (const f of this.handlers.message ?? []) f(data, true) }
  get listeners(): number { return Object.values(this.handlers).reduce((n, l) => n + l.length, 0) }
}

/** A line's speech as frames whose loudness names the line, so a modelled
 *  speech to text can tell which lines a turn holds. */
const LEVEL0 = 6_000
const LEVEL_STEP = 40
const toneFrames = (line: number): Buffer[] => {
  const level = LEVEL0 + line * LEVEL_STEP
  const b = Buffer.alloc(FRAME_BYTES)
  for (let i = 0; i < FRAME_BYTES / 2; i++) b.writeInt16LE((i % 2 ? 1 : -1) * level, i * 2)
  return Array.from({ length: SPEECH_FRAMES }, () => b)
}
/** The lines a turn's audio holds, in the order spoken. */
function linesIn(wav: Buffer): number[] {
  const seen: number[] = []
  for (let i = 44; i + 1 < wav.length; i += 2 * 160) {
    const v = Math.abs(wav.readInt16LE(i))
    if (v < LEVEL0) continue
    const line = Math.round((v - LEVEL0) / LEVEL_STEP)
    if (seen.at(-1) !== line) seen.push(line)
  }
  return seen
}

/** A line spoken by macOS `say` straight into a 16 kHz mono PCM16 WAV (no ffmpeg here). */
function sayWav(say: string, dir: string): string {
  const out = join(dir, `${norm(say).slice(0, 40).replace(/ /g, "-")}.wav`)
  execFileSync("say", ["-o", out, "--file-format=WAVE", "--data-format=LEI16@16000", say])
  return out
}

/** The samples of a WAV `say` wrote: what follows its "data" chunk header. */
function pcmOf(wav: Buffer): Buffer {
  const at = wav.indexOf("data", 12, "ascii")
  if (at < 0) throw new Error("no data chunk in the WAV")
  return wav.subarray(at + 8, at + 8 + wav.readUInt32LE(at + 4))
}

/** Recorded speech of a line: 16 kHz mono PCM16 frames, quiet at both ends cut. */
function recorded(say: string, dir: string): Buffer[] {
  const pcm = pcmOf(readFileSync(sayWav(say, dir)))
  const frames: Buffer[] = []
  for (let o = 0; o + FRAME_BYTES <= pcm.length; o += FRAME_BYTES) frames.push(pcm.subarray(o, o + FRAME_BYTES))
  const loud = (f: Buffer) => { let s = 0; for (let i = 0; i < f.length; i += 2) s += Math.abs(f.readInt16LE(i)); return s / (f.length / 2) > 300 }
  let end = frames.length
  while (end > 0 && !loud(frames[end - 1])) end--
  let start = 0
  while (start < end && !loud(frames[start])) start++
  return frames.slice(start, end)
}

/** One talk on an engine: say lines, then stop. */
interface Driver {
  readonly engine: Engine
  readonly screen: Screen
  /** Says a line; resolves once its last word is out (the clock starts). */
  say(line: string): Promise<Said>
  /** Runs quiet (Agent voice needs its frames) for this long. */
  quiet(ms: number): Promise<void>
  stop(): void
  /** What can grow over a long talk. */
  sizes(): Record<string, number>
  listeners(): number
}

/** A microphone: a frame goes out every 20 ms of wall time, speech or quiet.
 *  `play` resolves as the last frame of speech goes out. */
function openMic(orb: Orb) {
  const out: Array<{ frame: Buffer; last?: () => void }> = []
  const quietFrame = Buffer.alloc(FRAME_BYTES)
  let on = true
  const t0 = Date.now()
  let sent = 0
  void (async () => {
    while (on) {
      const next = out.shift()
      orb.mic(next?.frame ?? quietFrame)
      next?.last?.()
      sent++
      await sleep(Math.max(0, t0 + sent * FRAME_MS - Date.now()))
    }
  })()
  return {
    play: (frames: Buffer[]) => new Promise<void>((resolve) => frames.forEach((frame, i) => out.push(i === frames.length - 1 ? { frame, last: resolve } : { frame }))),
    quiet: async (ms: number) => { while (out.length) await sleep(FRAME_MS); await sleep(ms) },
    stop: () => { on = false },
  }
}

interface ClaudeOpts { /** Gemini and Qwen: the provider's delay before its words, with microphone audio; absent: words only. */ wordsMs?: number; sttMs: number; /** voice.live.quickPauseMs (#3615). */ quickPauseMs?: number; worker?: WhisperWorker | null; audioDir?: string; onAbort?: () => void }

async function claudeDriver(o: ClaudeOpts): Promise<Driver> {
  const screen = new Screen()
  const orb = new Orb()
  const dir = mkdtempSync(join(tmpdir(), "voice-bench-"))
  const lines: string[] = []
  const clips = new Map<string, Buffer[]>()
  let n = 0
  const deps: ClaudeVoiceDeps = {
    agent: "bench-agent",
    talkModel: "claude-haiku-5-5",
    transcribe: async (wav, signal) => {
      if (o.worker) {
        const f = join(dir, `turn-${++n}.wav`)
        writeFileSync(f, wav)
        try { return await o.worker.transcribe(f, signal) } catch (e) { if (signal.aborted) o.onAbort?.(); throw e } finally { rmSync(f, { force: true }) }
      }
      await sleep(o.sttMs)
      if (signal.aborted) { o.onAbort?.(); throw new Error("stopped") }
      return linesIn(wav).map((i) => lines[i] ?? "").join(" ")
    },
    ask: async (_a, m) => { screen.agentTook(m); return "" },
    work: async () => "",
    cancel: () => {},
    speak: async () => {},
    usage: new LiveUsageStore(join(dir, "usage.jsonl")),
    log: (l) => { if (process.env.VOICE_BENCH_LOG) console.error(l) },
    random: () => 0,
    instant: screen.instant,
    instantQueue: screen.queue,
    endpointer: { quickPauseMs: o.quickPauseMs ?? 0 },
  }
  const s = new ClaudeVoiceSession(orb, deps)
  await s.start()
  const { play, quiet, stop: micOff } = openMic(orb)
  return {
    engine: "claude",
    screen,
    async say(line) {
      await quiet(0)
      const id = lines.push(line) - 1
      let frames: Buffer[]
      if (o.audioDir) {
        frames = clips.get(line) ?? recorded(line, o.audioDir)
        clips.set(line, frames)
      } else frames = toneFrames(id)
      await play(frames)
      return screen.heard(id, line, Date.now())
    },
    quiet,
    stop() { micOff(); s.stop("close_requested"); rmSync(dir, { recursive: true, force: true }) },
    sizes: () => ({ ...sizesOf(s), "bench lines": 0 }),
    listeners: () => orb.listeners,
  }
}

// --- Gemini and Qwen: transcript events from a fake provider socket ----------

class FakeProvider implements WsLike {
  readyState = 0
  onopen: WsLike["onopen"] = null
  onmessage: WsLike["onmessage"] = null
  onerror: WsLike["onerror"] = null
  onclose: WsLike["onclose"] = null
  constructor(private readonly kind: "gemini" | "qwen") {
    queueMicrotask(() => { this.readyState = 1; this.onopen?.({}) })
  }
  send(data: string) {
    const ev = JSON.parse(data)
    if (ev.type === "session.update") this.emit({ type: "session.updated", session: ev.session })
    if (ev.event_type === "interaction.create") this.emit({ event_type: "interaction.created", interaction: { id: "i-bench" } })
  }
  close() { if (this.readyState === 3) return; this.readyState = 3; queueMicrotask(() => this.onclose?.({ code: 1000, reason: "" })) }
  emit(ev: unknown) { this.onmessage?.({ data: JSON.stringify(ev) }) }
  /** The person's words, as the provider sends them. */
  words(text: string) {
    this.emit(this.kind === "qwen"
      ? { type: "session.input_transcript.delta", delta: text }
      : { event_type: "output.transcript.delta", source: "user", transcription_type: "final", text })
  }
}

async function liveDriver(engine: "gemini" | "qwen", o: ClaudeOpts): Promise<Driver> {
  const lines: string[] = []
  const screen = new Screen()
  const orb = new Orb()
  let ws!: FakeProvider
  let first = true
  const s = new LiveSession(orb, {
    ...(engine === "qwen"
      ? { qwen: { apiKey: "bench-key", workspace: "ws-bench", region: "ap-southeast-1" as const, model: "qwen-audio-3.1-live" } }
      : { gemini: { apiKey: "bench-key", model: GEMINI_LIVE_DUPLEX_MODEL } }),
    agent: "bench-agent",
    usage: { record: () => {} } as unknown as LiveUsageStore,
    log: (l) => { if (process.env.VOICE_BENCH_LOG) console.error(l) },
    ask: async (_a, m) => { screen.agentTook(m); return "Done." },
    instant: async (words) => { const r = await screen.instant(words); return r ? (r.error ? null : `Done: ${r.what}.`) : null },
    instantQueue: screen.queue,
    ...(o.wordsMs !== undefined && o.quickPauseMs ? {
      ear: {
        quickPauseMs: o.quickPauseMs,
        transcribe: async (wav: Buffer) => { await sleep(o.sttMs); return linesIn(wav).map((i) => lines[i] ?? "").join(" ") },
      },
    } : {}),
    ws: () => (ws = new FakeProvider(engine)),
  })
  if (!(await s.start())) throw new Error(`${engine}: the bench talk did not open`)
  const mic = o.wordsMs === undefined ? null : openMic(orb)
  return {
    engine,
    screen,
    async say(line) {
      // Words come as deltas; a later line starts with a space.
      const text = first ? line : ` ${line}`
      first = false
      if (mic) {
        const id = lines.push(line) - 1
        await mic.play(toneFrames(id))
        const said = screen.heard(id, line, Date.now())
        setTimeout(() => { if (ws.readyState === 1) ws.words(text) }, o.wordsMs)
        return said
      }
      const id = screen.pending.length
      ws.words(text)
      return screen.heard(id, line, Date.now())
    },
    quiet: (ms) => mic ? mic.quiet(ms) : sleep(ms),
    stop() { mic?.stop(); s.stop("close_requested") },
    sizes: () => sizesOf(s),
    listeners: () => orb.listeners,
  }
}

/** Every list, map and set a talk holds, one level deep (its endpointer's too). */
export function sizesOf(o: object, prefix = "", depth = 0): Record<string, number> {
  const out: Record<string, number> = {}
  for (const [k, v] of Object.entries(o)) {
    if (v instanceof Map || v instanceof Set) out[prefix + k] = v.size
    else if (Array.isArray(v)) out[prefix + k] = v.length
    else if (typeof v === "string" && v.length > 200) out[`${prefix + k} (chars)`] = v.length
    else if (depth < 1 && v && typeof v === "object" && !Buffer.isBuffer(v) && !(v instanceof Promise) && Object.getPrototypeOf(v) !== Object.prototype && k !== "d" && k !== "orb") Object.assign(out, sizesOf(v, `${prefix}${k}.`, depth + 1))
  }
  return out
}

export async function driver(engine: Engine, o: ClaudeOpts = { sttMs: 150 }): Promise<Driver> {
  return engine === "claude" ? claudeDriver(o) : liveDriver(engine, o)
}

/** Time to let the last line's action finish before the talk ends. */
const settleMs = (d: Driver) => 2_600 + ACTION_MS.window + (d.engine === "claude" ? 0 : 1_000)

/** One scenario on one engine, in a fresh talk. */
export async function runScenario(engine: Engine, sc: Scenario, o?: ClaudeOpts): Promise<Timed[]> {
  const d = await driver(engine, o)
  const said: Said[] = []
  try {
    await d.quiet(200)
    for (const [i, line] of sc.lines.entries()) {
      said.push(await d.say(line))
      if (i < sc.lines.length - 1) await d.quiet(sc.gapMs)
    }
    const end = Date.now() + settleMs(d)
    while (Date.now() < end && said.some((s) => s.doneAt === undefined && !s.agent)) await d.quiet(FRAME_MS)
  } finally { d.stop() }
  return said.map((s) => timedOf(engine, s))
}

// --- The soak ---------------------------------------------------------------

/** What a soak's talk is told, in turn: the scenario lines, with a "cancel
 *  all" and a "what's queued" now and then. */
export const SOAK_LINES = ["Next tab.", "Scroll down.", "Press left.", "Copy.", "Scroll up.", "Type hello world.", "Click Send.", "Previous tab.", "Minimize the window.", "What's queued?", "Press right.", "Cancel all."]

export interface SoakResult {
  engine: Engine
  commands: number
  first: { median: number; p95: number }
  last: { median: number; p95: number }
  missed: number
  queueEnd: number
  workerWaitingEnd: number | null
  aborted: number
  heapStartMb: number
  heapEndMb: number
  handlesStart: number
  handlesEnd: number
  listenersStart: number
  listenersEnd: number
  grew: Record<string, [number, number]>
}

const gc: () => void = (() => { setFlagsFromString("--expose-gc"); return runInNewContext("gc") })()
const heapMb = () => { gc(); gc(); return Math.round(process.memoryUsage().heapUsed / 1e5) / 10 }
const handles = () => process.getActiveResourcesInfo().filter((r) => r !== "TTYWrap").length

/** One long talk: `n` lines, each said once the one before is done. */
export async function soak(engine: Engine, n: number, o: ClaudeOpts = { sttMs: 150 }, window = 50): Promise<SoakResult> {
  let aborted = 0
  const d = await driver(engine, { ...o, onAbort: () => { aborted++ } })
  const said: Said[] = []
  let sizesStart: Record<string, number> = {}
  let heapStartMb = 0, handlesStart = 0, listenersStart = 0
  try {
    await d.quiet(200)
    for (let i = 0; i < n; i++) {
      const line = SOAK_LINES[i % SOAK_LINES.length]
      const s = await d.say(line)
      said.push(s)
      const isAction = !["stop", "queue"].includes(instantCommand(line, () => null)?.kind ?? "")
      const end = Date.now() + settleMs(d)
      while (isAction && Date.now() < end && s.doneAt === undefined && !s.agent) await d.quiet(FRAME_MS)
      // The quiet a person leaves before the next line: past the pause and the turn's end.
      await d.quiet(engine === "claude" ? 2_100 : 1_100)
      if (i === Math.min(window, n - 1)) { sizesStart = d.sizes(); heapStartMb = heapMb(); handlesStart = handles(); listenersStart = d.listeners() }
    }
    await d.quiet(1_000)
  } finally {
    const sizesEnd = d.sizes()
    var res = {
      sizesEnd,
      heapEndMb: heapMb(),
      handlesEnd: handles(),
      listenersEnd: d.listeners(),
      queueEnd: d.screen.queue.size,
      workerWaitingEnd: o.worker ? o.worker.waiting : null,
    }
    d.stop()
  }
  const acts = said.filter((s) => !["stop", "queue"].includes(instantCommand(s.say, () => null)?.kind ?? ""))
  const ms = (xs: Said[]) => xs.map((s) => s.doneAt === undefined ? NaN : s.startAt! - s.lastWordAt).filter((x) => !Number.isNaN(x))
  const first = ms(acts.slice(0, window)), last = ms(acts.slice(-window))
  const grew: Record<string, [number, number]> = {}
  for (const [k, v] of Object.entries(res.sizesEnd)) if (v > (sizesStart[k] ?? 0) + 2) grew[k] = [sizesStart[k] ?? 0, v]
  return {
    engine, commands: n,
    first: { median: median(first), p95: pct(first, 0.95) },
    last: { median: median(last), p95: pct(last, 0.95) },
    missed: acts.filter((s) => s.doneAt === undefined).length,
    queueEnd: res.queueEnd, workerWaitingEnd: res.workerWaitingEnd, aborted,
    heapStartMb, heapEndMb: res.heapEndMb, handlesStart, handlesEnd: res.handlesEnd,
    listenersStart, listenersEnd: res.listenersEnd, grew,
  }
}

// --- The aborted turn's hold on the Whisper worker --------------------------

/** pm-agent's question on #3613: Python cannot stop a transcription it has
 *  begun, so a turn stopped by newer speech still holds the worker until
 *  that transcription ends. Times a short command written down alone, then
 *  right after a long turn stopped 50 ms in. */
export async function workerHold(worker: WhisperWorker, dir: string, runs = 3): Promise<{ cleanMs: number; afterAbortMs: number; holdMs: number; longMs: number }> {
  const short = sayWav("Next tab.", dir)
  const long = sayWav("Open the report from last week, then scroll to the table of results, select the second column and copy it into a new note for the team.", dir)
  await worker.transcribe(short)
  const clean: number[] = [], after: number[] = [], longs: number[] = []
  for (let i = 0; i < runs; i++) {
    let t = Date.now(); await worker.transcribe(long); longs.push(Date.now() - t)
    t = Date.now(); await worker.transcribe(short); clean.push(Date.now() - t)
    const ac = new AbortController()
    const p = worker.transcribe(long, ac.signal).catch(() => "")
    await sleep(50); ac.abort(); await p
    t = Date.now(); await worker.transcribe(short); after.push(Date.now() - t)
  }
  const c = median(clean), a = median(after)
  return { cleanMs: c, afterAbortMs: a, holdMs: a - c, longMs: median(longs) }
}

// --- The command line --------------------------------------------------------

/** The real Whisper worker, as the daemon starts it (mlx-whisper reads audio through ffmpeg). */
function realWorker(model: string): WhisperWorker | null {
  const host = detectSttHost(null)
  const python = host.mlx ? scriptPython(host.mlx) : null
  if (!python || !host.ffmpeg) return null
  return new WhisperWorker(python, mlxRepo(model, {}), host.ffmpeg)
}

const fmt = (ms: number | null) => ms === null || Number.isNaN(ms) ? "-" : `${Math.round(ms)}`

async function main(): Promise<void> {
  const args = process.argv.slice(2)
  const opt = (name: string) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined }
  const runs = Number(opt("--runs") ?? 3)
  const sttMs = Number(opt("--stt-ms") ?? 150)
  const quickPauseMs = Number(opt("--quick-pause") ?? 0)
  const wordsMs = opt("--words-ms") === undefined ? undefined : Number(opt("--words-ms"))
  const soakN = Number(opt("--soak") ?? 0)
  const engines = (opt("--engines")?.split(",") ?? ENGINES) as Engine[]
  const json = args.includes("--json")
  const audio = args.includes("--audio")
  const model = opt("--model") ?? "mlx-whisper-base"
  const log = (s: string) => { if (!json) console.log(s) }
  const real = audio || args.includes("--hold") ? realWorker(model) : null
  if ((audio || args.includes("--hold")) && !real) { console.error("No mlx-whisper script or ffmpeg here: --audio and --hold need them."); process.exit(2) }
  const dir = mkdtempSync(join(tmpdir(), "voice-bench-audio-"))
  const claudeOpts: ClaudeOpts = real && audio ? { sttMs: 0, quickPauseMs, worker: real, audioDir: dir } : { sttMs, quickPauseMs, wordsMs }
  if (real) { const t = Date.now(); await real.start(); log(`Whisper ${model} loaded in ${Date.now() - t} ms`) }
  try {
    if (args.includes("--hold") && real) {
      const h = await workerHold(real, dir)
      if (json) console.log(JSON.stringify({ hold: h }))
      else log(`Aborted turn (${model}): a short command takes ${h.cleanMs} ms alone, ${h.afterAbortMs} ms right after a long turn stopped 50 ms in: held ${h.holdMs} ms (the long turn takes ${h.longMs} ms)\n`)
    }
    if (runs > 0) {
      log(`Voice scenarios: ${engines.join(", ")}; ${runs} runs each; Agent voice speech to text ${claudeOpts.worker ? `real Whisper ${model} on recorded audio` : `${sttMs} ms (modelled)`}${quickPauseMs ? `; quick pause ${quickPauseMs} ms` : ""}; actions modelled (ACTION_MS)\n`)
      log(`${"scenario".padEnd(16)} ${"engine".padEnd(7)} ${"line".padEnd(22)} ${"to start".padStart(8)} ${"to done".padStart(8)} ${"bar".padStart(5)}  path`)
      for (const sc of args.includes("--parity") ? PARITY_SCENARIOS : SCENARIOS) for (const e of engines) {
        const all: Timed[][] = []
        for (let r = 0; r < runs; r++) all.push(await runScenario(e, sc, claudeOpts))
        all[0].forEach((t, i) => {
          const starts = all.map((x) => x[i].startMs).filter((v): v is number => v !== null)
          const dones = all.map((x) => x[i].ms).filter((v): v is number => v !== null)
          const paths = [...new Set(all.map((x) => x[i].path))].join("/")
          const row = { scenario: sc.name, engine: e, say: t.say, kind: t.kind, bar: t.bar, startMs: starts.length ? median(starts) : null, doneMs: dones.length ? median(dones) : null, paths, runs }
          if (json) console.log(JSON.stringify(row))
          else log(`${(i ? "" : sc.name).padEnd(16)} ${e.padEnd(7)} ${t.say.padEnd(22)} ${fmt(row.startMs).padStart(8)} ${fmt(row.doneMs).padStart(8)} ${String(t.bar).padStart(5)}  ${paths}`)
        })
      }
    }
    if (soakN > 0) {
      log(`\nSoak: ${soakN} commands in one talk per engine (latency: last word to action start, first 50 vs last 50 actions)\n`)
      for (const e of engines) {
        const r = await soak(e, soakN, claudeOpts)
        if (json) { console.log(JSON.stringify({ soak: r })); continue }
        log(`${e.padEnd(7)} start ${fmt(r.first.median)} ms (p95 ${fmt(r.first.p95)}), end ${fmt(r.last.median)} ms (p95 ${fmt(r.last.p95)}); missed ${r.missed}; queue at end ${r.queueEnd}; Whisper waiting ${r.workerWaitingEnd ?? "-"}; aborted turns ${r.aborted}`)
        log(`        heap ${r.heapStartMb} → ${r.heapEndMb} MB; handles ${r.handlesStart} → ${r.handlesEnd}; listeners ${r.listenersStart} → ${r.listenersEnd}; grew: ${Object.keys(r.grew).length ? Object.entries(r.grew).map(([k, [a, b]]) => `${k} ${a}→${b}`).join(", ") : "nothing"}`)
      }
    }
  } finally {
    real?.stop()
    rmSync(dir, { recursive: true, force: true })
  }
  process.exit(0)
}

if (process.argv[1] && /voice-scenarios\.ts$/.test(process.argv[1])) void main()
