import { spawn, type ChildProcess } from "child_process"
import { existsSync } from "fs"
import { createInterface } from "readline"
import { helperOs } from "../computer-use/helper"

// Reading a hand from the Mac camera, on the device (#3458).
//
// One AgentX Helper `camera-hands` process opens the camera only while a
// watch is open, keeps about a second and a half of small frames in its own
// memory and runs Apple Vision hand pose on one of them when asked. The
// answer is a word (rock, paper, scissors or unsure) with numbers: no
// picture leaves the helper and nothing goes to a model, so a read costs
// no tokens. The helper ends when its stdin closes, so it never outlives
// the daemon, and the watch ends by itself after a time limit.

export type Move = "rock" | "paper" | "scissors"
export const MOVES: readonly Move[] = ["rock", "paper", "scissors"]

export interface HandReading {
  move: Move | "unsure"
  fingers: number
  confidence: number
  /** How far the frame used was from the asked moment, in ms. */
  frameOffsetMs?: number
  reason?: string
}

export type Outcome = "agent-wins" | "person-wins" | "draw" | "unsure"

/** One fair round: the agent's move was fixed before the hand was read. */
export interface Round {
  agentMove: Move
  /** When the agent's move was fixed (epoch ms). */
  committedAt: number
  /** The moment the hand was read for: the end of the spoken "go". */
  goAt: number
  /** When the read came back. */
  readAt: number
  hand: HandReading
  outcome: Outcome
}

export interface HandsSession { startedAt: number; endsAt: number }

export const HANDS_DEFAULT_SECONDS = 120
export const HANDS_MAX_SECONDS = 600
/** The helper keeps 1.5 s of frames; a "go" older than this has none. */
export const HANDS_MAX_AGO_MS = 1000

const BEATS: Record<Move, Move> = { rock: "scissors", paper: "rock", scissors: "paper" }

/** Who wins, from the two moves; `unsure` is never guessed into a result. */
export function judge(agent: Move, hand: Move | "unsure"): Outcome {
  if (hand === "unsure") return "unsure"
  if (agent === hand) return "draw"
  return BEATS[agent] === hand ? "agent-wins" : "person-wins"
}

export class CameraHands {
  private child: ChildProcess | null = null
  private waiting: Array<(line: string) => void> = []
  private current: HandsSession | null = null
  private limit: NodeJS.Timeout | null = null
  private committed: { agentMove: Move; committedAt: number } | null = null

  constructor(
    /** Resolved when a watch opens, so installing the helper later works. */
    private readonly helper: () => string | null,
    private readonly log: (m: string) => void,
    private readonly deps: { spawn?: typeof spawn; platform?: NodeJS.Platform; now?: () => number } = {},
  ) {}

  get session(): HandsSession | null { return this.current }
  get active(): boolean { return this.child !== null }

  /** Open the camera for up to `limitSeconds`; replaces a watch already open. */
  open(limitSeconds = HANDS_DEFAULT_SECONDS, timeoutMs = 15_000): Promise<HandsSession> {
    if (helperOs(this.deps.platform ?? process.platform) !== "macos") return Promise.reject(new Error("reading a hand needs a Mac"))
    const helper = this.helper()
    if (!helper || !existsSync(helper)) return Promise.reject(new Error("AgentX Helper is not installed — run agentx desktop install"))
    const seconds = Math.min(HANDS_MAX_SECONDS, Math.max(5, Number.isFinite(limitSeconds) ? limitSeconds : HANDS_DEFAULT_SECONDS))
    this.close()
    const child = (this.deps.spawn ?? spawn)(helper, ["camera-hands"], { stdio: ["pipe", "pipe", "ignore"] })
    this.child = child
    createInterface({ input: child.stdout! }).on("line", (line) => this.waiting.shift()?.(line))
    child.stdin?.on("error", () => { /* reported by exit */ })
    const ended = (why: string) => {
      if (this.child !== child) return
      this.log(`[camera] hands helper stopped (${why})`)
      this.forget()
      for (const w of this.waiting.splice(0)) w(JSON.stringify({ ok: false, error: "the camera watch stopped" }))
    }
    child.on("error", (e) => ended(e.message))
    child.on("exit", (code) => ended(code === null ? "signal" : `exit ${code}`))
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting = this.waiting.filter((w) => w !== answer)
        if (this.child === child) this.close()
        reject(new Error("the camera did not start"))
      }, timeoutMs)
      const answer = (line: string) => {
        clearTimeout(timer)
        let res: any
        try { res = JSON.parse(line) } catch { res = { ok: false, error: "unreadable reply" } }
        if (!res.ok || !res.started) {
          if (this.child === child) this.close()
          return reject(new Error(res.error ?? "the camera did not start"))
        }
        const now = (this.deps.now ?? Date.now)()
        this.current = { startedAt: now, endsAt: now + seconds * 1000 }
        this.limit = setTimeout(() => {
          if (this.child !== child) return
          this.log(`[camera] hands watch ended: time limit (${seconds}s)`)
          this.close()
        }, seconds * 1000)
        this.limit.unref?.()
        this.log(`[camera] hands watch on for up to ${seconds}s`)
        resolve(this.current)
      }
      this.waiting.push(answer)
    })
  }

  /** Turn the camera off. Safe when nothing is open. */
  close(): void {
    const child = this.child
    this.forget()
    if (child) child.stdin?.end()
    for (const w of this.waiting.splice(0)) w(JSON.stringify({ ok: false, error: "the camera watch stopped" }))
  }

  private forget(): void {
    if (this.limit) clearTimeout(this.limit)
    this.limit = null
    this.current = null
    this.committed = null
    this.child = null
  }

  /**
   * Step 1 of a fair round: fix the agent's move, with the time. Do it
   * before the person says "go"; read() refuses a move fixed after it.
   */
  commit(agentMove: Move): { agentMove: Move; committedAt: number } {
    if (!MOVES.includes(agentMove)) throw new Error(`your move must be one of ${MOVES.join(", ")}`)
    if (!this.child) throw new Error("the camera is off — open a watch first")
    this.committed = { agentMove, committedAt: (this.deps.now ?? Date.now)() }
    return this.committed
  }

  /**
   * Step 2: read the hand in the frame from `goAgoMs` ago (the end of the
   * spoken "go"), on the device, and judge it against the move fixed in
   * commit(). The fixed move is used once; a new round needs a new commit.
   */
  async read(goAgoMs = 0, timeoutMs = 5_000): Promise<Round> {
    const child = this.child
    if (!child?.stdin) throw new Error("the camera is off — open a watch first")
    const fixed = this.committed
    if (!fixed) throw new Error("fix your move first (commit), before the person says go")
    if (!(goAgoMs >= 0) || goAgoMs > HANDS_MAX_AGO_MS) {
      throw new Error(`the go was too long ago: read within ${HANDS_MAX_AGO_MS} ms of it`)
    }
    const now = this.deps.now ?? Date.now
    const goAt = now() - Math.round(goAgoMs)
    if (fixed.committedAt > goAt) {
      this.committed = null
      throw new Error("not fair: your move was fixed after the go. Commit a new move before the next go")
    }
    this.committed = null
    const hand = await new Promise<HandReading>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiting = this.waiting.filter((w) => w !== answer)
        reject(new Error("the camera did not answer"))
      }, timeoutMs)
      const answer = (line: string) => {
        clearTimeout(timer)
        let res: any
        try { res = JSON.parse(line) } catch { return reject(new Error("the camera sent an unreadable reply")) }
        if (!res.ok) return reject(new Error(res.error ?? "the camera failed"))
        const move = res.move === "unsure" || MOVES.includes(res.move) ? res.move : "unsure"
        resolve({ move, fingers: Number(res.fingers) || 0, confidence: Number(res.confidence) || 0,
                  frameOffsetMs: res.frameOffsetMs, reason: res.reason })
      }
      this.waiting.push(answer)
      child.stdin!.write(`hands ${Math.round(goAgoMs)}\n`)
    })
    return { ...fixed, goAt, readAt: now(), hand, outcome: judge(fixed.agentMove, hand.move) }
  }
}
