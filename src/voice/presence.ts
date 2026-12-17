// --- An agent's presence on screen: its own drawn cursor ---
//
// apps/mac-helper `presence` draws a click-through cursor in the agent's
// colour with its initial and name, glides it to what the agent means,
// highlights it, and shows the line being spoken in a bubble. The
// person's real mouse is never moved; only presence mode "act", with
// actions allowed, touches it, and that goes through the helper's own
// point/click/type verbs, not through this overlay.

import { execFileSync, spawn, type ChildProcessWithoutNullStreams } from "child_process"
import { existsSync, mkdirSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from "fs"
import { homedir } from "os"
import { join } from "path"
import type { DaemonConfig } from "@/daemon/config"
import type { FocusStyle } from "@/computer-use/annotate"

type AgentConfig = DaemonConfig["agents"][string]

export interface PresenceLook {
  name: string
  initial: string
  color: string
  allowActions: boolean
}

export interface Rect { x: number; y: number; width: number; height: number }

/**
 * Distinct, readable on light and dark UIs, none of them system blue, and
 * no purple or magenta (#2130): the two blue slots are AgentX blues.
 * app-orb.client.ts and OrbMath.swift keep the same list and order.
 */
export const PRESENCE_PALETTE: readonly string[] = ["#1A56C4", "#DB2777", "#EA580C", "#0D9488", "#2563EB", "#65A30D", "#4D94FF", "#0891B2"]

export function presenceLook(agentId: string, agent?: Partial<AgentConfig>): PresenceLook {
  const p = agent?.presence
  const name = p?.label || agent?.name || agentId
  let h = 0
  for (const c of agentId) h = (h * 31 + c.charCodeAt(0)) >>> 0
  return {
    name,
    initial: (p?.initial || name.replace(/[^\p{L}\p{N}]/gu, "").slice(0, 1) || "?").toUpperCase(),
    color: p?.color || PRESENCE_PALETTE[h % PRESENCE_PALETTE.length],
    allowActions: p?.allowActions === true,
  }
}

/** What a presence can be told to do. The overlay implements it on macOS;
 *  tests and headless hosts use a recorder. */
export interface Presence {
  /** `style`: how the square on the target looks (#3446); none: green. */
  moveTo(rect: Rect, opts?: { highlight?: boolean; style?: FocusStyle }): void
  say(text: string): void
  clear(): void
  park(): void
  close(): void
  /** Keep-alive: the overlay fades out after IDLE_SECONDS without a command. */
  ping?(): void
  /** False once the overlay's process has gone. */
  readonly alive?: boolean
  /** Called when the person closes the overlay themselves (the × on the
   *  name tag); its owner ends what it was showing. */
  onDismiss?(fn: () => void): void
  /** The owner waits on the person for `seconds`: a Skip button and the
   *  seconds left show on the tag. 0 takes them away. */
  waiting?(seconds: number): void
  /** Called each time the person presses Skip. */
  onSkip?(fn: () => void): void
  /** Which of the person's own gestures stop the owner (#3382): Esc
   *  twice, or touching the mouse. Both false turns them off. */
  guard?(on: { esc: boolean; mouse: boolean }): void
  /** Called when a guarded gesture happens. */
  onStop?(fn: (by: StopGesture) => void): void
}

export type StopGesture = "esc" | "mouse"

/** Nothing on screen: what a lesson gets when `voice.pointer` is off. */
export const NO_POINTER: Presence = { moveTo() {}, say() {}, clear() {}, park() {}, close() {} }

/** The helper fades out and exits after this long with no command, so an
 *  overlay whose owner forgot it cannot stay on screen. Owners that hold
 *  one on purpose ping it well inside this. */
export const IDLE_SECONDS = 60

/** The arrow rests (fades out) this long after its last move or wait,
 *  as agent-desktop's cursor does (#1591); the next move shows it again. */
export const REST_SECONDS = 6

/** A pointer that draws no controls of its own (the character), with the
 *  name tag of a tag-only overlay beside it for the ×, Skip and the line
 *  being said. It counts as gone when either one goes, so a dead tag is
 *  drawn afresh instead of leaving the character with no × and no Skip.
 *  A tag that never started (no helper on this machine) does not count:
 *  the character alone is all there is to show. */
export function withControls(pointer: Presence, controls: Presence): Presence {
  const up = (p: Presence) => p.alive !== false
  const tagStarted = up(controls)
  return {
    moveTo: (r, o) => pointer.moveTo(r, o),
    clear: () => pointer.clear(),
    park: () => pointer.park(),
    say: (t) => controls.say(t),
    waiting: (s) => controls.waiting?.(s),
    ping: () => { pointer.ping?.(); controls.ping?.() },
    close: () => { pointer.close(); controls.close() },
    onDismiss: (fn) => controls.onDismiss?.(fn),
    onSkip: (fn) => controls.onSkip?.(fn),
    guard: (on) => controls.guard?.(on),
    onStop: (fn) => controls.onStop?.(fn),
    get alive() { return up(pointer) && (!tagStarted || up(controls)) },
  }
}

// --- One overlay per agent, machine-wide ---
//
// The daemon, `agentx teach --live` and a daemon from before a restart can
// all draw the same agent. Each overlay's pid is recorded in
// ~/.agentx/presence/<agentId>.pid; whoever draws next ends the previous
// one first, so an agent is never on screen twice.

export const presenceDir = () => process.env.AGENTX_PRESENCE_DIR || join(homedir(), ".agentx", "presence")
const safeId = (agentId: string) => agentId.replace(/[^\w.-]/g, "_")
const pidFile = (dir: string, agentId: string) => join(dir, `${safeId(agentId)}.pid`)
/** Where the person dragged this agent's name tag. The helper reads and
 *  writes it; it outlives every overlay, so the tag stays where it was put.
 *  The tag-only look (beside the character) keeps its own file: a tag
 *  pinned in one look does not move the tag in the other. */
export const posFile = (dir: string, agentId: string, opts: { tagOnly?: boolean } = {}) =>
  join(dir, `${safeId(agentId)}${opts.tagOnly ? ".tag" : ""}.pos`)

/** Swapped in tests: the process table and signals. */
export interface ProcessOps {
  command(pid: number): string | null
  kill(pid: number): void
  /** Presence helpers whose parent has died (re-parented to launchd). */
  orphans(): number[]
}

// The marks overlay (`annotate`, #3414) is kept in the same registry.
const isPresenceHelper = (cmd: string | null) => !!cmd && /agentx-mac-helper\S*\s+(presence|annotate)\b/.test(cmd)

export const systemProcesses: ProcessOps = {
  command(pid) {
    try { return execFileSync("ps", ["-o", "command=", "-p", String(pid)], { encoding: "utf8" }).trim() || null } catch { return null }
  },
  kill(pid) {
    try { process.kill(pid, "SIGTERM") } catch { /* already gone */ }
  },
  orphans() {
    try {
      return execFileSync("ps", ["-axo", "pid=,ppid=,command="], { encoding: "utf8" }).split("\n")
        .map((l) => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(l))
        .filter((m): m is RegExpExecArray => !!m && m[2] === "1" && isPresenceHelper(m[3]))
        .map((m) => Number(m[1]))
    } catch { return [] }
  },
}

/** End the overlay recorded for this agent, if it is still a presence helper. */
export function endRecorded(agentId: string, dir = presenceDir(), ps: ProcessOps = systemProcesses): void {
  const file = pidFile(dir, agentId)
  let pid: number
  try { pid = Number(readFileSync(file, "utf8").trim()) } catch { return }
  if (pid > 0 && pid !== process.pid && isPresenceHelper(ps.command(pid))) ps.kill(pid)
  try { unlinkSync(file) } catch { /* raced */ }
}

/**
 * On daemon start: end every recorded overlay (their owner is gone or
 * about to redraw) and every presence helper whose parent has died.
 * Returns how many were ended.
 */
export function reapPresence(dir = presenceDir(), ps: ProcessOps = systemProcesses): number {
  let n = 0
  let files: string[] = []
  try { files = readdirSync(dir).filter((f) => f.endsWith(".pid")) } catch { /* none yet */ }
  for (const f of files) {
    const pid = Number(readFileSync(join(dir, f), "utf8").trim())
    if (pid > 0 && isPresenceHelper(ps.command(pid))) { ps.kill(pid); n++ }
    try { unlinkSync(join(dir, f)) } catch { /* raced */ }
  }
  for (const pid of ps.orphans()) { ps.kill(pid); n++ }
  return n
}

/** The event in one line of the helper's stdout, or null. A stop names
 *  its gesture: "stop:esc", "stop:mouse". */
export function presenceEvent(line: string): string | null {
  try {
    const o = JSON.parse(line)
    if (!o || typeof o.event !== "string") return null
    return o.event === "stop" && typeof o.by === "string" ? `stop:${o.by}` : o.event
  } catch { return null }
}

/** The mac-helper overlay process for one agent, the only one on this machine. */
export class PresenceOverlay implements Presence {
  private child: ChildProcessWithoutNullStreams | null
  private dismissed: Array<() => void> = []
  private skipped: Array<() => void> = []
  private stopped: Array<(by: StopGesture) => void> = []

  /** `tagOnly`: no arrow, only the name tag with its × and Skip. */
  constructor(look: PresenceLook, helper: string, agentId: string, dir = presenceDir(), opts: { tagOnly?: boolean } = {}) {
    if (!existsSync(helper)) { this.child = null; return }
    endRecorded(agentId, dir)
    const child = spawn(helper, [
      "presence", "--name", look.name, "--initial", look.initial, "--color", look.color,
      // The helper also exits on its own when this process dies or goes quiet.
      "--parent", String(process.pid), "--idle", String(IDLE_SECONDS),
      "--pos-file", posFile(dir, agentId, opts),
      ...(opts.tagOnly ? ["--tag-only"] : ["--rest", String(REST_SECONDS)]),
    ]) as ChildProcessWithoutNullStreams
    this.child = child
    const file = pidFile(dir, agentId)
    if (child.pid) {
      try { mkdirSync(dir, { recursive: true }); writeFileSync(file, String(child.pid)) } catch { /* registry is best effort */ }
    }
    const gone = () => {
      if (this.child === child) this.child = null
      try { if (readFileSync(file, "utf8").trim() === String(child.pid)) unlinkSync(file) } catch { /* not ours */ }
    }
    child.on("error", gone)
    child.on("exit", gone)
    child.stdin.on("error", () => {})
    // The helper reports the person's own gestures on stdout, one JSON
    // object per line: {"event":"dismiss"} when the × is pressed,
    // {"event":"skip"} when Skip is, {"event":"stop","by":"esc"|"mouse"}
    // when a guarded gesture happens.
    let pending = ""
    child.stdout?.on("data", (d: Buffer) => {
      pending += d.toString("utf8")
      const lines = pending.split("\n")
      pending = lines.pop() ?? ""
      for (const line of lines) {
        const event = presenceEvent(line)
        if (event === "dismiss") this.fireDismiss()
        else if (event === "skip") for (const fn of this.skipped) { try { fn() } catch { /* as for dismiss */ } }
        else if (event === "stop:esc" || event === "stop:mouse") {
          const by = event.slice(5) as StopGesture
          for (const fn of this.stopped) { try { fn(by) } catch { /* as for dismiss */ } }
        }
      }
    })
  }

  onDismiss(fn: () => void): void { this.dismissed.push(fn) }
  onSkip(fn: () => void): void { this.skipped.push(fn) }
  onStop(fn: (by: StopGesture) => void): void { this.stopped.push(fn) }
  guard(on: { esc: boolean; mouse: boolean }): void { this.send({ cmd: "guard", esc: on.esc, mouse: on.mouse }) }

  private fireDismiss(): void {
    for (const fn of this.dismissed.splice(0)) {
      try { fn() } catch { /* the owner's handler must not break the overlay */ }
    }
  }

  get alive(): boolean { return this.child !== null }

  moveTo(r: Rect, opts: { highlight?: boolean; style?: FocusStyle } = {}): void {
    this.send({ cmd: "move", x: r.x, y: r.y, w: r.width, h: r.height, highlight: !!opts.highlight, ...(opts.style ? { style: opts.style } : {}) })
  }
  say(text: string): void { this.send({ cmd: "say", text }) }
  clear(): void { this.send({ cmd: "clear" }) }
  park(): void { this.send({ cmd: "park" }) }
  waiting(seconds: number): void { this.send({ cmd: "wait", seconds: Math.max(0, Math.round(seconds)) }) }
  ping(): void { this.send({ cmd: "ping" }) }
  /** EOF: the helper fades out and exits. */
  close(): void { this.child?.stdin.end(); this.child = null }

  private send(o: Record<string, unknown>): void {
    this.child?.stdin.write(JSON.stringify(o) + "\n")
  }
}
