// Scroll, open and find-by-words: the computer-use steps that lessons, the
// agentx_computer tool and `agentx point` share (#2955). The helper's own
// verbs do the work; this file decides what may be asked of them.

import { AsyncLocalStorage } from "async_hooks"
import { execFile, type ChildProcess } from "child_process"
import { existsSync, realpathSync, rmSync, statSync } from "fs"
import { homedir } from "os"
import { extname, resolve } from "path"
import { promisify } from "util"
import { captureShot } from "./capture"
import { dialogIn } from "./candidates"
import { DEFAULT_SCREEN, type ScreenSettings } from "./capture-settings"
import { HELPER, readScreen, rectFor } from "./screen"
import { wheelTurned } from "./wheel"
import { browserOpener } from "../utils/open-browser"

const run = promisify(execFile)

/** Run a helper verb; the helper answers JSON even when it refuses.
 *  Null when it worked, else why not. */
export async function helperVerb(argv: string[], helper = HELPER): Promise<string | null> {
  return (await helperCall(argv, helper)).error
}

/** What the helper said back: its error, else its whole reply. */
export interface HelperReply { error: string | null; out: Record<string, unknown> }

/** The field a `type` went into, as the helper names it. A helper from
 *  before #3880 names none and did not check it is the one meant. */
export const typedField = (r: HelperReply): { field?: string; unchecked?: true } =>
  r.error ? {} : typeof r.out.field === "string" ? { field: r.out.field } : { unchecked: true }

/** Verbs that keep a key or button down for seconds in a process of their
 *  own: a stop ends that process (#3718). */
const LONG = new Set(["hold", "keys", "bgkeys", "drag"])
const longRuns = new Map<ChildProcess, Promise<unknown>>()

/** The daemon's timed run a helper call belongs to: once stopped, its hold
 *  or drag does not start, even when a glide or a check came first. */
export const runScope = new AsyncLocalStorage<{ stopped?: boolean }>()
export const STOPPED = "stopped: everything held was let go"

/** End every timed hold, key burst and drag now. Resolves once they are
 *  gone, so what they had down can be let go with nothing pressed after. */
export async function stopHelperRuns(): Promise<void> {
  const over = [...longRuns].map(([child, done]) => { child.kill("SIGKILL"); return done })
  await Promise.all(over)
}

export async function helperCall(argv: string[], helper = HELPER): Promise<HelperReply> {
  const long = LONG.has(argv[0] ?? "")
  if (long && runScope.getStore()?.stopped) return { error: STOPPED, out: {} }
  try {
    const started = run(helper, argv, { maxBuffer: 8 * 1024 * 1024 })
    if (long) {
      const { child } = started
      longRuns.set(child, started.catch(() => {}).then(() => longRuns.delete(child)))
    }
    const { stdout } = await started
    const parsed = JSON.parse(stdout || "{}")
    return { error: parsed.ok === false ? String(parsed.error ?? "refused") : null, out: parsed }
  } catch (e: any) {
    try { return { error: String(JSON.parse(e?.stdout || "{}").error ?? e?.message), out: {} } } catch { return { error: e?.message ?? "failed", out: {} } }
  }
}

// --- Scroll ---

/** Pixels per spoken "line": about one line of body text. */
export const LINE_PX = 40
const MAX_LINES = 50
/** "To the top" or "bottom": far past the end of any page. */
export const EDGE_LINES = 1000

export type ScrollDirection = "up" | "down" | "left" | "right"

/** "down", "down 5", "up 3 lines", "page down", "a little down", "to
 *  the top", "bottom" → the helper's wheel
 *  deltas (negative dy scrolls down). Null when it names no direction. */
export function scrollDelta(text: string): { dx: number; dy: number; lines: number; direction: ScrollDirection } | null {
  const said = text.toLowerCase()
  // "To the top" and "to the bottom" go all the way (#3457).
  const edge = /\b(top|bottom)\b/.exec(said)?.[1]
  const direction = (/\b(up|down|left|right)\b/.exec(said)?.[1] ?? (edge === "top" ? "up" : edge ? "down" : null)) as ScrollDirection | null
  if (!direction) return null
  const n = Number.parseInt(/\d+/.exec(said)?.[0] ?? "", 10)
  // A page is about 15 lines of a browser window; "a little" is 2.
  const lines = edge ? EDGE_LINES : Math.min(MAX_LINES, Math.max(1, Number.isFinite(n) ? n
    : /\bpage\b/.test(said) ? 15 : /\b(little|bit|slightly|tad)\b/.test(said) ? 2 : 5))
  const px = lines * LINE_PX
  return {
    lines, direction,
    dx: direction === "left" ? px : direction === "right" ? -px : 0,
    dy: direction === "up" ? px : direction === "down" ? -px : 0,
  }
}

/** Scroll where the cursor is, `text` as for scrollDelta. `quiet` drops
 *  the helper's "Scrolling" chip, which would itself count as a change. */
export async function helperScroll(text: string, helper = HELPER, quiet = false): Promise<string | null> {
  const argv = scrollArgv(text, quiet)
  return typeof argv === "string" ? argv : helperVerb(argv, helper)
}

/** The helper's scroll line for `text`, else why there is none. */
export function scrollArgv(text: string, quiet = false): string[] | string {
  const d = scrollDelta(text)
  if (!d) return `no direction in "${text}": say up, down, left or right`
  return ["scroll", "--dx", String(d.dx), "--dy", String(d.dy), ...(quiet ? ["--quiet"] : [])]
}

/** How long a scroll has to show on screen before it counts as not done. */
export const SCROLL_CHECK_MS = 1_200

const nothingMoved = (text: string) => `scrolled ${text}, but nothing moved there: the page may be at its end, or that part does not scroll`

/** A spoken scroll of the front window (#3633): the warm helper finds the
 *  window, turns the wheel and answers at its first movement, with no
 *  capture process. Same check and same second try lower down as
 *  scrollChecked, which `older` runs when the helper cannot do this. */
export async function scrollFront(
  text: string,
  call: (argv: string[]) => Promise<HelperReply>,
  older: () => Promise<string | null>,
): Promise<string | null> {
  const d = scrollDelta(text)
  if (!d) return `no direction in "${text}": say up, down, left or right`
  const argv = ["glide", "--dx", String(d.dx), "--dy", String(d.dy), "--settle", String(SCROLL_CHECK_MS / 1000)]
  let r = await call(argv)
  // It refuses before the wheel turns, so the older way does not scroll twice.
  // No answer at all is another matter: the wheel may have turned.
  if (r.error && r.out.ok !== false && !SCROLL_NOT_TRIED.test(r.error)) return r.error
  if (r.error) return older()
  wheelTurned()
  if (r.out.changed === false) {
    r = await call([...argv, "--lower"])
    if (r.error) return r.error
  }
  return r.out.changed === false ? nothingMoved(text) : null
}
/** resident.ts's answer for a helper without the verb. */
const SCROLL_NOT_TRIED = /does not have that verb/

/**
 * Scroll over `rect`, or over the middle of the front window when none is
 * given, and check the content moved (#3410). The wheel goes to whatever
 * is under the mouse, so a bare "down 5" used to land on the orb or
 * another window and still report "Scrolled". Null when it moved (or
 * could not be watched: no Screen Recording, an old helper), else why not.
 */
export async function scrollChecked(
  text: string,
  rect: Box | null,
  deps: {
    /** Move the mouse over the box and turn the wheel. */
    act: (text: string, rect: Box | null) => Promise<string | null>
    capture?: typeof captureShot
    settings?: ScreenSettings
  },
): Promise<string | null> {
  if (!scrollDelta(text)) return `no direction in "${text}": say up, down, left or right`
  // The wheel turned when the act came back without an error: the voice
  // timings lines hear it (#3410).
  const act = async (t: string, r: Box | null): Promise<string | null> => {
    const err = await deps.act(t, r)
    if (!err) wheelTurned()
    return err
  }
  const capture = deps.capture ?? captureShot
  const settings = deps.settings ?? DEFAULT_SCREEN
  const usable = (b: Box | null | undefined): Box | null => b && b.width > 0 && b.height > 0 ? b : null
  // The front window, from a screenshot: only for a helper from before
  // the watch said where it looks (#3457).
  const frontWindow = async (): Promise<Box | null> => {
    try {
      const shot = await capture({ kind: "window" }, {}, { settings, maxPixels: 10_000 })
      rmSync(shot.path, { force: true })
      return usable(shot.region)
    } catch { return null }
  }
  // Arm a watch on `watched` (the front window when null), turn the wheel
  // over `aim` (the watched region when null), take the first frame that
  // differs. One process finds the window and watches it: a screenshot
  // first cost 85–100 ms before the wheel turned (#3457). `moved` is false
  // only when the watch ran and saw nothing move.
  const turn = async (watched: Box | null, aim: Box | null): Promise<{ err: string | null; moved: boolean; box: Box | null }> => {
    let arm!: (seen: Box | undefined) => void
    const armed = new Promise<Box | undefined>((r) => { arm = r })
    const watch = capture(watched ? { kind: "rect", ...watched } : { kind: "window" }, { untilChanged: true, onArmed: (seen) => arm(seen) }, {
      settings: { ...settings, timeoutMs: SCROLL_CHECK_MS }, maxPixels: 40_000,
    })
    watch.catch(() => undefined)
    // null: the watch failed before arming (no window, no Screen Recording).
    const seen = await Promise.race([armed, watch.then(() => null, () => null)])
    const box = watched ?? (seen === null ? null : usable(seen) ?? await frontWindow())
    // Not watchable: scroll where the mouse is, as before.
    if (!box) return { err: await act(text, null), moved: true, box: null }
    const err = await act(text, aim ?? box)
    const shot = await watch.catch(() => null)
    if (shot) rmSync(shot.path, { force: true })
    return { err, moved: shot?.changed !== false, box }
  }
  let r = await turn(rect, null)
  // Aimed by us, not by the caller: the middle may be something that does
  // not scroll (a picture, a video), with the page below it. Try once more
  // lower down in the same middle column. Never the left side: that is the
  // sidebar in a two-pane window (Settings, Mail), and a page already at
  // its end would then scroll the sidebar and report success (#3407).
  if (!r.err && !r.moved && !rect && r.box) {
    const box = r.box
    r = await turn(box, { x: box.x + box.width / 4, y: box.y + box.height * 0.6, width: box.width / 2, height: box.height * 0.3 })
  }
  if (r.err) return r.err
  if (!r.moved) return nothingMoved(text)
  return null
}

// --- Settle ---

/** A browser needs a moment to start drawing what `open` asked for. */
export const SETTLE_FLOOR_MS = 500
/** How long the screen stays still after a scroll. A scroll is done when the
 *  page was seen moving, so there is no start to wait for (#3894): measured
 *  as safe as the floor and 400 ms, which 400 ms alone is not
 *  (bench/screen-settle.ts). */
export const MOVED_STILL_MS = 600
/** Never wait longer than this for the screen to stop changing. */
export const SETTLE_TIMEOUT_MS = 3_000

/**
 * Wait until the screen stops changing (#3407), so the next read sees
 * where things are now. At least SETTLE_FLOOR_MS after the change, then
 * until two samples in a row agree, at most SETTLE_TIMEOUT_MS. The whole
 * screen, not the front window: a window switch moves the front window
 * itself. `moved`: the change was already seen on screen (a scroll), so the
 * watch starts at once, and the floor is kept only when it cannot watch.
 * Null when it cannot be watched (no Screen Recording permission, an old
 * helper): the read then goes ahead, as before.
 */
export async function settleScreen(
  sinceMs: number,
  settings: ScreenSettings = DEFAULT_SCREEN,
  deps: { capture?: typeof captureShot; sleep?: (ms: number) => Promise<void> } = {},
  moved = false,
): Promise<{ stable: boolean } | null> {
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const floor = async () => { if (sinceMs < SETTLE_FLOOR_MS) await sleep(SETTLE_FLOOR_MS - sinceMs) }
  if (!moved) await floor()
  try {
    const shot = await (deps.capture ?? captureShot)({ kind: "screen" }, { untilStable: true }, {
      settings: {
        ...settings, timeoutMs: Math.min(settings.timeoutMs, SETTLE_TIMEOUT_MS),
        ...(moved ? { stableMs: Math.max(settings.stableMs, MOVED_STILL_MS) } : {}),
      },
      maxPixels: 20_000,
    })
    rmSync(shot.path, { force: true })
    return { stable: shot.stable !== false }
  } catch {
    if (moved) await floor()
    return null
  }
}

// --- Open ---

/** What opening runs instead of showing: apps, installers, scripts. */
const RUNS = new Set([
  ".app", ".command", ".sh", ".bash", ".zsh", ".tool", ".pkg", ".mpkg", ".dmg", ".scpt", ".applescript",
  ".workflow", ".terminal", ".jar", ".exe", ".bat", ".ps1", ".py", ".rb", ".pl", ".js", ".mjs", ".prefpane", ".mobileconfig",
  // Redirect elsewhere or install into the system.
  ".webloc", ".inetloc", ".fileloc", ".url", ".desktop", ".saver", ".bundle", ".qlgenerator", ".kext", ".systemextension", ".plugin",
])

/** Longest link opened. A compose link with a whole message in it fits;
 *  past this, web servers refuse the address (#3880). */
export const MAX_LINK = 8192
const tooLong = (n: number): OpenTarget => ({ error: `the link is ${n} characters long and at most ${MAX_LINK} open, so nothing was opened; make it shorter` })

export type OpenTarget = { kind: "url"; value: string } | { kind: "path"; value: string } | { error: string }

/** A web address or a file or folder to show. Only http(s) addresses
 *  (a bare "github.com" counts) and paths that exist; never something
 *  that runs (an app, a script, an installer) or another URL scheme. */
export function openTarget(raw: string, home = homedir()): OpenTarget {
  const t = raw.trim()
  if (!t) return { error: "nothing to open" }
  if (t.length > MAX_LINK) return tooLong(t.length)
  if (/^https?:\/\//i.test(t)) {
    try {
      // Encoding makes it longer: what is opened is what counts.
      const value = new URL(t).toString()
      return value.length > MAX_LINK ? tooLong(value.length) : { kind: "url", value }
    } catch { return { error: `"${t}" is not a web address` } }
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(t) && !/^[a-z]:\\/i.test(t)) return { error: `only web addresses and files open; "${t.split(":")[0]}:" links do not` }
  if (t.startsWith("/") || t.startsWith("~")) {
    const given = resolve(t.startsWith("~") ? home + t.slice(1) : t)
    if (!existsSync(given)) return { error: `${given} does not exist` }
    // Judge what a link points at: `open` follows it.
    const path = realpathSync(given)
    const ext = extname(path.replace(/\/+$/, "")).toLowerCase()
    if (RUNS.has(ext)) return { error: `${given} would run something (${ext}), so it is not opened; open its folder to see it` }
    const st = statSync(path)
    if (st.isFile() && (st.mode & 0o111) && !ext) return { error: `${given} is a program; it is not run` }
    // Any bundle (app, plugin, installer) whatever its name.
    if (st.isDirectory() && existsSync(`${path}/Contents/Info.plist`)) return { error: `${given} is an app or bundle; it is not opened` }
    return { kind: "path", value: path }
  }
  // "github.com", "github.com/anis-marrouchi/agentx"
  if (/^[\w-]+(\.[\w-]+)+(:\d+)?(\/\S*)?$/.test(t)) return { kind: "url", value: new URL(`https://${t}`).toString() }
  return { error: `"${t}" is neither a web address nor a file path` }
}

/** Open a web address in the default browser, or a file or folder in the
 *  app that shows it. */
export async function openOnScreen(raw: string, platform = process.platform): Promise<{ opened: string | null; error: string | null }> {
  const target = openTarget(raw)
  if ("error" in target) return { opened: null, error: target.error }
  // "start" is a cmd built-in, not a program execFile can run.
  const cmd = platform === "win32" ? "explorer" : browserOpener(platform)
  try {
    await run(cmd, [target.value], { timeout: 5_000 })
    return { opened: target.value, error: null }
  } catch (e: any) {
    // explorer exits 1 even when it worked.
    if (platform === "win32") return { opened: target.value, error: null }
    return { opened: null, error: String(e?.stderr || e?.message || "open failed").trim() }
  }
}

// --- Find by words ---

const STOP = new Set(["the", "a", "an", "to", "on", "in", "of", "for", "me", "my", "it", "this", "that", "button", "link", "field", "click", "press", "point", "show", "highlight", "where", "is", "find", "at", "please"])

/** A request's own words, without "the", "button", "click" and the like. */
export const words = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").split(/[^\p{L}\p{N}]+/u).filter((w) => w && !STOP.has(w))

/**
 * The control a request names, by its words, when no decision seat is
 * there to choose (#2955: `agentx point` failed with ui-element off). An
 * exact label wins, then the most request words found in the label.
 * Null when nothing shares a word with the request.
 */
export function matchByLabel<C extends { id: number; label: string; shown?: string }>(request: string, candidates: C[]): C | null {
  return rankByLabel(request, candidates)[0]?.c ?? null
}

/** Every control sharing a word with the request, best first (the first
 *  of equal scores first, as matchByLabel picks). */
export function rankByLabel<C extends { id: number; label: string; shown?: string }>(request: string, candidates: C[]): { c: C; score: number }[] {
  const want = words(request)
  if (!want.length) return []
  const phrase = want.join(" ")
  const ranked: { c: C; score: number }[] = []
  for (const c of candidates) {
    const label = words(c.shown ?? c.label).join(" ")
    if (!label) continue
    const own = words(c.label).join(" ")
    let score = own === phrase || label === phrase ? 100 : 0
    if (!score) {
      const have = new Set(label.split(" "))
      const hits = want.filter((w) => have.has(w)).length
      if (!hits) continue
      // Most of the request found, and little else in the label.
      score = hits * 10 - Math.max(0, have.size - hits) + (label.includes(phrase) ? 5 : 0)
    }
    ranked.push({ c, score })
  }
  // Stable: equal scores keep the screen's order.
  return ranked.sort((a, b) => b.score - a.score)
}

type Boxed = { id: number; label: string; shown?: string; rect: { x: number; y: number; width: number; height: number } | null }

const mid = (r: { x: number; y: number; width: number; height: number }) => ({ x: r.x + r.width / 2, y: r.y + r.height / 2 })
const holds = (r: { x: number; y: number; width: number; height: number }, p: { x: number; y: number }) =>
  p.x >= r.x && p.x <= r.x + r.width && p.y >= r.y && p.y <= r.y + r.height
type Box = { x: number; y: number; width: number; height: number }
/** Points a given rect may be off and still mean the control beside it. */
const NEAR_SLACK = 20
const touches = (a: Box, b: Box, slack: number) =>
  a.x <= b.x + b.width + slack && b.x <= a.x + a.width + slack &&
  a.y <= b.y + b.height + slack && b.y <= a.y + a.height + slack

/**
 * The one control a click or a typing means, checked before it is
 * pressed (Freefall's "verify the target", #3410). A timeline shows
 * "See more", "Reply" or "4h" on every post: the first of several equal
 * matches is a guess, and pressing a guess clicks the wrong post. So:
 * - with `near` (a rect from a look), the match at that place;
 * - else the best match when nothing else matches as well somewhere else;
 * - else `ambiguous`, the equal matches, so the caller asks for a rect.
 * Two readings of one control (the tree and the words read off the
 * window) overlap, so they count once.
 */
export function pickTarget<C extends Boxed>(request: string, candidates: C[], near?: { x: number; y: number; width: number; height: number } | null):
  { found: C } | { ambiguous: C[] } | null {
  const ranked = rankByLabel(request, candidates.filter((c) => c.rect))
  if (!ranked.length) return null
  if (near) {
    const p = mid(near)
    // At the place given: the best match there, else the nearest of the
    // best when it still touches that place (a look a moment old may be a
    // few points off). One far away is another control: none (#3410).
    const at = ranked.find((r) => holds(r.c.rect!, p))
    if (at) return { found: at.c }
    const top = ranked.filter((r) => r.score === ranked[0].score)
    const dist = (c: C) => Math.hypot(mid(c.rect!).x - p.x, mid(c.rect!).y - p.y)
    const nearest = top.reduce((a, b) => (dist(b.c) < dist(a.c) ? b : a)).c
    return touches(nearest.rect!, near, NEAR_SLACK) ? { found: nearest } : null
  }
  const best = ranked[0].c
  const same = (a: C, b: C) => holds(a.rect!, mid(b.rect!)) || holds(b.rect!, mid(a.rect!))
  const others: C[] = []
  for (const r of ranked) {
    if (r.score < ranked[0].score) break
    if (!same(best, r.c) && !others.some((o) => same(o, r.c))) others.push(r.c)
  }
  return others.length ? { ambiguous: [best, ...others] } : { found: best }
}

/**
 * A line read off the screen, cut down to the words the request names
 * (#3407): OCR reads a tab's icon as a letter ("E Files changed") or runs
 * a count into the label, and the centre of the whole line is not the
 * centre of the words. Width is shared out by characters, which is close
 * enough for one line. The rect is unchanged when the words are not found
 * in order, or are the whole line.
 */
export function narrowToWords<R extends { x: number; y: number; width: number; height: number }>(label: string, rect: R, request: string, boxes?: WordBox[]): R {
  // The words' own boxes, when OCR gave them (#3475): exact on any font.
  const placed = boxes?.length ? wordPlaces(request, boxes)[0] : undefined
  if (placed) return { ...rect, ...placed }
  const span = wordSpan(label, request)
  if (!span) return rect
  const per = rect.width / label.length
  return { ...rect, x: rect.x + span.start * per, width: (span.end - span.start) * per }
}

/** One word read off the screen, in its own box (#3475). */
export type WordBox = { text: string; rect: Box }

/**
 * Every place the request's words are written, in order, among a line's
 * word boxes (#3475): one box around each run of them. Empty when the
 * words are not there, or are the whole line.
 */
export function wordPlaces(request: string, boxes: WordBox[]): Box[] {
  const want = words(request)
  const toks = boxes.map((b) => ({ t: words(b.text).join(" "), rect: b.rect })).filter((b) => b.t)
  if (!want.length || want.length >= toks.length) return []
  const out: Box[] = []
  for (let i = 0; i + want.length <= toks.length; i++) {
    if (!want.every((w, k) => toks[i + k].t === w)) continue
    out.push(union(toks.slice(i, i + want.length).map((b) => b.rect)))
    i += want.length - 1
  }
  return out
}

function union(rs: Box[]): Box {
  const x = Math.min(...rs.map((r) => r.x)), y = Math.min(...rs.map((r) => r.y))
  return { x, y, width: Math.max(...rs.map((r) => r.x + r.width)) - x, height: Math.max(...rs.map((r) => r.y + r.height)) - y }
}

/**
 * The part of a line read off the screen that the request names, for the
 * click's `--expect` check (#3407): the control under the point is named
 * "Files changed", not "E Files changed". The whole line when the words
 * are not found in order, or are the whole line.
 */
export function wordsOf(label: string, request: string): string {
  const span = wordSpan(label, request)
  return span ? label.slice(span.start, span.end) : label
}

function wordSpan(label: string, request: string): { start: number; end: number } | null {
  const want = words(request)
  const low = label.toLowerCase()
  if (!want.length || !low.length) return null
  const start = low.indexOf(want[0])
  const lastWord = want[want.length - 1]
  if (start < 0) return null
  const last = want.length === 1 ? start : low.indexOf(lastWord, start + want[0].length)
  if (last < 0) return null
  const end = last + lastWord.length
  if (start === 0 && end >= low.trimEnd().length) return null
  return { start, end }
}

/** Every word of the request is on the control: no need to look further. */
export function coversRequest(request: string, c: { label: string; shown?: string }): boolean {
  const have = new Set(words(`${c.label} ${c.shown ?? ""}`))
  return words(request).every((w) => have.has(w))
}

/**
 * More than half the request's words are on the control (#3407): one
 * shared word in a long label ("Talk engine" vs "Usage of every engine")
 * is a different control, and pointing there is worse than saying so.
 */
export function coversMost(request: string, c: { label: string; shown?: string }): boolean {
  const want = words(request)
  const have = new Set(words(`${c.label} ${c.shown ?? ""}`))
  return want.filter((w) => have.has(w)).length * 2 > want.length
}

// --- The front window, for the agentx_computer tool ---

/** Controls and text in the front window, each with its rect (#2955). */
export async function readFront(opts: { ocr: boolean; request?: string }): Promise<{
  app: string; window: string | null; ocr: boolean; ocrLate?: boolean; dialog: string | null
  items: Array<{ id: number; role: string; label: string; shown?: string; rect: Box | null; closes?: boolean; words?: WordBox[]; found?: Box[]; value?: string }>
}> {
  const s = await readScreen({ max: 120, request: opts.request, ...(opts.ocr ? { ocr: "always" as const } : {}) })
  const byId = new Map(s.elements.map((e) => [e.id, e]))
  return {
    app: s.app, window: s.window, ocr: s.usedOCR, ...(s.ocrLate ? { ocrLate: true } : {}), dialog: dialogIn(s.elements),
    items: s.candidates.map((c) => {
      const words = s.ocrWords.get(c.id), found = byId.get(c.id)?.found
      return {
        id: c.id, role: c.role, label: c.label, ...(c.shown ? { shown: c.shown } : {}), rect: rectFor(s, c.id), ...(c.closes ? { closes: c.closes } : {}),
        ...(words ? { words } : {}), ...(found?.length ? { found } : {}),
        ...(c.value !== null && c.role.startsWith("AX") ? { value: c.value } : {}),
      }
    }),
  }
}
