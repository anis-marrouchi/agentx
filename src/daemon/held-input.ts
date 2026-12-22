// What the computer tool holds down on this screen (#3718): keys, one mouse
// button and the pointer's steady movement, across calls and turns.
//
// One rule above the rest: nothing stays down. `release` lets go of all of
// it, and it runs on stop, on an error, when the voice session ends, when
// the helper is lost, after MAX_DOWN_MS without a new held command, and when
// the daemon stops. The Mac helper has its own copy of the time limit and
// lets go when the front app changes or the daemon is gone.
//
// Each input is written down here before it is sent, so a release that comes
// while it is on its way still names it. There is one screen, so one state.

import { runScope, STOPPED } from "@/computer-use/act"
import { parseModifiers } from "@/computer-use/keys"

export type HeldStep = Promise<{ error: string | null }>
export interface HeldDeps {
  keyStep?(step: "down" | "up", keys: string): HeldStep
  mouse?(step: "down" | "move" | "up", at: { x: number; y: number }, button: string, modifiers: string[]): HeldStep
  /** Let go of everything in one go, ahead of whatever is running. */
  releaseHeld?(keys: string[], button: string | null): HeldStep
  /** End the timed holds and drags under way; resolves once they are over. */
  stopRuns?(): Promise<void>
  /** Something is held, or nothing any more: the owner watches for Esc twice. */
  holding?(agentId: string, on: boolean): void
  log(line: string): void
}

/** What a voice talk needs of it: "stop", and the talk's own end, let go. */
export type HeldVoice = Pick<HeldInput, "active" | "heard" | "release">

/** Anything left down is let go by itself after this long with no new
 *  held command (#3457, #3718). */
export const MAX_DOWN_MS = 15_000

/** How long after speech ended a held command is still timed from it. */
const HEARD_MS = 60_000

const isModifier = (key: string) => !!parseModifiers(key)?.length

/** A timed hold or drag under way: what it has down. */
interface Run { keys: string[]; button: Button | null; stopped?: boolean }
interface Button { name: string; at: { x: number; y: number } }

export class HeldInput {
  /** Single keys, first down first. */
  keys: string[] = []
  button: Button | null = null
  /** Points a second; null when the pointer is still. */
  velocity: { dx: number; dy: number } | null = null
  /** Whose keys these are. */
  agent = ""
  /** How many times everything was let go. A command that began before a
   *  stop carries an old count and does nothing. */
  stops = 0
  private runs = new Set<Run>()
  private deps: HeldDeps | null = null
  private timer: ReturnType<typeof setTimeout> | null = null
  private heardAt = new Map<string, number>()

  constructor(private now: () => number = Date.now) {}

  get active(): boolean { return this.keys.length > 0 || !!this.button || !!this.velocity || this.runs.size > 0 }
  get modifiers(): string[] { return this.keys.filter(isModifier) }
  /** In words, for the reply and the log. */
  get names(): string[] {
    return [...this.keys, ...(this.button ? [`${this.button.name} button`] : []), ...(this.velocity ? ["steering"] : [])]
  }

  /** The person stopped speaking at `at`: held commands are timed from it. */
  heard(agent: string, at: number): void { this.heardAt.set(agent, at) }

  /** When the words this agent is acting on ended, when that is recent. */
  saidAt(agent: string): number | undefined {
    const at = this.heardAt.get(agent)
    return at !== undefined && this.now() - at < HEARD_MS ? at : undefined
  }

  /** A held command is about to be sent: whose it is, and the time limit
   *  starts again. */
  touch(agent: string, deps: HeldDeps): void {
    this.agent = agent
    this.deps = deps
    if (this.timer) clearTimeout(this.timer)
    deps.holding?.(agent, true)
    this.timer = setTimeout(() => void this.release(`${MAX_DOWN_MS / 1000} s with no new held command`), MAX_DOWN_MS)
    this.timer.unref?.()
  }

  /** The log line of a held command that is done. */
  started(what: string, t0: number): void {
    const at = this.now()
    const said = this.saidAt(this.agent)
    this.deps?.log(`[held] ${this.agent} ${what} in ${at - t0} ms${said !== undefined ? `, ${at - said} ms from the end of speech` : ""}`)
  }

  /** Nothing is held any more, so no time limit runs. */
  rest(): void {
    if (this.active || !this.timer) return
    clearTimeout(this.timer)
    this.timer = null
    this.deps?.holding?.(this.agent, false)
  }

  /** A timed hold, a key burst or a drag, in a process of its own: a stop
   *  ends it and lets go of what it held. So does its own failure. */
  async during<T extends { error?: string | null }>(agent: string, deps: HeldDeps, run: Run, act: () => Promise<T>): Promise<T> {
    if (!this.active) this.agent = agent
    this.deps = deps
    this.runs.add(run)
    let ok = false
    try {
      const r = await runScope.run(run, act)
      if (run.stopped) return { ...r, error: STOPPED }
      ok = !r.error
      return r
    } finally {
      if (this.runs.delete(run) && !ok) await this.letGo(deps, run.keys, run.button)
    }
  }

  /** Let go of everything now. Safe at any time, any number of times. */
  async release(why: string, saidAt?: number): Promise<{ released: string[]; error: string | null }> {
    this.stops++
    const { deps, keys, button, agent } = this
    if (this.timer) { clearTimeout(this.timer); this.timer = null; deps?.holding?.(agent, false) }
    if (!deps || !this.active) return { released: [], error: null }
    const t0 = this.now()
    const runs = [...this.runs]
    const released = [...this.names, ...runs.flatMap((r) => [...r.keys, ...(r.button ? [`${r.button.name} button`] : [])])]
    const moving = !!this.velocity
    this.keys = []
    this.button = null
    this.velocity = null
    for (const r of runs) r.stopped = true
    this.runs.clear()
    const errors: string[] = []
    if (keys.length || button || moving) errors.push(...await this.letGo(deps, keys, button))
    if (runs.length) {
      // The run's own process has them down: end it, then let go for it.
      await deps.stopRuns?.().catch((e) => { errors.push(String(e?.message ?? e)) })
      for (const r of runs) errors.push(...await this.letGo(deps, r.keys, r.button))
    }
    const at = this.now()
    deps.log(`[held] ${agent} let go of ${released.join(", ")} (${why}) in ${at - t0} ms${saidAt !== undefined ? `, ${at - saidAt} ms from the end of speech` : ""}${errors.length ? ` error=${errors.join("; ")}` : ""}`)
    return { released, error: errors.length ? errors.join("; ") : null }
  }

  /** One release for all of it; one by one when that does not work. */
  async letGo(deps: HeldDeps, keys: string[], button: Button | null): Promise<string[]> {
    const tried = (p: HeldStep) => p.then((r) => r.error, (e) => String(e?.message ?? e))
    if (deps.releaseHeld && !await tried(deps.releaseHeld(keys, button?.name ?? null))) return []
    const errors: Array<string | null> = []
    if (keys.length && deps.keyStep) errors.push(await tried(deps.keyStep("up", keys.join("+"))))
    if (button && deps.mouse) errors.push(await tried(deps.mouse("up", button.at, button.name, [])))
    return errors.filter((e): e is string => !!e)
  }
}

export const heldInput = new HeldInput()
