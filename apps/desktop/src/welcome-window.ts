// The welcome (#3428, #3512): a small window that opens from the orb on a
// Mac's first run and from the tray's "Welcome…". It shows the three
// switches macOS asks for, "See it work" and what is sent to whom.
//
// Microphone is this app's own switch. Accessibility and Screen Recording
// belong to AgentX Helper, so they are read and asked through the helper's
// `trusted` and `ask-access` verbs. The helper is a new process on each
// call, so a switch turned on in System Settings shows at the next check,
// with no restart. The page is a local file with no token (resources/welcome).

import { BrowserWindow, ipcMain, nativeTheme, shell, systemPreferences, type IpcMainEvent, type IpcMainInvokeEvent } from "electron"
import { execFile } from "child_process"
import { accessSync, constants } from "fs"
import { homedir } from "os"
import { join } from "path"
import { helperPath, nextGrant, parseHelperAccess, PRIVACY, STEPS, talkLine, type Allowed, type Grant } from "./welcome.js"

export interface WelcomeOptions {
  resources: string
  log: (message: string, err?: unknown) => void
  /** The talk key's name, e.g. ⌥Space. */
  keyLabel: string
  /** "See it work": the orb shows how a talk goes, sending nothing. */
  tour: () => void
  /** Done: the welcome no longer opens by itself. */
  done: () => void
}

/** What the page shows; sent again on every check. */
export interface WelcomeState {
  talkLine: string
  /** AgentX Helper is installed; without it two switches cannot be asked. */
  helper: boolean
  allowed: Allowed
  next: Grant | null
  steps: { grant: Grant; title: string; why: string; who: "app" | "helper" }[]
  privacy: readonly { what: string; where: string }[]
}

let win: BrowserWindow | null = null
let opts: WelcomeOptions

function helperFile(): string | null {
  const file = helperPath(process.env, homedir())
  try {
    accessSync(file, constants.X_OK)
    return file
  } catch {
    return null
  }
}

/** One helper call's `{accessibility, screen}`; null when it is missing or fails. */
function askHelper(args: string[]): Promise<{ accessibility: boolean; screen: boolean } | null> {
  const file = helperFile()
  if (!file) return Promise.resolve(null)
  return new Promise((done) => {
    execFile(file, args, { timeout: 10_000 }, (err, stdout) => {
      if (err) opts.log(`welcome: helper ${args.join(" ")} failed`, err)
      done(err ? null : parseHelperAccess(String(stdout)))
    })
  })
}

function micAllowed(): boolean {
  return systemPreferences.getMediaAccessStatus("microphone") === "granted"
}

/** The three switches now: the microphone from macOS, the other two from the helper. */
export async function readAllowed(): Promise<{ allowed: Allowed; helper: boolean }> {
  const h = await askHelper(["trusted"])
  return { allowed: { microphone: micAllowed(), accessibility: !!h?.accessibility, screen: !!h?.screen }, helper: !!h }
}

async function state(): Promise<WelcomeState> {
  const { allowed, helper } = await readAllowed()
  return {
    talkLine: talkLine(opts.keyLabel),
    helper,
    allowed,
    next: nextGrant(allowed),
    steps: STEPS.map(({ grant, title, why, who }) => ({ grant, title, why, who })),
    privacy: PRIVACY,
  }
}

/** Allow…: macOS's own prompt where it still asks, else its settings pane. */
async function allow(grant: Grant): Promise<void> {
  const step = STEPS.find((s) => s.grant === grant)
  if (!step) return
  if (grant === "microphone") {
    if (systemPreferences.getMediaAccessStatus("microphone") === "not-determined") {
      await systemPreferences.askForMediaAccess("microphone").catch((err) => opts.log("welcome: microphone request failed", err))
      return
    }
  } else {
    // Puts AgentX Helper in the list with macOS's prompt; after that, only the pane.
    const h = await askHelper(["ask-access", grant])
    if (!h) return
    if (h[grant]) return
  }
  await shell.openExternal(step.pane).catch((err) => opts.log(`welcome: could not open ${step.pane}`, err))
}

/** Messages from any page but the welcome's are ignored. */
function fromWelcome(e: IpcMainEvent | IpcMainInvokeEvent): boolean {
  return !!win && !win.isDestroyed() && e.sender === win.webContents
}

export function setupWelcome(o: WelcomeOptions): void {
  opts = o
  ipcMain.handle("welcome:state", (e) => (fromWelcome(e) ? state() : null))
  ipcMain.handle("welcome:allow", async (e, grant: unknown) => {
    if (!fromWelcome(e) || !STEPS.some((s) => s.grant === grant)) return
    await allow(grant as Grant)
  })
  ipcMain.on("welcome:tour", (e) => {
    if (fromWelcome(e)) opts.tour()
  })
  ipcMain.on("welcome:done", (e) => {
    if (!fromWelcome(e)) return
    opts.done()
    win?.close()
  })
  ipcMain.on("welcome:close", (e) => {
    if (fromWelcome(e)) win?.close()
  })
}

export function openWelcome(): void {
  if (win && !win.isDestroyed()) {
    win.show()
    win.focus()
    return
  }
  const w = new BrowserWindow({
    width: 520,
    height: 680,
    title: "Welcome to AgentX",
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    show: false,
    backgroundColor: nativeTheme.shouldUseDarkColors ? "#171717" : "#ffffff",
    webPreferences: {
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      preload: join(__dirname, "welcome-preload.js"),
    },
  })
  w.setMenuBarVisibility(false)
  // The welcome page never opens other pages.
  w.webContents.setWindowOpenHandler(() => ({ action: "deny" }))
  w.webContents.on("will-navigate", (event) => event.preventDefault())
  w.webContents.on("did-fail-load", (_e, code, desc) => opts.log(`welcome page did not load (${code} ${desc})`))
  w.once("ready-to-show", () => {
    w.show()
    w.focus()
  })
  w.on("closed", () => {
    win = null
  })
  void w.loadFile(join(opts.resources, "welcome", "welcome.html"))
  win = w
}
