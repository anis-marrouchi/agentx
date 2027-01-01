// What a talk names on the screen (#3942): while the voice says "open the
// Skills menu", the Skills menu is marked in the front window, and the orb goes
// beside it. No model: the line's words are compared with the names the
// accessibility tree gives, on this machine, and nothing read is kept or logged.
//
// A wrong mark is worse than none, so a name must be said as whole words, and a
// short common word ("open", "file") must be said as a name: with a capital, or
// next to a word like "button". Two different things of that name: no mark.

import type { Annotator } from "./annotate"
import type { RawElement } from "./candidates"
import { isPrivateBrowserWindow } from "./screen-context"
import type { Rect } from "@/voice/presence"

const CONTROL = /^AX(Button|MenuItem|MenuBarItem|MenuButton|TextField|TextArea|CheckBox|RadioButton|PopUpButton|Link|Tab(?!le)|ComboBox|SearchField|Slider|Disclosure)/
const TEXT = /^AX(StaticText|Heading|Row|Cell|Image|Group)/
/** The word before or after a name that says it is a thing on the screen. */
const KIND = "button|menu|tab|field|box|link|icon|panel|page|section|list|column|row|switch|checkbox|option|sidebar|toolbar|window|heading"
const MAX_NAME = 60
/** A larger part of the window than this is a pane, not a thing. */
const MAX_PART = 0.4
/** The orb's own window shows the very words that are said. */
const ORB_WINDOW = "AgentX orb"

const escaped = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
const flat = (s: string): string => s.replace(/[’‘]/g, "'").replace(/\s+/g, " ").trim()

/** Where in the line the name is said as a name, or -1. */
export function saidAt(line: string, name: string): number {
  const label = flat(name).replace(/[….:]+$/, "")
  if (label.length < 3 || label.length > MAX_NAME || !/\p{L}/u.test(label)) return -1
  const words = escaped(label)
  const edge = (re: string, flags: string): number => line.search(new RegExp(`(?<![\\p{L}\\p{N}])${re}(?![\\p{L}\\p{N}])`, flags))
  if (/\s/.test(label)) return edge(words, "iu")
  const named = edge(`(?:${words}["']?\\s+(?:${KIND})|(?:${KIND})\\s+["']?${words})`, "iu")
  if (named >= 0) return named
  // A capital in the middle of a sentence; at its start every word has one.
  if (!/^\p{Lu}/u.test(label)) return -1
  return line.search(new RegExp(`(?<=[\\p{L}\\p{N},;]["']?\\s+["']?)${words}(?![\\p{L}\\p{N}])`, "u"))
}

const rectOf = (e: RawElement): Rect => ({ x: e.x, y: e.y, width: e.width, height: e.height })
const same = (a: Rect, b: Rect): boolean => {
  const across = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)
  const down = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y)
  return across > 0 && down > 0
}

/** The box of the one thing the line names; null: none, or more than one it could be. */
export function findSaid(line: string, elements: RawElement[]): Rect | null {
  const said = flat(line)
  const win = elements.find((e) => e.role === "AXWindow")
  if (win?.label === ORB_WINDOW) return null
  const most = win && win.width > 0 && win.height > 0 ? win.width * win.height * MAX_PART : Infinity
  const hits = elements
    .filter((e) => (CONTROL.test(e.role) || TEXT.test(e.role)) && e.width >= 4 && e.height >= 4 && e.width * e.height <= most)
    .map((e) => ({ e, name: flat(e.label || (e.role === "AXStaticText" ? (e.value ?? "") : "")) }))
    .filter(({ name }) => name && name.length < said.length + 1)
    .map((h) => ({ ...h, at: saidAt(said, h.name), control: CONTROL.test(h.e.role) }))
    .filter((h) => h.at >= 0)
  if (!hits.length) return null
  // The longest name is the one meant ("Save as" over "Save"), then a control over a text.
  const long = Math.max(...hits.map((h) => h.name.length))
  const named = hits.filter((h) => h.name.length === long)
  const best = named.some((h) => h.control) ? named.filter((h) => h.control) : named
  // A control and the text inside it are one thing; two places are not.
  const first = rectOf(best[0].e)
  return best.every((h) => same(first, rectOf(h.e))) ? first : null
}

const MARK = "orb-side"
/** The mark goes with its line; this only ends one whose end was never told. */
const MARK_SECONDS = 12
/** A thing an agent pointed at is still what it talks about for this long. */
const POINTED_MS = 10_000

export interface SaidThingDeps {
  /** The front app's name when its window may be read; null for a private one. Asked before any read. */
  mayRead: () => Promise<string | null>
  read: () => Promise<{ app: string; window: string | null; elements: RawElement[] }>
  marks: () => Annotator | undefined
  log: (message: string) => void
  now?: () => number
}

export class SaidThing {
  private looks = 0 // a late look for an older line draws nothing
  private marked = false
  private last: { rect: Rect; at: number } | null = null

  constructor(private readonly d: SaidThingDeps) {}

  private now = (): number => (this.d.now ?? Date.now)()

  /** An agent's pointer went to this: it has its own highlight, so no second mark. */
  pointed(rect: Rect): void {
    this.last = { rect, at: this.now() }
    this.looks++
    this.clear()
  }

  /** What an agent has just pointed at, or null. */
  pointedNow(): Rect | null {
    return this.last && this.now() - this.last.at < POINTED_MS ? this.last.rect : null
  }

  /** Marks what the line names and returns its box; "" or nothing found: no mark. */
  async show(line: string): Promise<Rect | null> {
    const look = ++this.looks
    const pointed = line ? this.pointedNow() : null
    const rect = pointed ?? (line.trim() ? await this.find(line) : null)
    if (look !== this.looks) return null
    if (!rect || pointed) this.clear()
    else this.draw(rect)
    return rect
  }

  private async find(line: string): Promise<Rect | null> {
    try {
      const app = await this.d.mayRead()
      if (!app) return null
      const seen = await this.d.read()
      // Another app came to the front in between: that one was not checked.
      // mayRead looks past AgentX itself, whose own window may be explained too.
      if (seen.app !== app && seen.app !== "AgentX") return null
      if (seen.window === ORB_WINDOW || isPrivateBrowserWindow(seen.app, seen.window)) return null
      return findSaid(line, seen.elements)
    } catch (err) {
      this.d.log(`orb: could not look for what the talk names: ${err instanceof Error ? err.message : String(err)}`)
      return null
    }
  }

  private draw(rect: Rect): void {
    this.marked = true
    this.d.marks()
      ?.draw([{ kind: "focus", id: MARK, group: MARK, rect, style: { seconds: MARK_SECONDS } }])
      .then((r) => { if ("error" in r) this.d.log(`orb: the mark was not drawn: ${r.error}`) })
      .catch((err: unknown) => this.d.log(`orb: the mark was not drawn: ${String(err)}`))
  }

  private clear(): void {
    if (!this.marked) return
    this.marked = false
    this.d.marks()?.clear(MARK)
  }
}
