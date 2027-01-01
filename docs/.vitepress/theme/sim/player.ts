// --- The desktop simulator's player (#2639) ---
//
// Runs a scenario's steps one after the other against a scene (the desktop:
// windows, terminal, pointer, caption) and an AppBridge (the AgentX window).
// Pure TS with no DOM, so a test can pass a fake scene and a fake bridge.

import type { AppBridge, Form, OrbCmd, Scenario, SimChat, SimRect, Step, Win } from "./types"

/** A spot in the chat app window the pointer can go to: a chat in the
 *  list, the open chat's Start button, or its message box. */
export type ChatSpot = { chat: string } | "start" | "composer"

/** Where the app's page sits in the scene: its top-left corner in scene px,
 *  and how many scene px one app px takes (the app may be drawn scaled). */
export interface AppOrigin { x: number; y: number; scale?: number }

/** What the player needs from the desktop. DesktopSim.vue implements it. */
export interface SceneApi {
  /** Shows a line at the bottom of the scene; "" hides it. */
  caption(text: string): void
  /** Opens the Terminal window, or brings it to the front. */
  terminalOpen(title?: string): Promise<void>
  /** Types `text` at the prompt (`perCharMs` per character), presses Enter,
   *  then prints `output` one line at a time, `delayMs` apart. */
  terminalType(text: string, output: string[], delayMs: number, perCharMs: number): Promise<void>
  terminalClose(): Promise<void>
  /** Shows the AgentX window with its opening animation. */
  appOpen(): Promise<void>
  focus(win: Win): void
  /** Opens the chat app window with these chats, or brings it to the front. */
  chatOpen(chats: SimChat[], title?: string): Promise<void>
  /** Opens a chat of the list. */
  chatSelect(chat: string): Promise<void>
  /** Types the text in the open chat's message box (`perCharMs` per
   *  character) and sends it. */
  chatSend(text: string, perCharMs: number): Promise<void>
  /** A message arrives in a chat after `typingMs` of "typing…". */
  chatReceive(chat: string, text: string, typingMs: number): Promise<void>
  /** Where a spot of the chat window is, in scene px; null when not shown. */
  chatPoint(spot: ChatSpot): { x: number; y: number } | null
  /** Opens the Files or Browser window (on `page`: a file path or a tab id). */
  windowOpen(win: "files" | "browser", page?: string): Promise<void>
  windowClose(win: "files" | "browser"): Promise<void>
  /** Glides the pointer to (x, y) in scene px; resolves when it arrives. */
  moveCursorTo(x: number, y: number): Promise<void>
  /** Shows the click ring under the pointer. */
  clickPulse(): Promise<void>
  /** The orb: shows, moves or changes the ball, its words and its drawing. */
  orb(cmd: OrbCmd): Promise<void>
  /** Where the app's page is right now (measured, not cached). */
  appOrigin(): AppOrigin
}

export interface RunOptions {
  signal: AbortSignal
  /** 2 = twice as fast. Scales waits and typing, not the app's own work. */
  speed?: number
  /** Called before each step with its index. */
  onStep?(index: number, step: Step): void
  /** Awaited before each step; a paused player returns a promise here that
   *  resolves on resume (see createGate). */
  gate?(): Promise<void> | void
  /** The screen it plays on (default computer). See stepsFor. */
  form?: Form
}

/** The steps that play on this screen: those with no `on` or a matching
 *  one; on a phone, never the terminal, Files or Browser ones (a phone shows
 *  the app alone; the chat ones do play). */
export function stepsFor(s: Scenario, form: Form = "computer"): Step[] {
  return s.steps.filter((st) => (!st.on || st.on === form) && !(form === "phone" && /^(terminal|window)\./.test(st.do)))
}

export type RunResult = "done" | "aborted"

const TYPE_MS = 35
const LINE_MS = 120

export class Aborted extends Error { constructor() { super("aborted"); this.name = "AbortError" } }

/** Rejects as soon as the signal aborts, so a hung bridge call never holds a
 *  Restart. The underlying work is not cancelled, only no longer awaited. */
function race<T>(p: Promise<T> | T, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new Aborted())
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new Aborted())
    signal.addEventListener("abort", onAbort, { once: true })
    Promise.resolve(p).then(
      (v) => { signal.removeEventListener("abort", onAbort); resolve(v) },
      (e) => { signal.removeEventListener("abort", onAbort); reject(e) },
    )
  })
}

export function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return race(new Promise<void>((r) => setTimeout(r, Math.max(0, ms))), signal)
}

/** The centre of an app rect, in scene px. */
export function toScene(rect: SimRect, origin: AppOrigin): { x: number; y: number } {
  const k = origin.scale ?? 1
  return { x: origin.x + (rect.x + rect.w / 2) * k, y: origin.y + (rect.y + rect.h / 2) * k }
}

export async function runScenario(s: Scenario, scene: SceneApi, app: AppBridge, opts: RunOptions): Promise<RunResult> {
  const { signal } = opts
  const speed = opts.speed && opts.speed > 0 ? opts.speed : 1
  const ms = (n: number) => n / speed
  const run = <T>(p: Promise<T> | T) => race(p, signal)

  async function pointAt(target: string) {
    scene.focus("app")
    const rect = await run(app.rect(target))
    if (!rect) return
    const p = toScene(rect, scene.appOrigin())
    await run(scene.moveCursorTo(p.x, p.y))
    await run(scene.clickPulse())
  }

  async function pointAtChat(spot: ChatSpot) {
    scene.focus("chat")
    const p = scene.chatPoint(spot)
    if (!p) throw new Error(`not in the chat window: ${typeof spot === "string" ? spot : "chat " + spot.chat}`)
    await run(scene.moveCursorTo(p.x, p.y))
    await run(scene.clickPulse())
  }

  const steps = stepsFor(s, opts.form)
  try {
    for (let i = 0; i < steps.length; i++) {
      if (opts.gate) await run(opts.gate())
      if (signal.aborted) throw new Aborted()
      const step = steps[i]
      opts.onStep?.(i, step)
      switch (step.do) {
        case "caption": scene.caption(step.text); break
        case "wait": await sleep(ms(step.ms), signal); break
        case "terminal.open": await run(scene.terminalOpen(step.title)); break
        case "terminal.type":
          await run(scene.terminalType(step.text, step.output ?? [], ms(step.delayMs ?? LINE_MS), ms(TYPE_MS)))
          break
        case "terminal.close": await run(scene.terminalClose()); break
        case "app.open": await run(Promise.all([scene.appOpen(), app.load(step.hash, s.seed)])); break
        case "app.go": scene.focus("app"); await run(app.go(step.hash)); break
        case "app.click": await pointAt(step.target); await run(app.click(step.target)); break
        case "app.type": await pointAt(step.target); await run(app.type(step.target, step.text, ms(TYPE_MS), step.after)); break
        case "app.push": await run(app.push(step.event)); break
        case "chat.open": await run(scene.chatOpen(step.chats, step.title)); break
        case "chat.select": await pointAtChat({ chat: step.chat }); await run(scene.chatSelect(step.chat)); break
        case "chat.start": await pointAtChat("start"); await run(scene.chatSend("/start", 0)); break
        case "chat.send": await pointAtChat("composer"); await run(scene.chatSend(step.text, ms(TYPE_MS))); break
        case "chat.receive": await run(scene.chatReceive(step.chat, step.text, ms(step.typingMs ?? 900))); break
        case "orb": { const { do: _do, on: _on, ...cmd } = step; await run(scene.orb(cmd)); break }
        case "focus": scene.focus(step.window); break
        case "window.open": await run(scene.windowOpen(step.window, step.page)); break
        case "window.close": await run(scene.windowClose(step.window)); break
      }
    }
    return "done"
  } catch (e) {
    if (signal.aborted || e instanceof Aborted) return "aborted"
    throw e
  }
}

/** A pause switch for RunOptions.gate. */
export function createGate() {
  let paused = false
  let release: (() => void) | null = null
  let held: Promise<void> | null = null
  return {
    get paused() { return paused },
    pause() { if (!paused) { paused = true; held = new Promise((r) => (release = r)) } },
    resume() { paused = false; release?.(); release = null; held = null },
    wait(): Promise<void> | void { return held ?? undefined },
  }
}
