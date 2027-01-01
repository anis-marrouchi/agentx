// The person's choices from the tray menu, kept in a JSON file in the app's
// userData folder so they survive a restart. Kept free of Electron so the
// rules can be tested with plain Node (test/settings.test.mjs).

import { existsSync, readFileSync, writeFileSync } from "fs"
import { join } from "path"

export type CloseAction = "hide" | "quit"

export interface AppSettings {
  /** Start the app when the person logs in (macOS and Windows). */
  openAtLogin: boolean
  /** Show the Hub window when the app starts; off starts in the tray only. */
  showOnLaunch: boolean
  /** What closing the window does: hide it to the tray, or quit the app. */
  closeAction: CloseAction
  /** Show the floating orb (#2265). */
  orbVisible: boolean
  /** The global talk key (⌥Space / Alt+Space). Off until the person turns it on:
   *  on macOS it needs a permission, asked only then (#2265 v3 Q2). */
  globalKey: boolean
  /** The agent the orb talks to; "" for the node's first agent (#2265 PR 3). */
  orbAgent: string
  /** The orb's sound cues: ready, sent, waiting, error (#2626). */
  orbSounds: boolean
  /** The side model may move and resize the orb during a talk (#3942). It works
   *  only where the node has its seat on, which is off until the owner sets it. */
  orbSide: boolean
  /** The welcome was closed with Done (#3512): it no longer opens by itself at launch.
   *  False only on a fresh install; a settings file from before reads as true. */
  welcomeDone: boolean
}

export const DEFAULT_SETTINGS: AppSettings = { openAtLogin: false, showOnLaunch: true, closeAction: "hide", orbVisible: true, globalKey: false, orbAgent: "", orbSounds: true, orbSide: true, welcomeDone: false }

export const SETTINGS_FILE = "settings.json"

export function settingsPath(userData: string): string {
  return join(userData, SETTINGS_FILE)
}

/** Known keys with the right type win; anything else falls back to the default. */
export function parseSettings(raw: unknown): AppSettings {
  const o = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {}
  return {
    openAtLogin: typeof o.openAtLogin === "boolean" ? o.openAtLogin : DEFAULT_SETTINGS.openAtLogin,
    showOnLaunch: typeof o.showOnLaunch === "boolean" ? o.showOnLaunch : DEFAULT_SETTINGS.showOnLaunch,
    closeAction: o.closeAction === "hide" || o.closeAction === "quit" ? o.closeAction : DEFAULT_SETTINGS.closeAction,
    orbVisible: typeof o.orbVisible === "boolean" ? o.orbVisible : DEFAULT_SETTINGS.orbVisible,
    globalKey: typeof o.globalKey === "boolean" ? o.globalKey : DEFAULT_SETTINGS.globalKey,
    orbAgent: typeof o.orbAgent === "string" ? o.orbAgent.slice(0, 200) : DEFAULT_SETTINGS.orbAgent,
    orbSounds: typeof o.orbSounds === "boolean" ? o.orbSounds : DEFAULT_SETTINGS.orbSounds,
    orbSide: typeof o.orbSide === "boolean" ? o.orbSide : DEFAULT_SETTINGS.orbSide,
    // A saved file without the key is a Mac set up before the welcome
    // existed: it never pops up there. Only a fresh install (no file) sees it.
    welcomeDone: typeof o.welcomeDone === "boolean" ? o.welcomeDone : true,
  }
}

/** Reads the file; a missing or broken file gives the defaults. */
export function loadSettings(userData: string, onError?: (err: unknown) => void): AppSettings {
  const file = settingsPath(userData)
  try {
    if (!existsSync(file)) return { ...DEFAULT_SETTINGS }
    return parseSettings(JSON.parse(readFileSync(file, "utf8")))
  } catch (err) {
    onError?.(err)
    return { ...DEFAULT_SETTINGS }
  }
}

export function saveSettings(userData: string, settings: AppSettings): void {
  writeFileSync(settingsPath(userData), JSON.stringify(settings, null, 2) + "\n")
}
