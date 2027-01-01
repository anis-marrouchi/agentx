// The orb page's only link to the app (sandboxed preload): it may size and
// drag its own window, hand over what it recorded, and receive the state to
// show and the answer to play. Nothing else.

import { contextBridge, ipcRenderer, webFrame } from "electron"
import type { Pull } from "./orb-place.js"
import type { Writing } from "./typing.js"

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

interface Box {
  x: number
  y: number
  width: number
  height: number
}

/** Where the ball belongs on the screens (#3941), from orb-window.ts. */
export interface OrbSpot {
  /** The ball's centre. */
  x: number
  y: number
  side: "left" | "right"
  /** In the lower half of its screen: it opens upwards. */
  up: boolean
  /** Its screen without the menu bar and the Dock, and all of its screen. */
  area: Box
  screen: Box
  /** macOS: where the window is. */
  win: Box
  /** How many screens there are. */
  screens: number
  /** Beside the pointer or a thing for now (#3942), not at its own place. */
  near?: boolean
  /** Being dragged: it follows the hand. */
  held: boolean
  /** The speed it was thrown with, px per second. */
  v?: { x: number; y: number }
}

/** Beside a point of the screens while a talk explains something; null: back to
 *  its own place. Only for the side model (#3942), and never saved. */
export interface OrbNear {
  near: { x: number; y: number } | null
}

/** A change to the one element (#3941); what is left out stays as it is. */
export interface OrbAsk {
  /** Only the voice sets it. */
  state?: OrbView["state"]
  size?: "orb" | "words" | "picture" | "full"
  /** height: 0 is the top of the screen, 1 the bottom. */
  at?: { screen?: number; side?: "left" | "right"; height?: number } | OrbNear
  content?: { kind: "none" | "words" | "picture"; title?: string; text?: string }
}

/** What the rules did with it: what they corrected, or why it was refused. */
export type OrbAnswer = { ok: true; changed: string[] } | { ok: false; why: string }

// This file also runs in the page shown inside the orb's (#3941, Lumen's). That
// one gets no part of the link below: only the one call it knows from its own
// window, to say what it wants. orb-picture.ts checks each word of it.
if (!process.isMainFrame) {
  // Lumen says "drag" once, when a press on its picture has moved (#3941). From
  // there the hand is followed here, until it lets go.
  let pressed = { x: 0, y: 0 }
  let pulling = false
  let pulled = false // the click that ends a pull is no tap on the picture
  const pull = (step: string, at?: { x: number; y: number }) => ipcRenderer.send("orb:picture-pull", step, at?.x, at?.y)
  const letGo = () => {
    if (pulling) pull("end")
    pulling = false
  }
  const says = (what: string) => {
    if (what !== "drag") return ipcRenderer.send("orb:picture-says", what)
    if (window.innerWidth >= window.screen.width) return // full screen stays where it is
    pulling = pulled = true
    pull("start", pressed)
  }
  window.addEventListener("mousedown", (e) => {
    letGo()
    pulled = false
    pressed = { x: e.screenX, y: e.screenY }
  }, true)
  // The page around it does not always hear that the pointer is here. Said again
  // while it moves, as that page may have taken it for gone.
  let saidOver = 0
  const isOver = (on: boolean) => {
    const now = Date.now()
    if (on ? now - saidOver < 200 : !saidOver) return
    saidOver = on ? now : 0
    ipcRenderer.send("orb:picture-says", on ? "over" : "out")
  }
  window.addEventListener("mouseout", (e) => e.relatedTarget || isOver(false), true)
  window.addEventListener("mousemove", (e) => {
    if (!e.buttons) isOver(true)
    if (!pulling) return
    if (e.buttons & 1) pull("move", { x: e.screenX, y: e.screenY })
    else letGo()
  }, true)
  window.addEventListener("mouseup", letGo, true)
  window.addEventListener("pagehide", letGo)
  window.addEventListener("click", (e) => {
    if (pulled) e.stopImmediatePropagation()
    pulled = false
  }, true)
  contextBridge.exposeInMainWorld("webkit", {
    messageHandlers: { win: { joined: true, postMessage: (what: unknown) => says(String(what)) } },
  })
  // The orb has the buttons for its size, and in full screen the ball keeps its corner.
  window.addEventListener("DOMContentLoaded", () => webFrame.insertCSS("#top { display: none !important; } @media (max-width: 899px) { canvas { cursor: grab; } } @media (min-width: 900px) { #bar { width: min(calc(100% - 640px), 760px) !important; } }"))
} else contextBridge.exposeInMainWorld("agentxOrb", {
  resize: (width: number, height: number) => ipcRenderer.send("orb:resize", width, height),
  /** Over what the page draws: take the clicks; elsewhere they go to the app beneath (macOS). */
  hold: (on: boolean) => ipcRenderer.send("orb:hold", on === true),
  /** `at`: the ball's centre, when it is caught on its way. `pull`: the open
   *  picture is pulled; its edges and the hand, from the ball's centre. */
  dragStart: (at?: { x: number; y: number; aside?: boolean }, pull?: Pull) => ipcRenderer.send("orb:drag", "start", at, pull),
  dragMove: (dx: number, dy: number) => ipcRenderer.send("orb:drag", "move", dx, dy),
  dragEnd: () => ipcRenderer.send("orb:drag", "end"),
  /** Where the ball belongs: after the page loaded, then on every change (#3941). */
  onPlace: (cb: (at: OrbSpot) => void) => {
    ipcRenderer.on("orb:place", (_e, at: OrbSpot) => cb(at))
  },
  /** The person types, or the text cursor is somewhere else (#3941, typing.ts). */
  onWriting: (cb: (w: Writing) => void) => {
    ipcRenderer.on("orb:writing", (_e, w: Writing) => cb(w))
  },
  /** The ball has left the screen this window is on. */
  hop: () => ipcRenderer.send("orb:hop"),
  /** The picture covers the whole screen, or no longer. */
  full: (on: boolean) => ipcRenderer.send("orb:full", on === true),
  /** To another screen, side or height. */
  go: (at: OrbAsk["at"]) => ipcRenderer.send("orb:go", at),
  /** The words the agent's voice says now; "" once it stops or is cut off (#3942). */
  phrase: (text: string) => ipcRenderer.send("orb:phrase", text),
  /** The address of the page with an answer's drawings, or "": asked once, then sent on every change. */
  picture: (): Promise<string> => ipcRenderer.invoke("orb:picture"),
  onPicture: (cb: (url: string) => void) => {
    ipcRenderer.on("orb:picture", (_e, url: string) => cb(url))
  },
  /** What that page wants: "small", "window", "full", "esc", "new", "playing" or "quiet"; or that the pointer is "over" it or "out". */
  onPictureSaid: (cb: (what: string) => void) => {
    ipcRenderer.on("orb:picture-said", (_e, what: string) => cb(what))
  },
  /** A hand pulls the picture: "start", "move" (where the hand is on the screen) or "end". */
  onPicturePull: (cb: (step: string, x: number, y: number) => void) => {
    ipcRenderer.on("orb:picture-pulled", (_e, step: string, x: number, y: number) => cb(step, x, y))
  },
  /** Tells it the size it is shown in. */
  pictureLook: (size: string) => ipcRenderer.send("orb:picture-look", size),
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
