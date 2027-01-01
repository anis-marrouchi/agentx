// The tray menu as plain data: what it shows for the window, the daemon and
// the settings. Electron types only, so it can be tested with plain Node
// (test/menu.test.mjs).

import type { MenuItemConstructorOptions } from "electron"
import { canStop, type DaemonStatus } from "./daemon.js"
import type { AppSettings, CloseAction } from "./settings.js"

/** What the menu shows; the menu is built again whenever it changes. */
export interface TrayState {
  windowVisible: boolean
  daemon: DaemonStatus | null // null: not checked yet
  /** A Start / Stop / Restart is under way. */
  busy: string | null
  settings: AppSettings
  /** Open at login is not offered where Electron cannot set it (Linux). */
  loginItemSupported: boolean
  /** Why Start is off while the daemon is down (startRefusal in daemon.ts), e.g.
   *  "kept by launchd tn.noqta.agentx"; null when Start is allowed. */
  startRefusal: string | null
  /** The daemon URL is not this machine: Start, Stop and Restart would act on the local daemon. */
  remote: boolean
  /** The floating orb window is shown. */
  orbVisible: boolean
  /** The talk line: which way the global key works now (talkModeLine in talk-key.ts). */
  talkLine: string
  /** The agents the orb can talk to (empty until the daemon answered). */
  orbAgents: readonly { id: string; name: string }[]
  /** The daemon's node.defaultAgent, used while none is chosen. */
  orbDefault?: string
  /** Which build this app is (buildLine in build-info.ts); absent: not shown. */
  appBuild?: string
  /** The welcome's three switches are offered (#3512): macOS only. */
  welcome?: boolean
  mutes: OrbMutes
  /** What the side model reads and where it goes (#3942); absent: the node has it off, its row is not shown. */
  side?: string
  /** Lumen, the answer window; absent: not installed, its rows are not shown. */
  lumen?: { on: boolean; opens: boolean; running: boolean }
}

/** What the orb has switched off. Both are on again each time the app starts. */
export interface OrbMutes {
  mic: boolean
  speaker: boolean
}

export interface TrayActions {
  onToggleWindow: () => void
  onToggleOrb: () => void
  onQuit: () => void
  /** Starts the desktop app again (#3108); the daemon and the dashboard keep running. */
  onRestartApp: () => void
  onDaemon: (action: "start" | "stop" | "restart") => void
  onSetting: (change: Partial<AppSettings>) => void
  /** Opens the welcome: the three switches, "See it work", what is sent (#3512). */
  onWelcome?: () => void
  onMute: (change: Partial<OrbMutes>) => void
  onLumen: (change: "open" | { on: boolean } | { opens: boolean }) => void
}

function daemonLine(s: TrayState): string {
  if (s.busy) return `Daemon: ${s.busy}…`
  if (!s.daemon) return "Daemon: checking…"
  if (!s.daemon.running) return "Daemon: stopped"
  const by = s.daemon.service && s.daemon.service !== "none" ? ` (kept by ${s.daemon.service})` : ""
  return `Daemon: running${by}`
}

type OrbAgentState = Pick<TrayState, "orbAgents" | "orbDefault"> & { settings: Pick<AppSettings, "orbAgent"> }

/** The agent the orb talks to: the chosen one, or the node's default (then its first) while none is chosen or it is gone. */
export function currentOrbAgent(s: OrbAgentState): { id: string; name: string } | undefined {
  const list = s.orbAgents
  return list.find((x) => x.id === s.settings.orbAgent) || list.find((x) => x.id === s.orbDefault) || list[0]
}

/** One radio item per agent, the current one checked: the tray's submenu
 *  and the orb's agent list (#2721) are the same list. */
export function orbAgentItems(s: OrbAgentState, a: Pick<TrayActions, "onSetting">): MenuItemConstructorOptions[] {
  const current = currentOrbAgent(s)
  return s.orbAgents.map((x) => ({
    label: x.name === x.id ? x.id : `${x.name} (${x.id})`,
    type: "radio" as const,
    checked: x.id === current?.id,
    click: () => a.onSetting({ orbAgent: x.id }),
  }))
}

/** "Orb talks to": the current agent, with the list to pick another. */
function orbAgentMenu(s: TrayState, a: TrayActions): MenuItemConstructorOptions {
  const current = currentOrbAgent(s)
  if (!current) return { label: "Orb talks to: no agent yet", enabled: false }
  return { label: `Orb talks to: ${current.name}`, submenu: orbAgentItems(s, a) }
}

/** The two mutes, and Lumen's rows while it is installed: the same in the
 *  tray and in the orb's right-click menu. */
function orbSwitches(s: Pick<TrayState, "mutes" | "lumen">, a: Pick<TrayActions, "onMute" | "onLumen">): MenuItemConstructorOptions[] {
  const l = s.lumen
  return [
    { label: "Mute microphone", type: "checkbox", checked: s.mutes.mic, click: (item) => a.onMute({ mic: item.checked }) },
    { label: "Mute speaker", type: "checkbox", checked: s.mutes.speaker, click: (item) => a.onMute({ speaker: item.checked }) },
    ...(l
      ? [
          { type: "separator" as const },
          { label: "Open Lumen", click: () => a.onLumen("open") },
          // Lumen keeps its own settings: they can be changed only while it runs.
          { label: "Answers in Lumen", type: "checkbox" as const, checked: l.on, enabled: l.running, click: (item: { checked: boolean }) => a.onLumen({ on: item.checked }) },
          ...(l.on
            ? [{ label: "Open when an agent speaks", type: "checkbox" as const, checked: l.opens, click: (item: { checked: boolean }) => a.onLumen({ opens: item.checked }) }]
            : []),
        ]
      : []),
  ]
}

/** The orb's right-click menu: who it talks to, then its switches. */
export function orbMenu(s: OrbAgentState & Pick<TrayState, "mutes" | "lumen">, a: Pick<TrayActions, "onSetting" | "onMute" | "onLumen">): MenuItemConstructorOptions[] {
  const agents = orbAgentItems(s, a)
  return [...(agents.length ? agents : [{ label: "No agent yet", enabled: false }]), { type: "separator" }, ...orbSwitches(s, a)]
}

/** The menu, as plain data (no Electron calls), so its shape is easy to check. */
export function menuTemplate(s: TrayState, a: TrayActions): MenuItemConstructorOptions[] {
  const d = s.daemon
  const idle = !s.busy && d !== null && !s.remote
  const far = s.remote ? " (on another machine)" : ""
  const stopHint = s.remote || !d?.running ? `Stop${far}` : d.service && d.service !== "none" ? `Stop (kept running by ${d.service})` : "Stop"
  const close = (value: CloseAction): MenuItemConstructorOptions => ({
    label: value === "hide" ? "Hide to the tray" : "Quit the app",
    type: "radio",
    checked: s.settings.closeAction === value,
    click: () => a.onSetting({ closeAction: value }),
  })
  return [
    { label: s.windowVisible ? "Hide AgentX" : "Show AgentX", click: a.onToggleWindow },
    { label: s.orbVisible ? "Hide orb" : "Show orb", click: a.onToggleOrb },
    { label: s.talkLine, enabled: false },
    orbAgentMenu(s, a),
    {
      label: "Global talk key",
      type: "checkbox",
      checked: s.settings.globalKey,
      click: (item) => a.onSetting({ globalKey: item.checked }),
    },
    {
      label: "Orb sounds",
      type: "checkbox",
      checked: s.settings.orbSounds,
      click: (item) => a.onSetting({ orbSounds: item.checked }),
    },
    ...(s.side
      ? [{ label: "Orb makes room by itself", type: "checkbox" as const, checked: s.settings.orbSide, toolTip: s.side, click: (item: { checked: boolean }) => a.onSetting({ orbSide: item.checked }) }]
      : []),
    ...orbSwitches(s, a),
    { type: "separator" },
    { label: daemonLine(s), enabled: false },
    // Never a second daemon next to one launchd/systemd runs, nor one started in a guessed folder.
    // A daemon on another machine (judged from its URL, so also when it is down):
    // the CLI would start or restart this machine's daemon, and its pid is not a process here.
    {
      label: s.remote ? `Start${far}` : d && !d.running && s.startRefusal ? `Start (${s.startRefusal})` : "Start",
      enabled: idle && !d?.running && !s.startRefusal,
      click: () => a.onDaemon("start"),
    },
    // A daemon under launchd/systemd comes straight back from a stop; Restart covers it.
    { label: stopHint, enabled: idle && !!d && canStop(d), click: () => a.onDaemon("stop") },
    // Asks first, then waits for running tasks (agentx daemon restart --when-idle).
    { label: s.remote ? `Restart${far}` : "Restart…", enabled: idle && !!d?.running, click: () => a.onDaemon("restart") },
    { type: "separator" },
    {
      label: "Open at login",
      type: "checkbox",
      checked: s.settings.openAtLogin,
      enabled: s.loginItemSupported,
      sublabel: s.loginItemSupported ? undefined : "Not available on Linux",
      click: (item) => a.onSetting({ openAtLogin: item.checked }),
    },
    {
      label: "Show the window at launch",
      type: "checkbox",
      checked: s.settings.showOnLaunch,
      click: (item) => a.onSetting({ showOnLaunch: item.checked }),
    },
    { label: "Closing the window", submenu: [close("hide"), close("quit")] },
    // macOS: the way back to the welcome after Done (#3512).
    ...(s.welcome && a.onWelcome ? [{ label: "Welcome…", click: a.onWelcome }] : []),
    { type: "separator" },
    // The way out when the app stops answering (#3106), without a terminal.
    { label: "Restart AgentX", click: a.onRestartApp },
    ...(s.appBuild ? [{ label: s.appBuild, enabled: false }] : []),
    { label: "Quit AgentX", click: a.onQuit },
  ]
}
