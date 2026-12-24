// --- Screen context at the time of speaking (#3779) ---
//
// Captures the front app (skipping the AgentX orb), its front window title,
// and—when it is a browser—the active tab's title and safe URL (scheme, host,
// port, path; query and hash stripped). Attached to live voice hand-overs so
// "close that to do" knows whether the user is looking at the running app on
// 127.0.0.1:3000 or a saved walkthrough page.
//
// Private and excluded apps (Notes, Messages, Mail, voice.excludedApps) return
// null so their titles and URLs never leave the screen.

import { execFile } from "child_process"
import type { HelperReply } from "./act"
import { macAppBehind } from "./apps"
import { residentCall } from "./resident"
import { PRIVATE_SHOT_APPS } from "./windows"
import { DEFAULT_EXCLUDED_APPS, isExcludedApp } from "@/voice/safety"
import type { ScreenContext } from "@/voice/live/session"

const AGENTX_APP = /^agentx$/i
const CONTEXT_TIMEOUT_MS = 600
/** Returned by browser tab scripts when the front window is in private/incognito mode. */
export const PRIVATE_WINDOW_MARKER = "__AGENTX_PRIVATE_WINDOW__"

/** Browser app names whose private/incognito window titles must never be reported. */
const BROWSER_APP = /\b(?:chrome|chromium|safari|firefox|brave|edge|arc|vivaldi|opera|orion|zen|browser)\b/i
const PRIVATE_WINDOW_TITLE = /(?:\b(?:incognito|inprivate|private browsing|private (?:tab|window)|navigation priv[ée]e)\b|\(\s*private\s*\)|[-—]\s*private\s*$|^private\s*[-—])/i

/** True when `app` is a browser and `title` marks a private / incognito window. */
export function isPrivateBrowserWindow(app: string, title: string | null | undefined): boolean {
  if (!BROWSER_APP.test(app) || !title) return false
  return PRIVATE_WINDOW_TITLE.test(title)
}

/** macOS browsers whose active tab can be queried via AppleScript. */
const CHROMIUM_BROWSERS = new Set([
  "Google Chrome", "Google Chrome Beta", "Google Chrome Canary",
  "Brave Browser", "Microsoft Edge", "Arc", "Chromium", "Vivaldi",
])
const SAFARI_BROWSERS = new Set(["Safari", "Safari Technology Preview"])

/** Strips query strings, fragments and credentials from a URL, keeping
 *  scheme, host, port and path (e.g. http://127.0.0.1:3000/ or file:///…/walkthrough.html). */
export function safeTabUrl(raw: string | null | undefined): string | null {
  const s = (raw ?? "").trim()
  if (!s) return null
  try {
    const u = new URL(s)
    if (u.protocol === "file:") return `file://${u.pathname}`
    if (u.protocol === "http:" || u.protocol === "https:") return `${u.origin}${u.pathname}`
    return u.protocol.replace(/:$/, "")
  } catch {
    return null
  }
}

export type ExecScript = (cmd: string, args: string[], timeoutMs: number) => Promise<string | null>

const defaultExec: ExecScript = (cmd, args, timeoutMs) =>
  new Promise((resolve) => {
    execFile(cmd, args, { timeout: timeoutMs }, (err, stdout) =>
      resolve(err ? null : String(stdout ?? "").trim() || null))
  })

const WINDOW_TITLE_JS = `
function run(argv) {
  const se = Application('System Events'), name = argv[0]
  const ps = se.processes.whose({ name: name })
  if (!ps.length) return ''
  const ws = ps[0].windows
  for (let i = 0; i < ws.length; i++) {
    try {
      const sub = String(ws[i].subrole() || '')
      if (sub && sub !== 'AXStandardWindow') continue
      if (ws[i].attributes.byName('AXMinimized').value() === true) continue
      const t = String(ws[i].name() || '').trim()
      if (t) return t
    } catch (e) {}
  }
  return ''
}`

function activeTabScript(app: string): string | null {
  const quoted = JSON.stringify(app)
  if (CHROMIUM_BROWSERS.has(app)) {
    return `tell application ${quoted}
  if (count of windows) > 0 then
    set w to front window
    try
      if (mode of w) is not "normal" then return "${PRIVATE_WINDOW_MARKER}"
    end try
    try
      if (incognito of w) is true then return "${PRIVATE_WINDOW_MARKER}"
    end try
    set t to active tab of w
    return (title of t) & tab & (URL of t)
  end if
end tell
return ""`
  }
  if (SAFARI_BROWSERS.has(app)) {
    return `tell application "System Events"
  if exists process ${quoted} then
    tell process ${quoted}
      if (count of windows) > 0 then
        try
          if (name of front window) contains "Private" then return "${PRIVATE_WINDOW_MARKER}"
        end try
        try
          tell toolbar 1 of front window
            if (exists button "Private") or (exists static text "Private") or (exists menu button "Private") then return "${PRIVATE_WINDOW_MARKER}"
          end tell
        end try
      end if
    end tell
  end if
end tell
tell application ${quoted}
  if (count of windows) > 0 then
    set t to current tab of front window
    return (name of t) & tab & (URL of t)
  end if
end tell
return ""`
  }
  return null
}

/** Reads the front app (skipping AgentX's orb), window title and active browser
 *  tab on macOS. Returns null for excluded/private apps, private browser windows,
 *  or when unavailable. */
export async function macScreenContext(opts: {
  excluded?: string[]
  call?: (argv: string[]) => Promise<HelperReply>
  exec?: ExecScript
} = {}): Promise<ScreenContext | null> {
  const call = opts.call ?? residentCall
  const exec = opts.exec ?? defaultExec
  let app: string | null = null
  let windowTitle: string | null = null

  const r = await call(["front", "--skip", "AgentX"])
  if (!r.error && r.out.app) {
    const front = String(r.out.app)
    if (AGENTX_APP.test(front)) {
      app = String(r.out.behind ?? "") || null
      windowTitle = String(r.out.behindTitle ?? "") || null
    } else {
      app = front
      windowTitle = String(r.out.title ?? "") || null
    }
  } else {
    app = await macAppBehind("AgentX", call)
  }
  if (!app) return null

  const hidden = [...PRIVATE_SHOT_APPS, ...(opts.excluded ?? DEFAULT_EXCLUDED_APPS)]
  if (isExcludedApp(app, hidden)) return null
  if (isPrivateBrowserWindow(app, windowTitle)) return null

  const tabScript = activeTabScript(app)
  const [titleFromOs, tabRaw] = await Promise.all([
    windowTitle ? Promise.resolve(windowTitle) : exec("osascript", ["-l", "JavaScript", "-e", WINDOW_TITLE_JS, app], CONTEXT_TIMEOUT_MS),
    tabScript ? exec("osascript", ["-e", tabScript], CONTEXT_TIMEOUT_MS) : Promise.resolve(null),
  ])

  if (tabRaw === PRIVATE_WINDOW_MARKER || isPrivateBrowserWindow(app, titleFromOs)) return null

  let tab: { title?: string | null; url?: string | null } | null = null
  if (tabRaw) {
    const [rawTitle = "", rawUrl = ""] = tabRaw.split("\t")
    if (isPrivateBrowserWindow(app, rawTitle)) return null
    const title = rawTitle.trim() || null
    const url = safeTabUrl(rawUrl)
    if (title || url) tab = { ...(title ? { title } : {}), ...(url ? { url } : {}) }
  }

  return {
    app,
    ...(titleFromOs ? { window: titleFromOs } : {}),
    ...(tab ? { tab } : {}),
  }
}
