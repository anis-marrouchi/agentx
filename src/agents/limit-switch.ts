// The rule: move a held agent to another CLI with room (#2351 PR 3).
//
// Design 7257588874, blocker answers 7258081586, PASS 7258088165 (C1–C7).
// It runs only when a turn would start a new session on the agent's own CLI
// and that CLI is held after the same-vendor account switch found no room,
// or a pending `agentx_node move` waits (then only that CLI is tried, and
// nothing is dropped: review B1).
// In order:
//   1. Switch CLI is off, the turn is guarded, or the agent is not ticked:
//      no move (the run holds, as today).
//   2. A pending `agentx_node move` comes first; past PENDING_MOVE_TTL_MS it
//      is dropped, and the log says why (C6).
//   3. The CLIs the owner allowed for this agent, in the owner's order,
//      without the agent's own CLI, Antigravity (no MCP yet, S3) and the CLI this agent left less than MIN_STAY_MS ago (C5).
//   4. The first CLI that is installed, signed in, not marked full by a
//      rate_limit (C4), read, with room, with the same or closest model,
//      and whose fit-check losses the owner ticked (C3).
//      With "spread" on (the owner 2026-12-07), every CLI that passes 4 is a
//      candidate and the one whose fullest window is least used wins, the
//      owner's order breaking ties, so the work spreads over Claude and
//      Codex instead of always filling the first.
//   5. None: with "may drop model" on and the hold coming from a model's
//      own seven-day window, a smaller model on the agent's own CLI (S2).
//      Otherwise the run holds.
// Every refusal has its own reason, for the log and `agentx_node move`.

import { MIN_STAY_MS } from "./account-auto-switch"
import { matchModel, modelClass, MODEL_CLASSES } from "./conventions/model-match"
import type { CliProvider } from "./conventions"
import type { ConventionTier } from "./conventions/types"
import { PROVIDER_TIER, providerOfTier } from "./engine-move"
import type { EngineMove } from "./sessions"
import { PENDING_MOVE_TTL_MS, type LimitSwitch } from "./limit-switch-store"

/** What the rule knows about one CLI right now (the run sensor, PR 2). */
export interface CliRoom {
  installed: boolean | null
  signedIn: boolean | null
  /** "ok": read; "none"/"unread": no reading to judge room on. */
  reading: "ok" | "none" | "unread"
  /** Whether every window has room. */
  room: boolean
  /** How full its fullest window is, 0-1, when read (spread picks the lowest). */
  fullest?: number
}

export interface MoveInput {
  agentId: string
  tier: string
  model: string | undefined
  guarded: boolean
  /** The plan window the hold came from (e.g. "seven_day_opus"), when known. */
  holdWindow?: string
  /** False: the agent's own CLI has room; only a pending move may be used (S3, review B1). Default true. */
  held?: boolean
  settings: LimitSwitch | undefined
  now: number
}

export interface MoveDeps {
  room: (cli: CliProvider) => CliRoom
  /** What the target CLI would not load for this agent (fit check, C3). */
  losses: (cli: CliProvider) => string[]
  /** Marked full by a rate_limit on it lately (C4). */
  full: (cli: CliProvider, now: number) => boolean
}

export type MoveDecision =
  | { kind: "move"; cli: CliProvider; move: EngineMove; exact: boolean; pending?: "used"; tried: { cli: CliProvider; why: string }[] }
  | { kind: "drop"; model: string; why: string }
  | { kind: "hold"; why: string; tried: { cli: CliProvider; why: string }[] }

/** Pending moves the rule dropped or used, for the caller to clear and log. */
export interface PendingOutcome { agentId: string; outcome: "used" | "expired" | "refused"; why: string }

export function decideMove(input: MoveInput, deps: MoveDeps, onPending: (p: PendingOutcome) => void = () => {}): MoveDecision {
  const ls = input.settings
  const own = providerOfTier(input.tier)
  if (!ls?.cli) return hold("switch CLI is off")
  if (input.guarded) return hold("a guarded run (autonomy or person limits) is never moved")
  const agent = ls.agents[input.agentId]
  if (!agent || !agent.clis.length) return hold(`${input.agentId} is not allowed to move`)

  let pending = ls.pending?.[input.agentId]
  if (pending && input.now - pending.at > PENDING_MOVE_TTL_MS) {
    onPending({ agentId: input.agentId, outcome: "expired", why: `pending move to ${pending.cli} expired` })
    pending = undefined
  }

  const last = ls.lastMove?.[input.agentId]
  const justLeft = last && input.now - last.at < MIN_STAY_MS ? last.from : undefined
  const allowed = ls.order.filter((c) => agent.clis.includes(c))
  for (const c of agent.clis) if (!allowed.includes(c)) allowed.push(c)
  const held = input.held !== false
  if (!held && !pending) return hold("not held and no pending move")
  const order = !held ? [pending!.cli] : pending ? [pending.cli, ...allowed.filter((c) => c !== pending!.cli)] : allowed

  const tried: { cli: CliProvider; why: string }[] = []
  const passed: CliProvider[] = []
  for (const cli of order) {
    const why = refusal(cli, own, justLeft, agent.accepted, input, deps)
    if (why) {
      tried.push({ cli, why })
      if (pending && cli === pending.cli) onPending({ agentId: input.agentId, outcome: "refused", why: `pending move to ${cli} refused: ${why}` })
      continue
    }
    passed.push(cli)
    // A pending move that passes is used as asked; without spread the first CLI that passes wins.
    if ((pending && cli === pending.cli) || !ls.spread) break
  }
  const pick = passed.length > 1 ? leastUsed(passed, deps) : passed[0]
  if (pick) {
    const cli = pick
    const m = matchModel(input.model, input.tier, PROVIDER_TIER[cli])!
    const why2 = !held ? `agentx_node move: ${pending!.reason}` : `${own ?? input.tier} held${input.holdWindow ? ` (${input.holdWindow})` : ""}`
    const usedPending = pending && cli === pending.cli
    if (usedPending) onPending({ agentId: input.agentId, outcome: "used", why: `pending move to ${cli} used` })
    const spreadWhy = passed.length > 1 ? `; spread: least used of ${passed.join(", ")}` : ""
    return { kind: "move", cli, exact: m.exact, move: { tier: PROVIDER_TIER[cli], model: m.model, why: why2 + spreadWhy, at: input.now }, tried, ...(usedPending && { pending: "used" as const }) }
  }

  if (!held) return { kind: "hold", why: "pending move refused", tried }
  const drop = ls.mayDropModel ? smallerModel(input.tier, input.model, input.holdWindow) : null
  if (drop) return { kind: "drop", model: drop, why: `no CLI with room; ${input.holdWindow} is full, so a smaller model runs` }
  return { kind: "hold", why: tried.length ? "no allowed CLI has room" : "no other CLI is allowed", tried }
}

/** The CLI whose fullest window is least used; an unknown one counts as full; ties keep the order. */
function leastUsed(clis: CliProvider[], deps: MoveDeps): CliProvider {
  let best = clis[0]
  let bestUse = deps.room(best).fullest ?? 1
  for (const c of clis.slice(1)) {
    const u = deps.room(c).fullest ?? 1
    if (u < bestUse) { best = c; bestUse = u }
  }
  return best
}

function hold(why: string): MoveDecision { return { kind: "hold", why, tried: [] } }

/**
 * `agentx_node move` (S3): why a move to `cli` is refused now, or null when
 * it may be recorded as pending. The same checks as the rule, for one CLI.
 */
export function checkMoveRequest(input: MoveInput, cli: CliProvider, deps: MoveDeps): string | null {
  const ls = input.settings
  if (!ls?.cli) return "switch CLI is off"
  const agent = ls.agents[input.agentId]
  if (!agent?.clis.includes(cli)) return `${cli} is not allowed for ${input.agentId}`
  const last = ls.lastMove?.[input.agentId]
  const justLeft = last && input.now - last.at < MIN_STAY_MS ? last.from : undefined
  return refusal(cli, providerOfTier(input.tier), justLeft, agent.accepted, input, deps)
}

function refusal(cli: CliProvider, own: CliProvider | undefined, justLeft: CliProvider | undefined, accepted: string[], input: MoveInput, deps: MoveDeps): string | null {
  if (cli === own) return "it is the agent's own CLI"
  if (cli === "antigravity") return "Antigravity has no MCP yet (#2348)"
  if (cli === justLeft) return `left less than ${MIN_STAY_MS / 60_000} min ago`
  const r = deps.room(cli)
  if (r.installed === false) return "not installed"
  if (r.signedIn === false) return "not signed in"
  if (deps.full(cli, input.now)) return "hit its own limit lately"
  if (r.reading !== "ok") return "no usage reading"
  if (!r.room) return "no room"
  if (!matchModel(input.model, input.tier, PROVIDER_TIER[cli])) return "no matching model"
  const missing = deps.losses(cli).filter((l) => !accepted.includes(l))
  if (missing.length) return `would lose ${missing.join(", ")} (not ticked)`
  return null
}

/**
 * S2: a smaller model on the same CLI, only when the hold is a model's own
 * seven-day window (a 5-hour or weekly hold concerns every model). Null when
 * the model is already the smallest, or the window is shared.
 */
export function smallerModel(tier: string, model: string | undefined, holdWindow: string | undefined): string | null {
  if (!holdWindow || !/^seven_day_(opus|sonnet|haiku)$/.test(holdWindow)) return null
  const table = MODEL_CLASSES[tier as ConventionTier]
  const c = modelClass(tier, model)
  if (!table || !c) return null
  const next = c === "top" ? "everyday" : c === "everyday" ? "fast" : null
  return next ? table[next][0] : null
}

// --- C4: a rate_limit on the target marks it full ------------------------
//
// A 429 may write no new usage reading, so the run's own failure marks the
// CLI as full until its window resets (or FULL_MARK_MS when unknown).

export const FULL_MARK_MS = 60 * 60_000
const fullUntil = new Map<CliProvider, number>()

export function markCliFull(cli: CliProvider, now: number, resetAt?: number): void {
  fullUntil.set(cli, resetAt && resetAt > now ? resetAt : now + FULL_MARK_MS)
}

export function cliMarkedFull(cli: CliProvider, now: number): boolean {
  const until = fullUntil.get(cli)
  if (until === undefined) return false
  if (until <= now) { fullUntil.delete(cli); return false }
  return true
}

/** Tests only. */
export function resetFullMarks(): void { fullUntil.clear() }
