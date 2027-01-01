// The app's side of the orb on /try (#2664). The frame runs the desktop app's
// own orb page (apps/desktop/resources/orb, copied by docs/.scripts/build-sim-orb.mjs);
// this answers its bridge the way apps/desktop/src/orb-window.ts and main.ts do
// on a Mac, with the app's own rules for the place (orb-place.ts). The scene is
// the screen. Nothing listens, nothing is sent: the talk a visitor starts is a
// script. No DOM here, so it is tested with plain timers (test/docs-sim-orb.test.ts).
import { CELL, dockOf, orbPlace, parsePlace, parsePull, placeIn, settle, settlePicture, speedOf, type Area, type Place, type Point, type Pull } from "../../../../../apps/desktop/src/orb-place"
import { liveTitle, liveView } from "../../../../../apps/desktop/src/orb-live-flow"
import type { OrbCmd, OrbDrawing } from "../types"

/** What a visitor's press says, in the scene's caption. */
export const NOTES = {
  paused: "Paused. The orb is yours: click it to talk, or drag it. Press Play to go on.",
  live: "Simulated talk: no microphone, and nothing is recorded or sent. Click the ball again to end it.",
  asked: "You ask: “How does rain form?” Simulated: no microphone, and nothing is recorded or sent.",
  ended: "The talk is over. The orb is still yours. Press Play to go on with the example.",
}

/** The simulated talk, after the question (NOTES.asked): each spoken line; `draw` comes with its line. */
const LINES: { text: string; draw?: OrbDrawing }[] = [
  { text: "The sun warms the sea, and water rises as vapour.", draw: "rain" },
  { text: "High up it cools into a cloud, and the drops fall as rain." },
]
const WORD_MS = 320
const RATE = 24_000

export interface OrbHostDeps {
  now(): number
  /** Runs `fn` after `ms`; the returned function calls it off. */
  after(ms: number, fn: () => void): () => void
  /** Runs `fn` right after this. The app and its page talk over IPC: an answer never comes while the page still asks. */
  soon(fn: () => void): void
  /** The address of the page with this drawing. */
  pictureUrl(drawing: string): string
  /** A visitor took the orb: the example stops here. */
  touched(): void
  /** A line for the scene's caption. */
  note(text: string): void
  /** Its picture fills the scene, or no longer does. */
  full(on: boolean): void
  /** The orb page's own control (window.agentxElement). */
  element(ask: { size: string }, by: string): void
}

type Handler = (...args: any[]) => void

/** A voice without words: PCM16 that swells with each word, for the ball to follow. */
export function murmur(ms: number): Int16Array {
  const pcm = new Int16Array(Math.round((ms / 1000) * RATE))
  const word = (WORD_MS / 1000) * RATE
  for (let i = 0; i < pcm.length; i++) {
    const swell = Math.sin((Math.PI * (i % word)) / word) ** 2
    pcm[i] = Math.round(9000 * swell * Math.sin((2 * Math.PI * 170 * i) / RATE))
  }
  return pcm
}

export const spokenMs = (text: string): number => Math.max(1, text.split(/\s+/).filter(Boolean).length) * WORD_MS

export function createOrbHost(deps: OrbHostDeps) {
  const heard: Record<string, Handler[]> = {}
  const on = (name: string) => (cb: Handler) => void (heard[name] ??= []).push(cb)
  const send = (name: string, ...args: unknown[]) => deps.soon(() => heard[name]?.forEach((cb) => cb(...args)))
  const size = (to: string) => deps.soon(() => deps.element({ size: to }, "agent"))

  // --- the place (orb-window.ts) ---
  let stage = { width: 0, height: 0, top: 0, bottom: 0 }
  let cell: Point = { x: 0, y: 0 }
  let moved = false // the visitor has put it somewhere
  let drag: { from: Point; trail: (Point & { t: number })[]; caught: boolean; pull: Pull | null } | null = null
  let dock = { side: "right" as "left" | "right", up: true }
  const screen = (): Area => ({ x: 0, y: 0, width: stage.width, height: stage.height })
  const area = (): Area => ({ x: 0, y: stage.top, width: stage.width, height: stage.height - stage.top - stage.bottom })

  function tell(v?: Point) {
    if (!stage.width) return
    const s = screen()
    send("place", { x: cell.x + CELL / 2, y: cell.y + CELL / 2, ...dock, area: area(), screen: s, win: s, screens: 1, held: !!drag, v })
  }
  function goTo(to: Point, v?: Point) {
    cell = to
    dock = dockOf(cell, area())
    tell(v)
  }
  function dragStart(at?: unknown, pull?: unknown) {
    const from = parsePlace(at)
    if (from) cell = { x: Math.round(from.x - CELL / 2), y: Math.round(from.y - CELL / 2) }
    drag = { from: cell, trail: [], caught: !!from, pull: parsePull(pull) }
  }
  function dragMove(dx: number, dy: number) {
    if (!drag) return
    cell = { x: Math.round(drag.from.x + dx), y: Math.round(drag.from.y + dy) }
    drag.trail.push({ ...cell, t: deps.now() })
    if (drag.trail.length > 32) drag.trail.shift()
    if (!drag.pull) dock = dockOf(cell, area())
    tell()
  }
  function dragEnd() {
    if (!drag) return
    const { trail, caught, pull } = drag
    drag = null
    // A press that moved nothing leaves it where it is.
    if (!trail.length && !caught && !pull) {
      endShown()
      return
    }
    moved = true
    const v = speedOf(trail, deps.now())
    goTo(pull ? settlePicture(cell, v, area(), pull) : settle(cell, v, area()), v)
  }

  // --- what it shows ---
  let shown = "idle"
  let drawing = ""
  let opened = false // the page with the drawing is there
  let opens = "" // the size asked for before it was: the orb has no room for a drawing it has not got
  let words = ""
  let showWords: ((text: string) => void) | null = null
  const mutes = { mic: false, speaker: false }
  function state(view: { state: string; title?: string; text?: string; phrases?: { text: string; ms: number }[]; working?: boolean }) {
    shown = view.state
    send("state", view)
  }
  function caption(text: string) {
    words = text
    showWords?.(text)
  }
  function draw(name: string) {
    if (name === drawing) return
    drawing = name
    opened = false
    opens = ""
    send("picture", name ? deps.pictureUrl(name) : "")
  }
  function rest() {
    caption("")
    state({ state: "idle" })
  }

  // What the example last showed, to go back to when the visitor is done with the orb.
  let scripted: OrbCmd = {}
  let left = false // the visitor ended it, or talks over it
  function leave() {
    left = true
    rest()
  }

  /** The ball pressed while the example only shows it listening: the talk ends, as a real one does. */
  function endShown(): boolean {
    if (shown !== "listening" || live) return false
    leave()
    return true
  }

  // --- a visitor's talk ---
  let live = false
  let timers: (() => void)[] = []
  const later = (ms: number, fn: () => void) => void timers.push(deps.after(ms, fn))
  function stopTimers() {
    timers.forEach((off) => off())
    timers = []
  }
  function talk() {
    live = left = true
    draw("")
    caption("")
    deps.note(NOTES.live)
    const view = (tasks: number) => state(liveView(liveTitle("claude"), tasks))
    later(400, () => view(0)) // the page has opened its side by then
    later(1800, () => deps.note(NOTES.asked))
    later(3200, () => view(1))
    let at = 5000
    for (const line of LINES) {
      later(at, () => {
        view(0)
        if (line.draw) draw(line.draw)
        caption(line.text)
        send("pictureSaid", "playing")
        send("liveSaid", line.text)
        send("liveAudio", murmur(spokenMs(line.text)))
      })
      at += spokenMs(line.text) + 700
    }
    later(at, () => {
      caption("")
      send("pictureSaid", "quiet")
    })
  }
  function endTalk(tell: boolean) {
    if (!live) return
    live = false
    stopTimers()
    if (tell) send("liveEnd")
    send("pictureSaid", "quiet")
    rest()
  }

  const nothing = () => {}
  /** window.agentxOrb of the page: each key of apps/desktop/src/orb-preload.ts. */
  const bridge = {
    resize: nothing,
    hold: nothing, // the scene cuts the frame to what is drawn (OrbSim.vue)
    dragStart, dragMove, dragEnd,
    onPlace: (cb: Handler) => { on("place")(cb); tell() },
    onWriting: on("writing"), // never sent: no one types on the simulated desktop
    hop: nothing,
    full: (on: boolean) => deps.full(on),
    go: (to?: Place) => { if (to && !drag) { moved = true; goTo(placeIn(area(), to, { ...dock, cell, area: area() })) } },
    picture: async () => (drawing ? deps.pictureUrl(drawing) : ""),
    onPicture: on("picture"),
    onPictureSaid: on("pictureSaid"),
    onPicturePull: on("picturePull"),
    pictureLook: nothing,
    offline: async () => false,
    onOffline: on("offline"),
    begin: nothing, partial: nothing, final: nothing,
    cancel: (quiet?: boolean) => { if (quiet !== true) leave() },
    playing: nothing, played: nothing,
    phrase: nothing, // no side model on the simulated desktop
    pickAgent: nothing,
    call: nothing,
    onRing: on("ring"),
    onListen: on("listen"),
    onHush: on("hush"),
    onState: on("state"),
    onTalk: on("talk"),
    onPartial: on("partial"),
    onPlay: on("play"),
    liveStart: async () => { stopTimers(); talk(); return { ok: true } },
    onLiveCall: on("liveCall"),
    liveAudio: nothing,
    liveStop: () => { if (live) { endTalk(false); deps.note(NOTES.ended) } },
    onLiveAudio: on("liveAudio"),
    onLiveSaid: on("liveSaid"),
    onLiveFlush: on("liveFlush"),
    onLiveEnd: on("liveEnd"),
    sounds: async () => false,
    onSounds: on("sounds"),
    mutes: async () => ({ ...mutes }),
    onMutes: on("mutes"),
    mute: (which: "mic" | "speaker", off: boolean) => { mutes[which] = off; send("mutes", { ...mutes }) },
    textAlways: async () => true,
    onTextAlways: on("textAlways"),
  }

  /** What the page with the drawing may say (orb/picture.js), as Lumen does through the app's preload. */
  const picture = {
    /** Its page is loaded. In a talk it opens by itself, as a new drawing does in the app. */
    ready: () => {
      opened = true
      if (live) send("pictureSaid", "new")
      else if (opens) size(opens)
      opens = ""
    },
    says: (what: string) => send("pictureSaid", what),
    pull: (step: string, x: number, y: number) => send("picturePull", step, x, y),
    onWords: (cb: (text: string) => void) => { showWords = cb; cb(words) },
  }

  function show(cmd: OrbCmd): number {
    if (cmd.draw !== undefined) draw(cmd.draw)
    const text = cmd.say ?? cmd.you
    const ms = cmd.say ? spokenMs(cmd.say) : 0
    if (cmd.say !== undefined) caption(cmd.say)
    else if (cmd.state && cmd.state !== "speaking") caption("")
    if (cmd.state || text !== undefined) {
      const phrases = ms ? [{ text: cmd.say!, ms }] : undefined
      state({ state: cmd.state ?? shown, text: phrases ? undefined : (text ?? ""), phrases })
    }
    if (!cmd.size) return ms
    if (drawing && !opened) opens = cmd.size
    else size(cmd.size)
    return ms
  }

  return {
    bridge,
    picture,
    touched: () => deps.touched(),
    endShown,
    live: () => live,
    /** The scene's size, and what its bars take at the top and the bottom. */
    fit(to: typeof stage) {
      const was = area()
      stage = to
      if (!to.width) return
      // The first place, or one never touched: the app's own corner. Else the same side and height.
      goTo(moved ? placeIn(area(), {}, { ...dock, cell, area: was }) : orbPlace(null, [], area()))
    },
    /** One step of an example; resolves to how long its words take. */
    apply(cmd: OrbCmd): number {
      this.resume()
      // Words replace the ones before them, also the question by the answer.
      const said = cmd.say !== undefined ? { you: undefined } : cmd.you !== undefined ? { say: undefined } : {}
      scripted = { ...scripted, ...said, ...cmd }
      return show(cmd)
    },
    /** The example goes on: what the visitor started ends, and what it showed is back. */
    resume() {
      endTalk(true)
      if (!left) return
      left = false
      show(scripted)
    },
    reset() {
      endTalk(true)
      stopTimers()
      scripted = {}
      left = false
      drag = null
      moved = false
      draw("")
      rest()
      size("orb")
      if (mutes.mic || mutes.speaker) { mutes.mic = mutes.speaker = false; send("mutes", { ...mutes }) }
      if (stage.width) goTo(orbPlace(null, [], area()))
    },
  }
}

export type OrbHost = ReturnType<typeof createOrbHost>
