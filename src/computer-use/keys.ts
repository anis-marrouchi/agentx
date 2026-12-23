// Key names, modifiers and small pointer moves as the computer tool takes
// them (#3457). Written once in one spelling, so the safety checks and the
// helper read the same thing.

const MODIFIERS: Record<string, string> = {
  cmd: "cmd", command: "cmd", "⌘": "cmd",
  ctrl: "ctrl", control: "ctrl", "⌃": "ctrl",
  alt: "alt", opt: "alt", option: "alt", "⌥": "alt",
  shift: "shift", "⇧": "shift",
  fn: "fn",
}

const ALIASES: Record<string, string> = {
  esc: "escape", backspace: "delete", del: "delete", forwarddel: "forwarddelete",
  pgup: "pageup", pgdn: "pagedown",
  minus: "-", equal: "=", equals: "=", comma: ",", period: ".", dot: ".",
  slash: "/", backslash: "\\", semicolon: ";", quote: "'", backtick: "`",
  leftbracket: "[", rightbracket: "]",
  // The media row and the keypad (#3457).
  play: "playpause", pause: "playpause", next: "nexttrack", previous: "previoustrack", prev: "previoustrack",
  volumemute: "mute", unmute: "mute", ins: "insert",
}

/** "page up" → "pageup"; a lone "-" stays a key. */
const squeeze = (s: string) => {
  const t = s.trim().toLowerCase()
  return t.length > 1 ? t.replace(/[\s_-]+/g, "") : t
}

/** "cmd+shift", "⌘" or "option" as the helper's names; null when a part is
 *  not a modifier, so it is never silently left out of a press. */
export function parseModifiers(raw: string): string[] | null {
  const mods = raw.split("+").map(squeeze).filter(Boolean).map((m) => MODIFIERS[m])
  return mods.every(Boolean) ? mods : null
}

/** One key with its modifiers: "Command + Page Up" → "cmd+pageup",
 *  "cmd++" → "cmd+plus". Null when a modifier is unknown or no key is left. */
export function normalizeKeys(raw: string): string | null {
  const text = raw.trim().replace(/(^|\+)\s*\+$/, "$1plus")
  const parts = text.split("+")
  const last = squeeze(parts.pop() ?? "")
  const mods = parseModifiers(parts.join("+"))
  if (!last || !mods) return null
  const key = last.replace(/^(?:numpad|num)(?=.)/, "keypad")
  return [...mods, ALIASES[key] ?? key].join("+")
}

/** Keys to hold together (#3718), as single names, modifiers first:
 *  "w+d", "w, shift" or "cmd+a". Null when one is empty or not a key. */
export function heldKeys(raw: string): string[] | null {
  const text = raw.trim()
  // A comma between keys parts them; "," alone or "cmd+," is the key.
  const parts = /[^+\s]\s*,\s*[^\s]/.test(text) ? text.split(",") : [text]
  const keys = parts.flatMap((p) => {
    const one = normalizeKeys(p)
    // "cmd++" ends in a plus of its own, which normalizeKeys reads.
    return one ? one.split("+") : p.split("+").map((k) => normalizeKeys(k))
  })
  if (!keys.every((k): k is string => !!k)) return null
  const mod = (k: string) => parseModifiers(k)?.[0]
  return [...new Set(keys.map((k) => mod(k) ?? k))].sort((a, b) => (mod(a) ? 0 : 1) - (mod(b) ? 0 : 1))
}

/** How fast steering moves the pointer when no speed is said, in points a
 *  second (#3718). */
export const STEER = 400
const MAX_STEER = 4000

/** Steady pointer movement from words (#3718): "left", "up and right 300",
 *  "faster", "slower", "straight". `now` is the movement under way, whose
 *  speed a new direction keeps. Null when nothing is said to change. */
export function steering(text: string, now: { dx: number; dy: number } | null): { dx: number; dy: number } | null {
  const t = text.toLowerCase()
  const pace = /\bfaster\b/.test(t) ? 1.5 : /\bslower\b/.test(t) ? 1 / 1.5 : 1
  const by = nudge(t)
  if (!by && /\b(straight|still|centre|center|stop)\b/.test(t)) return { dx: 0, dy: 0 }
  if (!by && (!now || (pace === 1 && !/\d/.test(t)))) return null
  const toward = by ?? now!
  const length = Math.hypot(toward.dx, toward.dy)
  const said = /\d+/.exec(t)?.[0]
  // A number with each direction is that direction's own speed.
  const speed = by && (t.match(/\d+/g) ?? []).length > 1 ? length
    : said ? Number(said) : (now ? Math.hypot(now.dx, now.dy) : STEER) * pace
  const k = Math.min(MAX_STEER, speed) / length
  return { dx: Math.round(toward.dx * k), dy: Math.round(toward.dy * k) }
}

/** A small move, when none is said. */
export const NUDGE = 20
const MAX_NUDGE = 2000

/** "a bit left", "right 100", "up and left" as points to move by (screen
 *  points, y down). Null when no direction is named. */
export function nudge(text: string): { dx: number; dy: number } | null {
  const t = text.toLowerCase()
  const first = /\d+/.exec(t)?.[0]
  const clauses = t.split(/,|\band\b|\bthen\b/)
  // Each direction takes the number said with it, else the first one said.
  const by = (word: string) => {
    const clause = clauses.find((c) => new RegExp(`\\b${word}\\b`).test(c))
    if (clause === undefined) return 0
    return Math.min(MAX_NUDGE, Number(/\d+/.exec(clause)?.[0] ?? first ?? NUDGE))
  }
  const dx = by("right") - by("left")
  const dy = by("down") - by("up")
  return dx || dy ? { dx, dy } : null
}
