// --- The Hub's one recorder (#2616) ---
//
// The mic of the approved composer card (#2267, #2365): record, write the
// words down with POST /api/assistant/voice/transcribe, then hand them on.
// Every box you write to an agent in uses this one recorder, so the mic
// cannot be lost on one path again (it was, on the Task page, by #2532):
// the composer card (Composer.tsx), the Task page's comment box, the feed's
// new-task box and the run's steer box. docs/design/screens.md lists them
// and test/hub-screen-contract.test.ts fails a PR that drops one.
import { useEffect, useRef, useState } from "react"
import { HubApiError } from "../api"
import { Icon, Tooltip, TooltipContent, TooltipTrigger, cn } from "../ui"

const MAX_REC_MS = 120_000

function token(): string | undefined {
  return typeof window !== "undefined" ? window.AX_LOCAL_TOKEN : undefined
}

/** Writes a recording down: the words, or an error with the server's hint. */
export async function transcribe(blob: Blob, type: string, ms: number): Promise<string> {
  const h = new Headers({ "Content-Type": type.split(";")[0], "X-Audio-Duration-Ms": String(ms) })
  const t = token()
  if (t) h.set("Authorization", "Bearer " + t)
  const res = await fetch("/api/assistant/voice/transcribe", { method: "POST", credentials: "same-origin", headers: h, body: blob })
  const d = (await res.json().catch(() => ({}))) as { text?: string; error?: string; hint?: string }
  if (!res.ok) throw new HubApiError(res.status, d.hint || d.error || "HTTP " + res.status)
  if (!d.text) throw new Error("no words")
  return d.text
}

export interface RecorderNote { text: string; err?: boolean }

export interface Recorder {
  /** The browser can record (read after the first draw). */
  canRecord: boolean
  recording: boolean
  /** A link to the last recording, to hear it again. */
  lastUrl: string
  start: () => void
  stop: () => void
  toggle: () => void
  play: () => void
}

/** Records from the mic. `onText` gets the written-down words; `onNote`
 *  gets the lines to show ("Recording…", "Writing it down…", errors). The
 *  latest callbacks are used, so they may read the box's current state. */
export function useRecorder({ onText, onNote, onFail, stopHint = "Recording… press the mic again to stop." }: {
  onText: (text: string) => void | Promise<void>
  onNote: (note: RecorderNote | null) => void
  /** Called when a recording ends with no words (nothing heard, not
   *  written down, no microphone), after its note. */
  onFail?: () => void
  stopHint?: string
}): Recorder {
  const canRecord = useCanRecord()
  const [recording, setRecording] = useState(false)
  const [lastUrl, setLastUrl] = useState("")
  const rec = useRef<{ r: MediaRecorder; stream: MediaStream; chunks: Blob[]; at: number; timer: ReturnType<typeof setTimeout> } | null>(null)
  const cb = useRef({ onText, onNote, onFail })
  cb.current = { onText, onNote, onFail }

  useEffect(() => () => { if (lastUrl) URL.revokeObjectURL(lastUrl) }, [lastUrl])
  // Leaving the page stops the mic.
  useEffect(() => () => {
    const c = rec.current
    rec.current = null
    if (c) { clearTimeout(c.timer); c.stream.getTracks().forEach((t) => t.stop()) }
  }, [])

  const stop = () => { const c = rec.current; if (c) { clearTimeout(c.timer); if (c.r.state !== "inactive") c.r.stop() } }
  const finish = async () => {
    const c = rec.current
    rec.current = null
    setRecording(false)
    if (!c) return
    c.stream.getTracks().forEach((t) => t.stop())
    const type = c.r.mimeType || "audio/webm"
    const blob = new Blob(c.chunks, { type })
    if (!blob.size) { cb.current.onNote({ text: "Nothing was recorded.", err: true }); cb.current.onFail?.(); return }
    setLastUrl(URL.createObjectURL(blob))
    cb.current.onNote({ text: "Writing it down…" })
    let words: string
    try {
      words = await transcribe(blob, type, Date.now() - c.at)
    } catch (e) {
      cb.current.onNote({ text: "Not written down: " + (e instanceof Error ? e.message : "failed"), err: true })
      cb.current.onFail?.()
      return
    }
    await cb.current.onText(words)
  }
  const start = () => {
    navigator.mediaDevices.getUserMedia({ audio: true }).then((stream) => {
      const r = new MediaRecorder(stream)
      const c = { r, stream, chunks: [] as Blob[], at: Date.now(), timer: setTimeout(stop, MAX_REC_MS) }
      r.addEventListener("dataavailable", (e) => { if (e.data?.size) c.chunks.push(e.data) })
      r.addEventListener("stop", () => { void finish() })
      rec.current = c
      r.start()
      setRecording(true)
      cb.current.onNote({ text: stopHint })
    }).catch(() => { cb.current.onNote({ text: "The browser did not give the microphone.", err: true }); cb.current.onFail?.() })
  }
  const play = () => {
    if (!lastUrl) return
    new Audio(lastUrl).play().catch(() => cb.current.onNote({ text: "Could not play the recording.", err: true }))
  }
  return { canRecord, recording, lastUrl, start, stop, toggle: () => (recording ? stop() : start()), play }
}

/** The browser can record. Read after the first draw, so the server render matches. */
export function useCanRecord(): boolean {
  const [can, setCan] = useState(false)
  useEffect(() => {
    const nav = window.navigator as Navigator | undefined
    setCan(!!(nav?.mediaDevices?.getUserMedia && typeof window.MediaRecorder === "function"))
  }, [])
  return can
}

/** The round mic button. `className` is the box's own round-button style. */
export function MicButton({ recorder, disabled, className }: { recorder: Recorder; disabled?: boolean; className?: string }) {
  if (!recorder.canRecord) return null
  return (
    <button
      type="button" data-mic=""
      className={cn(className, recorder.recording && "border-transparent bg-[var(--ax-red-t)] text-err-ink hover:bg-[var(--ax-red-t)]")}
      aria-label="Record a voice message" aria-pressed={recorder.recording} title="Record a voice message" disabled={disabled}
      onClick={recorder.toggle}
    >
      <Icon name="mic" />
    </button>
  )
}

const boxRound = "grid size-8 shrink-0 cursor-pointer place-items-center rounded-full border border-transparent text-muted-foreground transition-colors can-hover:hover:bg-muted can-hover:hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50"

/** The mic for a plain box (Task comment, feed new task, run steer): the
 *  words go into the box to be checked and sent by hand, since sending from
 *  these boxes posts or steers at once. */
export function BoxMic({ append, onNote, disabled }: {
  /** Adds the words to the box. */
  append: (words: string) => void
  onNote: (note: RecorderNote | null) => void
  disabled?: boolean
}) {
  const recorder = useRecorder({
    onText: (words) => { append(words); onNote({ text: "Check it, then send." }) },
    onNote,
  })
  if (!recorder.canRecord) return null
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className="inline-flex"><MicButton recorder={recorder} disabled={disabled} className={boxRound} /></span>
      </TooltipTrigger>
      <TooltipContent>{recorder.recording ? "Stop: your words go in the box" : "Speak it: your words go in the box"}</TooltipContent>
    </Tooltip>
  )
}

/** "old" + "new" → "old new"; an empty box takes the words as they are. */
export function appendWords(box: string, words: string): string {
  return box.trim() ? box.trim() + " " + words : words
}
