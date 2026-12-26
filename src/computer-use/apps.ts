// Apps by name for the agentx_computer tool (#3413): open, focus,
// minimize, restore, full screen, hide or quit an installed app, open a
// file or address in a named app, and Chrome in a named profile.
//
// The name is matched against the installed apps, never guessed: an exact
// name (any case), else the one app whose name holds the spoken words
// ("photoshop" for "Adobe Photoshop 2025"). Several or none: the caller
// gets the close matches and nothing is done.

import { execFile } from "child_process"
import { readdirSync, readFileSync } from "fs"
import { homedir } from "os"
import { join } from "path"
import type { HelperReply } from "./act"
import { residentCall } from "./resident"
import { HELPER } from "./screen"

export const APP_VERBS = ["open", "focus", "minimize", "restore", "fullscreen", "hide", "quit", "close"] as const
export type AppVerb = (typeof APP_VERBS)[number]

export function isAppVerb(v: unknown): v is AppVerb {
  return typeof v === "string" && (APP_VERBS as readonly string[]).includes(v)
}

const norm = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim()

/** Edit distance, for close matches of a misheard name. */
function distance(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0]
    row[0] = i
    for (let j = 1; j <= b.length; j++) {
      const cur = row[j]
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1))
      prev = cur
    }
  }
  return row[b.length]
}

/** The installed app a spoken name means, or the close matches when it is
 *  not one app for sure. */
export function resolveApp(name: string, installed: string[]): { app: string } | { near: string[] } {
  const want = norm(name)
  if (!want) return { near: [] }
  const exact = installed.find((a) => norm(a) === want)
  if (exact) return { app: exact }
  // Whole words of the name, in order, inside the app's name.
  const holds = installed.filter((a) => ` ${norm(a)} `.includes(` ${want} `))
  if (holds.length === 1) return { app: holds[0] }
  if (holds.length > 1) return { near: holds.slice(0, 5) }
  const near = installed
    .map((a) => {
      const n = norm(a)
      // A misheard word scores against the app's closest word too.
      const best = Math.min(distance(want, n), ...n.split(" ").map((w) => distance(want, w)))
      return { a, d: best / Math.max(want.length, 1) }
    })
    .filter((x) => x.d <= 0.4)
    .sort((x, y) => x.d - y.d)
    .slice(0, 5)
    .map((x) => x.a)
  return { near }
}

/** A Chrome profile by the name shown in its profile menu (or its folder
 *  name), from Chrome's Local State; the close names when there is none. */
export function resolveProfile(name: string, profiles: { dir: string; name: string }[]): { dir: string } | { names: string[] } {
  const want = norm(name)
  const hit = profiles.find((p) => norm(p.name) === want || norm(p.dir) === want) ??
    (() => { const h = profiles.filter((p) => norm(p.name).includes(want)); return h.length === 1 ? h[0] : undefined })()
  return hit ? { dir: hit.dir } : { names: profiles.map((p) => p.name) }
}

/** The apps that take a profile: Chrome and its own builds. */
export const PROFILE_APPS: Record<string, string> = {
  "Google Chrome": "Google/Chrome",
  "Google Chrome Beta": "Google/Chrome Beta",
  "Google Chrome Canary": "Google/Chrome Canary",
}

// --- macOS ---

const APP_DIRS = ["/Applications", "/Applications/Utilities", "/System/Applications", "/System/Applications/Utilities", join(homedir(), "Applications")]

/** Installed app names, from the Applications folders (one level of
 *  subfolders too: "Adobe Photoshop 2025/Adobe Photoshop 2025.app"). */
export function macInstalledApps(dirs = APP_DIRS): string[] {
  const out = new Set<string>()
  for (const dir of dirs) {
    let names: string[] = []
    try { names = readdirSync(dir) } catch { continue }
    for (const n of names) {
      if (n.endsWith(".app")) { out.add(n.slice(0, -4)); continue }
      if (n.startsWith(".")) continue
      try { for (const m of readdirSync(join(dir, n))) if (m.endsWith(".app")) out.add(m.slice(0, -4)) } catch { /* a file */ }
    }
  }
  return [...out].sort()
}

/** The default browser's app name ("Google Chrome"), or null when it cannot be read. */
export function macDefaultBrowser(): Promise<string | null> {
  const js = "ObjC.import('AppKit'); ObjC.unwrap($.NSWorkspace.sharedWorkspace.URLForApplicationToOpenURL($.NSURL.URLWithString('https://example.com')).path)"
  return new Promise((resolve) => {
    execFile("osascript", ["-l", "JavaScript", "-e", js], { timeout: 3_000 }, (err, out) =>
      resolve(err ? null : /([^/]+)\.app\/?\s*$/.exec(String(out))?.[1] ?? null))
  })
}

/** Chrome's profiles, from its Local State file. */
export function macChromeProfiles(app: string): { dir: string; name: string }[] {
  const base = PROFILE_APPS[app]
  if (!base) return []
  try {
    const state = JSON.parse(readFileSync(join(homedir(), "Library/Application Support", base, "Local State"), "utf8"))
    const cache = state?.profile?.info_cache ?? {}
    return Object.entries(cache).map(([dir, v]: [string, any]) => ({ dir, name: String(v?.name ?? dir) }))
  } catch { return [] }
}

function run(cmd: string, args: string[], timeout = 8_000): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout }, (err, _out, stderr) =>
      resolve(err ? String(stderr || err.message).trim().replace(/^.*execution error: /, "") : null))
  })
}

// System Events by process name. The app's process name can differ from
// its bundle name: match the process whose app file is the one named.
//
// Minimize and full screen act on the app's front document window, not on
// its first window: that can be a floating panel that ignores the request
// (AgentX's own orb is always on top and cannot be minimized, #3476). A
// minimize is read back, and the window's own minimize button pressed when
// the attribute did not take; a window still on screen is an error.
const WINDOWS_JS = `
function shown(w) { try { return !w.attributes.byName('AXMinimized').value() } catch (e) { return true } }
function minButton(w) {
  try { const b = w.buttons.whose({ subrole: 'AXMinimizeButton' }); return b.length && b[0].enabled() ? b[0] : null } catch (e) { return null }
}
function matchingWindows(ws, title) {
  const t = (title || '').toLowerCase()
  const open = ws.filter((w) => {
    let sub = ''
    try { sub = w.subrole() } catch (e) {}
    if (sub && sub !== 'AXStandardWindow') return false
    return shown(w)
  })
  if (!t) return open
  const exact = open.filter((w) => String(w.name() || '').toLowerCase() === t)
  if (exact.length) return exact
  return open.filter((w) => String(w.name() || '').toLowerCase().includes(t))
}
function documentWindow(ws, title) {
  const open = matchingWindows(ws, title)
  // The orb reports itself a standard window; only its AXMinimized is not
  // settable (checked live on AgentX 0.446.1).
  return open.find((w) => canMinimize(w)) || open[0] || null
}
function canMinimize(w) {
  try { if (w.attributes.byName('AXMinimized').settable()) return true } catch (e) {}
  return !!minButton(w)
}
function minimized(w) {
  for (let i = 0; i < 15; i++) { if (!shown(w)) return true; delay(0.1) }
  return false
}
function run(argv) {
  const [name, verb, title] = argv
  const app = Application(name)
  if (!app.running()) throw new Error(name + ' is not running.')
  const se = Application('System Events')
  const procs = se.processes.whose({ name: name })
  const p = procs.length ? procs[0] : se.processes.whose({ bundleIdentifier: app.id() })[0]
  if (verb === 'hide') { p.visible = false; return 'ok' }
  const ws = p.windows()
  if (verb === 'restore') {
    p.visible = true
    for (const w of ws) { try { if (w.attributes.byName('AXMinimized').value()) w.attributes.byName('AXMinimized').value = false } catch (e) {} }
    app.activate()
    return 'ok'
  }
  const w = documentWindow(ws, title)
  if (!w) throw new Error(name + (title ? ' has no window titled "' + title + '" on screen.' : ' has no window on screen.'))
  if (verb === 'minimize') {
    if (!canMinimize(w)) throw new Error('its window "' + w.name() + '" cannot be minimized.')
    try { w.attributes.byName('AXMinimized').value = true } catch (e) {}
    if (minimized(w)) return 'ok'
    const b = minButton(w)
    if (b) { try { b.actions.byName('AXPress').perform() } catch (e) {} }
    if (b && minimized(w)) return 'ok'
    throw new Error('its window "' + w.name() + '" is still on screen.')
  }
  if (verb === 'fullscreen') { app.activate(); w.attributes.byName('AXFullScreen').value = true; return 'ok' }
  if (verb === 'maximize') {
    // Fills the screen's free area (no menu bar or Dock), not full screen (#3597).
    ObjC.import('AppKit')
    const f = $.NSScreen.mainScreen.visibleFrame
    const top = $.NSScreen.screens.objectAtIndex(0).frame.size.height
    app.activate()
    w.position = [f.origin.x, top - f.origin.y - f.size.height]
    w.size = [f.size.width, f.size.height]
    const s = w.size()
    if (Math.abs(s[0] - f.size.width) > 40 || Math.abs(s[1] - f.size.height) > 40) throw new Error('its window "' + w.name() + '" cannot be made that big.')
    return 'ok'
  }
  if (verb === 'close') {
    // Two matches means ask which one, never guess (#3779).
    const matches = matchingWindows(ws, title)
    if (!matches.length) throw new Error(name + (title ? ' has no window titled "' + title + '" on screen.' : ' has no window on screen.'))
    if (title && matches.length > 1) {
      throw new Error(matches.length + ' windows in ' + name + ' match "' + title + '": ' + matches.map((x) => '"' + String(x.name() || '') + '"').join(', ') + '. Ask which one.')
    }
    const cw = matches.find((x) => canMinimize(x)) || matches[0]
    // Its own close button, as a click: unsaved work asks to save first.
    let b = null
    try { const bs = cw.buttons.whose({ subrole: 'AXCloseButton' }); b = bs.length && bs[0].enabled() ? bs[0] : null } catch (e) {}
    const shownTitle = String(cw.name() || '')
    const beforeCount = ws.length
    if (!b) throw new Error('its window "' + shownTitle + '" cannot be closed.')
    b.actions.byName('AXPress').perform()
    for (let i = 0; i < 15; i++) {
      let sheets = 0
      // A window that is gone throws on any read: it closed, with no sheet asking first.
      try { sheets = cw.sheets().length } catch (e) { return 'ok' }
      if (sheets) throw new Error('"' + shownTitle + '" asks whether to save first.')
      try {
        const nowWs = p.windows()
        if (nowWs.length < beforeCount && (!shownTitle || !matchingWindows(nowWs, shownTitle).length)) return 'ok'
      } catch (e) { return 'ok' }
      delay(0.1)
    }
    throw new Error('its window "' + shownTitle + '" is still open.')
  }
  throw new Error('unknown verb ' + verb)
}`

/** A helper too old for the `window` verb says so in one of these ways. */
const NO_WINDOW_VERB = /unknown verb|on its own/

/** The voice's window commands on the app in front (#3476); close is not an
 *  app verb, so agents' app tool cannot close windows. Null when it worked.
 *  Through the warm helper (#3597): no osascript start, so a minimize costs
 *  its animation (~0.6 s). A helper without the verb uses osascript. */
export async function macWindowVerb(
  app: string, verb: "minimize" | "close" | "fullscreen" | "maximize",
  helper: { path: string; call: (argv: string[]) => Promise<HelperReply> } = { path: HELPER, call: residentCall },
): Promise<string | null> {
  if (helper.path) {
    const r = await helper.call(["window", verb, "--app", app])
    if (!r.error || !NO_WINDOW_VERB.test(r.error)) return r.error
  }
  return run("osascript", ["-l", "JavaScript", "-e", WINDOWS_JS, app, verb, ""])
}

/** The app of the front-most normal window that is not `skip`'s, front to
 *  back as the window server lists them: the app behind AgentX when the
 *  orb took the focus (#3476, live-25cfd3e1). Null when none is found. */
const BEHIND_JS = `
ObjC.import('CoreGraphics')
function run(argv) {
  const list = ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo($.kCGWindowListOptionOnScreenOnly | $.kCGWindowListExcludeDesktopElements, 0))) || []
  for (const w of list) {
    if (w.kCGWindowLayer !== 0 || !w.kCGWindowOwnerName || w.kCGWindowOwnerName === argv[0]) continue
    const b = w.kCGWindowBounds || {}
    if ((b.Width || 0) < 100 || (b.Height || 0) < 100) continue
    return w.kCGWindowOwnerName
  }
  return ''
}`

/** Through the warm helper (#3633), else osascript, which takes ~0.3 s to start. */
export async function macAppBehind(skip: string, call: (argv: string[]) => Promise<HelperReply> = residentCall): Promise<string | null> {
  const r = await call(["front", "--skip", skip])
  if (!r.error) return String(r.out.behind ?? "") || null
  return new Promise((resolve) => {
    execFile("osascript", ["-l", "JavaScript", "-e", BEHIND_JS, skip], { timeout: 3_000 }, (err, out) =>
      resolve(err ? null : String(out).trim() || null))
  })
}

/** Do the verb to an installed app; null when it worked, else why not.
 *  Minimize and full screen take the warm helper, as the voice's own window
 *  commands do; a `title` needs osascript, the helper takes the front window. */
export async function macAppVerb(
  app: string, verb: AppVerb, opts: { target?: string; profile?: string; title?: string } = {},
  windowVerb: typeof macWindowVerb = macWindowVerb,
): Promise<string | null> {
  if ((verb === "minimize" || verb === "fullscreen") && !opts.title) return windowVerb(app, verb)
  switch (verb) {
    case "open": {
      if (opts.profile) {
        // A new instance so the profile is honoured even with Chrome open.
        return run("open", ["-na", app, "--args", `--profile-directory=${opts.profile}`, ...(opts.target ? [opts.target] : [])])
      }
      return run("open", ["-a", app, ...(opts.target ? [opts.target] : [])])
    }
    case "focus": return run("open", ["-a", app])
    case "quit": return run("osascript", ["-e", `tell application ${JSON.stringify(app)} to quit`], 15_000)
    default: return run("osascript", ["-l", "JavaScript", "-e", WINDOWS_JS, app, verb, opts.title ?? ""])
  }
}
