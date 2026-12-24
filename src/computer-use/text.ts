// Zoom and text selection on the front app (#3416).
//
// Zoom clicks the app's own View menu item (Zoom In, Zoom Out, Actual
// Size: Chrome, Notes and TextEdit all name them so) and falls back to the
// common keys when the app has none. Selecting reads the words off the
// window, double-clicks the first word and extends by words with
// shift+option+right, then reads the selection back through accessibility:
// nothing is changed unless the read-back is the words asked for.

import { execFile } from "child_process"
import { wordsOf } from "@/computer-use/act"
import { HELPER } from "@/computer-use/screen"

export const ZOOMS = ["in", "out", "reset"] as const
export type Zoom = (typeof ZOOMS)[number]

/** "bigger", "zoom out", "actual size" as a zoom, else null. */
export function parseZoom(v: unknown): Zoom | null {
  const t = String(v ?? "").toLowerCase().trim()
  if (/^(in|zoom in|bigger|larger|enlarge|\+)$/.test(t)) return "in"
  if (/^(out|zoom out|smaller|shrink|-)$/.test(t)) return "out"
  if (/^(reset|actual( size)?|normal|default|100%?|0)$/.test(t)) return "reset"
  return null
}

/** The View menu items each zoom clicks, first found wins. */
export const ZOOM_MENU: Record<Zoom, string[]> = {
  in: ["Zoom In", "Bigger", "Increase Zoom"],
  out: ["Zoom Out", "Smaller", "Decrease Zoom"],
  reset: ["Actual Size", "Reset Zoom", "Zoom to Actual Size", "Default Size"],
}
/** The keys pressed when the app has no such menu item. */
export const ZOOM_KEYS: Record<Zoom, string> = { in: "cmd+=", out: "cmd+-", reset: "cmd+0" }

/** Most zoom steps in one call. */
export const MAX_ZOOM_STEPS = 5

/** The words of a selection, for comparing a read-back with the ask:
 *  case, spacing and edge punctuation do not count. */
export function sameWords(a: string, b: string): boolean {
  const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "")
  return norm(a) !== "" && norm(a) === norm(b)
}

/** Text as a field may show it back: case, spacing, curly quotes and a
 *  phone number's own punctuation do not count; a decimal point does. */
const asTyped = (s: string, points: boolean) =>
  s.toLowerCase().replace(points ? /(?<!\d)\.|\.(?!\d)|[^\p{L}\p{N}.]/gu : /[^\p{L}\p{N}]/gu, "")

/** Did an edit land (#3612 case 5)? `words` counted in the field before and
 *  after: typed words must be there once more, deleted ones once less.
 *  Null when that cannot be told: a field that cannot be read or reads as
 *  empty (web editors keep their text elsewhere), words with no letters,
 *  or words that were there already. */
export function editLanded(words: string, before: string | null, after: string | null, gone = false): boolean | null {
  const points = /\d\.\d/.test(words)
  const want = asTyped(words, points)
  if (!want || after === null) return null
  const count = (s: string) => asTyped(s, points).split(want).length - 1
  const n = count(after)
  if (gone) return n === 0 ? true : before === null ? null : n < count(before)
  if (n === 0) return after.trim() ? false : null
  return before !== null && n > count(before) ? true : null
}

/** Where to double-click to select the first word of `words` inside an
 *  OCR line (`label` over `rect`), and how many words to extend by. */
export function firstWordAim(label: string, rect: { x: number; y: number; width: number; height: number }, words: string):
  { rect: { x: number; y: number; width: number; height: number }; first: string; extend: number } {
  const want = wordsOf(label, words)
  const at = Math.max(0, label.toLowerCase().indexOf(want.toLowerCase()))
  const list = want.trim().split(/\s+/)
  const first = list[0] ?? want
  const per = label.length ? rect.width / label.length : 0
  return {
    rect: { x: rect.x + at * per, y: rect.y, width: Math.max(2, first.length * per), height: rect.height },
    first,
    extend: Math.max(0, list.length - 1),
  }
}

/** What an accessibility hit test finds at a point: its role and name,
 *  the app that owns it, and "role name" of its parents, nearest first. */
export interface Hit { role: string; label: string; app: string; ancestors: string[] }

/** Roles that hold words to select. */
const TEXT_ROLES = new Set(["AXStaticText", "AXTextArea", "AXTextField", "AXGroup", "AXWebArea"])
/** Controls a double-click presses or follows, anywhere. */
const PRESSED = new Set(["AXButton", "AXLink", "AXMenuItem", "AXMenuButton", "AXPopUpButton", "AXCheckBox",
  "AXRadioButton", "AXDisclosureTriangle", "AXImage", "AXSlider", "AXIncrementor", "AXDockItem", "AXMenuBarItem"])
/** Rows and icon views a double-click opens (Finder, file pickers);
 *  inside a web page they are only a table's layout. */
const OPENED = new Set(["AXRow", "AXCell", "AXOutline", "AXList", "AXBrowser"])

/** Why a double-click at the hit would do more than select words, else
 *  null (#3416 review): a button is pressed, a link followed, a file
 *  opened. Parents are walked up to the document the text sits in. */
export function notText(hit: Hit | null): string | null {
  if (!hit) return "nothing could be read at that point"
  if (hit.app === "Finder") return "Finder shows files, and a double-click opens them"
  if (!TEXT_ROLES.has(hit.role)) return `it is a ${hit.role}, not text`
  const chain = [hit.role, ...hit.ancestors.map((a) => a.split(" ")[0] ?? "")]
  const onPage = chain.includes("AXWebArea")
  for (const role of chain) {
    if (role === "AXTextArea" || role === "AXWebArea") return null
    if (PRESSED.has(role) || (!onPage && OPENED.has(role))) return `it is inside a ${role}`
  }
  return null
}

/** The helper's accessibility hit test at a point; null when it fails. */
export function macHitTest(p: { x: number; y: number }, helper = HELPER): Promise<Hit | null> {
  return new Promise((resolve) => {
    execFile(helper, ["hittest", "--x", String(Math.round(p.x)), "--y", String(Math.round(p.y))], { timeout: 3_000 }, (err, stdout) => {
      if (err) return resolve(null)
      try {
        const h = JSON.parse(String(stdout)) as Partial<Hit>
        resolve(typeof h.role === "string"
          ? { role: h.role, label: String(h.label ?? ""), app: String(h.app ?? ""), ancestors: Array.isArray(h.ancestors) ? h.ancestors.map(String) : [] }
          : null)
      } catch { resolve(null) }
    })
  })
}

// --- macOS: System Events through osascript ---

function jxa(script: string, args: string[], timeout = 5_000): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile("osascript", ["-l", "JavaScript", "-e", script, ...args], { timeout }, (err, stdout, stderr) => {
      if (err) reject(new Error(String(stderr || err.message).trim().replace(/^.*execution error: /, "")))
      else resolve(String(stdout).trim())
    })
  })
}

const ZOOM_JS = `
function run(argv) {
  const names = JSON.parse(argv[0])
  const se = Application('System Events')
  const p = se.processes.whose({ frontmost: true })[0]
  const bar = p.menuBars[0].menuBarItems
  // View first, where browsers and editors keep zoom; then every menu.
  const order = []
  for (let i = 0; i < bar.length; i++) if (bar[i].name() === 'View') order.unshift(i); else order.push(i)
  for (const i of order) {
    let items
    try { items = bar[i].menus[0].menuItems } catch (e) { continue }
    const all = items.name()
    for (const n of names) {
      const k = all.indexOf(n)
      if (k >= 0 && items[k].enabled()) { items[k].click(); return JSON.stringify({ via: bar[i].name() + ' > ' + n }) }
    }
  }
  return JSON.stringify({ via: null })
}`

/** Click the front app's zoom menu item; `via` null when it has none. */
export async function macZoom(zoom: Zoom): Promise<{ via: string | null; error?: string }> {
  try {
    return JSON.parse(await jxa(ZOOM_JS, [JSON.stringify(ZOOM_MENU[zoom])])) as { via: string | null }
  } catch (e) {
    return { via: null, error: String((e as Error).message) }
  }
}

const SELECTED_JS = `
function run() {
  const p = Application('System Events').processes.whose({ frontmost: true })[0]
  const f = p.attributes.byName('AXFocusedUIElement').value()
  let text = null, role = ''
  try { role = f.role() } catch (e) {}
  try { text = f.attributes.byName('AXSelectedText').value() } catch (e) {}
  return JSON.stringify({ text: typeof text === 'string' ? text : null, role })
}`

/** The selected text of the focused element, as accessibility reports it. */
export async function macSelectedText(): Promise<{ text: string | null; role: string }> {
  try {
    return JSON.parse(await jxa(SELECTED_JS, [])) as { text: string | null; role: string }
  } catch {
    return { text: null, role: "" }
  }
}

// A password field is never read: its subrole says so before its value is asked.
const FIELD_JS = `
function run() {
  const p = Application('System Events').processes.whose({ frontmost: true })[0]
  const f = p.attributes.byName('AXFocusedUIElement').value()
  let subrole = '', text = null
  try { subrole = f.subrole() } catch (e) {}
  if (subrole === 'AXSecureTextField') return JSON.stringify({ text: null })
  try { text = f.attributes.byName('AXValue').value() } catch (e) {}
  return JSON.stringify({ text: typeof text === 'string' ? text : null })
}`

/** All the text of the focused field; null when it cannot be read or is
 *  a password (#3612). */
export async function macFieldText(): Promise<string | null> {
  try {
    return (JSON.parse(await jxa(FIELD_JS, [])) as { text: string | null }).text
  } catch {
    return null
  }
}
