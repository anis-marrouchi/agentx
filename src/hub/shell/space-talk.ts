// --- Hold Space to talk, in the agent Chat (#2108 PR B) ---
//
// Holding Space in the Chat's empty box talks to the agent the way
// Option-Space does: this Mac stops speaking while you hold, the words go
// through the same door, address and voice mode as the AgentX Voice app,
// and the answer is said by this Mac, not the browser. The daemon side and
// the order of its calls are in src/daemon/hub-voice-turn.ts.
//
// The rules of the key (design note v2 on #2108):
//   - recording starts only after Space is held for 300 ms, in the empty box
//     that has focus; a shorter tap types a space as always;
//   - a held key's repeats are swallowed; letting go ends the recording;
//   - leaving the box ends it too; a button with focus never records;
//   - the mic button is not changed: it still sends a chat message.
import { useRef, useState, type KeyboardEvent } from "react"
import type { HubVoiceTurn } from "../../daemon/hub-voice-turn"
import { apiPost } from "../api"
import { useRecorder, type RecorderNote } from "./Mic"

export const HOLD_MS = 300
/** The Hub's own voice session, kept apart from Option-Space's. */
export const SESSION_KEY = "ax-hub-voice-session"

type Timer = ReturnType<typeof setTimeout>

export interface SpaceHoldHooks {
  /** Held long enough: start listening. */
  start: () => void
  /** Let go (or left the box) while listening. */
  stop: () => void
  /** A short tap: type the space the key was going to type. */
  tap: () => void
  setTimer?: (fn: () => void, ms: number) => Timer
  clearTimer?: (t: Timer) => void
}

export interface SpaceKey { key: string; repeat?: boolean; shiftKey?: boolean; altKey?: boolean; ctrlKey?: boolean; metaKey?: boolean; isComposing?: boolean }

/** The key's states: idle, pending (down, under 300 ms), holding (listening). */
export class SpaceHold {
  state: "idle" | "pending" | "holding" = "idle"
  private timer: Timer | null = null
  constructor(private hooks: SpaceHoldHooks) {}

  private set(fn: () => void): Timer { return this.hooks.setTimer ? this.hooks.setTimer(fn, HOLD_MS) : setTimeout(fn, HOLD_MS) }
  private clear() { if (this.timer != null) (this.hooks.clearTimer ?? clearTimeout)(this.timer); this.timer = null }

  /** True when the key was taken: the caller prevents its default. */
  keyDown(e: SpaceKey, emptyBox: boolean): boolean {
    if (e.key !== " ") return false
    if (this.state !== "idle") return true
    if (e.repeat || e.isComposing || e.shiftKey || e.altKey || e.ctrlKey || e.metaKey || !emptyBox) return false
    this.state = "pending"
    this.timer = this.set(() => {
      this.timer = null
      if (this.state !== "pending") return
      this.state = "holding"
      this.hooks.start()
    })
    return true
  }

  keyUp(e: SpaceKey): boolean {
    if (e.key !== " " || this.state === "idle") return false
    this.end(true)
    return true
  }

  /** Focus left the box: a pending tap types nothing, a recording ends. */
  blur() { this.end(false) }

  private end(typeOnTap: boolean) {
    const was = this.state
    this.state = "idle"
    this.clear()
    if (was === "pending" && typeOnTap) this.hooks.tap()
    if (was === "holding") this.hooks.stop()
  }
}

/** "hub:<random>", made once per browser and kept. */
export function hubVoiceSession(store: Pick<Storage, "getItem" | "setItem"> | undefined = safeStore()): string {
  const kept = store?.getItem(SESSION_KEY)
  if (kept && /^hub:[A-Za-z0-9-]{6,64}$/.test(kept)) return kept
  const made = "hub:" + (globalThis.crypto?.randomUUID?.() ?? Math.random().toString(36).slice(2, 14))
  try { store?.setItem(SESSION_KEY, made) } catch { /* private mode: this page only */ }
  return made
}
function safeStore(): Storage | undefined {
  try { return typeof localStorage === "undefined" ? undefined : localStorage } catch { return undefined }
}

/** The line under the box for a turn's outcome. */
export function turnNote(t: HubVoiceTurn, name: (id: string) => string): RecorderNote | null {
  switch (t.outcome) {
    case "door": return { text: "Heard." }
    case "stopped": return { text: "Stopped." }
    case "switched": return { text: `Now talking to ${name(t.agentId)}.` }
    case "answered": return t.said ? { text: `${name(t.agentId)} answers aloud on this Mac.` } : { text: `${name(t.agentId)} answered, but this Mac could not say it.`, err: true }
    case "dropped": return { text: "Not taken: another voice holds the floor.", err: true }
    case "failed": return { text: "Not asked: " + t.error, err: true }
  }
}

/** Space-hold talk for one composer. Off (no agent, or not asked for) it takes no keys. */
export function useSpaceTalk({ agent, enabled, onNote, onTap, onTurn }: {
  agent?: { id: string; name: string }
  enabled: boolean
  onNote: (n: RecorderNote | null) => void
  onTap: () => void
  onTurn?: (t: HubVoiceTurn) => void
}) {
  const [busy, setBusy] = useState(false)
  const latest = useRef({ agent, onNote, onTap, onTurn })
  latest.current = { agent, onNote, onTap, onTurn }
  const fail = (e: unknown) => latest.current.onNote({ text: "Voice: " + (e instanceof Error ? e.message : "failed"), err: true })
  // A recording that ends with no words lets this Mac's queue play on.
  const resume = () => { void apiPost("/api/hub/voice/resume", {}).catch(fail) }

  const recorder = useRecorder({
    onNote: (n) => latest.current.onNote(n),
    onFail: resume,
    stopHint: "Listening… let go of Space when you are done.",
    onText: async (text) => {
      const a = latest.current.agent
      if (!a) { resume(); return }
      setBusy(true)
      latest.current.onNote({ text: `Asking ${a.name}…` })
      try {
        const t = await apiPost<HubVoiceTurn>("/api/hub/voice/turn", { text, agent: a.id, session: hubVoiceSession() })
        latest.current.onNote(turnNote(t, (id) => (id === a.id ? a.name : id)))
        latest.current.onTurn?.(t)
      } catch (e) {
        fail(e)
      } finally {
        setBusy(false)
      }
    },
  })

  const hold = useRef<SpaceHold | null>(null)
  const rec = useRef(recorder)
  rec.current = recorder
  if (!hold.current) {
    hold.current = new SpaceHold({
      start: () => {
        // This Mac stops speaking first, as Option-Space's press does.
        void apiPost("/api/hub/voice/hush", {}).catch(fail)
        rec.current.start()
      },
      stop: () => rec.current.stop(),
      tap: () => latest.current.onTap(),
    })
  }
  const on = enabled && !!agent && recorder.canRecord && !busy
  return {
    recording: recorder.recording,
    onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>, emptyBox: boolean): boolean {
      if (!on && hold.current!.state === "idle") return false
      const taken = hold.current!.keyDown({ key: e.key, repeat: e.repeat, shiftKey: e.shiftKey, altKey: e.altKey, ctrlKey: e.ctrlKey, metaKey: e.metaKey, isComposing: e.nativeEvent.isComposing }, emptyBox)
      if (taken) e.preventDefault()
      return taken
    },
    onKeyUp(e: KeyboardEvent<HTMLTextAreaElement>) {
      if (hold.current!.keyUp({ key: e.key })) e.preventDefault()
    },
    onBlur() { hold.current!.blur() },
  }
}
