// --- Live teach: an agent teaches an app it has no lesson for ---
//
// `agentx teach <lesson>` plays a script someone wrote in advance. This is
// the unscripted version: read the screen (accessibility tree, OCR when
// the tree is thin), let a fast model plan the next step toward the goal
// (several at once when it acts and they follow for sure, #3382), say
// it in the agent's voice while the agent's own cursor points at or
// outlines the control, then either wait for the person to do it (teach, watch)
// or do it itself (act, only when the agent is allowed to). The screen is
// read again after every step, so the next step starts from what is
// actually there, not from what the plan assumed. It is also read again
// right before the cursor moves and right before a click or type: the
// planner and the spoken line take seconds, and a window that changed
// meanwhile means the plan is about a screen that is gone.
//
// It is a voice session like a talk: hush() and door() are what
// Option-Space calls. A hush holds it while the listener speaks, their
// words are answered by the next step, and "stop" ends it.

import type { LineModel } from "./talk-model"
import type { VoiceRef } from "./speaker"
import type { SpeechOut } from "./speaking-queue"
import type { Presence, Rect } from "./presence"
import { DEFAULT_LISTENER, isStop } from "./talk"
import { END_HINT, actsOnScreen, bubbleText, closesByKeys, dropClickBeforeType, findControl, firstStepEnd, gameOver, leavesApp, parsePlan, screenDiff, screenSignature, stepEffect, type Plan, type StepEffect } from "./live-teach-plan"
import { asksToClose, closeBlocked } from "@/computer-use/candidates"
import { instantCommand } from "./instant"
import { DEFAULT_EXCLUDED_APPS, isExcludedApp, isSpokenYes, riskyClick, riskyKey, type RiskKind } from "./safety"
import type { ActionClocks } from "./action-clocks"
import { SCREEN_DONE_SEAT, screenDone, type ScreenDoneInput } from "@/decisions/seats/screen-done"
import { SCREEN_RISK_SEAT, screenRisk, type ScreenRiskInput } from "@/decisions/seats/screen-risk"
import { getSeatMode } from "@/decisions/seat"

export { closesByKeys, leavesApp, parsePlan, screenSignature, teachSystemPrompt, type Plan } from "./live-teach-plan"

export type TeachMode = "teach" | "watch" | "act"
export type StepAction = "point" | "highlight" | "click" | "type" | "key" | "scroll" | "open" | "wait_for_user" | "done"

export interface ScreenView {
  app: string
  window: string | null
  /** `label` is the app's own name (clicks are checked against it);
   *  `shown`, when set, is the fuller text the planner reads. */
  candidates: Array<{ id: number; role: string; label: string; shown?: string; value?: string | null; closes?: boolean }>
  rectOf(id: number): Rect | null
  /** The dialog or sheet that is open, by name; null or absent when none. */
  dialog?: string | null
  /** Every text the read saw: the candidates are capped, so a page full of
   *  ads can push "Game over" off their list. */
  texts?: string[]
}

/** The app keys are sent to while another one is in front (#3504). `refuse`:
 *  apps that never get any, checked again on the name the window gives. */
export interface KeysTo { app: string; title?: string; refuse: string[] }

/** How an action went. `changed`: did the front window change after a
 *  click or keys (null: could not be told). `pressed`: keys sent, and
 *  `stopped` when a burst stopped early because nothing moved. `via`: which
 *  way a click went through (#3612). `field`: what typing went into;
 *  `unchecked`: an older helper did not check that (#3880). */
export interface ActResult { error: string | null; changed?: boolean | null; pressed?: number; stopped?: boolean; via?: "accessibility" | "background" | "pointer"; field?: string; unchecked?: true }

export interface TeachDeps {
  readScreen(): Promise<ScreenView>
  presence: Presence
  /** Only say and cancel are used: caption mode (#3668) shows the lines instead. */
  speech: Pick<SpeechOut, "say" | "cancel">
  /** The planner: a warm fast model holding this lesson's history. */
  model: LineModel
  /** Press, type or press keys for real. Only ever called in act mode with
   *  actions allowed. `role` is the target's, for the helper's check that
   *  the click lands on it. Scroll (over `rect` when given) and open (a web
   *  address or a file) change nothing, so they run in teach mode too
   *  (#2955). */
  act(step:
    /** `draft`: the person said yes to typing into a compose field (#3819). */
    | { action: "click" | "type"; rect: Rect; label: string; role?: string; text?: string; draft?: boolean; button?: "right" | "middle" | "back" | "forward"; clicks?: number; modifiers?: string[]; drive?: boolean }
    /** `check`: compare the window before and after, for `changed` (#3612). */
    | { action: "key"; keys: string; check?: boolean; to?: KeysTo }
    /** Several keys in one go, repeated for `forMs` when given. */
    | { action: "keys"; keys: string[]; delayMs: number; forMs?: number; to?: KeysTo }
    /** The real pointer, onto a rect or by so many points (#3457). */
    | { action: "hover"; rect?: Rect; dx?: number; dy?: number }
    /** Press and hold for `seconds` (#3457): one key ("shift+a"), or a
     *  mouse button on `rect`. */
    | { action: "hold"; keys?: string; rect?: Rect; button?: "left" | "right" | "middle" | "back" | "forward"; seconds: number; modifiers?: string[] }
    | { action: "scroll"; text: string; rect: Rect | null }
    | { action: "open"; target: string }): Promise<ActResult>
  /** A model's second look at a step the fixed words let through; it can
   *  only ask for a confirmation. Default: the screen-risk seat. */
  risky?(input: ScreenRiskInput): Promise<boolean>
  /** Is the task over, after an action? Default: the screen-done seat. */
  done?(input: ScreenDoneInput): Promise<boolean>
}

export interface LiveTeachOpts {
  goal: string
  /** The app this lesson is about. Nothing is planned, and above all
   *  nothing is clicked, while another app has focus. Without one, the
   *  app in front at the first read. */
  app?: string
  mode: TeachMode
  speaker: { name: string; voice: VoiceRef; agentId?: string }
  actionsAllowed: boolean
  listener?: string
  /** Default: 40 when it acts itself (a game, a long form), else 12. */
  maxSteps?: number
  /** Its own steps in a row that failed or changed nothing before it says
   *  so and stops (#3612). */
  maxStuckSteps?: number
  /** How long to wait for the listener to do a step. */
  waitMs?: number
  pollMs?: number
  holdMs?: number
  /** Plans thrown away in a row, because the screen changed before they
   *  were carried out, before the lesson gives up. */
  maxReplans?: number
  /** Steps in a row the listener left undone (nothing changed, nothing
   *  said) before the lesson ends itself: it was not wanted, or not now. */
  maxIdleSteps?: number
  /** SAY is read as captions, not heard (#3822): shorter sentences. */
  captions?: boolean
  /** Apps nothing is read or done in (`voice.excludedApps`). */
  excludedApps?: string[]
}

export type TeachEvent =
  | { type: "step"; n: number; action: StepAction; target: string | null; say: string; readMs?: number; planMs?: number }
  | { type: "changed"; n: number; changed: boolean; skipped?: boolean }
  /** `ms`: since the lesson started (the end of the spoken request);
   *  `instant` when a cut-in ran it with no model (#3382). */
  | { type: "acted"; n: number; error: string | null; ms?: number; instant?: string }
  /** What the agent's own step did, looked at before the next (#3612). */
  | { type: "effect"; n: number; effect: StepEffect }
  | { type: "replanned"; n: number; reason: string }
  | { type: "door"; text: string }
  /** Where the time of one action went. Comes once the next request is
   *  sent, or when the lesson ends. */
  | { type: "timing"; row: ActionClocks }
  | { type: "end"; reason: string }
  | { type: "error"; error: string }

/** What a plan is carried out on: a read taken after planning, and the
 *  plan's target on it. */
type Fresh = { screen: ScreenView; target: number | null }
/** Why a plan no longer fits the screen. */
type Stale = { stale: string }

/** A read costs about 0.1 s, so a done step is noticed within a second. */
const POLL_MS = 400
/** After the agent's own action: how often to look whether the app has
 *  settled. Each look is a read, so short is cheap, and every step waits
 *  at least one of these (#3382). */
const SETTLE_POLL_MS = 150

/** A posted action still waiting for its feedback clock. */
type Posted = { row: ActionClocks; postedAt: number; changedAt: number | null }
const since = (from: number) => Math.round(performance.now() - from)

export class LiveTeach {
  readonly id = `teach-${Date.now().toString(36)}`
  /** Whose lesson this is. */
  get agentId(): string | null { return this.opts.speaker.agentId ?? null }
  get mode(): TeachMode { return this.opts.mode }
  get goal(): string { return this.opts.goal }
  readonly startedAt = new Date().toISOString()
  private readonly t0 = Date.now()
  state: "running" | "held" | "ended" = "running"
  step = 0
  lastSay = ""
  private history: string[] = []
  private ac = new AbortController()
  private doorQueue: string[] = []
  /** The line still being spoken while the next step is planned. */
  private speaking: Promise<unknown> = Promise.resolve()
  /** Counts silence(): a closing line queued before one is not said. */
  private hushes = 0
  private wake: (() => void) | null = null
  private listeners: Array<(e: TeachEvent) => void> = []
  private readonly listener: string
  /** How long the last screen read and plan took, for the step's log line. */
  private took = { readMs: 0, planMs: 0 }
  /** Marks of the step under way, for its action clocks. `whole` is when
   *  the step was written; a later step of a reply has no `observation`
   *  or `inference`. */
  private mark = { read: 0, whole: 0, asked: 0, observation: null as number | null, inference: null as number | null }
  private posted: Posted[] = []
  /** The error of the step just carried out: null when it worked,
   *  undefined when nothing was pressed. */
  private lastAct: string | null | undefined
  /** What that step did; undefined when nothing was pressed or it failed. */
  private lastEffect: StepEffect | undefined
  /** The agent's own steps in a row that got nowhere, and the last one. */
  private stuck = 0
  private lastTried = ""
  /** The dialog and the game-over line at the last look; null before the
   *  first, so what was there from the start stops nothing (#3612). */
  private seen: { dialog: string | null; over: string | null } | null = null
  /** Steps in a row the listener left undone. */
  private idleSteps = 0
  /** The last step of a hands-free task only showed something (#3841). */
  private showed = false
  /** A step is waiting on the listener, and whether they pressed Skip. */
  private waiting = false
  private skipped = false
  /** Set while a risky step waits for the listener's yes. */
  private asking: ((yes: boolean) => void) | null = null
  /** The question has been spoken, so a yes now answers it. */
  private armed = false
  /** The field the last step typed into; null after anything else. */
  private typedIn: string | null = null
  /** The settle's last read and when it ended: the next look may use it. */
  private settled: { view: ScreenView; at: number } | null = null
  private readonly excluded: string[]

  constructor(private opts: LiveTeachOpts, private deps: TeachDeps) {
    this.listener = opts.listener ?? DEFAULT_LISTENER
    this.excluded = opts.excludedApps ?? DEFAULT_EXCLUDED_APPS
    // The × on the agent's name tag ends the lesson, like saying "stop".
    deps.presence.onDismiss?.(() => this.stop("dismissed on screen"))
    // Skip on the tag ends the wait for this step: on to the next one.
    deps.presence.onSkip?.(() => this.skip())
    // Esc twice stops any lesson; touching the mouse stops one that acts,
    // as the listener taking the screen back (#3382). In teach and watch
    // the mouse is theirs to use.
    deps.presence.onStop?.((by) => this.stop(by === "esc" ? "Esc pressed twice" : "the listener took the mouse"))
    deps.presence.guard?.({ esc: true, mouse: this.acts() })
  }

  on(fn: (e: TeachEvent) => void): void { this.listeners.push(fn) }

  door(text: string): void {
    if (this.state === "ended") return
    if (isStop(text)) return this.stop("stopped by the listener")
    // An answer to "shall I?": a yes is only that; anything else is a no,
    // and is then heard as usual.
    if (this.asking && this.armed) {
      const yes = isSpokenYes(text)
      this.asking(yes)
      if (yes) {
        this.silence()
        this.state = "running"
        this.emit({ type: "door", text })
        return
      }
    }
    if (this.instant(text)) return
    this.silence()
    this.doorQueue.push(text.trim())
    this.state = "running"
    this.emit({ type: "door", text })
    this.poke()
  }

  hush(): void {
    if (this.state !== "running") return
    this.silence()
    this.state = "held"
    this.poke()
  }

  /** A short spoken command ("scroll down", "next tab", "arrête") runs at
   *  once with no model, by the same rules as a planned step: keys only
   *  when acting is allowed, scroll and open except while the listener
   *  drives (#3382). A key that sends or deletes is left to the planner,
   *  which asks for a yes first (#3714). The plan under way goes on; it is
   *  re-checked against the screen before it acts, as always. False when it
   *  is not one. */
  private instant(text: string): boolean {
    const cmd = instantCommand(text, () => null) // opening another app is the planner's call: the lesson stays in its app
    if (!cmd) return false
    if (cmd.kind === "stop") { this.stop("stopped by the listener"); return true }
    // Clicks and typing in a lesson are planned steps, checked on its screen.
    if (cmd.kind === "app" || cmd.kind === "panel" || cmd.kind === "window" || cmd.kind === "type" || cmd.kind === "click" || cmd.kind === "queue") return false
    const allowed = cmd.kind === "key" ? this.opts.mode === "act" && this.opts.actionsAllowed && !leavesApp(cmd.keys) && !riskyKey(cmd.keys) : this.opts.mode !== "watch"
    if (!allowed) return false
    this.emit({ type: "door", text })
    // What was typed last may no longer have the cursor.
    this.typedIn = null
    const n = this.step
    const step = cmd.kind === "key" ? { action: "key" as const, keys: cmd.keys }
      : cmd.kind === "scroll" ? { action: "scroll" as const, text: cmd.text, rect: null }
      : { action: "open" as const, target: cmd.target }
    // It goes to whatever is in front, so that is looked at first.
    const heard = performance.now()
    let front = ""
    const act = async () => {
      front = (await this.deps.readScreen()).app
      return isExcludedApp(front, this.excluded) ? { error: `${front} is an excluded app` } : this.deps.act(step)
    }
    void act().then((r) => {
      // No model and no settle: only the time from the words to the action.
      this.emit({ type: "timing", row: {
        at: new Date().toISOString(), lesson: this.id, n, action: step.action, app: front, failed: !!r.error, asked: 0, total: since(heard),
        observation: null, transport: null, inference: null, dispatch: since(heard), app_response: null, feedback: null,
      } })
      this.emit({ type: "acted", n, error: r.error, ms: Date.now() - this.t0, instant: cmd.what })
      this.history.push(r.error ? `${this.listener} asked to ${cmd.what}; it failed: ${r.error}` : `${this.listener} asked to ${cmd.what}, and you did.`)
      if (!r.error && cmd.kind === "open") this.opts.app = undefined
    }, () => {})
    return true
  }

  /** Stop waiting for the listener to do this step and plan the next. */
  skip(): void {
    if (this.state !== "running" || !this.waiting) return
    this.asking?.(false)
    this.skipped = true
    this.poke()
  }

  /** `finished`: the task is over at its last action (#3382). The line
   *  playing and the closing line play on; the rest of the queue is dropped. */
  stop(reason = "stopped", finished = false): void {
    if (this.state === "ended") return
    this.state = "ended"
    this.asking?.(false)
    if (finished) this.ac.abort()
    else this.silence()
    this.deps.presence.guard?.({ esc: false, mouse: false })
    this.deps.presence.say("")
    this.deps.presence.close()
    this.deps.model.close()
    this.emit({ type: "end", reason })
    this.flushClocks()
    this.poke()
  }

  async run(): Promise<void> {
    const max = this.opts.maxSteps ?? (this.acts() ? 40 : 12)
    let replans = 0
    let acted = false
    let ended = false
    // Seen from the first second: the first plan takes a few seconds.
    this.deps.presence.say(`Looking at ${this.opts.app ?? "the screen"}…\n${bubbleText(null, this.opts.goal)}`)
    try {
      while (!this.is("ended") && this.step < max) {
        await this.waitOutHush()
        if (this.is("ended")) break
        const t0 = Date.now()
        const screen = await this.onLessonApp()
        if (!screen) continue
        const halt = await this.haltsAt(screen)
        if (halt === "stopped") { ended = true; break }
        if (halt === "again") continue
        if (acted && await this.finished(screen)) { ended = true; break }
        acted = false
        const before = this.step
        const outcome = await this.carryOut(screen, Date.now() - t0, max)
        if (outcome === "done" || outcome === "stopped") { ended = true; break }
        if (outcome === "next") {
          replans = 0
          // `lastAct` is null only when the last step acted and it worked.
          acted = this.step > before && this.lastAct === null && this.lastEffect !== "no change"
          if (this.stuck >= (this.opts.maxStuckSteps ?? 3) && this.is("running") && !this.doorQueue.length) {
            this.giveUp(`That isn't working: my last ${this.stuck} tries changed nothing, so I'll stop here.`, "its own steps changed nothing")
            break
          }
          continue
        }
        if (!this.replanned(outcome.stale, ++replans)) break
      }
      if (!this.is("ended")) {
        const limit = this.step >= max && !ended
        // Hands-free, nobody is counting: say it is not finished.
        if (limit && this.acts()) this.giveUp(`That's ${max} steps and it isn't finished, so I'll stop here.`, "step limit")
        else this.stop(limit ? "step limit" : "goal reached", true)
      }
    } catch (e: any) {
      this.emit({ type: "error", error: String(e?.message ?? e) })
      this.stop("error")
    }
  }

  // --- internals ---

  /** After an action of a hands-free task: does the screen already show the
   *  goal met? Then say so and save the planner turn. */
  private async finished(screen: ScreenView): Promise<boolean> {
    if (this.opts.mode !== "act" || !this.opts.actionsAllowed || !this.is("running") || this.doorQueue.length) return false
    // Nothing to wait for when the seat is off.
    if (!this.deps.done && getSeatMode(SCREEN_DONE_SEAT) === "off") return false
    const input = {
      goal: this.opts.goal, app: screen.app, window: screen.window,
      done: this.history.join("\n"), screen: screen.candidates.slice(0, 60).map((c) => c.shown ?? c.label).join("\n"),
    }
    const yes = await (this.deps.done ?? screenDone)(input).catch(() => false)
    // Cut in or stopped while it was asked: the listener decides.
    if (!yes || !this.is("running") || this.doorQueue.length) return false
    const say = "Done."
    this.deps.presence.say(say)
    this.emit({ type: "step", n: this.step, action: "done", target: null, say })
    this.sayLast(say)
    return true
  }

  /** What came up since the last look that a hands-free task stops at. */
  private cameUp(screen: ScreenView): { over: string | null; dialog: string | null } | null {
    if (!this.acts() || !this.seen) return null
    const over = this.seen.over ? null : gameOver(screen)
    const dialog = screen.dialog && screen.dialog !== this.seen.dialog ? screen.dialog : null
    return over || dialog ? { over, dialog } : null
  }

  /** Before planning (#3612): a game that is over ends the task, and a
   *  dialog that came up stops it until the listener says yes. "again":
   *  the wait took a while, so look at the screen afresh. */
  private async haltsAt(screen: ScreenView): Promise<"go" | "again" | "stopped"> {
    const up = this.cameUp(screen)
    this.seen = { dialog: screen.dialog ?? null, over: gameOver(screen) }
    if (!up) return "go"
    if (up.over) {
      this.giveUp("The game is over, so I'll stop here.", "game over")
      return "stopped"
    }
    const name = up.dialog!
    const go = await this.confirm(this.step, name, {
      line: `“${name}” came up. Shall I go on?`,
      note: `“${name}” came up and ${this.listener} did not say yes to going on. Press nothing in it unless ${this.listener} asks for that.`,
      no: "Okay, I'll stop here.", reason: "a dialog came up",
    })
    if (go === "yes") this.history.push(`“${name}” came up and ${this.listener} said to go on.`)
    return go === "stopped" ? "stopped" : "again"
  }

  /** The agent stops short of the goal, and says why. */
  private giveUp(line: string, reason: string): void {
    this.deps.presence.say(line)
    this.sayLast(line)
    this.stop(reason, true)
  }

  private noteFailure(n: number, tried: string, error: string): void {
    this.stuck++
    this.history.push(`Step ${n}: you tried to ${tried} and it failed: ${error}`)
  }

  /** After the agent's own step (#3612): what it did, told to the planner
   *  before it decides the next one. */
  private noteEffect(n: number, did: string, effect: StepEffect, diff: string): void {
    this.lastEffect = effect
    // The same step again with nothing to see is no progress either.
    if (effect === "no change" || effect === "unknown" && did === this.lastTried) this.stuck++
    else if (effect === "changed") this.stuck = 0
    this.lastTried = did
    this.emit({ type: "effect", n, effect })
    this.history.push(`Step ${n}: you ${did}. ` + (
      effect === "no change" ? "Nothing on screen changed: it did not work. Do not repeat it; try another way."
      : effect === "unknown" ? "No change was seen on screen."
      : diff ? `The screen changed (${diff}).` : "Something in the window moved, but nothing you can read changed."))
  }

  /** The closing line: after the line playing, not waited for. The task
   *  ends at its last action (#3382); a cut-in or stop still silences it. */
  private sayLast(text: string): void {
    if (!text) return
    const hushes = this.hushes
    this.speaking = this.speaking.then(() => this.hushes === hushes
      ? this.deps.speech.say({ voice: this.opts.speaker.voice, text, agentId: this.opts.speaker.agentId, kind: "lesson" })
      : true)
  }

  /** The screen, once the lesson's app has focus. Anything else in front
   *  (the terminal that started this, a browser) is not what the lesson
   *  is about, and acting on it would be acting on the wrong app. */
  private async onLessonApp(): Promise<ScreenView | null> {
    let asked = false
    const deadline = Date.now() + (this.opts.waitMs ?? 45_000)
    for (;;) {
      this.mark.read = performance.now()
      const screen = await this.look()
      // Nothing of it goes to the planner, in any mode.
      if (isExcludedApp(screen.app, this.excluded)) {
        const line = `I don't work in ${screen.app}, so I'll stop here.`
        this.deps.presence.say(line)
        await this.deps.speech.say({ voice: this.opts.speaker.voice, text: line, agentId: this.opts.speaker.agentId, kind: "lesson" })
        this.stop(`${screen.app} is an excluded app`)
        return null
      }
      this.opts.app ??= screen.app
      if (screen.app.toLowerCase() === this.opts.app.toLowerCase()) return screen
      if (!asked) {
        asked = true
        const line = `Bring ${this.opts.app} to the front and I'll carry on.`
        this.deps.presence.say(line)
        this.emit({ type: "step", n: this.step, action: "wait_for_user", target: null, say: line })
        await this.deps.speech.say({ voice: this.opts.speaker.voice, text: line, agentId: this.opts.speaker.agentId, kind: "lesson" })
      }
      if (Date.now() > deadline) { this.stop(`${this.opts.app} never came to the front`); return null }
      await Promise.race([this.sleep(this.opts.pollMs ?? POLL_MS), this.poked()])
      if (!this.is("running")) return null
    }
  }

  /**
   * Plan from `screen` and carry the plan out. When acting, one plan may
   * hold several steps (#3382): each runs as soon as it has streamed in,
   * on a fresh read, and the rest is dropped when a step does not act,
   * fails, was not seen to change anything, opens something, no longer
   * fits the screen or is cut off.
   * "next" also when the listener cut in while planning.
   */
  private async carryOut(screen: ScreenView, readMs: number, max: number): Promise<"done" | "next" | "stopped" | Stale> {
    const several = this.opts.mode === "act" && this.opts.actionsAllowed
    const turn = this.ac.signal
    const batch = new AbortController()
    const cut = () => batch.abort()
    turn.addEventListener("abort", cut, { once: true })
    const stream = { finished: false }
    let t = Date.now()
    let done = 0
    try {
      const planned = this.plans(screen, several, batch.signal, stream)
      const roleOf = (id: number) => screen.candidates.find((c) => c.id === id)?.role
      for await (const plan of several ? dropClickBeforeType(planned, roleOf) : planned) {
        // A later step was planned without seeing what the earlier ones
        // did: only one that acts is taken, never a "done" or a wait.
        if (done && (!actsOnScreen(plan) || this.step >= max)) break
        this.took = { readMs: done ? 0 : readMs, planMs: Date.now() - t }
        const fresh = await this.recheck(plan, screen)
        if ("stale" in fresh) {
          if (!done) return fresh
          this.history.push(`Your remaining steps no longer fit (${fresh.stale}).`)
          break
        }
        this.lastAct = undefined
        this.lastEffect = undefined
        const outcome = await this.perform(++this.step, plan, fresh)
        if (outcome !== "next") return outcome
        done++
        // `lastAct` is null only when this step acted and it worked. One
        // not seen to change anything may not have: the steps after it
        // counted on it, so look and plan again, one step at a time (#3612).
        if (!several || this.lastAct !== null || this.lastEffect !== "changed" || plan.action === "open" || !this.is("running") || this.doorQueue.length) break
        t = Date.now()
      }
      return "next"
    } finally {
      turn.removeEventListener("abort", cut)
      // Stop a reply that is still being written; a finished one is left be.
      if (!stream.finished) batch.abort()
    }
  }

  /** The planner's steps, each as soon as it is whole when `several` may
   *  come; otherwise the one step, once the reply has ended. */
  private async *plans(screen: ScreenView, several: boolean, signal: AbortSignal, stream: { finished: boolean }): AsyncGenerator<Plan> {
    const said = this.doorQueue.splice(0)
    if (said.length) {
      this.history.push(`${this.listener} said: "${said.join(" / ")}" — answer that first.`)
      this.showed = false
    }
    const modeLine = {
      teach: `You lead: say the next step, show where, and ${this.listener} does it.`,
      watch: `${this.listener} is driving. Coach briefly: where things are and what to try next. Prefer wait_for_user.`,
      act: this.opts.actionsAllowed
        ? `You do each step yourself (click, type or key), telling ${this.listener} what it is for in a few words: 'filling in your name'. ` +
          (this.opts.captions ? "" : "Keep SAY under twelve words: the voice must keep up with the clicks. ") +
          "Typing clicks its field first, so never click a field before typing into it. " +
          "When several steps already follow for sure from what is on screen now (filling several fields, typing then pressing return), give up to five, in order, each as its own TARGET, ACTION, TEXT and SAY lines. End the list before a step that depends on what an earlier one shows; never put done or wait_for_user after another step. " +
          "In a game, or whenever the next move depends on the last, give one step only. 'So far' says what each step changed: read it first, and never call a step done that changed nothing. Go on until the goal is reached. " +
          "When the goal only asks what the screen says or shows, put the answer in SAY with ACTION done, never point or wait_for_user."
        : `You may not click or type here; show where and let ${this.listener} do it.`,
    }[this.opts.mode]
    const prompt = [
      `Goal: ${this.opts.goal}`,
      `Mode: ${this.opts.mode}. ${modeLine}`,
      `App: ${screen.app}${screen.window ? ` — window "${screen.window}"` : ""}`,
      "On screen:",
      ...screen.candidates.slice(0, 80).map((c) => `${c.id} ${c.role} "${(c.shown ?? c.label).slice(0, 60)}"${c.value ? ` = "${String(c.value).slice(0, 40)}"` : ""}`),
      this.history.length ? `So far:\n${this.history.slice(-8).join("\n")}` : "This is the first step.",
      ...(this.opts.captions ? ["SAY is read as captions here, not heard. Write very short sentences, each at most eight words: one for a step, up to three to answer a question. Use digits, as in 'Build passed in 4 min. 2 tests were skipped.'"] : []),
    ].join("\n")
    const ids = new Set(screen.candidates.map((c) => c.id))
    let reply = ""
    let yielded = false
    const sent = performance.now()
    this.flushClocks(sent)
    let observation: number | null = Math.round(sent - this.mark.read)
    let inference: number | null = null
    const written = () => {
      Object.assign(this.mark, { whole: performance.now(), asked: 0, observation, inference })
      observation = inference = null
    }
    for await (const d of this.deps.model.reply(prompt, signal)) {
      if (!yielded && !reply) inference = since(sent)
      reply += d
      for (let end; several && (end = firstStepEnd(reply)) > 0; reply = reply.slice(end)) {
        yielded = true
        written()
        yield parsePlan(reply.slice(0, end), ids, this.opts.captions)
      }
    }
    stream.finished = true
    if (!signal.aborted && (!yielded || reply.trim())) {
      written()
      yield parsePlan(reply, ids, this.opts.captions)
    }
  }

  /**
   * Read the screen again before carrying out a plan made from `before`.
   * Returns the fresh read with the target found on it, or why the plan
   * no longer fits: another app or window in front, a dialog or game over
   * come up (the next look stops at it), or the target gone.
   * Nothing else counts, so the pointer moving or a tooltip showing up
   * does not throw a plan away; a target that only moved is used where
   * it is now.
   */
  private async recheck(plan: Plan, before: ScreenView): Promise<Fresh | Stale> {
    const now = await this.look()
    if (now.app !== before.app) return { stale: `${now.app} is in front now, not ${before.app}` }
    if ((now.window ?? "") !== (before.window ?? "")) return { stale: `the window changed from "${before.window ?? ""}" to "${now.window ?? ""}"` }
    const up = this.cameUp(now)
    if (up) return { stale: up.over ? "the game is over" : `“${up.dialog}” came up` }
    if (plan.target === null) return { screen: now, target: null }
    const target = findControl(before, plan.target, now)
    if (target !== null) return { screen: now, target }
    const label = before.candidates.find((c) => c.id === plan.target)?.label ?? ""
    return { stale: `"${label}" is no longer on screen` }
  }

  /** A plan was thrown away. False when that has happened too often in a
   *  row, and the lesson has stopped. */
  private replanned(reason: string, inARow: number): boolean {
    this.emit({ type: "replanned", n: this.step, reason })
    this.deps.presence.clear()
    this.history.push(`The screen changed before you acted (${reason}); plan again from what is there now.`)
    if (inARow <= (this.opts.maxReplans ?? 3)) return true
    this.stop("the screen kept changing")
    return false
  }

  /** Show, say, then do or wait; stale when the screen changed before a
   *  click or type. */
  private async perform(n: number, plan: Plan, fresh: Fresh): Promise<"done" | "next" | "stopped" | Stale> {
    const { screen, target } = fresh
    const rect = target !== null ? screen.rectOf(target) : null
    const label = target !== null ? screen.candidates.find((c) => c.id === target)?.label ?? "" : ""
    // A close window / close tab / quit control is clicked only when the
    // goal asks to close something; otherwise it is shown, not pressed.
    // Typing clicks the target first, so it is held back too.
    const closes = target !== null && closeBlocked(screen.candidates.find((c) => c.id === target), this.opts.goal)
    const mayAct = this.opts.mode === "act" && this.opts.actionsAllowed && !((plan.action === "click" || plan.action === "type") && closes)
    // The lesson never leaves its app to go and find another one.
    if (mayAct && plan.action === "key" && plan.text && leavesApp(plan.text)) return this.refuseToLeave(n, plan.text, screen.app)
    // Nor closes a tab or window from the keyboard unless the goal asks to.
    if (mayAct && plan.action === "key" && plan.text && closesByKeys(plan.text) && !asksToClose(this.opts.goal)) return this.refuseToClose(n, plan.text)
    // Scroll and open change nothing, so the lesson does them itself,
    // except while the listener drives (watch).
    const navigates = this.opts.mode !== "watch" && !!plan.text && (plan.action === "scroll" || plan.action === "open")
    // Click and type only when allowed; otherwise show it instead.
    const action: StepAction =
      plan.action === "scroll" || plan.action === "open" ? (navigates ? plan.action : rect ? "highlight" : "wait_for_user")
      : plan.action === "key" ? (mayAct && plan.text ? "key" : rect ? "highlight" : "wait_for_user")
      : (plan.action === "click" || plan.action === "type") && (!mayAct || !rect) ? "highlight" : plan.action
    this.emit({ type: "step", n, action, target: label || null, say: plan.say, ...this.took })

    const { presence, speech } = this.deps
    if (rect) presence.moveTo(rect, { highlight: action !== "point" })
    // The voice carries the sentence; the bubble only names what is pointed at.
    presence.say(bubbleText(rect ? label : null, this.opts.goal))
    this.lastSay = plan.say
    if (action === "done") { this.sayLast(plan.say); return "done" }
    // Act mode does the step while saying it, and plans the next one while
    // the line plays out, instead of speaking, then pressing, then thinking.
    // It does not wait for the last line to finish either (#3382): the line
    // is queued behind it, and dropped when a later step has started by
    // the time its turn comes, so the voice never falls steps behind.
    const acts = navigates || mayAct && (action === "key" ? !!plan.text : (action === "click" || action === "type") && !!rect)
    const say = () => plan.say ? speech.say({ voice: this.opts.speaker.voice, text: plan.say, agentId: this.opts.speaker.agentId, kind: "lesson" }) : Promise.resolve(true)
    if (acts) {
      // A step that asks first says its question instead: "Sending it now"
      // before "shall I?" is not true, and only delays the question.
      this.speaking = this.speaking.then(() => this.step === n && this.is("running") && !this.asking ? say() : true)
    } else {
      await this.speaking
      await Promise.race([say(), this.poked()])
    }
    if (!this.is("running") || this.doorQueue.length) {
      this.history.push(`Step ${n}: you started "${plan.say}" and were cut off.`)
      return this.is("ended") ? "stopped" : "next"
    }

    if (mayAct && (action === "key" && plan.text || (action === "click" || action === "type") && rect)) {
      const role = screen.candidates.find((c) => c.id === target)?.role
      let risk = this.namedRisk(action, plan.text, label, role)
      // Waited for only when there is a model to ask: a seat that is off
      // must not cost the step a turn of the event loop.
      if (!risk && action !== "type" && (this.deps.risky || getSeatMode(SCREEN_RISK_SEAT) !== "off")) {
        const input = { app: screen.app, window: screen.window, action, target: action === "key" ? plan.text! : label, goal: this.opts.goal }
        if (await (this.deps.risky ?? screenRisk)(input).catch(() => true)) risk = "confirm"
      }
      if (risk) {
        const asked = performance.now()
        const what = action === "key" ? plan.text! : label
        const go = await this.confirm(n, what, {
          line: `“${what}” ${risk === "confirm" ? "may not be undone" : `would ${risk}`}. Yes?`,
          note: `Step ${n}: you asked before "${what}" and ${this.listener} did not say yes. Do not do it.`,
          no: "Okay, I won't.", reason: "not confirmed",
        })
        this.mark.asked = since(asked)
        if (go !== "yes") return go
        // The wait took a while: act only on what is still there.
        const again = await this.recheck(plan, screen)
        if ("stale" in again) return again
        return this.press(n, plan, action, again)
      }
      return this.press(n, plan, action, fresh)
    }

    // Acting, nothing was waited for since `fresh` was read: it is the
    // screen as it is now, and a second read would only add its 0.1 s.
    if (navigates && plan.text) {
      const r = await this.deps.act(action === "open" ? { action: "open", target: plan.text } : { action: "scroll", text: plan.text, rect })
      this.emit({ type: "acted", n, error: r.error, ms: Date.now() - this.t0 })
      const posted = this.clock(n, action, screen.app, !!r.error)
      if (r.error) this.noteFailure(n, `${action} ${plan.text}`, r.error)
      else {
        // What opened comes to the front: the lesson goes on there.
        if (action === "open") this.opts.app = undefined
        const diff = await this.settle(posted, screen)
        this.noteEffect(n, action === "open" ? `opened ${plan.text} (the lesson follows the app it opened in)` : `scrolled ${plan.text}`,
          stepEffect(r.changed, posted.changedAt !== null, null), diff)
        // Words that scrolled or opened into view are not a game ending.
        if (this.seen && this.settled) this.seen.over = gameOver(this.settled.view)
      }
      this.typedIn = null
      this.idleSteps = 0
      this.showed = false
      return "next"
    }

    // Hands-free, pointing leaves the listener nothing to do: plan on at
    // once, and end when that only shows something again (#3841). A
    // question still waits, and so does a click held back above.
    if (this.acts() && (plan.action === "point" || plan.action === "highlight") && !/\?\s*$/.test(plan.say)) {
      if (this.showed) { this.stop("answered", true); return "stopped" }
      this.showed = true
      this.history.push(`Step ${n}: you said "${plan.say}"${label ? ` about "${label}"` : ""}. ` +
        `${this.listener} has nothing to do for it. If that was all the goal asked, ACTION is done with SAY left empty; else do the next step yourself.`)
      return "next"
    }

    // Everything else waits for the listener to act on the step.
    this.showed = false
    const result = await this.waitForChange()
    // The listener may have moved the cursor: the field typed in is unknown.
    this.typedIn = null
    const changed = result === true
    const skipped = result === "skipped"
    // Hand control back: the cursor returns to the listener's own pointer,
    // still saying what the lesson is for and how to end it.
    presence.say(bubbleText(null, this.opts.goal))
    presence.park()
    this.emit({ type: "changed", n, changed, ...(skipped ? { skipped } : {}) })
    this.history.push(`Step ${n}: you said "${plan.say}"${label ? ` about "${label}"` : ""}. ` +
      (changed ? `${this.listener} did something; the screen changed.`
        : skipped ? `${this.listener} pressed Skip: move on to the next step.` : `Nothing changed on screen.`))
    // Undone and unanswered: a wait that ran out, not one the door, a
    // hush or Skip cut short. Enough of those in a row and the lesson steps back.
    const idle = !changed && !skipped && this.is("running") && !this.doorQueue.length
    this.idleSteps = idle ? this.idleSteps + 1 : 0
    if (this.idleSteps >= (this.opts.maxIdleSteps ?? 2)) return this.stepBack()
    return "next"
  }

  /** Press keys, click or type: the steps that change something. */
  private async press(n: number, plan: Plan, action: "key" | "click" | "type", { screen, target }: Fresh): Promise<"next"> {
    const control = screen.candidates.find((c) => c.id === target)
    const label = control?.label ?? ""
    // Press only what is there now, not what was planned against.
    const r = await this.deps.act(action === "key"
      ? { action, keys: plan.text!, check: true }
      : { action, rect: screen.rectOf(target!)!, label, role: control?.role, text: plan.text ?? undefined })
    this.emit({ type: "acted", n, error: r.error, ms: Date.now() - this.t0 })
    const posted = this.clock(n, action, screen.app, !!r.error)
    const did = action === "key" ? `pressed ${plan.text}` : action === "click" ? `clicked "${label}"` : `typed "${plan.text}" into "${label}"`
    const tried = action === "key" ? `press ${plan.text}` : `${action} "${label}"`
    this.typedIn = !r.error && action === "type" ? `${control?.role === "AXSearchField" ? "search " : ""}${label}` : null
    // Let the app react before the next read: a window that opens late
    // would otherwise be planned against as if it were not there.
    if (r.error) this.noteFailure(n, tried, r.error)
    else {
      const diff = await this.settle(posted, screen)
      this.noteEffect(n, did, stepEffect(r.changed, posted.changedAt !== null, action === "key" ? plan.text : null), diff)
    }
    this.idleSteps = 0
    this.showed = false
    return "next"
  }

  /** What this step would commit, by the fixed words. */
  private namedRisk(action: "key" | "click" | "type", text: string | null, label: string, role: string | undefined): RiskKind | null {
    if (action === "key") return riskyKey(text!, this.typedIn)
    if (action === "click") return riskyClick(label, role)
    // Typing clicks its target first, and a new line in the text may send.
    if (/[\r\n]|\\n/.test(text ?? "")) return "send"
    return role === "AXButton" ? riskyClick(label, role) : null
  }

  /** Ask out loud and wait for a yes. No answer, Skip or "stop" is a no;
   *  other words are a no too, and the next plan answers them. */
  private async confirm(n: number, target: string, q: { line: string; note: string; no: string; reason: string }): Promise<"yes" | "next" | "stopped"> {
    const { line } = q
    let answer!: (yes: boolean) => void
    const answered = new Promise<boolean>((r) => { answer = r })
    this.asking = answer
    const waitMs = this.opts.waitMs ?? 45_000
    const timer = setTimeout(() => answer(false), waitMs)
    this.waiting = true
    this.deps.presence.say(`${line}\n${END_HINT}`)
    this.deps.presence.waiting?.(waitMs / 1000)
    this.emit({ type: "step", n, action: "wait_for_user", target, say: line })
    // Only a yes heard after the question counts: words said over it
    // (a late yes to something earlier) are a no, and the next plan
    // answers them. A question cut off or not played was not heard: no.
    const arm = (played: boolean) => {
      if (this.asking !== answer) return
      if (!played || this.doorQueue.length) answer(false)
      else this.armed = true
    }
    this.speaking = this.speaking.then(() => this.asking === answer
      ? this.deps.speech.say({ voice: this.opts.speaker.voice, text: line, agentId: this.opts.speaker.agentId, kind: "lesson" })
      : true).then(arm, () => arm(false))
    try {
      const yes = await answered
      if (this.is("ended")) return "stopped"
      if (yes) return "yes"
      this.history.push(q.note)
      if (this.doorQueue.length) return "next"
      this.deps.presence.say(q.no)
      await this.deps.speech.say({ voice: this.opts.speaker.voice, text: q.no, agentId: this.opts.speaker.agentId, kind: "lesson" })
      this.stop(q.reason)
      return "stopped"
    } finally {
      clearTimeout(timer)
      this.asking = null
      this.armed = false
      this.waiting = false
      if (!this.is("ended")) this.deps.presence.waiting?.(0)
    }
  }

  /** The listener has not followed the last steps: say so and end, rather
   *  than keep pointing at a screen nobody is using. */
  private async stepBack(): Promise<"stopped"> {
    const line = "I'll leave it there. Ask me to show you again whenever you like."
    this.deps.presence.say(line)
    // A slow or stuck voice must not hold open a lesson that has ended;
    // "stop" or the × cuts the line short.
    await Promise.race([this.deps.speech.say({ voice: this.opts.speaker.voice, text: line, agentId: this.opts.speaker.agentId, kind: "lesson" }), this.poked()])
    this.stop("the listener did not follow the steps")
    return "stopped"
  }

  /** A key that would leave the lesson's app: say so and stop, pressing nothing. */
  private async refuseToLeave(n: number, keys: string, app: string): Promise<"stopped"> {
    const line = `That would take me out of ${app}, so I'll stop here.`
    this.emit({ type: "acted", n, error: `refused ${keys}: it leaves ${app}` })
    await this.speaking
    this.deps.presence.say(line)
    await this.deps.speech.say({ voice: this.opts.speaker.voice, text: line, agentId: this.opts.speaker.agentId, kind: "lesson" })
    this.stop(`${keys} would leave ${app}`)
    return "stopped"
  }

  private async refuseToClose(n: number, keys: string): Promise<"stopped"> {
    const line = "That would close a tab or window you didn't ask to close, so I'll stop here."
    this.emit({ type: "acted", n, error: `refused ${keys}: it closes a tab or window` })
    await this.speaking
    this.deps.presence.say(line)
    await this.deps.speech.say({ voice: this.opts.speaker.voice, text: line, agentId: this.opts.speaker.agentId, kind: "lesson" })
    this.stop(`${keys} would close a tab or window`)
    return "stopped"
  }

  /** Poll until the screen settles into something new, the listener
   *  speaks, or the wait runs out.
   *
   *  The baseline is read now, after the step was said, not before it was
   *  planned: apps keep loading while the model thinks (a file list
   *  filling in), and that is not the listener doing the step. A change
   *  must also hold for two reads, so a spinner does not count.
   *
   *  Meanwhile the tag shows Skip and the seconds left; "skipped" when
   *  the listener pressed it. */
  private async waitForChange(): Promise<boolean | "skipped"> {
    const before = await this.signature()
    const waitMs = this.opts.waitMs ?? 45_000
    const deadline = Date.now() + waitMs
    let candidate: string | null = null
    this.waiting = true
    this.skipped = false
    this.deps.presence.waiting?.(waitMs / 1000)
    try {
      while (Date.now() < deadline && this.is("running") && !this.doorQueue.length) {
        await Promise.race([this.sleep(this.opts.pollMs ?? POLL_MS), this.poked()])
        if (this.skipped) return "skipped"
        if (!this.is("running") || this.doorQueue.length) return false
        const now = await this.signature()
        // Skip pressed while the screen was being read: no poke was
        // listening, so take it here rather than after one more poll.
        if (this.skipped) return "skipped"
        if (now === null || now === before) { candidate = null; continue }
        if (now === candidate) return true
        candidate = now
      }
      // A Skip in the last poll interval still counts as a Skip, not an
      // undone step, even though the deadline passed while it landed.
      return this.skipped && this.is("running") ? "skipped" : false
    } finally {
      this.waiting = false
      if (!this.is("ended")) this.deps.presence.waiting?.(0)
    }
  }

  /** The action was just posted: keep its clocks until the next request
   *  says when the planner heard of it. */
  private clock(n: number, action: string, app: string, failed: boolean): Posted {
    const { read, whole, asked, observation, inference } = this.mark
    const posted: Posted = {
      postedAt: performance.now(), changedAt: null,
      row: {
        at: new Date().toISOString(), lesson: this.id, n, action, app, failed, asked, total: since(read) - asked,
        observation, transport: null, inference, dispatch: since(whole) - asked, app_response: null, feedback: null,
      },
    }
    this.posted.push(posted)
    // Stopped while the action was going out: nothing else will write it.
    if (this.is("ended")) this.flushClocks()
    return posted
  }

  private flushClocks(requestAt?: number): void {
    for (const p of this.posted.splice(0)) {
      if (requestAt !== undefined && p.changedAt !== null) p.row.feedback = Math.round(requestAt - p.changedAt)
      this.emit({ type: "timing", row: p.row })
    }
  }

  /** After acting: wait until two reads in a row agree, at most 3 s. The
   *  first read that differs from `before` is the app's response. Answers
   *  what reads differently at the end, in words. */
  private async settle(posted: Posted, before: ScreenView): Promise<string> {
    const deadline = Date.now() + 3_000
    const was = screenSignature(before)
    const seen = (now: string | null) => {
      if (posted.changedAt !== null || now === null || now === was) return
      posted.changedAt = performance.now()
      posted.row.app_response = Math.round(posted.changedAt - posted.postedAt)
    }
    let last = await this.signature()
    seen(last)
    while (Date.now() < deadline && this.is("running")) {
      await this.sleep(Math.min(SETTLE_POLL_MS, this.opts.pollMs ?? SETTLE_POLL_MS))
      const now = await this.signature()
      seen(now)
      if (now === last) break
      last = now
    }
    return this.settled ? screenDiff(before, this.settled.view) : ""
  }

  private async signature(): Promise<string | null> {
    this.settled = null
    try {
      const view = await this.deps.readScreen()
      this.settled = { view, at: performance.now() }
      return screenSignature(view)
    } catch { return null }
  }

  /** The screen now. Right after a settle, its last read is the screen now:
   *  two reads just agreed, and a third at once would only add its 0.1 s
   *  (#3382). Older than one poll, or used once already, it is read again. */
  private async look(): Promise<ScreenView> {
    const s = this.settled
    this.settled = null
    if (s && performance.now() - s.at < SETTLE_POLL_MS) return s.view
    return this.deps.readScreen()
  }

  /** Held while the listener speaks. Their words come through door(); a
   *  hush nothing follows was the listener taking the screen back. */
  private async waitOutHush(): Promise<void> {
    const deadline = Date.now() + (this.opts.holdMs ?? 60_000)
    while (this.is("held") && Date.now() < deadline) await Promise.race([this.poked(), this.sleep(deadline - Date.now())])
    if (this.is("held")) this.stop("no words after the hush")
  }

  private silence(): void {
    this.hushes++
    // Only the lesson's own lines: other agents' answers keep their place.
    this.deps.speech.cancel("lesson")
    this.ac.abort()
    this.ac = new AbortController()
  }

  private acts(): boolean { return this.opts.mode === "act" && this.opts.actionsAllowed }
  private is(s: LiveTeach["state"]): boolean { return this.state === s }
  private sleep(ms: number): Promise<void> { return new Promise((r) => setTimeout(r, Math.max(0, ms))) }
  private poke(): void { const w = this.wake; this.wake = null; w?.() }
  private poked(): Promise<void> { return new Promise((r) => { this.wake = r }) }
  private emit(e: TeachEvent): void {
    if (e.type === "acted" && !e.instant) this.lastAct = e.error
    for (const fn of this.listeners) { try { fn(e) } catch { /* never break the lesson */ } }
  }
}
