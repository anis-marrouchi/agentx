// Referee for the football bench (#2567): asks every player for its move,
// holds the message budget, applies the rules through the engine and
// records every message and move. A recorded match can be replayed: the
// referee re-applies the recorded moves on the same seed and checks that
// every tick comes out the same. Replay never asks a seat again, so a match
// played by agents replays exactly from its record.

import { DEFAULT_PITCH, kickoff, resolveTick, type Action, type MatchEvent, type MatchState, type PitchConfig, type Player, type TeamId } from "./engine"

/** A message to teammates. `text` is free talk; `cue` is a typed event, no asking. */
export interface Message { from: string; tick: number; text?: string; cue?: { kind: string; [k: string]: unknown } }

export interface PlayerView {
  self: Player
  state: MatchState
  /** Messages teammates sent last tick that the budget let through, plus the referee's broadcast if the team has one. */
  inbox: Message[]
  cfg: PitchConfig
}

/** What a seat that called a model reports about the call. Scripted seats leave it out. */
export interface SeatMeta {
  /** The model's answer as it came back, before parsing. */
  raw?: string
  /** True when the answer could not be used and the player stayed. */
  fallback?: boolean
  error?: string
  inputTokens?: number
  outputTokens?: number
  costUsd?: number
  ms?: number
  /** Where the call ran: "local" or a mesh peer name. */
  node?: string
  /** Who paid for the call: the shared subscription login or an API key. */
  billing?: "subscription" | "key"
}

/** Above this share of a team's seat turns falling back, the match is invalid and is played again. */
export const MAX_FALLBACK_SHARE = 0.1

export interface Decision { action: Action; say?: Omit<Message, "from" | "tick">[]; meta?: SeatMeta }

/** One seat on the pitch. A scripted policy, or an agent behind a model call. */
export type PlayerPolicy = (view: PlayerView) => Decision | Promise<Decision>
/** A team's policy: one seat per player id. */
export type TeamPolicy = { name: string; seat: (playerId: string) => PlayerPolicy }

export interface MatchOptions {
  seed: number
  ticks: number
  /** Messages a team may send per tick; the rest are dropped and counted. */
  messageBudget: number
  pitch?: PitchConfig
  /** A player either moves or sends one message in a tick, not both. */
  oneActPerTurn?: boolean
  /** Teams whose inbox gets the referee's ball position every tick ("cue, don't call"). */
  broadcast?: TeamId[]
  /** Hard stop: the match ends after the tick in which a team's seats spent this much. */
  teamBudgetUsd?: number | null
  /** Seats asked at once; 0 (default) asks all at once, 1 one after another. The record is the same either way. */
  concurrency?: number
}

export interface TickRecord {
  tick: number
  actions: Record<string, Action>
  /** Messages delivered (within budget). */
  messages: Message[]
  /** Messages over the budget, per team. */
  dropped: Record<TeamId, number>
  events: MatchEvent[]
  /** State before this tick resolved. */
  before: MatchState
  /** Per seat, what its model call reported. Only for seats that report it. */
  seats?: Record<string, SeatMeta>
}

export interface MatchLog {
  version: 1
  options: Required<MatchOptions>
  teams: Record<TeamId, string>
  ticks: TickRecord[]
  final: MatchState
  /** Money the seats spent, per team, in USD. */
  cost: Record<TeamId, number>
  /** Why the match ended before its last tick. A stopped match is not scored. */
  stopped?: { reason: "budget"; team: TeamId; tick: number }
  /** Agent seats only: seat turns asked and seat turns that fell back to "stay", per team. */
  fallbacks?: Record<TeamId, { turns: number; fallbacks: number }>
  /** Set when a team's fallbacks exceed MAX_FALLBACK_SHARE of its seat turns: play the match again. */
  invalid?: { reason: "fallbacks"; teams: TeamId[] }
}

const TEAMS: TeamId[] = ["A", "B"]

/** The referee's broadcast: where the ball is and who has it. */
export function ballCue(state: MatchState): Message {
  return { from: "referee", tick: state.tick, cue: { kind: "ball", x: state.ball.x, y: state.ball.y, owner: state.ball.owner } }
}

/** Map with at most `limit` calls in flight; results keep the input order. */
async function mapLimit<T, R>(items: T[], limit: number, f: (t: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length)
  let next = 0
  const worker = async () => { while (next < items.length) { const i = next++; out[i] = await f(items[i]) } }
  const n = limit > 0 ? Math.min(limit, items.length) : items.length
  await Promise.all(Array.from({ length: Math.max(1, n) }, worker))
  return out
}

export async function playMatch(home: TeamPolicy, away: TeamPolicy, opts: MatchOptions): Promise<MatchLog> {
  const options: Required<MatchOptions> = {
    pitch: DEFAULT_PITCH, oneActPerTurn: false, broadcast: [], teamBudgetUsd: null, concurrency: 0, ...opts,
  }
  const cfg = options.pitch
  const teams: Record<TeamId, TeamPolicy> = { A: home, B: away }
  const seats = new Map<string, PlayerPolicy>()
  let state = kickoff(cfg, "A")
  for (const p of state.players) seats.set(p.id, teams[p.team].seat(p.id))

  let inbox: Record<TeamId, Message[]> = { A: [], B: [] }
  const ticks: TickRecord[] = []
  const cost: Record<TeamId, number> = { A: 0, B: 0 }
  let stopped: MatchLog["stopped"]
  for (let t = 0; t < options.ticks && !stopped; t++) {
    const before = state
    const heard: Record<TeamId, Message[]> = { A: [...inbox.A], B: [...inbox.B] }
    for (const team of options.broadcast) heard[team].unshift(ballCue(state))
    const decisions = await mapLimit(state.players, options.concurrency, async (p) => {
      const view: PlayerView = { self: { ...p }, state: structuredClone(state), inbox: structuredClone(heard[p.team]), cfg }
      return [p, await seats.get(p.id)!(view)] as const
    })
    const actions: Record<string, Action> = {}
    const sent: Record<TeamId, Message[]> = { A: [], B: [] }
    const dropped: Record<TeamId, number> = { A: 0, B: 0 }
    const metas: Record<string, SeatMeta> = {}
    // Who fills the message budget first turns with the tick, so no player
    // always speaks before its teammates.
    const order = decisions.map((_, i) => decisions[(i + t) % decisions.length])
    for (const [p, d] of order) {
      let say = d.say ?? []
      let action = d.action
      if (options.oneActPerTurn && say.length) { say = say.slice(0, 1); action = { type: "stay" } }
      actions[p.id] = action
      if (d.meta) { metas[p.id] = d.meta; cost[p.team] += d.meta.costUsd ?? 0 }
      for (const m of say) {
        if (sent[p.team].length < options.messageBudget) sent[p.team].push({ ...m, from: p.id, tick: before.tick })
        else dropped[p.team]++
      }
    }
    const r = resolveTick(state, actions, options.seed, cfg)
    // Actions are stored in player order, whatever order the budget used.
    const ordered = Object.fromEntries(state.players.map((p) => [p.id, actions[p.id]]))
    const rec: TickRecord = { tick: before.tick, actions: ordered, messages: [...sent.A, ...sent.B], dropped, events: r.events, before }
    if (Object.keys(metas).length) rec.seats = metas
    ticks.push(rec)
    state = r.state
    inbox = sent
    if (options.teamBudgetUsd !== null) {
      const over = TEAMS.find((team) => cost[team] >= options.teamBudgetUsd!)
      if (over) stopped = { reason: "budget", team: over, tick: before.tick }
    }
  }
  const log: MatchLog = { version: 1, options, teams: { A: home.name, B: away.name }, ticks, final: state, cost }
  if (stopped) log.stopped = stopped
  const fb = countFallbacks(ticks)
  if (fb) {
    log.fallbacks = fb
    const over = TEAMS.filter((team) => fb[team].turns > 0 && fb[team].fallbacks / fb[team].turns > MAX_FALLBACK_SHARE)
    if (over.length) log.invalid = { reason: "fallbacks", teams: over }
  }
  return log
}

/** Seat turns and fallbacks per team, from the seat records. Null when no seat reported a call. */
export function countFallbacks(ticks: TickRecord[]): Record<TeamId, { turns: number; fallbacks: number }> | null {
  const out: Record<TeamId, { turns: number; fallbacks: number }> = { A: { turns: 0, fallbacks: 0 }, B: { turns: 0, fallbacks: 0 } }
  let any = false
  for (const rec of ticks) {
    for (const [id, meta] of Object.entries(rec.seats ?? {})) {
      const team = rec.before.players.find((p) => p.id === id)?.team
      if (!team) continue
      any = true
      out[team].turns++
      if (meta.fallback) out[team].fallbacks++
    }
  }
  return any ? out : null
}

/** Re-apply the recorded moves on the recorded seed. Returns the first tick that differs, or null. */
export function replayMatch(log: MatchLog): { mismatchAt: number | null; final: MatchState } {
  let state = kickoff(log.options.pitch, "A")
  for (const rec of log.ticks) {
    if (JSON.stringify(state) !== JSON.stringify(rec.before)) return { mismatchAt: rec.tick, final: state }
    const r = resolveTick(state, rec.actions, log.options.seed, log.options.pitch)
    if (JSON.stringify(r.events) !== JSON.stringify(rec.events)) return { mismatchAt: rec.tick, final: r.state }
    state = r.state
  }
  const same = JSON.stringify(state) === JSON.stringify(log.final)
  return { mismatchAt: same ? null : log.ticks.length, final: state }
}
