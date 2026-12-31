// --- Phone app: the rules of a live talk in Chat (#3269) ---
//
// Pure functions, tested without a browser and shipped to the page with
// injectFns: what each text frame of /api/app/voice/live does, the line the
// person reads, what happens when the talk ends, and the audio sizes.
// app-live-talk.client.ts does the socket and the audio, app-voice.client.ts
// the orb and the text. They follow the Android call (LiveTalkLogic.kt).

/** One exchange: what each side said in it so far. */
export interface LiveTurnText { n: number; you: string; agent: string }

export interface LiveTalkState {
  ready: boolean
  /** Agent runs under way. */
  tasks: number
  /** The step a run is on, when the voice says it. */
  doing: string
  /** Sent just before an end: why, in plain words. */
  note: string
  turns: LiveTurnText[]
}

/** How the talk finished: the computer's end frame, or what failed on this side. */
export interface LiveTalkEnd { why: "end" | "stopped" | "lost" | "timeout" | "audio"; reason?: string; fallback?: boolean }

export function liveTalkStart(): LiveTalkState {
  return { ready: false, tasks: 0, doing: "", note: "", turns: [] }
}

/** A text frame as an object, or null for one that is not ours. */
export function liveTalkFrame(text: string): Record<string, any> | null {
  try {
    const ev = JSON.parse(text)
    return ev && typeof ev === "object" && typeof ev.type === "string" ? ev : null
  } catch { return null }
}

/** The talk after one frame. Frames it does not know change nothing. */
export function liveTalkStep(s: LiveTalkState, ev: Record<string, any>): LiveTalkState {
  if (ev.type === "ready") return { ...s, ready: true }
  if (ev.type === "working") {
    const tasks = Math.max(0, Number(ev.tasks) || 0)
    return { ...s, tasks, doing: tasks && typeof ev.doing === "string" ? ev.doing.slice(0, 80) : "" }
  }
  if (ev.type === "note") return typeof ev.text === "string" && ev.text.trim() ? { ...s, note: ev.text.trim() } : s
  if (ev.type !== "turn" || typeof ev.n !== "number") return s
  const old = s.turns.find((t) => t.n === ev.n)
  const next: LiveTurnText = {
    n: ev.n,
    you: typeof ev.you === "string" ? ev.you : old ? old.you : "",
    agent: typeof ev.agent === "string" ? ev.agent : old ? old.agent : "",
  }
  return { ...s, turns: old ? s.turns.map((t) => t === old ? next : t) : s.turns.concat([next]) }
}

/** What the orb shows. The voice comes first, then a hand-over under way. */
export function liveTalkPhase(s: LiveTalkState, speaking: boolean): "opening" | "speaking" | "working" | "listening" {
  return !s.ready ? "opening" : speaking ? "speaking" : s.tasks ? "working" : "listening"
}

/** The one line under the orb while the talk is on. Muted comes first: the person must not talk to nobody. */
export function liveTalkLine(s: LiveTalkState, phase: "opening" | "speaking" | "working" | "listening", muted = false): string {
  if (muted) return phase === "opening" ? "Muted. Connecting…" : "Muted. The agent hears nothing. Tap Unmute to talk."
  if (phase === "opening") return "Connecting…"
  if (phase === "speaking") return "Speaking. Talk to cut in."
  if (phase === "listening") return "Listening. Talk any time."
  return s.doing ? s.doing.replace(/[.…]+$/, "") + "… Keep talking." : "An agent is on it. Keep talking."
}

/** What Chat does after the talk: `turns` goes on with hold to talk. */
export function liveTalkAfter(s: LiveTalkState, end: LiveTalkEnd): { turns: boolean; line: string; bad: boolean } {
  const HOLD = " Hold the orb to talk."
  if (end.why === "stopped") return { turns: false, line: "", bad: false }
  if (end.why === "audio") return { turns: true, line: "Live talk can’t use this phone’s sound." + HOLD, bad: true }
  if (end.why === "timeout") return { turns: true, line: "The live voice took too long to answer." + HOLD, bad: true }
  if (end.why === "lost") return { turns: true, line: (s.ready ? "The live talk was cut off." : "Live talk could not connect.") + HOLD, bad: true }
  if (end.reason === "replaced") return { turns: false, line: "The live talk moved to another window.", bad: false }
  if (end.reason === "idle") return { turns: false, line: "The live talk ended after a quiet while. Tap to talk again.", bad: false }
  if (end.fallback) return { turns: true, line: (s.note || "The live talk was cut off.") + HOLD, bad: true }
  return { turns: false, line: s.note, bad: false }
}

/** The live talk's address for the agent Chat is on. */
export function liveTalkUrl(origin: string, agent: string, node: string): string {
  return origin.replace(/^http/, "ws") + "/api/app/voice/live?agent=" + encodeURIComponent(agent) + "&node=" + encodeURIComponent(node)
}

/**
 * Microphone sound as 16 kHz mono PCM16. The browser records at its own
 * rate, so each sample sent is the average of those it covers; `left` holds
 * the samples that did not fill one, for the next call.
 */
export function liveTalkPcm(input: Float32Array, rate: number, left: number[]): { pcm: Int16Array; left: number[] } {
  const step = rate / 16000
  const all = new Float32Array(left.length + input.length)
  all.set(left); all.set(input, left.length)
  // The small part keeps 44.1 kHz (2.76 samples each) from drifting.
  const n = Math.floor(all.length / step + 1e-6)
  const pcm = new Int16Array(n)
  for (let i = 0; i < n; i++) {
    const from = Math.floor(i * step), to = Math.max(from + 1, Math.floor((i + 1) * step))
    let sum = 0
    for (let j = from; j < to; j++) sum += all[j]
    const v = Math.max(-1, Math.min(1, sum / (to - from)))
    pcm[i] = v < 0 ? v * 0x8000 : v * 0x7fff
  }
  return { pcm, left: Array.from(all.subarray(Math.floor(n * step))) }
}

/** The voice's PCM16 as the samples Web Audio plays. */
export function liveTalkSamples(data: ArrayBuffer): Float32Array {
  const pcm = new Int16Array(data, 0, data.byteLength >> 1)
  const out = new Float32Array(pcm.length)
  for (let i = 0; i < pcm.length; i++) out[i] = pcm[i] / 0x8000
  return out
}
