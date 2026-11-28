// Shared by the docs capture scripts and the page checks that drive a
// headless Chrome over the DevTools protocol.
//
// On a Mac, Google Chrome.app copies itself into a "code_sign_clone" folder
// under /private/var/folders for every start, and deletes it only when it
// shuts down cleanly. A SIGTERM or SIGKILL leaves the copy behind, hundreds of
// MB each time (noqta/noqta#364). So:
//   1. pickChrome() prefers Playwright's chrome-headless-shell on a Mac: a
//      plain binary, no app bundle, no clone.
//   2. closeChrome() asks the browser to quit with Browser.close and waits for
//      it, and only kills it when it does not exit.
import { existsSync, readdirSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"

const MAC_CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"

// Newest chrome-headless-shell that Playwright installed, or undefined.
export function playwrightHeadlessShell(root = process.env.PLAYWRIGHT_BROWSERS_PATH || join(homedir(), "Library/Caches/ms-playwright")) {
  let dirs
  try { dirs = readdirSync(root) } catch { return undefined }
  const builds = dirs
    .filter((d) => /^chromium_headless_shell-\d+$/.test(d))
    .sort((a, b) => Number(b.split("-")[1]) - Number(a.split("-")[1]))
  for (const build of builds) {
    for (const arch of ["mac-arm64", "mac-x64", "mac"]) {
      const bin = join(root, build, `chrome-headless-shell-${arch}`, "chrome-headless-shell")
      if (existsSync(bin)) return bin
    }
  }
  return undefined
}

// CHROME_PATH wins. On a Mac: the headless shell, else Chrome.app with a
// warning. Elsewhere: the first of `linuxPaths` that exists.
export function pickChrome(linuxPaths = ["/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/google-chrome"]) {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH
  if (process.platform === "darwin") {
    const shell = playwrightHeadlessShell()
    if (shell) return shell
    if (existsSync(MAC_CHROME)) {
      console.warn("! Using Google Chrome.app. Run `npx playwright install chromium-headless-shell` so runs do not leave Chrome copies on disk.")
      return MAC_CHROME
    }
  }
  const found = linuxPaths.find((p) => existsSync(p))
  if (!found) throw new Error("Set CHROME_PATH to Chrome or Chromium")
  return found
}

// Quit the browser that listens on `port`: Browser.close first, then wait up
// to `waitMs` for the process to exit, then SIGTERM, then SIGKILL.
export async function closeChrome(chrome, port, waitMs = 5000) {
  const exited = () => chrome.exitCode !== null || chrome.signalCode !== null
  if (exited()) return
  const gone = new Promise((r) => chrome.once("exit", r))
  if (port) {
    try {
      const { webSocketDebuggerUrl } = await (await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(2000) })).json()
      const ws = new WebSocket(webSocketDebuggerUrl)
      await new Promise((resolve, reject) => { ws.addEventListener("open", resolve, { once: true }); ws.addEventListener("error", reject, { once: true }) })
      ws.send(JSON.stringify({ id: 1, method: "Browser.close" }))
    } catch {
      // The browser is not answering; the kill below handles it.
    }
  }
  await Promise.race([gone, sleep(waitMs)])
  if (exited()) return
  chrome.kill("SIGTERM")
  await Promise.race([gone, sleep(1000)])
  if (!exited()) chrome.kill("SIGKILL")
}
