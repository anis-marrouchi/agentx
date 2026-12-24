// --- The Hub composer card, in React (#2453) ---
//
// The approved ask box of the old Hub chat (#2182, mock V1 of #2101 P7,
// wall-chat-input.client.ts), drawn for the React shell so every way into
// a chat shows the same card: "To <agent>" on top, the files waiting to
// go, the message, then a row of round buttons: attach, the model picker,
// the mic (#2267) with Check before sending and Hear my message, and the
// send arrow. While an answer is said aloud: Pause, Stop and Mute (#224). It glows blue while the mic records.
//
// It talks to the same endpoints as the old card: a file goes up when it
// is picked (POST /api/assistant/upload), a recording is written down by
// POST /api/assistant/voice/transcribe. The model choice and the Check
// switch are kept per browser under the old card's keys, so both cards
// share them.
//
// A run on the Task page also gets Pause and Resume (#2365, restored for
// #2101): Pause sits beside Stop while the run goes; while the agent writes
// its resume plan the two give way to a status line; once paused, Resume
// takes the send arrow's place and the box rests until it is pressed.
import { useEffect, useRef, useState, useSyncExternalStore, type ChangeEvent, type ReactNode, type ClipboardEvent, type DragEvent, type FormEvent, type KeyboardEvent } from "react"
import { modelChoices } from "../../daemon/assistant-model"
import { HubApiError } from "../api"
import { Button, Icon, Tooltip, TooltipContent, TooltipTrigger, cn } from "../ui"
import { MicButton, appendWords, useRecorder } from "./Mic"
import { ContextCard, isLocalCommand } from "./ContextCard"
import { useSpaceTalk } from "./space-talk"
import type { HubVoiceTurn } from "../../daemon/hub-voice-turn"

/** Files one message may carry (assistant-upload.ts ATTACH_MAX). */
export const ATTACH_MAX = 5
export const MODEL_KEY = "ax-hub-chat-model"
export const CHECK_KEY = "ax-hub-chat-mic-check"
/** Spoken answers on ("1", the default) or off ("0"), as the phone's speaker button (#224). */
export const SPEAK_KEY = "ax-hub-chat-speak"

export interface ComposerAgent { id: string; name: string; model?: string; tier?: string }
export interface Attachment { name: string; path: string }
export interface ComposerSend { message: string; attachments?: Attachment[]; model?: string; spoken?: boolean }
/** A run's Pause and Resume (#2365): where it stands, and the two calls. */
export interface ComposerPause { state: "running" | "pausing" | "paused"; onPause: () => void; onResume: () => void }

interface Draft { key: number; name: string; path: string }

function token(): string | undefined {
  return typeof window !== "undefined" ? window.AX_LOCAL_TOKEN : undefined
}
async function postRaw<T>(path: string, body: Blob, type: string, extra: Record<string, string> = {}): Promise<T> {
  const h = new Headers({ "Content-Type": type, ...extra })
  const t = token()
  if (t) h.set("Authorization", "Bearer " + t)
  const res = await fetch(path, { method: "POST", credentials: "same-origin", headers: h, body })
  const d = (await res.json().catch(() => ({}))) as T & { error?: string; hint?: string }
  if (!res.ok) throw new HubApiError(res.status, d.hint || d.error || "HTTP " + res.status)
  return d
}

function readStore<T>(key: string, fallback: T): T {
  try { const v = localStorage.getItem(key); return v == null ? fallback : (JSON.parse(v) as T) } catch { return fallback }
}
function writeStore(key: string, value: unknown) {
  try { localStorage.setItem(key, JSON.stringify(value)) } catch { /* private mode: kept for this page only */ }
}

/** "claude-opus-4-6" reads as "Opus": the choice its name contains, else the name. */
export function ownModelLabel(own: string | undefined, choices: string[]): string {
  if (!own) return "Own model"
  const short = choices.find((c) => own.toLowerCase().includes(c))
  return (short ? short.charAt(0).toUpperCase() + short.slice(1) : own) + " (own)"
}

/** The text sent when only files go: the old card's words. */
export function filesOnlyText(n: number): string {
  return n === 1 ? "See the attached file." : "See the attached files."
}

const send = "inline-flex size-8 shrink-0 items-center justify-center rounded-[10px] bg-[var(--ax-blue-d)] text-white transition-colors hover:bg-[var(--ax-blue)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default disabled:opacity-45"
const round = "inline-flex size-8 shrink-0 items-center justify-center rounded-[10px] border border-border text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50"

// --- The answer said aloud: Pause, Stop and Mute (#224) ---
//
// One answer is said at a time, on this page. The phone's voice chat
// (app-voice.client.ts, #224) stops it with a tap and turns spoken answers
// off with its speaker button; the composer shows the same Stop and Mute
// while an answer is said, and Pause / Resume beside Stop.

export type SpeechState = "idle" | "speaking" | "paused"
let saying: { audio?: HTMLAudioElement } | null = null
let speechState: SpeechState = "idle"
const speechSubs = new Set<() => void>()
function setSpeech(s: SpeechState) { speechState = s; speechSubs.forEach((f) => f()) }
function synth(): SpeechSynthesis | undefined { return typeof window !== "undefined" ? window.speechSynthesis : undefined }

/** Are spoken answers on in this browser (the default). */
export function speakOn(): boolean {
  try { return localStorage.getItem(SPEAK_KEY) !== "0" } catch { return true }
}

/** The answer being said: its state, and Pause, Resume and Stop. */
export const speech = {
  state: (): SpeechState => speechState,
  subscribe(f: () => void): () => void { speechSubs.add(f); return () => { speechSubs.delete(f) } },
  pause() {
    if (speechState !== "speaking" || !saying) return
    if (saying.audio) saying.audio.pause(); else synth()?.pause()
    setSpeech("paused")
  },
  resume() {
    if (speechState !== "paused" || !saying) return
    if (saying.audio) void saying.audio.play().catch(() => speech.stop()); else synth()?.resume()
    setSpeech("speaking")
  },
  stop() {
    const was = saying
    saying = null
    if (was?.audio) was.audio.pause(); else if (was) synth()?.cancel()
    if (speechState !== "idle") setSpeech("idle")
  },
}

function useSpeech(): SpeechState {
  return useSyncExternalStore(speech.subscribe, speech.state, speech.state)
}

/** Says an answer back in the agent's voice: the node answers with audio,
 *  or asks the browser to say it (the old card's onSpokenAnswer). Nothing
 *  when spoken answers are off; a new answer stops the one being said. */
export async function sayAnswer(threadId: string, node: string | undefined, text: string): Promise<void> {
  if (!speakOn()) return
  const h = new Headers({ "Content-Type": "application/json" })
  const t = token()
  if (t) h.set("Authorization", "Bearer " + t)
  const r = await fetch("/api/assistant/voice/speak", { method: "POST", credentials: "same-origin", headers: h, body: JSON.stringify({ threadId, node: node || undefined, text }) })
  const type = r.headers.get("Content-Type") || ""
  if (r.ok && type.startsWith("audio/")) {
    const audio = new Audio(URL.createObjectURL(await r.blob()))
    if (!speakOn()) return
    speech.stop()
    const mine = { audio }
    const done = () => { if (saying === mine) { saying = null; setSpeech("idle") } }
    audio.addEventListener("ended", done)
    audio.addEventListener("error", done)
    saying = mine
    setSpeech("speaking")
    try { await audio.play() } catch (e) { done(); throw e }
    return
  }
  const d = (await r.json().catch(() => ({}))) as { fallback?: string; text?: string; error?: string }
  const s = synth()
  if (d.fallback === "browser" && s && typeof window.SpeechSynthesisUtterance === "function") {
    if (!speakOn()) return
    speech.stop()
    const mine = {}
    const u = new window.SpeechSynthesisUtterance(d.text || text)
    const done = () => { if (saying === mine) { saying = null; setSpeech("idle") } }
    u.onend = done
    u.onerror = done
    saying = mine
    setSpeech("speaking")
    s.speak(u)
    return
  }
  if (!r.ok) throw new Error(d.error || "HTTP " + r.status)
}

export function Composer({ agent, node, busy, onSend, onStop, pause, spaceTalk, micLit, children }: {
  agent?: ComposerAgent
  /** The node that holds the conversation, so files go up where the agent runs. */
  node?: string
  busy?: boolean
  /** Resolves true when the message was taken. */
  onSend: (s: ComposerSend) => Promise<boolean>
  /** Set while a reply runs: Send turns into Stop, which calls it (A3). */
  onStop?: () => void
  /** Set for a run that can pause: Pause beside Stop, then Resume. */
  pause?: ComposerPause
  /** Hold Space in the empty box to talk, as Option-Space (#2108): the
   *  agent Chat only. `onTurn` hears each spoken turn's outcome. */
  spaceTalk?: { onTurn?: (t: HubVoiceTurn) => void }
  /** Outline the mic: the chat is empty and talking is the first thing to do. */
  micLit?: boolean
  /** Lines under the card (the machine, a send error). */
  children?: ReactNode
}) {
  const [text, setText] = useState("")
  const [drafts, setDrafts] = useState<Draft[]>([])
  const [note, setNote] = useState<{ text: string; err?: boolean } | null>(null)
  const [model, setModel] = useState("")
  const [checkFirst, setCheckFirst] = useState(false)
  const [speakAnswers, setSpeakAnswers] = useState(true)
  const spoken = useSpeech()
  const box = useRef<HTMLTextAreaElement>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const nextKey = useRef(0)

  const choices = modelChoices(agent?.tier)
  // Pausing or paused: nothing goes into the run until it resumes.
  const rests = pause?.state === "pausing" || pause?.state === "paused"
  const off = !agent || rests
  const say = (t: string, err?: boolean) => setNote(t ? { text: t, err } : null)

  // Read after the first draw, so the server render matches.
  useEffect(() => {
    // The old card keeps the plain "1" / "0", not JSON.
    try { setCheckFirst(localStorage.getItem(CHECK_KEY) === "1") } catch { /* private mode: off */ }
    setSpeakAnswers(speakOn())
  }, [])
  // Leaving the chat stops the answer being said: its controls go with it.
  useEffect(() => () => speech.stop(), [])
  // A new agent: its kept model, no files from the last one.
  useEffect(() => {
    const kept = agent ? readStore<Record<string, string>>(MODEL_KEY, {})[agent.id] ?? "" : ""
    setModel(choices.includes(kept) ? kept : "")
    setDrafts([])
    setNote(null)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agent?.id, agent?.tier])
  // The box grows with the message, up to 160 px, then scrolls.
  useEffect(() => {
    const el = box.current
    if (!el) return
    el.style.height = "auto"
    el.style.height = Math.min(el.scrollHeight, 160) + "px"
  }, [text])

  const uploading = drafts.some((d) => !d.path)
  const ready = drafts.filter((d) => d.path).map((d) => ({ name: d.name, path: d.path }))
  const canSend = !off && !busy && !uploading && (!!text.trim() || ready.length > 0)

  const pickModel = (v: string) => {
    setModel(v)
    if (!agent) return
    const m = readStore<Record<string, string>>(MODEL_KEY, {})
    if (v) m[agent.id] = v; else delete m[agent.id]
    writeStore(MODEL_KEY, m)
  }

  const upload = (file: File) => {
    if (!agent) return
    const key = nextKey.current++
    const name = file.name || "file"
    setDrafts((d) => [...d, { key, name, path: "" }])
    const q = new URLSearchParams({ agent: agent.id, name })
    if (node) q.set("node", node)
    postRaw<{ path?: string; name?: string }>("/api/assistant/upload?" + q.toString(), file, "application/octet-stream")
      .then((d) => {
        if (!d.path) throw new Error("no path")
        setDrafts((all) => all.map((x) => (x.key === key ? { ...x, path: d.path!, name: d.name || x.name } : x)))
      })
      .catch((e: unknown) => {
        setDrafts((all) => all.filter((x) => x.key !== key))
        say(`Not attached: ${name} (${e instanceof Error ? e.message : "failed"})`, true)
      })
  }
  const addFiles = (list: File[]) => {
    if (!agent) { say("Pick an agent first.", true); return }
    const room = ATTACH_MAX - drafts.length
    if (list.length > room) say(`A message carries ${ATTACH_MAX} files at most.`, true)
    else say("")
    list.slice(0, Math.max(0, room)).forEach(upload)
  }
  const onFiles = (e: ChangeEvent<HTMLInputElement>) => { addFiles(Array.from(e.target.files ?? [])); e.target.value = "" }
  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = Array.from(e.clipboardData?.files ?? [])
    if (files.length) { e.preventDefault(); addFiles(files) }
  }
  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    const files = Array.from(e.dataTransfer?.files ?? [])
    if (files.length) { e.preventDefault(); addFiles(files) }
  }

  const sendNow = async (message: string, spoken?: boolean): Promise<boolean> => {
    const words = message.trim() || (ready.length ? filesOnlyText(ready.length) : "")
    if (!words || !agent || rests || busy || uploading) return false
    // A context command (/usage) is read here, above the box; the agent never gets it.
    if (!ready.length && isLocalCommand(words)) { say(`${words} shows above the box; it is not sent.`); return false }
    const ok = await onSend({ message: words, attachments: ready.length ? ready : undefined, model: model || undefined, spoken: spoken || undefined })
    if (ok) { setDrafts([]); say("") }
    return ok
  }
  const submit = (e?: FormEvent) => {
    e?.preventDefault()
    const was = text
    setText("")
    void sendNow(was).then((ok) => { if (!ok) setText((t) => t || was) })
  }
  const talk = useSpaceTalk({
    agent, enabled: !!spaceTalk && !off, onNote: (n) => setNote(n), onTurn: spaceTalk?.onTurn,
    onTap: () => setText((t) => t + " "),
  })
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (talk.onKeyDown(e, text === "")) return
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); if (canSend) submit() }
  }

  // --- The mic: record, write it down, then send it or leave it in the box ---
  const toggleCheck = () => {
    const v = !checkFirst
    setCheckFirst(v)
    try { localStorage.setItem(CHECK_KEY, v ? "1" : "0") } catch { /* kept for this page only */ }
    say(v ? "Recordings now wait in the box for you to send." : "Recordings now send when you stop.")
  }
  // Mute: the phone's speaker button (#224). Off stops the answer being said.
  const toggleSpeak = () => {
    const v = !speakAnswers
    setSpeakAnswers(v)
    try { localStorage.setItem(SPEAK_KEY, v ? "1" : "0") } catch { /* kept for this page only */ }
    if (!v) speech.stop()
    say(v ? "Answers to a voice message are read aloud." : "Answers are not read aloud.")
  }
  // The one recorder (Mic.tsx): its words wait in the box, or go at once.
  const recorder = useRecorder({
    onNote: (n) => setNote(n),
    stopHint: checkFirst ? "Recording… press the mic again to stop." : "Recording… press the mic again to send.",
    onText: async (words) => {
      if (checkFirst) {
        setText((t) => appendWords(t, words))
        box.current?.focus()
        say("Check it, then send.")
        return
      }
      say("")
      await sendNow(words, true)
    },
  })
  const { recording, lastUrl } = recorder

  return (
    <form onSubmit={submit} className="mx-auto w-full max-w-[760px] shrink-0 px-4 pb-4" data-shell="composer" data-toast-clear>
      <div
        onDragOver={(e) => { if (e.dataTransfer?.types?.includes("Files")) e.preventDefault() }} onDrop={onDrop}
        className={cn(
          "flex flex-col gap-1.5 rounded-2xl border border-input bg-card px-3 py-2.5 shadow-[0_1px_0_var(--ax-border),0_8px_24px_rgba(10,20,40,.06)] transition-[border-color,box-shadow] duration-150",
          "focus-within:border-[var(--ax-blue-e)]",
          (recording || talk.recording) && "border-[var(--ax-blue-d)] shadow-[0_0_0_4px_var(--ax-blue-t)]",
        )}
        data-live={recording || talk.recording ? "true" : undefined}
      >
        {agent ? (
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <span className="inline-flex items-center gap-1.5 rounded-full bg-[var(--ax-blue-t)] py-0.5 pl-0.5 pr-2.5 font-semibold text-foreground" data-shell="to">
              <span aria-hidden="true" className="grid size-[18px] place-items-center rounded-md bg-[var(--ax-blue-d)] text-[10.5px] font-bold text-white">{agent.name.charAt(0).toUpperCase()}</span>
              To {agent.name}
            </span>
          </div>
        ) : null}
        {drafts.length ? (
          <div className="flex flex-wrap gap-1.5" data-shell="files-draft">
            {drafts.map((d) => (
              <span key={d.key} className={cn("inline-flex items-center gap-1 rounded-full border border-border bg-background px-2.5 py-0.5 text-xs", !d.path && "text-muted-foreground")}>
                {d.name}{d.path ? "" : " …"}
                <button type="button" aria-label={"Remove " + d.name} className="ml-0.5 text-muted-foreground hover:text-foreground" onClick={() => setDrafts((all) => all.filter((x) => x.key !== d.key))}>
                  <Icon name="x" className="size-3" />
                </button>
              </span>
            ))}
          </div>
        ) : null}
        <ContextCard text={text} onPick={(name) => { setText(name); box.current?.focus() }} />
        <textarea
          ref={box} rows={1} maxLength={4000} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={onKey} onKeyUp={talk.onKeyUp} onBlur={talk.onBlur} onPaste={onPaste}
          disabled={off} aria-label={agent ? `Message ${agent.name}` : "Message"}
          placeholder={pause?.state === "pausing" ? "Pausing: the agent writes its plan to resume from…" : pause?.state === "paused" ? "Paused. Resume goes on from its plan." : agent ? `Message ${agent.name}…${spaceTalk ? " Hold Space to talk." : ""}` : "Pick an agent first"}
          className="block max-h-40 min-h-[30px] w-full resize-none bg-transparent px-0.5 pb-1.5 pt-1 text-base leading-snug outline-none placeholder:text-muted-foreground disabled:cursor-not-allowed md:text-sm"
        />
        <div className="flex items-center gap-2">
          <button type="button" className={round} aria-label="Attach files" title="Attach files" disabled={off} onClick={() => fileInput.current?.click()}>
            <Icon name="plus" />
          </button>
          <input ref={fileInput} type="file" multiple hidden onChange={onFiles} />
          {!agent ? null : choices.length ? (
            <select
              aria-label="Model" title="Model for this message" value={model} onChange={(e) => pickModel(e.target.value)}
              className="max-w-[40%] cursor-pointer truncate rounded-lg bg-transparent px-1.5 py-1 text-[12.5px] font-semibold text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              data-shell="model"
            >
              <option value="">{ownModelLabel(agent.model, choices)}</option>
              {choices.map((c) => <option key={c} value={c}>{c.charAt(0).toUpperCase() + c.slice(1)}</option>)}
            </select>
          ) : agent.model ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <span className="max-w-[40%] truncate px-1.5 font-mono text-[11.5px] text-muted-foreground" data-shell="model">{agent.model}</span>
              </TooltipTrigger>
              <TooltipContent>This agent runs on its own model</TooltipContent>
            </Tooltip>
          ) : null}
          <span className="ml-auto" />
          {recorder.canRecord ? (
            <>
              <MicButton recorder={recorder} disabled={off} className={cn(round, micLit && "border-[var(--ax-accent)] text-[var(--ax-accent)]")} />
              <button
                type="button" className={cn(round, checkFirst && "border-transparent bg-[var(--ax-blue-t)] text-[var(--ax-blue-d)]")}
                aria-label="Check before sending" aria-pressed={checkFirst} onClick={toggleCheck}
                title={checkFirst ? "Check before sending: on. Your words go in the box; you send them." : "Check before sending: off. A recording sends when you stop."}
              >
                <Icon name="pencil-line" />
              </button>
              {lastUrl ? (
                <button type="button" className={round} aria-label="Hear my message" title="Hear my message" onClick={recorder.play}>
                  <Icon name="play" />
                </button>
              ) : null}
            </>
          ) : null}
          {spoken !== "idle" ? (
            <>
              <button
                type="button" className={round} data-shell="speech-pause" onClick={spoken === "paused" ? speech.resume : speech.pause}
                aria-label={spoken === "paused" ? "Resume speaking" : "Pause speaking"} title={spoken === "paused" ? "Resume speaking" : "Pause speaking"}
              >
                <Icon name={spoken === "paused" ? "play" : "pause"} />
              </button>
              <button type="button" className={round} data-shell="speech-stop" aria-label="Stop speaking" title="Stop speaking" onClick={speech.stop}>
                <Icon name="square" />
              </button>
            </>
          ) : null}
          {spoken !== "idle" || (!speakAnswers && recorder.canRecord) ? (
            <button
              type="button" className={round} data-shell="speech-mute" aria-label="Read answers aloud" aria-pressed={speakAnswers} onClick={toggleSpeak}
              title={speakAnswers ? "Answers are read aloud. Press to mute." : "Answers are muted. Press to read them aloud."}
            >
              <Icon name={speakAnswers ? "volume-2" : "volume-x"} />
            </button>
          ) : null}
          {pause?.state === "running" && onStop ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <button type="button" aria-label="Pause" disabled={busy} onClick={pause.onPause} className={round} data-shell="pause">
                  <Icon name="pause" />
                </button>
              </TooltipTrigger>
              <TooltipContent>Pause: stop at the next point and write a plan to resume from</TooltipContent>
            </Tooltip>
          ) : null}
          {pause?.state === "pausing" ? (
            <span role="status" className="px-1 text-xs text-muted-foreground" data-shell="pausing">Writing its plan…</span>
          ) : pause?.state === "paused" ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button type="button" size="sm" disabled={busy} onClick={pause.onResume} data-shell="resume">
                  <Icon name="play" />Resume
                </Button>
              </TooltipTrigger>
              <TooltipContent>A new turn goes on from its resume plan, in the same chat</TooltipContent>
            </Tooltip>
          ) : onStop ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <button type="button" aria-label="Stop" disabled={busy} onClick={onStop} className={send} data-shell="stop">
                  <Icon name="square" />
                </button>
              </TooltipTrigger>
              <TooltipContent>Stop</TooltipContent>
            </Tooltip>
          ) : (
            <button type="submit" aria-label="Send" title="Send (Enter)" disabled={!canSend} className={send}>
              <Icon name="arrow-up" />
            </button>
          )}
        </div>
      </div>
      {children}
      {note ? <p role={note.err ? "alert" : "status"} className={cn("mt-1 px-1 text-xs", note.err ? "text-err-ink" : "text-muted-foreground")} data-shell="note">{note.text}</p> : null}
    </form>
  )
}
