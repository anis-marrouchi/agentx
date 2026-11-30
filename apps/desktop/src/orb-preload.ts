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
  /** An agent call is on (#2523): the pill shows Hang up. */
  call?: boolean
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
  dragStart: () => ipcRenderer.send("orb:drag", "start"),
  dragMove: (dx: number, dy: number) => ipcRenderer.send("orb:drag", "move", dx, dy),
  dragEnd: () => ipcRenderer.send("orb:drag", "end"),
  begin: () => ipcRenderer.send("orb:begin"),
  partial: (bytes: ArrayBuffer, type: string, ms: number, id: number) => ipcRenderer.send("orb:partial", bytes, type, ms, id),
  final: (bytes: ArrayBuffer, type: string, ms: number) => ipcRenderer.send("orb:final", bytes, type, ms),
  /** `quiet`: the page shows its own words, the app does not rest the pill. */
  cancel: (quiet?: boolean) => ipcRenderer.send("orb:cancel", quiet === true),
  played: () => ipcRenderer.send("orb:played"),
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
  /** The "Orb sounds" setting (#2626): asked once, then sent on every change. */
  sounds: (): Promise<boolean> => ipcRenderer.invoke("orb:sounds"),
  onSounds: (cb: (on: boolean) => void) => {
    ipcRenderer.on("orb:sounds", (_e, on: boolean) => cb(on === true))
  },
})
