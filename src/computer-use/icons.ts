// --- Icons with no name (#3806) ---
//
// A button may be only a picture: nothing in the accessibility tree, no
// words to read off it. The Mac helper's `icons` verb then names the icons
// in the front window with a small network that runs on this Mac. It is
// asked only after the tree and the read words both gave nothing.
//
// Such a name is a guess. One sure guess, with no other like it, is acted
// on; anything less is shown to the person, never pressed.

import { words, type HelperReply } from "./act"
import { residentCall } from "./resident"
import type { Rect } from "@/voice/presence"

export interface IconGuess { name: string; confidence: number; rect: Rect }
export interface IconLook { app: string; icons: IconGuess[]; error: string | null }

/** Sure enough to press. See the scores in apps/mac-helper/icon-model/README.md. */
export const SURE = 0.8
/** Worth showing to the person, and enough to make a surer one doubtful. */
export const MAYBE = 0.5

/** What people call each icon the network knows (the names in
 *  apps/mac-helper/icon-model/classes.py). English only. A request must be
 *  made of these words alone: "delete account" is not the trash can. */
export const ICON_WORDS: Record<string, string> = {
  settings: "settings setting gear cog cogwheel preferences options",
  star: "star favorite favourite",
  heart: "heart like love favorite favourite",
  menu: "menu hamburger three lines line navigation",
  more: "more three dots dot ellipsis options menu overflow kebab",
  search: "search magnifying glass magnifier",
  globe: "globe world earth language",
  home: "home house",
  trash: "trash can bin delete remove garbage",
  edit: "edit pencil pen",
  plus: "plus add new sign",
  close: "close x cross dismiss",
  check: "check checkmark tick mark done",
  back: "back left arrow chevron previous",
  forward: "forward right arrow chevron next",
  up: "up arrow chevron",
  down: "down arrow chevron",
  refresh: "refresh reload",
  undo: "undo",
  redo: "redo",
  download: "download",
  upload: "upload",
  share: "share export",
  send: "send paper plane",
  mail: "mail email envelope",
  chat: "chat message comment speech bubble",
  phone: "phone telephone call handset",
  bell: "bell notification notifications",
  calendar: "calendar",
  clock: "clock time history",
  person: "person user profile account avatar",
  people: "people users group team",
  lock: "lock padlock",
  eye: "eye visibility",
  "eye-off": "eye crossed out off hide hidden slash",
  play: "play triangle",
  pause: "pause",
  stop: "stop",
  mic: "mic microphone",
  "mic-off": "mic microphone off mute muted crossed out slash",
  camera: "camera photo",
  video: "video camera",
  image: "image picture photo",
  volume: "volume speaker sound",
  mute: "mute muted volume speaker sound off crossed out slash",
  folder: "folder",
  file: "file document page",
  copy: "copy duplicate",
  link: "link chain",
  attach: "attach attachment paperclip clip",
  bookmark: "bookmark ribbon",
  tag: "tag label price",
  filter: "filter funnel",
  grid: "grid tiles",
  list: "list bullet bullets bulleted",
  cart: "cart shopping basket",
  card: "card credit payment",
  pin: "pin map location place marker",
  info: "info information",
  help: "help question mark",
  warning: "warning alert triangle exclamation mark",
  moon: "moon dark mode night",
  sun: "sun light mode brightness",
  sidebar: "sidebar side bar panel",
  expand: "expand maximize fullscreen full screen",
  external: "external open new window tab",
  print: "print printer",
  save: "save floppy disk",
  code: "code brackets",
  branch: "branch git source control",
  terminal: "terminal console prompt",
  cloud: "cloud",
  bolt: "bolt lightning flash",
  chart: "chart graph bar bars",
}

/** Words that say "an icon", not which one. */
const FILLER = new Set(["icon", "icons", "symbol", "logo", "with", "small", "little", "shaped"])

/** A gear drawn as a text symbol comes out as a sun, and very sure (seen on
 *  a real page, #3806). So a sun is offered for both, and never pressed. */
const MAY_BE: Record<string, string> = { sun: "settings" }

const KNOWN = Object.entries(ICON_WORDS).map(([name, w]) => [name, new Set(w.split(" "))] as const)

/** The icons a request may mean. Empty for one that names no icon the
 *  network knows, so nothing is looked at for it. */
export function iconsMeant(request: string): Set<string> {
  const want = words(request).filter((w) => !FILLER.has(w))
  if (!want.length) return new Set()
  return new Set(KNOWN.filter(([, have]) => want.every((w) => have.has(w))).map(([name]) => name))
}

const inside = (r: Rect, p: { x: number; y: number }) => p.x >= r.x && p.x <= r.x + r.width && p.y >= r.y && p.y <= r.y + r.height
const middle = (r: Rect) => ({ x: r.x + r.width / 2, y: r.y + r.height / 2 })

/** The guesses that may be what the request means, surest first. */
export function iconsFor(request: string, icons: IconGuess[]): IconGuess[] {
  const meant = iconsMeant(request)
  return icons.filter((i) => (meant.has(i.name) || meant.has(MAY_BE[i.name])) && i.confidence >= MAYBE).sort((a, b) => b.confidence - a.confidence)
}

/**
 * The one icon to act on, or the ones to ask about. Without `near`: a sure
 * guess with no other candidate anywhere. With `near`, the place the person
 * chose, a less sure guess there will do.
 */
export function chooseIcon(request: string, icons: IconGuess[], near?: Rect | null): { found: IconGuess } | { ask: IconGuess[] } {
  const maybe = iconsFor(request, icons)
  if (near) {
    const at = maybe.find((i) => inside(i.rect, middle(near)) || inside(near, middle(i.rect)))
    return at ? { found: at } : { ask: [] }
  }
  return maybe.length === 1 && maybe[0].confidence >= SURE && !MAY_BE[maybe[0].name] ? { found: maybe[0] } : { ask: maybe }
}

/** Ask the warm helper. `refuse`: apps it must not capture. */
export async function macIcons(refuse: string[], call: (argv: string[]) => Promise<HelperReply> = residentCall): Promise<IconLook> {
  const { error, out } = await call(["icons", ...(refuse.length ? ["--refuse", refuse.join(",")] : [])])
  if (error) return { app: "", icons: [], error }
  const icons = (Array.isArray(out.icons) ? out.icons : []).flatMap((i: any): IconGuess[] => {
    const rect = { x: Number(i?.x), y: Number(i?.y), width: Number(i?.width), height: Number(i?.height) }
    const confidence = Number(i?.confidence)
    return typeof i?.name === "string" && [confidence, ...Object.values(rect)].every(Number.isFinite) ? [{ name: i.name, confidence, rect }] : []
  })
  return { app: String(out.app ?? ""), icons, error: null }
}
