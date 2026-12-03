// The agentx:// deep link (#2564, design note v2 build step 1). Kept free of
// Electron so the rules can be tested with plain Node (test/deep-link.test.mjs).
//
// There is one command: agentx://open?path=/hub/... It opens a dashboard page
// in the window and nothing more. Any web page can fire a deep link, so a link
// never runs any other command.

import { isDashboardOrigin } from "./hub.js"

export const DEEP_LINK_SCHEME = "agentx"
const PREFIX = `${DEEP_LINK_SCHEME}://`

export type DeepLinkTarget = { ok: true; url: string } | { ok: false; reason: string }

/** The dashboard URL an `agentx://open?path=...` link opens, or why it is refused. */
export function deepLinkTarget(link: string, base: string): DeepLinkTarget {
  let u: URL
  try {
    u = new URL(link)
  } catch {
    return { ok: false, reason: "not a URL" }
  }
  if (u.protocol !== `${DEEP_LINK_SCHEME}:`) return { ok: false, reason: `not an ${PREFIX} link` }
  if (u.hostname !== "open" || (u.pathname !== "" && u.pathname !== "/")) {
    return { ok: false, reason: "unknown command (only agentx://open?path=... is accepted)" }
  }
  const path = u.searchParams.get("path") ?? ""
  // A path on the dashboard only: one leading slash, no "//" (another host),
  // no backslash (read as a slash) and no control characters.
  if (!path.startsWith("/") || path.startsWith("//")) return { ok: false, reason: "path must start with one /" }
  if (/[\\\u0000-\u001f\u007f]/.test(path)) return { ok: false, reason: "path has a backslash or control character" }
  let target: URL
  try {
    target = new URL(base + path)
  } catch {
    return { ok: false, reason: "path does not make a URL" }
  }
  if (!isDashboardOrigin(target.href, base)) return { ok: false, reason: "path leaves the dashboard" }
  return { ok: true, url: target.href }
}

/** The first agentx:// link in a command line (Windows and Linux pass links in argv). */
export function deepLinkFromArgv(argv: readonly string[]): string | null {
  return argv.find((a) => a.toLowerCase().startsWith(PREFIX)) ?? null
}

/**
 * Holds links that arrive before the app is ready (macOS sends `open-url`
 * before `whenReady` when a link starts the app), then runs them in order
 * once `ready()` is called. After that, links run at once.
 */
export class DeepLinkQueue {
  private pending: string[] = []
  private isReady = false

  constructor(private readonly run: (link: string) => void) {}

  push(link: string): void {
    if (this.isReady) this.run(link)
    else this.pending.push(link)
  }

  ready(): void {
    if (this.isReady) return
    this.isReady = true
    const links = this.pending
    this.pending = []
    for (const link of links) this.run(link)
  }
}

/** A link cut short for the log: a link comes from any page, so it is not trusted to be short. */
export function linkForLog(link: string, max = 200): string {
  return link.length > max ? `${link.slice(0, max)}…` : link
}
