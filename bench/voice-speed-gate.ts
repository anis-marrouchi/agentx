/**
 * Spoken speed gate (#3597): voice must replace keyboard and mouse and feel
 * instant. Each command of the checklist is spoken into the real Agent voice
 * talk (ClaudeVoiceSession: its endpointer, its pause path, the short path's
 * words) and timed from the end of speech to the action done. A command that
 * takes the slow path (an agent turn), fails, or misses its target blocks the
 * release: the process exits 1.
 *
 * What is real: the session, the endpointer and `instantCommand`. Audio is
 * paced in real time from the end of speech. What is modelled, so the gate
 * runs on CI with no microphone, keys or screen:
 *   - speech to text: --stt-ms (default 250 ms, the budget the targets
 *     assume; the Mac's Agent voice measured 3.5 to 8.5 s on 2026-12-20,
 *     a gap tracked on #3597);
 *   - the action: ACTION_MS below, per kind.
 * A gap entry (`gapUntil`) is reported but does not block until its date.
 *
 *   pnpm voice:gate                 # every command, 3 runs each
 *   pnpm voice:gate --runs 1 --only "copy"
 *   pnpm voice:gate --stt-ms 4000   # what the person feels with today's STT
 *   pnpm voice:gate --json          # one JSON line per command
 */
import { ClaudeVoiceSession, type ClaudeVoiceDeps } from "../src/voice/live/claude-voice"
import type { OrbSocket } from "../src/voice/live/session"
import { LiveUsageStore } from "../src/voice/live/usage-store"
import { instantCommand, type InstantCommand } from "../src/voice/instant"
import { mkdtempSync, rmSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"

type Kind = InstantCommand["kind"]

/** The checklist (#3597 section 1) and each command's target, in ms from
 *  the end of speech to the action done. The pause before the words are
 *  written down is in every one (400 ms for short speech, 600 ms for
 *  longer, #3597); type and click hold the 1 s safety wait (#3593). */
export interface GateCommand { say: string; kind: Kind; targetMs: number; gapUntil?: string }
export const TARGET_MS = { stop: 1_000, key: 1_200, scroll: 1_200, window: 1_500, app: 1_500, open: 1_500, type: 2_500, click: 2_500 } as const

export const CHECKLIST: GateCommand[] = [
  { say: "Stop.", kind: "stop", targetMs: TARGET_MS.stop },
  { say: "Scroll down.", kind: "scroll", targetMs: TARGET_MS.scroll },
  { say: "Scroll down a little bit.", kind: "scroll", targetMs: TARGET_MS.scroll },
  { say: "Scroll down a page.", kind: "scroll", targetMs: TARGET_MS.scroll },
  { say: "Scroll to the bottom.", kind: "key", targetMs: TARGET_MS.key },
  { say: "Go back to the top.", kind: "key", targetMs: TARGET_MS.key },
  { say: "Go back.", kind: "key", targetMs: TARGET_MS.key },
  { say: "Next tab.", kind: "key", targetMs: TARGET_MS.key },
  { say: "First tab.", kind: "key", targetMs: TARGET_MS.key },
  { say: "Zoom in.", kind: "key", targetMs: TARGET_MS.key },
  { say: "Reset the zoom.", kind: "key", targetMs: TARGET_MS.key },
  { say: "Press left.", kind: "key", targetMs: TARGET_MS.key },
  { say: "Press command shift 4.", kind: "key", targetMs: TARGET_MS.key },
  { say: "Press escape.", kind: "key", targetMs: TARGET_MS.key },
  { say: "Select all.", kind: "key", targetMs: TARGET_MS.key },
  { say: "Copy.", kind: "key", targetMs: TARGET_MS.key },
  { say: "Paste.", kind: "key", targetMs: TARGET_MS.key },
  { say: "Undo.", kind: "key", targetMs: TARGET_MS.key },
  { say: "Minimize the window.", kind: "window", targetMs: TARGET_MS.window },
  { say: "Maximize the window.", kind: "window", targetMs: TARGET_MS.window },
  { say: "Make it full screen.", kind: "window", targetMs: TARGET_MS.window },
  // An app name is checked against this machine's apps; an address is the same path anywhere.
  { say: "Open example.com.", kind: "open", targetMs: TARGET_MS.open },
  { say: "Type hello world.", kind: "type", targetMs: TARGET_MS.type },
  { say: "Click Send.", kind: "click", targetMs: TARGET_MS.click },
]

/** How long the action itself takes, by kind. window: the warm helper's
 *  slowest verb, minimize, measured at 555 to 639 ms on the Mac (2026-12-20,
 *  its animation; osascript took 1566 and 1735 ms in the daemon log);
 *  the rest are estimates, not checked: a key or scroll through the screen
 *  helper, an app opened, and type or click with the 1 s safety wait (#3593). */
export const ACTION_MS: Record<Kind, number> = { stop: 0, queue: 0, key: 100, scroll: 100, panel: 50, window: 650, app: 400, open: 400, type: 1_200, click: 1_300 }

const FRAME_BYTES = 640 // 20 ms at 16 kHz, PCM16
const FRAME_MS = 20
const speech = (): Buffer => {
  const b = Buffer.alloc(FRAME_BYTES)
  for (let i = 0; i < FRAME_BYTES / 2; i++) b.writeInt16LE(Math.round((i % 2 ? 1 : -1) * 0.2 * 32767), i * 2)
  return b
}
const quiet = (): Buffer => Buffer.alloc(FRAME_BYTES)
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

class Orb implements OrbSocket {
  private handlers: Record<string, Function[]> = {}
  send() {}
  close() {}
  on(event: string, fn: Function) { (this.handlers[event] ??= []).push(fn) }
  mic(data: Buffer) { for (const f of this.handlers.message ?? []) f(data, true) }
}

export interface GateResult { say: string; kind: Kind; targetMs: number; ms: number | null; path: "short" | "slow" | "none"; ok: boolean; gap: boolean }

/** One spoken command, timed from the end of speech to the action done. */
export async function timeCommand(c: GateCommand, sttMs: number, today = new Date().toISOString().slice(0, 10)): Promise<GateResult> {
  const dir = mkdtempSync(join(tmpdir(), "voice-gate-"))
  const orb = new Orb()
  let heard = c.say
  let speechEnd = 0
  let doneAt = 0
  let slow = false
  let stopped: (() => void) | null = null
  const deps: ClaudeVoiceDeps = {
    agent: "gate-agent",
    // Hand-over runs only with a lighter talk model, as in the daemon.
    talkModel: "claude-haiku-5-5",
    transcribe: async (_wav, signal) => { await sleep(sttMs); if (signal.aborted) throw new Error("aborted"); return heard },
    // An agent turn: the short path missed. A stop is spoken over work handed over before it.
    ask: async (_a, m, on) => {
      if (m.includes("open a game")) { on.onText("On it. HANDOFF: open a game"); return "" }
      slow = true
      return ""
    },
    work: (_a, _b, _s, _m, _p, signal) => new Promise((_r, rej) => {
      stopped = () => rej(new Error("stopped"))
      signal?.addEventListener("abort", () => { doneAt ||= Date.now(); stopped?.() })
    }),
    cancel: () => {},
    speak: async () => {},
    usage: new LiveUsageStore(join(dir, "usage.jsonl")),
    log: (l) => { if (process.env.VOICE_GATE_LOG) console.error(l) },
    random: () => 0,
    instant: async (words) => {
      const cmd = instantCommand(words.join(" "))
      if (!cmd || cmd.kind === "stop") return null
      await sleep(ACTION_MS[cmd.kind])
      doneAt ||= Date.now()
      return { what: cmd.what, error: null }
    },
  }
  const s = new ClaudeVoiceSession(orb, deps)
  await s.start()
  /** Speech at once, then the quiet after it in real time until the action is done. */
  const say = async (limitMs: number): Promise<void> => {
    orb.mic(Buffer.concat([quiet(), quiet(), ...Array.from({ length: 30 }, speech)]))
    speechEnd = Date.now()
    while (!doneAt && !slow && Date.now() - speechEnd < limitMs) {
      orb.mic(quiet())
      await sleep(FRAME_MS)
    }
  }
  try {
    if (c.kind === "stop") {
      heard = "open a game"
      await say(3_000)
      for (let i = 0; i < 100 && !stopped; i++) await sleep(FRAME_MS)
      for (let i = 0; i < 150; i++) { orb.mic(quiet()); await sleep(FRAME_MS) }
      heard = c.say
      slow = false
    }
    await say(Math.max(3_000, c.targetMs * 3))
  } finally {
    s.stop("close_requested")
    rmSync(dir, { recursive: true, force: true })
  }
  const ms = doneAt ? doneAt - speechEnd : null
  const path = slow ? "slow" : doneAt ? "short" : "none"
  const gap = !!c.gapUntil && today <= c.gapUntil
  const parsed = c.kind === "stop" ? "stop" : instantCommand(c.say)?.kind
  const ok = path === "short" && parsed === c.kind && ms !== null && ms <= c.targetMs
  return { say: c.say, kind: c.kind, targetMs: c.targetMs, ms, path, ok, gap }
}

/** A command passes when 2 of its runs are within target (#3597). */
export function verdict(runs: GateResult[]): { ok: boolean; medianMs: number | null } {
  const ms = runs.map((r) => r.ms).filter((m): m is number => m !== null).sort((a, b) => a - b)
  return { ok: runs.filter((r) => r.ok).length >= Math.min(2, runs.length), medianMs: ms.length ? ms[Math.floor(ms.length / 2)] : null }
}

async function main(): Promise<void> {
  const args = process.argv.slice(2)
  const opt = (name: string) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined }
  const runs = Number(opt("--runs") ?? 3)
  const sttMs = Number(opt("--stt-ms") ?? 250)
  const only = opt("--only")?.toLowerCase()
  const json = args.includes("--json")
  const list = CHECKLIST.filter((c) => !only || c.say.toLowerCase().includes(only))
  let blocked = 0
  let gaps = 0
  if (!json) console.log(`Spoken speed gate: ${list.length} commands, ${runs} runs each, speech to text ${sttMs} ms\n`)
  for (const c of list) {
    const res: GateResult[] = []
    for (let i = 0; i < runs; i++) res.push(await timeCommand(c, sttMs))
    const v = verdict(res)
    const gap = res[0].gap
    if (!v.ok && gap) gaps++
    else if (!v.ok) blocked++
    if (json) console.log(JSON.stringify({ say: c.say, kind: c.kind, targetMs: c.targetMs, medianMs: v.medianMs, ok: v.ok, gapUntil: c.gapUntil ?? null, paths: res.map((r) => r.path) }))
    else {
      const mark = v.ok ? "ok  " : gap ? "gap " : "SLOW"
      const why = res.some((r) => r.path === "slow") ? " (agent turn, not the short path)" : res.some((r) => r.path === "none") ? " (no action)" : ""
      console.log(`${mark} ${c.say.padEnd(30)} ${String(v.medianMs ?? "-").padStart(5)} ms / ${c.targetMs} ms${why}${!v.ok && gap ? `, known gap until ${c.gapUntil}` : ""}`)
    }
  }
  if (!json) console.log(`\n${list.length - blocked - gaps} ok, ${gaps} known gap(s), ${blocked} blocking`)
  process.exit(blocked ? 1 : 0)
}

if (process.argv[1] && /voice-speed-gate\.ts$/.test(process.argv[1])) void main()
