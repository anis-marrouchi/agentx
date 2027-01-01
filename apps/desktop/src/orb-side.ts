// The side model of the orb (#3942): during a talk the node may move the orb off
// what the person works on (rules), or choose between the ball, the words and
// the picture (a small model). Kept free of Electron, so it is tested with plain Node
// (test/orb-side.test.mjs).
//
// The talk never waits for it. It is asked beside the talk, one question at a
// time; an answer that is late, wrong or missing changes nothing, and the orb's
// own rules go on alone. It moves the orb only through the one control, as
// "side" (resources/orb/orb-shape.js): there a size or a place the person chose
// stays, and it may act once in 4 seconds. It may also go beside the pointer or
// the thing a talk explains (orb-follow.ts); then the steps after the first are
// not counted, and it ends with the talk.

import type { OrbFollow } from "./orb-follow.js"
import type { Area, Point } from "./orb-place.js"
import type { OpenWindow } from "./orb-side-look.js"
import type { OrbAnswer, OrbAsk, OrbView } from "./orb-preload.js"

/** The one control lets it act this often (AGAIN_MS in orb-shape.js). */
export const AGAIN_MS = 4_000
/** After a change a little more than that, so that the next one is not refused as too soon. */
const AFTER_MOVE_MS = AGAIN_MS + 200
/** Between two questions that changed nothing. */
const AFTER_ASK_MS = 2_000
/** A long live talk stops asking here: the cost of one talk has an end. */
export const MOST_ASKS = 30

export interface OrbRest {
  side: "left" | "right"
  /** 0 is the top of its screen, 1 the bottom. */
  height: number
  /** Its screen without the menu bar and the Dock. */
  area: Area
}

type Place = { side: "left" | "right"; height: number }
type Size = "orb" | "words" | "picture"
/** Where it belongs in this talk: its own place, with the pointer, or beside the thing explained. */
type Where = "stay" | "follow" | "beside"
interface Change {
  size?: Size
  at?: Place
  where?: Where
  /** What an agent has just pointed at. */
  thing?: Area
}

export interface OrbSideOptions {
  /** Switched on in the menu, and the node has the seat on. */
  on: () => boolean
  /** Where the orb is; null while it is closed. */
  rest: () => OrbRest | null
  windows: (on: Area) => Promise<OpenWindow[]>
  pointer: () => Point
  /** There is a picture to show. */
  picture: () => boolean
  /** The person types (#3941): the rules step aside by themselves then, and nothing is asked. */
  typing: () => boolean
  /** The person wants the words in sight always: they are not taken away. */
  keepWords: () => boolean
  /** Asks the node; what it answers is checked here. */
  ask: (look: unknown) => Promise<unknown>
  /** The one control, as "side". */
  move: (ask: OrbAsk) => Promise<OrbAnswer | null>
  /** Keeps it beside the pointer or a thing; absent: it only ever stays. */
  follow?: Pick<OrbFollow, "start" | "resize" | "first" | "sent" | "stop" | "end">
  /** What the line names on the screen, marked there by the node; "" takes the mark away. */
  thing?: (line: string) => Promise<unknown>
  log: (message: string, err?: unknown) => void
  now?: () => number
}

const isArea = (v: unknown): v is Area => {
  const { x, y, width, height } = (v && typeof v === "object" ? v : {}) as Record<string, unknown>
  return [x, y, width, height].every((n) => typeof n === "number" && Number.isFinite(n)) && (width as number) > 0 && (height as number) > 0
}

/** Keeps only known sizes and places; everything else is ignored. Null: nothing to do. */
export function checkAsk(raw: unknown): Change | null {
  const o = (raw && typeof raw === "object" ? raw : {}) as { size?: unknown; at?: { side?: unknown; height?: unknown } | null; where?: unknown; thing?: unknown }
  const out: Change = {}
  if (o.size === "orb" || o.size === "words" || o.size === "picture") out.size = o.size
  const { side, height } = o.at && typeof o.at === "object" ? o.at : {}
  if ((side === "left" || side === "right") && typeof height === "number" && height >= 0 && height <= 1) out.at = { side, height }
  if (o.where === "stay" || o.where === "follow" || o.where === "beside") out.where = o.where
  if (out.where === "beside" && isArea(o.thing)) out.thing = { x: o.thing.x, y: o.thing.y, width: o.thing.width, height: o.thing.height }
  return Object.keys(out).length ? out : null
}

const near = (a: Place, b: Place): boolean => a.side === b.side && Math.abs(a.height - b.height) < 0.05

export class OrbSide {
  private talk = 0 // counts the talks; 0 while there is none
  private talks = 0
  private state = ""
  private words = ""
  private answer = ""
  private size: Size | "auto" = "auto"
  /** Where the orb was before it was moved in this talk, and where it was moved to. */
  private moved: { home: Place; to: Place } | null = null
  private asks = 0
  private seen = ""
  private busy = false
  private again = false
  private askedAt = -Infinity
  private actedAt = -Infinity
  private live = false // a live talk: its lines come one by one
  private timer: ReturnType<typeof setTimeout> | null = null
  private failed = false
  private where: Where = "stay"
  private line = "" // what the voice says now
  private looks = 0 // counts the lines looked for: a late answer to an older one is dropped
  private marked = false // the node may have a mark on the screen

  constructor(private readonly o: OrbSideOptions) {}

  private now = (): number => (this.o.now ?? Date.now)()

  /** Everything the orb shows passes here. */
  view(v: OrbView): void {
    // The app's own notes ("No sound", an error) are not the talk.
    if (v.tone || v.state === "callback") return
    if (v.state === "idle") return this.end()
    if (!this.talk) this.begin()
    if (v.state === "thinking" && v.full) this.words = v.full
    if (v.state === "listening" && this.state === "speaking" && !this.live) this.answer = ""
    if (v.state === "speaking") this.answer = v.text || v.phrases?.map((p) => p.text).join(" ") || this.answer
    this.state = v.state
    this.want()
  }

  /** A line the agent says in a live talk. */
  said(text: string): void {
    if (!this.talk) this.begin()
    this.live = true
    this.state = "speaking"
    this.answer = text
    this.want()
  }

  /** The words the voice says now; "" once it stops. What they name is marked while it explains. */
  phrase(text: string): void {
    this.line = text
    if (this.where === "beside") void this.mark()
  }

  end(): void {
    this.line = ""
    if (!this.talk) return
    this.go("stay")
    this.o.follow?.end()
    this.talk = 0
    this.state = this.words = this.answer = this.seen = ""
    this.size = "auto"
    this.again = this.live = false
    this.stopTimer()
    void this.goHome()
  }

  /** It went beside something by itself: that counts as its move. */
  acted(): void {
    this.actedAt = this.now()
  }

  private begin(): void {
    this.talk = ++this.talks
    this.asks = 0
    this.stopTimer() // a way home still to come is kept in `moved`
  }

  private stopTimer(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
  }

  private later(ms: number, then: () => void): void {
    this.stopTimer()
    this.timer = setTimeout(() => {
      this.timer = null
      then()
    }, ms)
  }

  /** Stays at its own place, goes with the pointer, or beside the thing explained. */
  private go(where: Where, thing?: Area): void {
    const was = this.where
    this.where = this.o.follow ? where : "stay"
    if (this.where === "follow") this.o.follow?.start(null)
    // Beside what was pointed at; else the line says what, and it stays until then.
    else if (thing) this.o.follow?.start(thing)
    else if (this.where !== was) this.o.follow?.stop()
    if (this.where !== "beside") this.unmark()
    else if (!thing && was !== "beside") void this.mark()
  }

  private unmark(): void {
    this.looks++
    if (!this.marked) return
    this.marked = false
    this.o.thing?.("").catch((err) => this.o.log("orb: could not take the mark away", err))
  }

  /** Marks what the line names, and goes beside it. A line that names nothing leaves the orb where it is. */
  private async mark(): Promise<void> {
    const { line } = this
    if (!line || !this.o.on()) return this.unmark()
    const look = ++this.looks
    this.marked = true
    try {
      const thing = await this.o.thing?.(line)
      if (look === this.looks && isArea(thing)) this.o.follow?.start(thing)
    } catch (err) {
      this.o.log("orb: could not look for what the talk names", err)
    }
  }

  /** Asks now, or as soon as it may: many changes in between are one question. */
  private want(): void {
    if (!this.o.on() || this.timer) return
    if (this.busy) return void (this.again = true)
    const wait = Math.max(this.askedAt + AFTER_ASK_MS, this.actedAt + AFTER_MOVE_MS) - this.now()
    if (wait > 0) return this.later(wait, () => this.want())
    void this.ask()
  }

  private async ask(): Promise<void> {
    const talk = this.talk
    const rest = this.o.rest()
    if (!talk || !rest || this.asks >= MOST_ASKS || this.o.typing()) return
    this.busy = true
    this.askedAt = this.now()
    try {
      const look = {
        area: rest.area,
        at: { side: rest.side, height: rest.height },
        size: this.size,
        pointer: this.o.pointer(),
        windows: await this.o.windows(rest.area),
        talk: { state: this.state, words: this.words, answer: this.answer },
        picture: this.o.picture(),
      }
      // The pointer moves all the time: by itself it is no reason to ask again.
      const seen = JSON.stringify({ ...look, pointer: null })
      if (talk !== this.talk || seen === this.seen) return
      this.seen = seen
      this.asks++
      const ask = checkAsk(await this.o.ask(look))
      this.failed = false
      if (talk === this.talk && ask && !this.o.typing() && this.o.on()) await this.act(ask, rest)
    } catch (err) {
      // Logged once per outage: the orb's rules go on alone.
      if (!this.failed) this.o.log("orb: the side model did not answer; the orb stays as it is", err)
      this.failed = true
    } finally {
      this.busy = false
      if (this.again && this.talk) {
        this.again = false
        this.want()
      }
    }
  }

  private async act(change: Change, from: OrbRest): Promise<void> {
    const { where, thing, ...ask } = change
    if (ask.size === "orb" && this.o.keepWords()) delete ask.size
    // Without a sure answer it goes on as it was: at its own place at the start of a talk.
    if (where && (where !== this.where || where === "follow" || thing)) {
      if (where !== this.where) this.o.log(`orb: the side model chose ${where}`)
      this.go(where, thing)
    }
    // Beside something the rules for its own place wait.
    if (this.where !== "stay") delete ask.at
    if (!ask.size && !ask.at) return
    const talk = this.talk
    if (ask.size) this.o.follow?.resize(ask.size)
    const first = ask.size ? this.o.follow?.first() : null
    this.actedAt = this.now()
    const done = await this.o.move(first ? { size: ask.size, at: { near: first } } : ask)
    if (first && talk === this.talk) this.o.follow?.sent(done)
    if (!done?.ok) return this.o.log(`orb: the side model's change was refused (${done ? done.why : "the orb is closed"})`)
    const kept = (what: string): boolean => done.changed.some((c) => c.startsWith(`${what} kept`))
    if (ask.size && !kept("size") && talk === this.talk) this.size = ask.size
    if (ask.at && !kept("place")) this.moved = { home: this.moved?.home ?? { side: from.side, height: from.height }, to: ask.at }
    this.o.log(`orb: the side model asked for ${[ask.size, ask.at && `${ask.at.side} ${ask.at.height}`].filter(Boolean).join(", ")}${done.changed.length ? ` (${done.changed.join("; ")})` : ""}`)
    // The talk ended while it moved.
    if (!this.talk) await this.goHome()
  }

  /** After the talk the orb goes back to the place the person gave it, unless they moved it since.
   *  Refused as too soon, or kept by full screen, it tries again. */
  private async goHome(): Promise<void> {
    const { moved } = this
    if (!moved) return
    const rest = this.o.rest()
    if (!rest || !near(rest, moved.to)) return void (this.moved = null)
    try {
      const done = await this.o.move({ at: moved.home })
      if (done?.ok && !done.changed.some((c) => c.startsWith("place kept"))) {
        if (this.moved === moved) this.moved = null
      } else if (done && !this.talk) this.later(AGAIN_MS, () => void this.goHome())
    } catch (err) {
      this.o.log("orb: could not go back to its place", err)
    }
  }
}
