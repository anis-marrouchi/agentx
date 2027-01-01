// The welcome's rules (#3428, #3512): the three switches macOS asks for, the
// one to allow next, what is sent and to whom, and the words of "See it
// work". Kept free of Electron so plain Node can test them
// (test/welcome.test.mjs); welcome-window.ts shows them.

// The helper is a Mac app: its path is always POSIX, even in tests on Windows.
import { posix } from "path"
const { join } = posix

export type Grant = "microphone" | "accessibility" | "screen"

export interface Step {
  grant: Grant
  title: string
  /** Why it is needed, in one line. */
  why: string
  /** Who macOS asks about: this app, or AgentX Helper (apps/mac-helper). */
  who: "app" | "helper"
  /** The pane in System Settings where the switch is. */
  pane: string
}

const PANE = "x-apple.systempreferences:com.apple.preference.security?"

export const STEPS: readonly Step[] = [
  { grant: "microphone", title: "Microphone", why: "AgentX hears you only while you hold the orb or the talk key.", who: "app", pane: `${PANE}Privacy_Microphone` },
  { grant: "accessibility", title: "Accessibility", why: "AgentX Helper clicks and types for you, and keeps the orb off your cursor.", who: "helper", pane: `${PANE}Privacy_Accessibility` },
  { grant: "screen", title: "Screen Recording", why: "AgentX Helper reads the screen to find what you name.", who: "helper", pane: `${PANE}Privacy_ScreenCapture` },
]

export type Allowed = Record<Grant, boolean>

/** The first switch not yet on, or null when all three are. */
export function nextGrant(allowed: Allowed): Grant | null {
  return STEPS.find((s) => !allowed[s.grant])?.grant ?? null
}

/** The line under the heading. */
export function talkLine(key: string): string {
  return `Hold the orb or ${key}, speak, let go.`
}

/** What is sent, and to whom. */
export const PRIVACY: readonly { what: string; where: string }[] = [
  { what: "Your voice", where: "Turned into text on this Mac, or by ElevenLabs if you add an ElevenLabs key." },
  { what: "Your words", where: "Go to AgentX on this Mac, which sends them to your agent's model provider." },
  { what: "Your typing", where: "Noticed on this Mac so the orb steps aside: that you type and where the cursor is, never what." },
  { what: "Your screen", where: "Read on this Mac only when you ask for something on it; the model sees what is read." },
  { what: "Answers", where: "Spoken by macOS, or by ElevenLabs for an agent set to use it." },
  { what: "See it work", where: "Stays on this Mac, sends nothing and clicks nothing." },
]

/** "See it work": what the orb reads out, phrase by phrase. Nothing is recorded or sent. */
export function tourText(key: string): string {
  return (
    `This is the orb. Hold it, or hold ${key}, and speak. ` +
    "Let go, and your words go to your agent. " +
    "Its answer shows here and is spoken. " +
    "Ask for something on the screen, and AgentX Helper reads it, then clicks or types. " +
    "That was only a show: nothing was recorded or sent."
  )
}

/** Opens by itself at launch until Done, and only while a switch is still
 *  off: a Mac where all three are on already never sees it pop up. `done`
 *  is false only on a fresh install (settings.ts), so an upgrade never does. */
export function showAtLaunch(done: boolean, allowed: Allowed): boolean {
  return !done && nextGrant(allowed) !== null
}

/** The helper binary: AGENTX_DESKTOP_HELPER, then AGENTX_MAC_HELPER, then the
 *  installed app (as src/computer-use/helper.ts finds it). */
export function helperPath(env: Record<string, string | undefined>, home: string): string {
  return env.AGENTX_DESKTOP_HELPER?.trim() || env.AGENTX_MAC_HELPER?.trim() || join(home, "Applications", "AgentX Helper.app", "Contents", "MacOS", "agentx-mac-helper")
}

/** The .app around the helper binary (…/X.app/Contents/MacOS/bin), or null
 *  for a bare binary. Started through it, macOS asks about AgentX Helper
 *  itself; as a child process, macOS answers for the app that started it. */
export function helperApp(binary: string): string | null {
  const app = posix.dirname(posix.dirname(posix.dirname(binary)))
  return app.endsWith(".app") && binary.startsWith(join(app, "Contents", "MacOS") + "/") ? app : null
}

/** The helper's `trusted` / `ask-access` answer: `{ok, trusted, screen}`.
 *  Anything else (no helper, an old helper without `screen`) reads as off. */
export function parseHelperAccess(stdout: string): { accessibility: boolean; screen: boolean } | null {
  try {
    const d = JSON.parse(stdout) as { ok?: unknown; trusted?: unknown; screen?: unknown }
    if (!d || d.ok !== true) return null
    return { accessibility: d.trusted === true, screen: d.screen === true }
  } catch {
    return null
  }
}
