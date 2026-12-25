// Agent presence on the daemon's screen: the per-turn presence-mode
// decision and the agent's pointer during a live lesson. A plain spoken
// answer shows nothing here: the pill or the character's bubble has it.
// See src/decisions/seats/presence-mode.ts and src/voice/live-teach.ts.

import { execFile } from "child_process"
import { promisify } from "util"
import type { DaemonConfig } from "@/daemon/config"
import { heldInput } from "@/daemon/held-input"
import { askSeat, getSeatMode } from "@/decisions/seat"
import {
  PRESENCE_MODE_SEAT, asksToBeShown, presenceModeQuestions, presenceModeState, toPresence,
  type PresenceDecision, type PresenceMode, type PresenceModeAnswers,
} from "@/decisions/seats/presence-mode"
import { HELPER } from "@/computer-use/screen"
import { LiveTeach, closesByKeys, leavesApp, teachSystemPrompt, type TeachDeps, type TeachMode } from "@/voice/live-teach"
import { actWith, helperAct, openApp, readScreenView } from "@/voice/live-teach-screen"
import { scrollChecked, scrollFront } from "@/computer-use/act"
import { residentCall } from "@/computer-use/resident"
import { macAppBehind, macDefaultBrowser, macInstalledApps, macWindowVerb } from "@/computer-use/apps"
import { BROWSER, resolveNamedApp, windowWhat, type InstantCommand, type WindowVerb } from "@/voice/instant"
import type { Annotator } from "@/computer-use/annotate"
import type { PanelHost } from "@/computer-use/panel"
import { isExcludedApp, riskyKey } from "@/voice/safety"
import { IDLE_SECONDS, NO_POINTER, PresenceOverlay, presenceLook, reapPresence, withControls, type Presence, type PresenceLook, type StopGesture } from "@/voice/presence"
import type { LineModel } from "@/voice/talk-model"
import { talkSpeaker, type VoiceSettings } from "@/voice/agent-voice"
import { DEFAULT_LISTENER } from "@/voice/talk"

const run = promisify(execFile)
/** AgentX's own app (the orb and the Hub window), as the front app's name. */
const AGENTX_APP = /^agentx$/i
/** Budget for the per-turn decision; Jev answers in about half a second. */
const DECIDE_MS = 2_500
/** Held overlays are pinged this often, well inside the helper's idle timeout. */
const PING_MS = (IDLE_SECONDS * 1000) / 3
/** The tool's cursor stays this long after its last call (#2955). */
const TOOL_IDLE_MS = 20_000
type Agents = DaemonConfig["agents"]

/** The one overlay an agent has on screen. */
interface Slot {
  presence: Presence
  ping: NodeJS.Timeout
}

/** The lesson that holds an agent's overlay (#3382): the guard it asked
 *  for, and what its stop calls. A newer lesson replaces it. */
interface LessonClaim {
  guard: { esc: boolean; mouse: boolean } | null
  onStop: ((by: StopGesture) => void) | null
}

export interface PresenceHostDeps {
  /** The global voice settings (agentx.json `voice`). */
  voiceSettings?: () => VoiceSettings
  overlay?: (look: PresenceLook, agentId: string) => Presence
  /** The character as the agent's pointer (src/voice/guide.ts), or null
   *  while it is not on screen: then the drawn cursor points. */
  character?: (agentId: string) => Presence | null
  /** The tag beside the character for its ×, Skip and line (#1591):
   *  a tag-only overlay unless a test swaps it. */
  controls?: (look: PresenceLook, agentId: string) => Presence
  screen?: Pick<TeachDeps, "readScreen" | "act">
  frontmostApp?: () => Promise<string | null>
  openApp?: (name: string) => Promise<{ error: string | null }>
  /** Minimizes, closes or makes full screen the named app's front window,
   *  checked (#3476). Null when it worked, else why not. */
  windowVerb?: (app: string, verb: WindowVerb) => Promise<string | null>
  /** The app behind `skip` (front to back), for a window command said while
   *  AgentX's orb is in front (#3476, live-25cfd3e1). */
  appBehind?: (skip: string) => Promise<string | null>
  /** The agentx_computer tool's click and type, with all its checks, for
   *  the person's own spoken "click Send" / "type hello" (#3476). Any
   *  refusal (several matches, a risky button, nothing found) sends the
   *  words to the agent's turn instead. */
  computer?: (agentId: string, body: Record<string, unknown>) => Promise<{ status: number; body: unknown }>
  /** The big text panel (#3415): "bigger" resizes it with no model. */
  panel?: () => PanelHost | undefined
  /** On-screen marks (#3414/#3776): "close it", "hide it" or "clear the screen" clears them too. */
  annotate?: () => Annotator | undefined
  /** Installed app names for resolving named window commands (#3778). */
  installedApps?: () => string[]
  /** The default browser's app name, for "minimize the browser window" (#3778). */
  defaultBrowser?: () => Promise<string | null>
  /** Esc twice or the mouse stopped things, a lesson running or not (#3718). */
  onStop?: (how: string) => void
}

export interface PresenceTurn extends PresenceDecision {
  /** off: no seat, talk as before. shadow: logged only. active: acted on. */
  seat: "off" | "shadow" | "active"
  /** The app in front at this turn; a lesson the turn starts is about it. */
  app: string | null
}

/** Asks that start with doing something on screen: "scroll down", "open
 *  github.com", "click Sign in", "fill the name field". */
const DO_ON_SCREEN =
  /^\s*(?:(?:please|can you|could you|now|ok(?:ay)?|and)[,\s]+)*(scroll|click|tap|press|type|fill|submit|open|go\s+to|navigate|highlight|point\s+(?:to|at|out)|select|find)\b/i
/** …or name the screen anywhere in the sentence. */
const ABOUT_SCREEN = /\b(on\s+(?:the|my)\s+screen|this\s+(?:page|window|tab|app)|highlight|scroll\s+(?:up|down))\b/i

/**
 * A live talk turn (#2820) skips the presence check for speed. These
 * words bring it back (#2955), so "show me on screen", "teach me Numbers"
 * or "scroll down" start a lesson as they did before; plain talk stays fast.
 */
export function wantsScreen(message: string): boolean {
  return asksToBeShown(message) || DO_ON_SCREEN.test(message) || ABOUT_SCREEN.test(message)
}

/** A held answer lives this long: a run of spoken keys ("left", "left", "down")
 *  asks once, not once per key, and a switch of app is seen within a second (#3623). */
export const FRONT_TTL_MS = 800
let frontCache: { app: string; at: number } | null = null

export async function helperFrontmostApp(): Promise<string | null> {
  if (frontCache && Date.now() - frontCache.at < FRONT_TTL_MS) return frontCache.app
  const app = await askFrontmostApp()
  frontCache = app ? { app, at: Date.now() } : null
  return app
}

/** Forget the held answer (tests, and any caller that just changed the front app). */
export function forgetFrontmostApp(): void { frontCache = null }

async function askFrontmostApp(): Promise<string | null> {
  // The warm helper (#3633); an older one starts a process for `focused`.
  const front = await residentCall(["front"])
  if (!front.error && front.out.app) return String(front.out.app)
  try {
    const { stdout } = await run(HELPER, ["focused"], { timeout: 1500 })
    const app = (JSON.parse(stdout).app as string) || null
    if (app) return app
  } catch {
    // `focused` fails when nothing in the app has keyboard focus, as on a
    // web page after a point or scroll (#3407): ask Launch Services instead.
  }
  return lsFrontApp()
}

/** The front app's shown name from Launch Services, which needs no
 *  permission and no focused control. Null when it cannot be told. */
async function lsFrontApp(): Promise<string | null> {
  try {
    const { stdout: asn } = await run("lsappinfo", ["front"], { timeout: 1000 })
    if (!asn.trim()) return null
    const { stdout } = await run("lsappinfo", ["info", "-only", "name", asn.trim()], { timeout: 1000 })
    return /"LSDisplayName"="([^"]+)"/.exec(stdout)?.[1] ?? null
  } catch {
    return null
  }
}

export class PresenceHost {
  /** At most one overlay per agent. */
  private slots = new Map<string, Slot>()
  private lastMode = new Map<string, PresenceMode>()
  /** The lesson holding each agent's overlay: the tool's idle fade leaves it. */
  private lessons = new Map<string, LessonClaim>()
  private toolIdle = new Map<string, NodeJS.Timeout>()

  constructor(
    private agents: () => Agents,
    private log: (msg: string) => void,
    private deps: PresenceHostDeps = {},
  ) {}

  /** The presence-mode decision for one voice turn. Never throws; with the
   *  seat off or unsure, the answer is talk. */
  async decide(agentId: string, request: string): Promise<PresenceTurn> {
    const seat = getSeatMode(PRESENCE_MODE_SEAT)
    const look = presenceLook(agentId, this.agents()[agentId])
    if (seat === "off") return { ...toPresence(null, look.allowActions, request), seat, app: null }
    const app = await (this.deps.frontmostApp ?? helperFrontmostApp)()
    // It runs before the agent's turn, so it gets a hard budget: past it,
    // the turn goes ahead as talk rather than waiting on a slow backend.
    const ac = new AbortController()
    let timer: NodeJS.Timeout | undefined
    const result = await Promise.race([
      askSeat(
        PRESENCE_MODE_SEAT,
        presenceModeState({ agent: agentId, request, app, actionsAllowed: look.allowActions, previousMode: this.lastMode.get(agentId) ?? null }),
        presenceModeQuestions,
        { timeoutMs: DECIDE_MS, signal: ac.signal, incumbent: { mode: "talk" }, features: { agent: agentId, app: app ?? "none" } },
      ),
      new Promise<null>((r) => { timer = setTimeout(() => { ac.abort(); r(null) }, DECIDE_MS) }),
    ]).finally(() => clearTimeout(timer))
    const decision = toPresence((result?.answers as PresenceModeAnswers) ?? null, look.allowActions, request)
    this.lastMode.set(agentId, decision.mode)
    this.log(`[presence] ${agentId} seat=${seat} chose=${decision.chose ?? "-"} p=${decision.probability.toFixed(2)} → ${decision.mode}` +
      ` next=${decision.nextAction}${decision.persist ? " persist" : ""}${decision.override ? ` (${decision.override})` : ""}`)
    return { ...decision, seat, app }
  }

  /**
   * An instant command (src/voice/instant.ts) run on this screen with no
   * seat and no model (#3382). Scroll and opening a web address change
   * nothing, so any agent may; keys, opening an app and minimizing,
   * closing or making full screen the window in front (#3476) only for an agent
   * allowed to act (`presence.allowActions`), and never a key that leaves
   * the app, closes a window, or sends or deletes (#3714: the turn asks for
   * a yes first). Null when this agent may not: the turn goes on as usual.
   */
  async instant(agentId: string, cmd: Exclude<InstantCommand, { kind: "stop" | "queue" }>): Promise<{ error: string | null; ms: number; what?: string; ask?: string } | null> {
    // A text panel (#3415) or drawn marks (#3776) are up: "close it", "hide it"
    // or "clear the screen" dismisses both with no model; "bigger"/"smaller"
    // (and zoom words) resize a shown panel. It touches no app, so any agent may.
    const panel = this.deps.panel?.()
    const annotator = this.deps.annotate?.()
    const step = cmd.kind === "panel" ? cmd.step : cmd.kind === "key" && cmd.what === "zoom in" ? "bigger" : cmd.kind === "key" && cmd.what === "zoom out" ? "smaller" : null
    if (step === "close" && (panel?.up || annotator?.hasMarks)) {
      const t0 = Date.now()
      const hadPanel = !!panel?.up
      const hadMarks = !!annotator?.hasMarks
      if (annotator) {
        panel?.forget()
        annotator.clear()
      } else {
        panel?.close()
      }
      this.slots.get(agentId)?.presence.clear()
      const what = hadMarks && !hadPanel ? "clear the screen" : "close the panel"
      const ms = Date.now() - t0
      this.log(`[presence] ${agentId} instant ${what} in ${ms} ms`)
      return { error: null, ms, what }
    }
    if (step && step !== "close" && panel?.up) {
      const t0 = Date.now()
      const r = await panel.resize(step)
      const what = `make it ${step}`
      const ms = Date.now() - t0
      this.log(`[presence] ${agentId} instant ${what} in ${ms} ms${r.error ? ` failed: ${r.error}` : ""}`)
      return { error: r.error, ms, what }
    }
    if (cmd.kind === "panel") return null
    const look = presenceLook(agentId, this.agents()[agentId])
    if ((cmd.kind === "key" || cmd.kind === "app" || cmd.kind === "window" || cmd.kind === "type" || cmd.kind === "click") && !look.allowActions) return null
    if (cmd.kind === "key" && (leavesApp(cmd.keys) || closesByKeys(cmd.keys) || riskyKey(cmd.keys))) return null
    const t0 = Date.now()
    if (cmd.kind === "type" || cmd.kind === "click") {
      if (!this.deps.computer) return null
      const body = cmd.kind === "type" ? { agentId, action: "type", text: cmd.text } : { agentId, action: "click", target: cmd.target }
      const stops = heldInput.stops
      const r = await this.deps.computer(agentId, body)
      const ms = Date.now() - t0
      // The person stopped it: never handed on, or the agent would do it.
      if (r.status !== 200 && heldInput.stops !== stops) {
        this.log(`[presence] ${agentId} instant ${cmd.what} stopped after ${ms} ms`)
        return { error: "stopped", ms }
      }
      // Pressed, and nothing changed (#3612): said, never handed on to be
      // pressed a second time.
      if ((r.body as { effect?: unknown } | null)?.effect === "no change") {
        this.log(`[presence] ${agentId} instant ${cmd.what} in ${ms} ms changed nothing`)
        return { error: "it was clicked, but nothing changed on screen", ms }
      }
      // It may have happened (#3756): handed on, the agent would do it again.
      // The reply can quote the field, so only that much is said and logged.
      if (r.status !== 200 && (r.body as { effect?: unknown } | null)?.effect === "unknown") {
        const [done, again] = cmd.kind === "type" ? ["typed", "type"] : ["clicked", "click"]
        this.log(`[presence] ${agentId} instant ${cmd.what} not confirmed after ${ms} ms, not handed on`)
        return { error: `it may already be ${done}, but that could not be confirmed. Do not ${again} it again: ask the person to look`, ms }
      }
      if (r.status !== 200) {
        this.log(`[presence] ${agentId} instant ${cmd.what} not done in ${ms} ms, left to the agent: ${String((r.body as { error?: unknown } | null)?.error ?? r.status).slice(0, 160)}`)
        return null
      }
      this.log(`[presence] ${agentId} instant ${cmd.what} in ${ms} ms`)
      return { error: null, ms }
    }
    const act = this.deps.screen?.act ?? helperAct
    // No "Scrolling" chip: it would show up as the page moving.
    const quietAct = this.deps.screen?.act ?? actWith(undefined, true)
    const excluded = this.deps.voiceSettings?.().excludedApps
    let front = await (this.deps.frontmostApp ?? helperFrontmostApp)()
    let what: string | undefined
    // A window command acts on the app named (resolved against installed apps
    // first so spoken case matches the real bundle name, #3778), else the one
    // in front; with AgentX itself in front (the orb took the focus), the app
    // behind it.
    if (cmd.kind === "window") {
      if (cmd.app) {
        const browser = cmd.app === BROWSER ? await (this.deps.defaultBrowser ?? macDefaultBrowser)() : null
        const found = browser ? { app: browser } : resolveNamedApp(cmd.app, (this.deps.installedApps ?? macInstalledApps)())
        if ("near" in found) {
          const ask = found.near.length > 1
            ? `Which app did you mean: ${found.near.slice(0, -1).join(", ")} or ${found.near[found.near.length - 1]}?`
            : found.near.length === 1
              ? `Which app did you mean — did you mean ${found.near[0]}?`
              : `Which app did you mean? No installed app matches "${cmd.app}".`
          this.log(`[presence] ${agentId} instant ${cmd.what} unclear: ${ask}`)
          return { error: ask, ask, ms: Date.now() - t0 }
        }
        front = found.app
        what = windowWhat(cmd.verb, found.app)
      } else if (front && AGENTX_APP.test(front)) {
        const behind = await (this.deps.appBehind ?? macAppBehind)(front)
        this.log(`[presence] ${agentId} instant ${cmd.what}: ${front} is in front, so the app behind it (${behind ?? "none found"})`)
        if (!behind) return { error: "no window behind the AgentX orb was found", ms: Date.now() - t0 }
        front = behind
      }
    }
    // No instant command reads the screen, so the front app is its only
    // check: unknown is a no, as in the computer API.
    if (front === null) {
      this.log(`[presence] ${agentId} instant ${what ?? cmd.what} refused: the app in front could not be read`)
      return { error: "the app in front could not be read", ms: Date.now() - t0 }
    }
    const off =[front, cmd.kind === "app" ? cmd.name : null].find((a) => isExcludedApp(a, excluded))
    if (off) {
      this.log(`[presence] ${agentId} instant ${what ?? cmd.what} refused: ${off} is an excluded app`)
      return { error: `${off} is an excluded app`, ms: Date.now() - t0 }
    }
    const scrollOlder = (text: string) => scrollChecked(text, null, { act: (t, rect) => quietAct({ action: "scroll", text: t, rect }).then((x) => x.error) })
    const r = cmd.kind === "app" ? await (this.deps.openApp ?? openApp)(cmd.name)
      // The app in front's own window, never the orb (#3488).
      : cmd.kind === "window" ? { error: await (this.deps.windowVerb ?? macWindowVerb)(front, cmd.verb) }
      : cmd.kind === "key" ? await act({ action: "key", keys: cmd.keys })
      // Over the front window, checked that it moved (#3410).
      : cmd.kind === "scroll" ? { error: await (this.deps.screen?.act ? scrollOlder(cmd.text) : scrollFront(cmd.text, residentCall, () => scrollOlder(cmd.text))) }
      : await act({ action: "open", target: cmd.target })
    const ms = Date.now() - t0
    this.log(`[presence] ${agentId} instant ${what ?? cmd.what} in ${ms} ms${r.error ? ` failed: ${r.error}` : ""}`)
    return { error: r.error, ms, ...(what ? { what } : {}) }
  }

  /** Whether a voice turn may become a lesson at all: the seat is active. */
  get lessonsOn(): boolean { return getSeatMode(PRESENCE_MODE_SEAT) === "active" }

  /** The planner's instructions for this agent's lessons. */
  lessonSystem(agentId: string): string {
    const settings = this.deps.voiceSettings?.()
    const speaker = talkSpeaker(agentId, this.agents(), false, settings)
    return teachSystemPrompt(speaker.persona, settings?.listener ?? DEFAULT_LISTENER)
  }

  /** A live lesson on this screen, in the agent's voice and cursor, about
   *  `app`; without one, about the app in front when the lesson starts.
   *  `captions`: its lines are shown elsewhere, so the bubble stays empty
   *  (caption mode, #3765). */
  lesson(agentId: string, goal: string, mode: TeachMode, speech: TeachDeps["speech"], model: (system: string) => LineModel, app?: string, captions = false): LiveTeach {
    const agents = this.agents()
    const settings = this.deps.voiceSettings?.()
    const speaker = talkSpeaker(agentId, agents, false, settings)
    const listener = settings?.listener ?? DEFAULT_LISTENER
    const look = presenceLook(agentId, agents[agentId])
    // With `voice.pointer` off the lesson is spoken only.
    const pointer = settings?.pointer === false ? NO_POINTER : this.lessonPointer(agentId)
    // The overlay may still hold a line from an earlier turn.
    if (captions) pointer.say("")
    return new LiveTeach(
      { goal, mode, speaker, actionsAllowed: look.allowActions, app, listener, excludedApps: settings?.excludedApps, captions },
      {
        readScreen: this.deps.screen?.readScreen ?? readScreenView,
        act: this.deps.screen?.act ?? helperAct,
        presence: captions ? { ...pointer, say: () => {} } : pointer,
        speech,
        model: model(teachSystemPrompt(speaker.persona, listener)),
      },
    )
  }

  private lessonPointer(agentId: string): Presence {
    const slot = this.acquire(agentId)
    const claim: LessonClaim = { guard: null, onStop: null }
    this.lessons.set(agentId, claim)
    const holds = () => this.lessons.get(agentId) === claim
    // The lesson ends by closing its presence: that releases the slot,
    // unless a newer lesson has already taken it over. So does its guard:
    // an older lesson ending leaves the newer one's Esc and mouse on.
    return {
      moveTo: (r, o) => slot.presence.moveTo(r, o),
      say: (t) => slot.presence.say(t),
      clear: () => slot.presence.clear(),
      park: () => slot.presence.park(),
      waiting: (s) => slot.presence.waiting?.(s),
      close: () => { if (holds()) this.hide(agentId) },
      onDismiss: (fn) => slot.presence.onDismiss?.(() => {
        this.log(`[presence] ${agentId} closed on screen`)
        fn()
      }),
      onSkip: (fn) => slot.presence.onSkip?.(() => {
        this.log(`[presence] ${agentId} step skipped on screen`)
        fn()
      }),
      guard: (on) => {
        if (!holds()) return
        claim.guard = on
        this.slots.get(agentId)?.presence.guard?.(on)
      },
      onStop: (fn) => { claim.onStop = fn },
    }
  }

  /**
   * The agent's drawn cursor for the agentx_computer tool (#2955): the
   * overlay already on screen, else a new one, kept warm between calls so
   * each move is one line to a running helper, not a new process. It fades
   * after TOOL_IDLE_MS without a call, unless a lesson holds it.
   */
  pointer(agentId: string): Presence {
    const slot = this.acquire(agentId)
    clearTimeout(this.toolIdle.get(agentId))
    const t = setTimeout(() => {
      this.toolIdle.delete(agentId)
      if (this.slots.get(agentId) === slot && !this.lessons.has(agentId)) this.hide(agentId)
    }, TOOL_IDLE_MS)
    t.unref?.()
    this.toolIdle.set(agentId, t)
    return slot.presence
  }

  /** Watch for Esc twice while this agent holds keys or a button (#3718);
   *  after it, the lesson's own guard is back, or none. */
  holding(agentId: string, on: boolean): void {
    const lesson = this.lessons.get(agentId)?.guard
    const presence = on ? this.pointer(agentId) : this.slots.get(agentId)?.presence
    presence?.guard?.({ esc: on || !!lesson?.esc, mouse: !!lesson?.mouse })
  }

  /** Fade the agent's overlay out; the helper process exits. */
  hide(agentId: string): void {
    const slot = this.slots.get(agentId)
    if (!slot) return
    this.lessons.delete(agentId)
    clearTimeout(this.toolIdle.get(agentId))
    this.toolIdle.delete(agentId)
    clearInterval(slot.ping)
    slot.presence.close()
    this.slots.delete(agentId)
  }

  close(): void {
    for (const id of [...this.slots.keys()]) this.hide(id)
  }

  /** Agents with an overlay on screen right now. */
  get onScreen(): string[] { return [...this.slots.keys()] }

  /** On daemon start: end overlays left by an earlier daemon or a dead parent. */
  reapOrphans(): void {
    const n = reapPresence()
    if (n) this.log(`[presence] ended ${n} leftover overlay${n === 1 ? "" : "s"}`)
  }

  /** The agent's overlay: the one already on screen, or a new one. Never a second. */
  private acquire(agentId: string): Slot {
    const cur = this.slots.get(agentId)
    const held = this.lessons.get(agentId)
    // Its helper may have exited on its own (idle, crash): draw afresh.
    if (cur && cur.presence.alive === false) this.hide(agentId)
    else if (cur) return cur
    const presence = this.overlay(presenceLook(agentId, this.agents()[agentId]), agentId)
    const ping = setInterval(() => presence.ping?.(), PING_MS)
    ping.unref?.()
    const slot: Slot = { presence, ping }
    this.slots.set(agentId, slot)
    // One stop listener per overlay, passed to the lesson holding it now (#3382).
    presence.onStop?.((by) => {
      this.deps.onStop?.(by === "esc" ? "Esc twice" : "the mouse")
      const fn = this.lessons.get(agentId)?.onStop
      if (!fn) return
      this.log(`[presence] ${agentId} stopped by ${by === "esc" ? "Esc twice" : "the mouse"}`)
      fn(by)
    })
    // Redrawn mid-lesson: the lesson still holds it, and its guard is sent again.
    if (held) {
      this.lessons.set(agentId, held)
      if (held.guard) presence.guard?.(held.guard)
    }
    return slot
  }

  private overlay(look: PresenceLook, agentId: string): Presence {
    if (this.deps.overlay) return this.deps.overlay(look, agentId)
    // The character has no × or Skip of its own: a tag beside it has them.
    const character = this.deps.character?.(agentId)
    if (character) {
      const controls = this.deps.controls?.(look, agentId) ?? new PresenceOverlay(look, HELPER, agentId, undefined, { tagOnly: true })
      return withControls(character, controls)
    }
    return new PresenceOverlay(look, HELPER, agentId)
  }
}
