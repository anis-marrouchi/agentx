// The orb page's only link to the app (sandboxed preload): it may size and
// drag its own window, hand over what it recorded, and receive the state to
// show and the answer to play. Nothing else.

import { contextBridge, ipcRenderer } from "electron"

export interface OrbView {
  state: "idle" | "listening" | "thinking" | "speaking" | "callback"
  title?: string
  text?: string
  unread?: number
  level?: number
  /** A note that is not the agent's answer: "notice" (calm) or "error" (#2598). */
  tone?: "notice" | "error"
  /** The text as timed phrases (#2597): the page reads them out one by one,
   *  with a fade between, instead of showing `text` at once. */
  phrases?: { text: string; ms: number; spans?: OrbSpan[] }[]
  /** The text as rich-text spans (#2722, orb-flow.ts mdSpans). */
  spans?: OrbSpan[]
  /** The phrases are spoken (#2708): the page holds the first one until the
   *  voice starts, then moves on as the voice reaches each phrase. */
  voiced?: boolean
  /** The whole request when `text` shows only its newest phrase (#2723):
   *  the pill opens it on hover or keyboard focus. */
  full?: string
  /** A live talk (#3920): an agent run is under way, so the ball shows thinking. */
  working?: boolean
  /** An agent call is on (#2523): the pill shows Hang up. */
  call?: boolean
  /** The title is the agent that answers (#2721): the page shows it as the
   *  button that opens the agent list. */
  agent?: boolean
  /** "What I asked" (#2724): on an answer, the question's one-line recap and
   *  its full words ("" when the recap is all of it). The pill shows an icon
   *  button that opens them. */
  asked?: { recap: string; words: string }
}

/** A run of rich text on the pill (#2722): built by the page from text nodes, never HTML. */
export interface OrbSpan {
  text: string
  b?: true
  i?: true
  code?: true
  link?: string
}

/** The answer to say: audio from the node, or text for the system's own voice. */
export interface OrbPlay {
  audio?: ArrayBuffer
  type?: string
  text?: string
  system?: boolean
}

contextBridge.exposeInMainWorld("agentxOrb", {
  resize: (width: number, height: number) => ipcRenderer.send("orb:resize", width, height),
  /** Over what the page draws: take the clicks; elsewhere they go to the app beneath (macOS). */
  hold: (on: boolean) => ipcRenderer.send("orb:hold", on === true),
  dragStart: () => ipcRenderer.send("orb:drag", "start"),
  dragMove: (dx: number, dy: number) => ipcRenderer.send("orb:drag", "move", dx, dy),
  dragEnd: () => ipcRenderer.send("orb:drag", "end"),
  /** The corner of the window the ball is in: at the screen's side, words inward (#3920). */
  onDock: (cb: (dock: { side: "left" | "right"; up: boolean }) => void) => {
    ipcRenderer.on("orb:dock", (_e, dock: { side: "left" | "right"; up: boolean }) => cb(dock))
  },
  /** AgentX does not answer: asked once, then sent on every change. */
  offline: (): Promise<boolean> => ipcRenderer.invoke("orb:offline"),
  onOffline: (cb: (off: boolean) => void) => {
    ipcRenderer.on("orb:offline", (_e, off: boolean) => cb(off === true))
  },
  begin: () => ipcRenderer.send("orb:begin"),
  partial: (bytes: ArrayBuffer, type: string, ms: number, id: number) => ipcRenderer.send("orb:partial", bytes, type, ms, id),
  final: (bytes: ArrayBuffer, type: string, ms: number) => ipcRenderer.send("orb:final", bytes, type, ms),
  /** `quiet`: the page shows its own words, the app does not rest the pill. */
  cancel: (quiet?: boolean) => ipcRenderer.send("orb:cancel", quiet === true),
  /** The answer's voice is heard from now. */
  playing: () => ipcRenderer.send("orb:playing"),
  played: () => ipcRenderer.send("orb:played"),
  /** Open the agent list at the pointer (#2721); the app sets the pick. */
  pickAgent: () => ipcRenderer.send("orb:pick-agent"),
  /** An agent call's buttons (#2523): "answer", "later", "decline" or "hangup". */
  call: (action: "answer" | "later" | "decline" | "hangup") => ipcRenderer.send("orb:call", action),
  /** The page's own ring tone, where the app has no system sound: on or off. */
  onRing: (cb: (on: boolean) => void) => {
    ipcRenderer.on("orb:ring", (_e, on: boolean) => cb(on === true))
  },
  /** On a call, after the agent spoke: listen hands-free for the answer. */
  onListen: (cb: () => void) => {
    ipcRenderer.on("orb:listen", () => cb())
  },
  /** The call ended: stop listening and playing, send nothing. */
  onHush: (cb: () => void) => {
    ipcRenderer.on("orb:hush", () => cb())
  },
  onState: (cb: (view: OrbView) => void) => {
    ipcRenderer.on("orb:state", (_e, view: OrbView) => cb(view))
  },
  /** The talk key from the app: "start" or "stop". */
  onTalk: (cb: (edge: "start" | "stop") => void) => {
    ipcRenderer.on("orb:talk", (_e, edge: "start" | "stop") => cb(edge))
  },
  /** Words of a rolling pass, or null when it was dropped or failed, with the pass id it answers. */
  onPartial: (cb: (text: string | null, id: number) => void) => {
    ipcRenderer.on("orb:partial", (_e, text: string | null, id: number) => cb(text, id))
  },
  onPlay: (cb: (play: OrbPlay) => void) => {
    ipcRenderer.on("orb:play", (_e, play: OrbPlay) => cb(play))
  },
  /** Qwen Live (#2796): starts a live talk when Settings › Voice has it on.
   *  `ok: false` means talk turn by turn; `note`, when set, says why. */
  liveStart: (): Promise<{ ok: boolean; note?: string }> => ipcRenderer.invoke("orb:live-start"),
  /** An agent's call was answered: open the live talk as if pressed. */
  onLiveCall: (cb: () => void) => {
    ipcRenderer.on("orb:live-call", () => cb())
  },
  /** 16 kHz mono PCM16 from the microphone, during a live talk. */
  liveAudio: (pcm: ArrayBuffer) => ipcRenderer.send("orb:live-audio", pcm),
  /** The person ended the live talk. */
  liveStop: () => ipcRenderer.send("orb:live-stop"),
  /** 24 kHz mono PCM16 to play. */
  onLiveAudio: (cb: (pcm: ArrayBuffer) => void) => {
    ipcRenderer.on("orb:live-audio", (_e, pcm: ArrayBuffer) => cb(pcm))
  },
  /** The words of the line whose audio comes next (#2950). */
  onLiveSaid: (cb: (text: string) => void) => {
    ipcRenderer.on("orb:live-said", (_e, text: string) => cb(String(text)))
  },
  /** The person cut in: drop the audio queued to play. */
  onLiveFlush: (cb: () => void) => {
    ipcRenderer.on("orb:live-flush", () => cb())
  },
  /** The live talk ended on the far side: stop the microphone and the playing. */
  onLiveEnd: (cb: () => void) => {
    ipcRenderer.on("orb:live-end", () => cb())
  },
  /** The "Orb sounds" setting (#2626): asked once, then sent on every change. */
  sounds: (): Promise<boolean> => ipcRenderer.invoke("orb:sounds"),
  onSounds: (cb: (on: boolean) => void) => {
    ipcRenderer.on("orb:sounds", (_e, on: boolean) => cb(on === true))
  },
  /** The microphone and the speaker, each off or on: asked once, then sent on every change. */
  mutes: (): Promise<{ mic: boolean; speaker: boolean }> => ipcRenderer.invoke("orb:mutes"),
  onMutes: (cb: (mutes: { mic: boolean; speaker: boolean }) => void) => {
    ipcRenderer.on("orb:mutes", (_e, m: { mic: boolean; speaker: boolean }) => cb(m))
  },
  mute: (which: "mic" | "speaker", off: boolean) => ipcRenderer.send("orb:mute", which, off),
  /** "Always show the orb's text" (#3576, voice.orbTextAlways): off, the
   *  words show only while the pointer is on the orb. Asked once, then sent on every change. */
  textAlways: (): Promise<boolean> => ipcRenderer.invoke("orb:text-always"),
  onTextAlways: (cb: (on: boolean) => void) => {
    ipcRenderer.on("orb:text-always", (_e, on: boolean) => cb(on === true))
  },
})
