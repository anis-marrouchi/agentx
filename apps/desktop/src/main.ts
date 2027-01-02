// AgentX desktop app: the daemon's Hub in a window, with a top-bar icon.
//
// The window loads the dashboard's /hub page. On this machine's loopback
// address the dashboard signs the page in by itself, so the app holds no
// token. The Hub's own voice controls work here because the window may use
// the microphone, for the dashboard's pages only.

import { app, BrowserWindow, dialog, ipcMain, Menu, powerMonitor, screen, session, shell, systemPreferences, type Rectangle } from "electron"
import { execFile } from "child_process"
import { existsSync, readFileSync, writeFileSync } from "fs"
import { homedir } from "os"
import { join, resolve } from "path"
import { allowsMedia, dashboardUrl, hubUrl, isDashboardOrigin, opensOutside } from "./hub.js"
import { DEEP_LINK_SCHEME, DeepLinkQueue, deepLinkFromArgv, deepLinkTarget, linkForLog } from "./deep-link.js"
import { offlinePage } from "./offline.js"
import { cliArgs, daemonTarget, isLoopbackUrl, managedService, readStatus, restartTarget, runCli, startRefusal, stopDaemon, type DaemonStatus } from "./daemon.js"
import { Lumen, LUMEN_ID, LUMEN_URL } from "./lumen.js"
import { orbMenu, type OrbMutes, type TrayActions, type TrayState } from "./menu.js"
import { loadSettings, saveSettings, settingsPath, type AppSettings } from "./settings.js"
import { createTray, updateTray } from "./tray.js"
import { callLive, setupOrbLive } from "./orb-live.js"
import { isAt, setupPicture } from "./orb-picture.js"
import { focusOrb, hideOrb, isOrbContents, isOrbFrame, orbBall, orbElement, orbRest, orbVisible, sendToOrb, setupOrb, showOrb, showOrbState, whenOrbLoaded } from "./orb-window.js"
import { askWhy, nodeDefault, note, orbAgents, setupOrbVoice, voiceBusy } from "./orb-voice.js"
import { OrbFollow } from "./orb-follow.js"
import { NodeSwitches } from "./node-switches.js"
import { OrbSide } from "./orb-side.js"
import { onArea, readWindows } from "./orb-side-look.js"
import { askSeat, askThing, readSeat, sideNote, type SideSeat } from "./orb-side-node.js"
import { orbClosed, setupOrbCalls } from "./orb-calls.js"
import { orbTextAlwaysOf } from "./orb-flow.js"
import { applyGlobalKey, askForGlobalKey, globalKeyMode, KEY_LABEL, stopGlobalKey } from "./global-key.js"
import { isWayland, talkModeLine } from "./talk-key.js"
import { buildLine, readBuildInfo } from "./build-info.js"
import { fileLog, logLine, logPath } from "./app-log.js"
import { helperPath, showAtLaunch, tourText } from "./welcome.js"
import { STILL, watchWriting, type Writing } from "./typing.js"
import { boundsToKeep, keepBounds } from "./window-bounds.js"
import { openWelcome, readAllowed, setupWelcome } from "./welcome-window.js"

const BASE = dashboardUrl()
const HUB = hubUrl(BASE)
// Packaged: resources sit next to app.asar; from a checkout: apps/desktop/resources.
const RESOURCES = app.isPackaged ? join(process.resourcesPath, "resources") : join(__dirname, "..", "resources")
// Read once: the build does not change while the app runs.
const APP_BUILD = buildLine(readBuildInfo(RESOURCES))

let win: BrowserWindow | null = null
let quitting = false
let settings: AppSettings
const DAEMON = daemonTarget()
const DAEMON_REMOTE = !isLoopbackUrl(DAEMON.url)
// The welcome's three switches are macOS's (#3512).
const WELCOME = process.platform === "darwin"
// Open at login: Electron sets it on macOS and Windows only.
const LOGIN_ITEM_SUPPORTED = process.platform === "darwin" || process.platform === "win32"
let daemonStatus: DaemonStatus | null = null
let daemonBusy: string | null = null
// The launchd job / systemd unit that runs the daemon; checked while it is down.
let daemonManaged: string | null = null
// launchd/systemd seen running the daemon this session. Kept while it is down: during
// `daemon upgrade` the job is booted out for a moment, and Start must stay off then too.
let managedSeen: string | null = null
// The agents the orb can talk to, for the tray (refreshed every minute).
let agents: { id: string; name: string }[] = []
let agentDefault = ""

// C9 (#2265): GNOME on Wayland may ignore "always on top" for a native
// Wayland window. Under XWayland (X11 through Wayland) the orb stays on top,
// so on a Wayland session the app runs as an X11 client. Set before ready.
const WAYLAND = isWayland(process.platform, process.env)
if (WAYLAND) app.commandLine.appendSwitch("ozone-platform", "x11")

// The log file (#2731): launchd sends stderr nowhere, so the log goes to
// desktop.log in the app's log folder too (macOS: ~/Library/Logs/AgentX).
let logFile: ((line: string) => void) | null = null
function log(message: string, err?: unknown): void {
  process.stderr.write(`[agentx-desktop] ${message}${err ? `: ${String(err)}` : ""}\n`)
  try {
    logFile ??= fileLog(logPath(app.getPath("logs")))
  } catch {
    return // no log folder yet: stderr only
  }
  logFile(logLine(message, err))
}

// --- Window size and place, kept between launches ---

const stateFile = (): string => join(app.getPath("userData"), "window-state.json")

function savedBounds(): Partial<Rectangle> {
  try {
    if (!existsSync(stateFile())) return {}
    const b = JSON.parse(readFileSync(stateFile(), "utf8")) as Partial<Rectangle>
    return typeof b.width === "number" && typeof b.height === "number" ? b : {}
  } catch (err) {
    log("window state unreadable, using the default size", err)
    return {}
  }
}

function saveBounds(w: BrowserWindow): void {
  try {
    writeFileSync(stateFile(), JSON.stringify(boundsToKeep(w, process.platform)))
  } catch (err) {
    log("could not save the window state", err)
  }
}

// --- The Hub window ---

function createWindow(): BrowserWindow {
  const w = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 720,
    minHeight: 480,
    ...savedBounds(),
    title: "AgentX",
    show: false,
    titleBarStyle: process.platform === "darwin" ? "hiddenInset" : "default",
    icon: process.platform === "linux" ? join(RESOURCES, "tray.png") : undefined,
    webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false },
  })
  w.on("show", refreshTray)
  w.on("hide", refreshTray)
  keepBounds(w, saveBounds)

  // Other sites open in the browser; the window stays on the dashboard.
  w.webContents.setWindowOpenHandler(({ url }) => {
    if (opensOutside(url, BASE)) void shell.openExternal(url)
    else if (isDashboardOrigin(url, BASE)) void w.loadURL(url)
    return { action: "deny" }
  })
  w.webContents.on("will-navigate", (event, url) => {
    if (isDashboardOrigin(url, BASE)) return
    event.preventDefault()
    if (opensOutside(url, BASE)) void shell.openExternal(url)
  })

  // Dashboard down: say so, with a Try again link back to the Hub.
  w.webContents.on("did-fail-load", (_e, code, desc, url, isMainFrame) => {
    if (!isMainFrame || code === -3 /* ERR_ABORTED: a navigation replaced this one */) return
    log(`could not load ${url} (${code} ${desc})`)
    void w.loadURL(offlinePage(HUB))
  })

  // Closing hides the window to the tray, or quits, as the tray menu says.
  w.on("close", (event) => {
    saveBounds(w)
    if (quitting) return
    if (settings.closeAction === "quit") {
      app.quit()
      return
    }
    event.preventDefault()
    w.hide()
  })

  void w.loadURL(HUB)
  return w
}

function showWindow(): void {
  if (!win || win.isDestroyed()) win = createWindow()
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
}

// --- agentx:// deep link (#2564): opens a dashboard page, nothing more ---

function openDeepLink(link: string): void {
  const target = deepLinkTarget(link, BASE)
  if (!target.ok) {
    log(`deep link ignored (${target.reason}): ${linkForLog(link)}`)
    return
  }
  log(`deep link opens ${linkForLog(target.url)}`)
  showWindow()
  win?.loadURL(target.url).catch((err) => log(`deep link could not load ${linkForLog(target.url)}`, err))
}

// Links that arrive before the window can exist wait here (item 8 of note v2).
const deepLinks = new DeepLinkQueue(openDeepLink)

function registerDeepLink(): void {
  // From a checkout (`electron .`), Windows and Linux need the app path to start it again.
  const ok =
    process.defaultApp && process.argv.length >= 2
      ? app.setAsDefaultProtocolClient(DEEP_LINK_SCHEME, process.execPath, [resolve(process.argv[1])])
      : app.setAsDefaultProtocolClient(DEEP_LINK_SCHEME)
  if (!ok) log(`could not register ${DEEP_LINK_SCHEME}:// links with the system`)
}

function toggleWindow(): void {
  if (win && !win.isDestroyed() && win.isVisible() && !win.isMinimized()) win.hide()
  else showWindow()
}

// Restart AgentX (#3108): this app only, started again by Electron once this
// process is gone. The daemon and the dashboard are separate processes and keep running.
function restartApp(): void {
  log("restart asked from the menu: starting the app again")
  app.relaunch()
  app.exit(0)
}

// --- Tray: window, daemon and settings ---

const trayActions: TrayActions = {
  onToggleWindow: toggleWindow,
  onToggleOrb: () => changeSetting({ orbVisible: !orbVisible() }),
  onQuit: () => app.quit(),
  onRestartApp: restartApp,
  onDaemon: (action) => void daemonAction(action),
  onSetting: changeSetting,
  onWelcome: openWelcome,
  onMute: (change) => setMutes(change),
  onLumen: (change) => {
    if (change === "open") void lumen?.open()
    else if ("on" in change) lumen?.setOn(change.on)
    else lumen?.setOpens(change.opens)
  },
}

// --- The microphone and the speaker, each off or on; not saved: both are on
// again when the app starts, so nobody finds the orb deaf or silent. ---

let mutes: OrbMutes = { mic: false, speaker: false }

function setMutes(change: Partial<OrbMutes>): void {
  const was = mutes
  mutes = { ...mutes, ...change }
  sendToOrb("orb:mutes", mutes)
  if (mutes.speaker !== was.speaker) {
    lumen?.mute(mutes.speaker)
    void muteQueue(mutes.speaker)
  }
  refreshTray()
}

/** The daemon's speaking queue follows the speaker: its lines go on, unheard.
 *  Not on another machine's daemon, whose speaker is not this one. */
let queueMuteFailed = false
async function muteQueue(off: boolean): Promise<void> {
  if (DAEMON_REMOTE) return
  try {
    const r = await fetch(`${DAEMON.url}/voice/queue/${off ? "mute" : "unmute"}`, { method: "POST", signal: AbortSignal.timeout(1_500) })
    if (!r.ok) throw new Error(`HTTP ${r.status}`)
    queueMuteFailed = false
  } catch (err) {
    // Logged once per outage: it is told again at every poll while the speaker is off.
    if (!queueMuteFailed) log(`speaker: the daemon did not ${off ? "mute" : "unmute"} its queue`, err)
    queueMuteFailed = true
  }
}

// --- Lumen, the answer window: a Mac app of its own, only shown when installed ---

const lumen =
  process.platform === "darwin"
    ? new Lumen({
        launch: () => execFile("/usr/bin/open", ["-b", LUMEN_ID], (err) => err && log("lumen: did not open", err)),
        onChange: () => {
          refreshTray()
          showPicture()
        },
        onWhy: (part) => void askWhy(part),
        log,
      })
    : null

/** Joined (#3941): Lumen has no window, its page is the picture in the orb. */
const pictureUrl = (): string => (lumen?.state.joined ? `${LUMEN_URL}/` : "")
let pictureSent = ""
function showPicture(): void {
  if (pictureUrl() === pictureSent) return
  pictureSent = pictureUrl()
  sendToOrb("orb:picture", pictureSent)
}

/** Out of the way of typing (#3941): watched only while the orb is there. */
let writing: { stop: () => void } | null = null
let lastWriting = STILL
function watchTyping(): void {
  const want = process.platform === "darwin" && orbVisible()
  if (want && !writing) {
    const send = (w: Writing): void => sendToOrb("orb:writing", (lastWriting = w))
    writing = watchWriting({ binary: helperPath(process.env, homedir()), onChange: send, log })
    whenOrbLoaded(() => send(lastWriting)) // what was said while the page was loading
  } else if (!want && writing) {
    writing.stop()
    writing = null
  }
}

// --- The side model (#3942): it may move and resize the orb during a talk.
// Only on macOS, and with a daemon on this machine: it reads this screen. ---

const SIDE = process.platform === "darwin" && !DAEMON_REMOTE
let sideSeat: SideSeat | null = null
let sideSeatFailed = false
async function refreshSide(): Promise<void> {
  if (!SIDE) return
  try {
    const next = await readSeat(DAEMON.url)
    sideSeatFailed = false
    if (next?.backends.join() === sideSeat?.backends.join()) return
    sideSeat = next
    log(`orb: side model ${next ? `on, asks ${next.backends.join(", then ") || "nobody: no key"}` : "off on the node"}`)
    refreshTray()
  } catch (err) {
    // Logged once per outage; what was known stays.
    if (!sideSeatFailed) log("orb: could not ask the node about the side model", err)
    sideSeatFailed = true
  }
}

const screenAt = (at: { x: number; y: number }) => screen.getDisplayNearestPoint({ x: Math.round(at.x), y: Math.round(at.y) }).workArea
const follow = new OrbFollow({
  pointer: () => screen.getCursorScreenPoint(),
  ball: orbBall,
  area: screenAt,
  caret: () => lastWriting.caret,
  typing: () => lastWriting.typing,
  move: (ask) => orbElement(ask, "side"),
  moved: () => side.acted(),
  log,
})
const side: OrbSide = new OrbSide({
  on: () => !!sideSeat && settings.orbSide,
  rest: orbRest,
  windows: async (area) => onArea(await readWindows(), area),
  pointer: () => screen.getCursorScreenPoint(),
  picture: () => !!pictureUrl(),
  typing: () => lastWriting.typing,
  keepWords: () => orbTextAlways,
  ask: (look) => askSeat(DAEMON.url, look),
  move: (ask) => orbElement(ask, "side"),
  follow,
  thing: (line) => askThing(DAEMON.url, line),
  log,
})

/** The orb's switch in Settings › Voice (#3962). */
const nodeSwitches = SIDE ? new NodeSwitches({ daemon: DAEMON.url, side: () => settings.orbSide, change: (orbSide) => changeSetting({ orbSide }), log }) : null

/** The longest line the orb's page may say it is at. */
const PHRASE_MAX = 400
/** The words the voice says now, to mark what they name (#3942). Never written down. */
function hearPhrases(): void {
  ipcMain.on("orb:phrase", (e, text: unknown) => {
    if (isOrbFrame(e) && typeof text === "string" && text.length <= PHRASE_MAX) side.phrase(text)
  })
}

function lumenRow(): TrayState["lumen"] {
  if (!lumen) return undefined
  const { running, on, opens } = lumen.state
  const installed = running || ["/Applications", join(homedir(), "Applications")].some((d) => existsSync(join(d, "Lumen.app")))
  return installed ? { running, on, opens } : undefined
}

function trayState(): TrayState {
  return {
    windowVisible: !!win && !win.isDestroyed() && win.isVisible(),
    daemon: daemonStatus,
    busy: daemonBusy,
    settings,
    loginItemSupported: LOGIN_ITEM_SUPPORTED,
    startRefusal: startRefusal(daemonStatus, DAEMON, daemonManaged),
    remote: DAEMON_REMOTE,
    orbVisible: orbVisible(),
    talkLine: talkModeLine(globalKeyMode(), KEY_LABEL),
    orbAgents: agents,
    orbDefault: agentDefault,
    appBuild: APP_BUILD,
    welcome: WELCOME,
    mutes,
    side: sideSeat ? sideNote(sideSeat) : undefined,
    lumen: lumenRow(),
  }
}

// "See it work" (#3512): the orb reads out how a talk goes, phrase by phrase,
// recording and sending nothing. Not over a talk that is under way.
function seeItWork(): void {
  if (voiceBusy()) return
  if (!orbVisible()) showOrb()
  whenOrbLoaded(() => note("See it work", tourText(KEY_LABEL)))
}

function refreshTray(): void {
  updateTray(trayActions, trayState())
}

// The orb and the global talk key, as the settings say. The key's start and
// stop go to the orb page, which records as when the orb itself is held.
function applyTalkKey(): void {
  applyGlobalKey(
    settings.globalKey,
    WAYLAND,
    (edge) => {
      if (edge === "start" && !orbVisible()) showOrb()
      sendToOrb("orb:talk", edge)
    },
    log,
  )
}

async function refreshAgents(): Promise<void> {
  const [next, def] = await Promise.all([orbAgents(), nodeDefault()])
  if (JSON.stringify(next) === JSON.stringify(agents) && def === agentDefault) return
  agents = next
  agentDefault = def
  refreshTray()
}

function changeSetting(change: Partial<AppSettings>): void {
  if (change.globalKey) {
    // Turned on: on macOS a permission is asked first, with the reason (v3 Q2).
    void askForGlobalKey().then((yes) => applySetting({ globalKey: yes }))
    return
  }
  applySetting(change)
}

function applySetting(change: Partial<AppSettings>): void {
  settings = { ...settings, ...change }
  if ("orbVisible" in change) (settings.orbVisible ? showOrb : hideOrb)()
  if ("globalKey" in change) applyTalkKey()
  if ("orbSounds" in change) sendToOrb("orb:sounds", settings.orbSounds)
  if ("openAtLogin" in change && !applyLoginItem()) {
    // The system kept its own value: show that, not the wish.
    settings.openAtLogin = !settings.openAtLogin
    dialog.showErrorBox("Open at login was not changed", "The system refused it. On macOS this needs a signed copy of the app.")
  }
  try {
    saveSettings(app.getPath("userData"), settings)
  } catch (err) {
    log("could not save the settings", err)
  }
  if ("orbSide" in change) nodeSwitches?.tell()
  refreshTray()
}

/** Sets the system's login item to the saved choice; false when the system refused. */
function applyLoginItem(): boolean {
  if (!LOGIN_ITEM_SUPPORTED) return true
  try {
    if (app.getLoginItemSettings().openAtLogin === settings.openAtLogin) return true
    app.setLoginItemSettings({ openAtLogin: settings.openAtLogin })
    if (app.getLoginItemSettings().openAtLogin === settings.openAtLogin) return true
    log(`Open at login: the system kept ${!settings.openAtLogin}`)
  } catch (err) {
    log("could not change Open at login", err)
  }
  return false
}

async function pollDaemon(): Promise<void> {
  if (daemonBusy) return
  const next = await readStatus(DAEMON)
  if (next.running && (next.service === "launchd" || next.service === "systemd")) managedSeen = next.service
  const managed = next.running ? daemonManaged : managedService() ?? managedSeen
  const changed = JSON.stringify(next) !== JSON.stringify(daemonStatus) || managed !== daemonManaged
  if (next.running !== daemonStatus?.running) sendToOrb("orb:offline", !next.running)
  daemonStatus = next
  daemonManaged = managed
  if (changed) refreshTray()
}

/** "Always show the orb's text" (#3576): the daemon's voice.orbTextAlways,
 *  set in Settings › Voice. Off (the default): the words show on hover. */
let orbTextAlways = false
let orbTextFailed = false
async function readOrbText(): Promise<void> {
  try {
    const r = await fetch(`${DAEMON.url}/voice/settings`, { signal: AbortSignal.timeout(3_000) })
    if (!r.ok) throw new Error(`voice settings answered ${r.status}`)
    const next = orbTextAlwaysOf(await r.json())
    orbTextFailed = false
    if (next === null || next === orbTextAlways) return
    orbTextAlways = next
    log(`orb: words ${next ? "always shown" : "shown on hover"} (voice.orbTextAlways)`)
    sendToOrb("orb:text-always", next)
  } catch (err) {
    // Logged once per outage; the orb keeps what it had.
    if (!orbTextFailed) log("orb: could not read voice.orbTextAlways; keeping the last value", err)
    orbTextFailed = true
  }
}

const BUSY_LABEL = { start: "starting", stop: "stopping", restart: "restarting when idle" } as const

/** Restart waits for running tasks, but still restarts the daemon: ask first. */
async function confirmRestart(): Promise<boolean> {
  const opts = {
    type: "question" as const,
    buttons: ["Restart when idle", "Cancel"],
    defaultId: 1,
    cancelId: 1,
    message: "Restart the AgentX daemon?",
    detail:
      "It waits until no task is running (up to 30 minutes), then restarts. If tasks are still running then, it does not restart.\n\nRuns: agentx daemon restart --when-idle --abort-on-timeout",
  }
  const r = win && !win.isDestroyed() && win.isVisible() ? await dialog.showMessageBox(win, opts) : await dialog.showMessageBox(opts)
  return r.response === 0
}

async function daemonAction(action: "start" | "stop" | "restart"): Promise<void> {
  if (daemonBusy || DAEMON_REMOTE) return // the CLI acts on this machine's daemon, not the remote one
  if (action === "restart" && !(await confirmRestart())) return
  if (action === "start") {
    // Checked again now: launchd may have loaded the job since the last poll.
    const refusal = startRefusal(await readStatus(DAEMON), DAEMON, managedService() ?? managedSeen)
    if (refusal) {
      dialog.showErrorBox("Could not start the daemon", `Not started: ${refusal}.`)
      await pollDaemon()
      return
    }
  }
  if (daemonBusy) return
  daemonBusy = BUSY_LABEL[action]
  refreshTray()
  log(`daemon ${action} (${DAEMON.url})`)
  try {
    if (action === "stop") {
      stopDaemon(await readStatus(DAEMON)) // throws with the reason when Stop is not allowed
      await waitFor(async () => !(await readStatus(DAEMON)).running)
    } else {
      // Restart runs in the daemon's own folder (AGENTX_CONFIG, else what it reports); Start only with AGENTX_CONFIG.
      const target = action === "restart" ? restartTarget(DAEMON, await readStatus(DAEMON)) : DAEMON
      if (!target) throw new Error("the daemon did not say which folder it runs in; set AGENTX_CONFIG to its agentx.json")
      await runCli(target, cliArgs(action, target.config))
      await waitFor(async () => (await readStatus(DAEMON)).running)
    }
  } catch (err) {
    log(`daemon ${action} failed`, err)
    dialog.showErrorBox(`Could not ${action} the daemon`, err instanceof Error ? err.message : String(err))
  } finally {
    daemonBusy = null
    daemonStatus = null
    await pollDaemon()
    if (action !== "stop" && win && !win.isDestroyed()) void win.loadURL(HUB)
  }
}

/** Waits up to 6 min (the daemon finishes running tasks before it stops). */
async function waitFor(ok: () => Promise<boolean>, limitMs = 6 * 60_000): Promise<void> {
  const t0 = Date.now()
  while (Date.now() - t0 < limitMs) {
    if (await ok()) return
    await new Promise((r) => setTimeout(r, 1000))
  }
  throw new Error("the daemon did not answer as expected in time; check it with: agentx daemon status")
}

// --- Microphone: dashboard pages only, audio only ---

function guardDevices(): void {
  const ses = session.defaultSession
  ses.setPermissionRequestHandler((wc, permission, callback, details) => {
    if (permission !== "media") return callback(false)
    const origin = details.requestingUrl || wc.getURL()
    const types = (details as { mediaTypes?: string[] }).mediaTypes
    // The orb page (a local file) records too: audio only, its own window only,
    // and not the picture shown in it (#3941).
    const orb = isOrbContents(wc) && details.isMainFrame && !!types?.length && types.every((t) => t === "audio")
    const ok = orb || allowsMedia(origin, BASE, types)
    if (!ok || process.platform !== "darwin") return callback(ok)
    // macOS asks the person once; the answer is kept in System Settings.
    systemPreferences
      .askForMediaAccess("microphone")
      .then(callback)
      .catch((err) => {
        log("microphone access request failed", err)
        callback(false)
      })
  })
  ses.setPermissionCheckHandler((wc, permission, origin, details) => permission === "media" && (isDashboardOrigin(origin, BASE) || (!!wc && isOrbContents(wc) && details.isMainFrame)))
}

// --- Menus ---

function appMenu(): void {
  const restart = { label: "Restart AgentX", click: restartApp }
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      // macOS: the standard app menu, with Restart AgentX above Quit (#3108).
      process.platform === "darwin"
        ? {
            label: app.name,
            submenu: [
              { role: "about" },
              { type: "separator" },
              { role: "services" },
              { type: "separator" },
              { role: "hide" },
              { role: "hideOthers" },
              { role: "unhide" },
              { type: "separator" },
              restart,
              { role: "quit" },
            ],
          }
        : { label: "File", submenu: [restart, { role: "quit" }] },
      { role: "editMenu" },
      {
        label: "View",
        submenu: [
          { label: "Open Hub", accelerator: "CmdOrCtrl+1", click: () => (showWindow(), void win?.loadURL(HUB)) },
          { role: "reload" },
          { role: "togglefullscreen" },
          { type: "separator" },
          { role: "toggleDevTools" },
        ],
      },
      { role: "windowMenu" },
    ]),
  )
}

// --- Start ---

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  // Windows and Linux: a link opened while the app runs arrives in the second
  // instance's argv. Read it before showing the window, so the link's page loads.
  app.on("second-instance", (_event, argv) => {
    const link = deepLinkFromArgv(argv)
    if (link) deepLinks.push(link)
    else showWindow()
  })
  // macOS: links arrive here, also before whenReady when a link starts the app.
  app.on("open-url", (event, url) => {
    event.preventDefault()
    deepLinks.push(url)
  })
  // Windows and Linux: a link that starts the app is in its own argv.
  const launchLink = deepLinkFromArgv(process.argv)
  if (launchLink) deepLinks.push(launchLink)
  app.on("activate", showWindow) // macOS: Dock click
  app.on("before-quit", () => {
    quitting = true
  })
  app.on("will-quit", (event) => {
    stopGlobalKey()
    writing?.stop()
    if (!mutes.speaker) return
    // The daemon outlives this app: its voices are heard again first.
    event.preventDefault()
    void muteQueue(false).finally(() => app.exit(0))
  })
  app.on("window-all-closed", () => {
    // Stay in the top bar; Quit is in the tray menu and the app menu.
  })
  app
    .whenReady()
    .then(() => {
      log(`started: ${APP_BUILD}, dashboard ${BASE}, daemon ${DAEMON.url}`)
      const firstRun = !existsSync(settingsPath(app.getPath("userData")))
      settings = loadSettings(app.getPath("userData"), (err) => log("settings unreadable, using the defaults", err))
      // First run: keep the system's login item as it is, not the default.
      if (firstRun && LOGIN_ITEM_SUPPORTED) settings.openAtLogin = app.getLoginItemSettings().openAtLogin
      // The menu shows what the system holds, even when it refused the saved choice.
      if (!applyLoginItem()) settings.openAtLogin = app.getLoginItemSettings().openAtLogin
      guardDevices()
      appMenu()
      setupOrb({
        resources: RESOURCES,
        userData: app.getPath("userData"),
        log,
        onChange: () => (refreshTray(), watchTyping()),
        onClosed: () => {
          orbClosed()
          side.end()
        },
        mayShow: (url) => isAt(LUMEN_URL, url),
      })
      hearPhrases()
      setupPicture({ url: LUMEN_URL, shown: pictureUrl, isOrb: isOrbFrame, isOrbContents, send: sendToOrb, focus: focusOrb })
      setupOrbVoice({
        base: BASE,
        daemonUrl: DAEMON.url,
        agent: () => settings.orbAgent,
        isOrb: (e) => isOrbFrame(e),
        show: (view) => {
          showOrbState(view)
          side.view(view)
        },
        send: sendToOrb,
        log,
        lumen: lumen ?? undefined,
      })
      lumen?.follow()
      nodeSwitches?.follow()
      // A crash or Restart AgentX leaves the daemon as it was: start with the sound on.
      void muteQueue(false)
      // Qwen Live in the orb (#2796): only with a daemon on this machine.
      setupOrbLive({
        daemonUrl: DAEMON.url,
        remote: DAEMON_REMOTE,
        isOrb: (e) => isOrbFrame(e),
        send: (channel, ...args) => {
          sendToOrb(channel, ...args)
          if (channel === "orb:live-said") side.said(String(args[0]))
          else if (channel === "orb:live-end") side.end()
        },
        log,
      })
      // A locked screen counts as away: each poll says so, as the Swift widget did (#2726).
      let screenLocked = false
      powerMonitor.on("lock-screen", () => (screenLocked = true))
      powerMonitor.on("unlock-screen", () => (screenLocked = false))
      // Agent calls ring on the orb while it is open, as on the old widget (#2523).
      setupOrbCalls({
        locked: () => screenLocked,
        // Presence (#2854): the daemon reads active, idle or away from it.
        idleSeconds: () => powerMonitor.getSystemIdleTime(),
        daemonUrl: DAEMON.url,
        orbOpen: orbVisible,
        nameOf: (id) => agents.find((a) => a.id === id)?.name || "",
        isOrb: (e) => isOrbFrame(e),
        send: sendToOrb,
        log,
        // The phone ring ships here (#2963).
        resources: RESOURCES,
        // An answered call opens live, as a talk the owner starts does.
        live: callLive,
      })
      ipcMain.handle("orb:sounds", (e) => isOrbFrame(e) && settings.orbSounds)
      ipcMain.handle("orb:text-always", (e) => isOrbFrame(e) && orbTextAlways)
      ipcMain.handle("orb:offline", (e) => isOrbFrame(e) && daemonStatus?.running === false)
      ipcMain.handle("orb:mutes", (e) => (isOrbFrame(e) ? mutes : { mic: false, speaker: false }))
      ipcMain.on("orb:mute", (e, which: unknown, off: unknown) => {
        if (!isOrbFrame(e) || typeof off !== "boolean") return
        if (which === "mic" || which === "speaker") setMutes({ [which]: off })
      })
      // #2721: the agent's name on the pill (or a right-click on the orb)
      // opens the same list as the tray's "Orb talks to"; the pick is the
      // orbAgent setting, so the next talk goes to it. The orb's switches
      // (mutes, Lumen) are under it, also while there is no agent yet.
      ipcMain.on("orb:pick-agent", (e) => {
        if (!isOrbFrame(e)) return
        const state = trayState()
        if (!state.orbAgents.length) {
          log("orb: the agent list is empty (the dashboard has not answered yet); asking again")
          void refreshAgents()
        }
        Menu.buildFromTemplate(orbMenu(state, trayActions)).popup({ window: BrowserWindow.fromWebContents(e.sender) ?? undefined })
      })
      void refreshAgents()
      void refreshSide()
      setInterval(() => {
        void refreshAgents()
        void refreshSide()
      }, 60_000)
      if (settings.orbVisible) showOrb()
      applyTalkKey()
      if (WELCOME) {
        setupWelcome({ resources: RESOURCES, log, keyLabel: KEY_LABEL, tour: seeItWork, done: () => applySetting({ welcomeDone: true }) })
        // Opens by itself until Done, and only while a switch is still off.
        void readAllowed()
          .then(({ allowed }) => showAtLaunch(settings.welcomeDone, allowed) && openWelcome())
          .catch((err) => log("welcome: could not read the switches", err))
      }
      createTray(RESOURCES, trayActions, trayState())
      void pollDaemon()
      void readOrbText()
      setInterval(() => {
        void pollDaemon()
        // A change in Settings › Voice reaches a shown orb within 5 s, no restart.
        if (orbVisible()) void readOrbText()
        // A daemon that restarted has its sound on again.
        if (mutes.speaker) void muteQueue(true)
      }, 5000)
      // Off: the app starts in the tray only; the window loads on first Show.
      if (settings.showOnLaunch) showWindow()
      registerDeepLink()
      // The window can exist now: run links that came before ready.
      deepLinks.ready()
    })
    .catch((err) => {
      log("start failed", err)
      app.exit(1)
    })
}
