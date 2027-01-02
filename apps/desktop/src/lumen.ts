// Lumen, the answer window: a Mac app of its own that shows an answer's words
// and drawings while it is heard. While it runs and is switched on, the orb is
// its button. The orb keeps the voice: Lumen is only told the words and when
// they start and end, and an answer Lumen has just played itself is not said
// again, so each answer is heard once.
//
// The page has no network access (CSP), so all of this is the main process's.
// No Electron here, so it can be tested with plain Node (test/lumen.test.mjs).

import { randomUUID } from "crypto"
import { get } from "http"

export const LUMEN_URL = process.env.AGENTX_LUMEN_URL || "http://127.0.0.1:18882"
export const LUMEN_ID = process.env.AGENTX_LUMEN_ID || "tn.noqta.lumen"
const AGAIN_MS = 3_000
const REPLY_MS = 2_000
/** The longest body its server takes (resources/lumen/live.mjs): a longer one would lose the words too. */
const LINE_MAX = 60_000
const LOOK_MS = 200
const MOMENT_MAX = 1_000

export interface LumenState {
  /** It answers here at all. */
  running: boolean
  /** Answers open there: switched on, with its window there to show them. */
  on: boolean
  /** It plays an answer with a sound of its own. */
  playing: boolean
  /** Its window opens by itself when an agent speaks. */
  opens: boolean
  /** It has no window of its own: the orb shows its page (#3941). */
  joined: boolean
}

const OFF: LumenState = { running: false, on: false, playing: false, opens: false, joined: false }

/** One line of its /button stream, or null when the line is not a state. */
export function readLumen(line: string): LumenState | null {
  if (!line.startsWith("data:")) return null
  try {
    const d = JSON.parse(line.slice(5)) as Record<string, unknown> | null
    if (!d || typeof d !== "object") return null
    return { running: true, on: d.on === true, playing: d.playing === true, opens: d.opens === true, joined: d.joined === true }
  } catch {
    return null
  }
}

/** What a drawing that is played with shows now (#3980), in words, and whether "Why?" was pressed beside it. */
export function readMoment(line: string): { text: string; why: boolean } | null {
  if (!line.startsWith("data:")) return null
  try {
    const d = JSON.parse(line.slice(5)) as Record<string, unknown> | null
    return { text: typeof d?.moment === "string" ? d.moment.slice(0, MOMENT_MAX) : "", why: d?.why === true }
  } catch {
    return null
  }
}

export interface LumenOptions {
  url?: string
  /** Starts the app when it is not running, or has no window left to show. */
  launch: () => void
  onChange: () => void
  /** "Why?" was pressed beside a drawing (#3980). */
  onWhy?: () => void
  log: (message: string, err?: unknown) => void
}

export class Lumen {
  state: LumenState = OFF
  private muted = false
  private seen = ""
  /** The answer handed to the orb's voice, until it is over. */
  private line: { talk: string; text: string; at: number } | null = null
  /** Requests go out one after the other: an end never overtakes its start. */
  private last: Promise<unknown> = Promise.resolve()
  private closed = false
  private stream: { destroy: () => void } | null = null
  private timer: NodeJS.Timeout | null = null
  private readonly url: string

  constructor(private readonly o: LumenOptions) {
    this.url = o.url ?? LUMEN_URL
  }

  /** Stays connected to it. Not running is the usual case on most Macs: one
   *  refused connection on this machine every few seconds. Node's http and not
   *  fetch: the stream is quiet for hours, and fetch gives up after minutes. */
  follow(): void {
    if (this.closed) return
    let over = false
    const ended = (): void => {
      if (over) return
      over = true
      this.stream = null
      this.seen = ""
      this.set(OFF)
      if (!this.closed) this.timer = setTimeout(() => this.follow(), AGAIN_MS)
    }
    const req = get(`${this.url}/button`, (res) => {
      if (res.statusCode !== 200) {
        res.resume()
        req.destroy()
        return ended()
      }
      let rest = ""
      res.setEncoding("utf8")
      res.on("data", (chunk: string) => {
        const lines = (rest + chunk).split("\n")
        rest = lines.pop() ?? ""
        for (const l of lines) {
          const next = readLumen(l.trim())
          if (next) this.set(next)
          const now = readMoment(l.trim())
          if (!now) continue
          this.seen = now.text
          if (now.why && now.text) this.o.onWhy?.()
        }
      })
      res.on("close", ended)
    })
    req.on("error", ended)
    this.stream = req
  }

  close(): void {
    this.closed = true
    if (this.timer) clearTimeout(this.timer)
    this.stream?.destroy()
  }

  private set(next: LumenState): void {
    const was = this.state
    if (JSON.stringify(next) === JSON.stringify(was)) return
    this.state = next
    if (next.on !== was.on) this.o.log(`lumen: answers ${next.on ? "open there" : "stay here"}`)
    // It starts with its sound on each time.
    if (next.running && !was.running && this.muted) void this.tell("/do", { do: "mute" })
    this.o.onChange()
  }

  // --- Saying an answer ---

  /** True when an answer's drawing can be seen now: the agent may send one (#3967). */
  draws(): boolean {
    return this.state.on
  }

  /** The drawing the person plays with, as it is now, in words; "" when there is none (#3980). */
  moment(): string {
    return this.seen
  }

  /** True when the orb should say `text` now. Waits while Lumen plays an
   *  answer of its own; false when it has just said this one, or when the turn
   *  was dropped meanwhile (`live`). */
  async turn(text: string, live: () => boolean): Promise<boolean> {
    if (!this.state.on) return true
    while (this.state.playing && live()) await new Promise((r) => setTimeout(r, LOOK_MS))
    if (!live()) return false
    const heard = (await this.tell("/heard", { text }))?.heard === true
    if (heard) this.o.log("lumen: it has said this answer already")
    return live() && !heard
  }

  /** The voice of `text` started in the orb: its words run in Lumen too, with a drawing where the answer has one (#3967). */
  started(text: string, draw?: unknown): void {
    this.cut()
    if (!this.state.on) return
    this.line = { talk: randomUUID(), text, at: Date.now() }
    const line = { talk: this.line.talk, line: 0, state: "start", text, startsAt: this.line.at }
    const drawn = { ...line, draw }
    const fits = !draw || JSON.stringify(drawn).length <= LINE_MAX
    if (!fits) this.o.log("lumen: the drawing is too long, only the words show")
    void this.tell("/line", draw && fits ? drawn : line)
  }

  /** The drawing of the words being said, when it came after them. False: nothing is being said any more. */
  drawing(draw: unknown): boolean {
    if (!this.line || !draw) return false
    void this.tell("/line", { talk: this.line.talk, line: 0, state: "draw", draw })
    return true
  }

  ended(): void {
    const l = this.take()
    if (l) void this.tell("/line", { talk: l.talk, line: 0, state: "end", ms: Math.max(1, Date.now() - l.at), over: true })
  }

  /** The voice was stopped before its end. */
  cut(): void {
    const l = this.take()
    if (l) void this.tell("/line", { talk: l.talk, line: 0, state: "cut" })
  }

  private take(): { talk: string; text: string; at: number } | null {
    const l = this.line
    this.line = null
    return l
  }

  /** The person talks, or pressed stop: both voices go quiet. */
  hush(): void {
    this.cut()
    if (this.state.playing) void this.tell("/do", { do: "pause" })
  }

  // --- Its button ---

  /** The speaker is off or on: the answers it plays itself follow. */
  mute(off: boolean): void {
    this.muted = off
    if (this.state.running) void this.tell("/do", { do: off ? "mute" : "unmute" })
  }

  async open(): Promise<void> {
    // Its server may answer with no window left to show.
    const d = await this.tell("/do", { do: "window" })
    if (!(Number(d?.windows) > 0)) this.o.launch()
  }

  setOn(on: boolean): void {
    void this.tell("/settings", { on })
  }

  setOpens(opens: boolean): void {
    void this.tell("/settings", { opens })
  }

  /** One request; null when it is not running or refused. */
  private tell(path: string, body: Record<string, unknown>): Promise<Record<string, unknown> | null> {
    const send = async (): Promise<Record<string, unknown> | null> => {
      try {
        const r = await fetch(this.url + path, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(REPLY_MS),
        })
        if (!r.ok) throw new Error(`HTTP ${r.status}`)
        return ((await r.json().catch(() => ({}))) ?? {}) as Record<string, unknown>
      } catch (err) {
        this.o.log(`lumen: ${path} not taken`, err)
        return null
      }
    }
    const next = this.last.then(send)
    this.last = next
    return next
  }
}
