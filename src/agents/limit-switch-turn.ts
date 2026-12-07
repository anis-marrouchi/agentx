// Per turn: keep, end or make a chat's CLI move (#2351 PR 3).
//
// Called once per turn, before the prompt is built, so the whole turn is
// built for the engine it runs on (a hold would reach every caller as
// "held": the router, crons, a2a). Zero cost when Switch CLI is off or the
// agent is not ticked: those are read first, from cli-accounts.json.
//
//   A moved chat:
//     - its CLI hit its own limit (C4, S4): the move ends ("engine-return")
//       and the rule below runs again;
//     - a new session on the moved CLI, the stay (MIN_STAY_MS) is over and
//       the agent's own CLI is not held: the move ends ("engine-return");
//     - otherwise it stays.
//   Not moved, a cold start on claude-code that the plan gate holds (after
//   the same-vendor account switch), or that has a pending `agentx_node
//   move`: decideMove (limit-switch.ts).
//   Not moved, a resumed turn: the S2 drop is kept while the model's own
//   window is held (review B2).
//   An agent on antigravity-cli: decideMove on every turn, cold or resumed,
//   that its Gemini guard holds (antigravity-guard.ts); a moved chat comes
//   back only past the guard's back margin. A limit hit mid-turn marks it
//   full (registry.ts), which holds it here too, and the turn is rerun once.
// No model-made rotation memo on either change (design blocker 5); a move
// off Antigravity pins the node's own memo of its work (agy-move-memo.ts, #3077).

import { MIN_STAY_MS } from "./account-auto-switch"
import { PROVIDER_TIER, providerOfTier } from "./engine-move"
import { cliMarkedFull, decideMove, smallerModel, type CliRoom, type PendingOutcome } from "./limit-switch"
import type { LimitSwitch } from "./limit-switch-store"
import type { EngineMove } from "./sessions"
import type { CliProvider } from "./conventions"
import type { EngineUse, RunSensor } from "@/node-env/run-sensor"

export interface TurnEngineArgs {
  agentId: string
  tier: string
  model: string | undefined
  channel: string
  chatId: string
  guarded: boolean
}

export interface TurnEngineDeps {
  now: number
  settings: () => LimitSwitch | undefined
  getMove: () => EngineMove | undefined
  setMove: (m: EngineMove) => void
  endMove: () => void
  /** The native session id a run on `tier` would resume, if any. */
  resumeId: (tier: string) => string | undefined
  /** The plan gate for a run on the agent's own CLI, after the account switch. Null: not held.
   *  `back`: the stricter check before a moved chat returns (Antigravity, antigravity-guard.ts). */
  ownHold: (back?: boolean) => { window?: string; why?: string } | null | Promise<{ window?: string; why?: string } | null>
  /** The window of the agent's own active plan hold, read only (no account switch). */
  holdWindow: () => string | undefined
  sensor: () => Promise<RunSensor | null>
  losses: (tier: string) => string[]
  /** Write to limitSwitch (changeLimitSwitch). */
  record: (fn: (ls: LimitSwitch) => void) => void
  rotated: (reason: "engine-move" | "engine-return") => void
  log: (msg: string) => void
}

export interface TurnEngine { move?: EngineMove; dropModel?: string }

/** Room for one engine from its sensor reading: read, and every window under 100%. */
export function roomOf(use: EngineUse | undefined): CliRoom {
  if (!use) return { installed: null, signedIn: null, reading: "unread", room: false }
  const ok = use.reading === "ok"
  const most = Math.max(0, ...use.windows.map((w) => w.usedPercent))
  return { installed: use.installed, signedIn: use.signedIn, reading: use.reading, room: ok && use.windows.every((w) => w.usedPercent < 100), ...(ok && { left: Math.max(0, 1 - most / 100) }) }
}

export async function turnEngine(a: TurnEngineArgs, d: TurnEngineDeps): Promise<TurnEngine> {
  if (a.guarded) return { move: d.getMove() }
  const tag = `[${a.agentId}] cli switch ${a.channel}:${a.chatId}`
  let move = d.getMove()
  if (move) {
    const cli = providerOfTier(move.tier)
    if (cli && cliMarkedFull(cli, d.now)) {
      d.endMove(); d.rotated("engine-return")
      d.log(`${tag}: ${cli} hit its own limit, back to ${a.tier}`)
      move = undefined
    } else if (!d.resumeId(move.tier) && !d.settings()?.cli) {
      // The owner turned the switch off: back at the next new session.
      d.endMove(); d.rotated("engine-return")
      d.log(`${tag}: switch CLI is off, back from ${cli ?? move.tier}`)
      return {}
    } else if (!d.resumeId(move.tier) && d.now - move.at >= MIN_STAY_MS && !(await d.ownHold(true))) {
      d.endMove(); d.rotated("engine-return")
      d.log(`${tag}: ${a.tier} has room again, back from ${cli ?? move.tier}`)
      return {}
    } else {
      return { move }
    }
  }

  const ls = d.settings()
  // Antigravity has no plan gate: its guard runs on resumed turns too, so a
  // long chat moves before a Gemini limit runs out (antigravity-guard.ts).
  const agy = a.tier === "antigravity-cli"
  if ((a.tier !== "claude-code" && !agy) || !ls?.cli || !ls.agents[a.agentId]) return {}
  if (!agy && d.resumeId(a.tier)) {
    // S2 lasts while the model's own window is full (review B2): every
    // resumed turn keeps the smaller model, so no seat or owner turn rotates
    // the chat back up into the hold. Read only: no account switch here.
    const drop = ls.mayDropModel ? smallerModel(a.tier, a.model, d.holdWindow()) : null
    return drop ? { dropModel: drop } : {}
  }
  // A pending `agentx_node move` is used by the next new run, held or not,
  // and an expired one is cleared on every new run (S3, C6, review B1).
  const hasPending = Boolean(ls.pending?.[a.agentId])
  const hold = await d.ownHold()
  if (!hold && !hasPending) return {}
  if (hold?.why) d.log(`${tag}: ${a.tier} held: ${hold.why}`)

  const sensor = await d.sensor().catch(() => null)
  const uses = new Map<string, EngineUse>((sensor?.others ?? []).map((u) => [u.engine, u]))
  const pending: PendingOutcome[] = []
  const decision = decideMove(
    { agentId: a.agentId, tier: a.tier, model: a.model, guarded: false, holdWindow: hold?.window, held: Boolean(hold), settings: ls, now: d.now },
    { room: (cli: CliProvider) => roomOf(uses.get(tierOf(cli))), losses: (cli) => d.losses(tierOf(cli)), full: cliMarkedFull },
    (p) => pending.push(p),
  )
  for (const p of pending) d.log(`${tag}: ${p.why}`)

  if (decision.kind === "move") {
    d.setMove(decision.move); d.rotated("engine-move")
    d.record((x) => {
      x.lastMove = { ...x.lastMove, [a.agentId]: { from: providerOfTier(a.tier) ?? "claude", to: decision.cli, model: decision.move.model, why: decision.move.why, at: d.now } }
      if (x.pending) delete x.pending[a.agentId]
    })
    d.log(`${tag}: moved to ${decision.cli} on ${decision.move.model}${decision.exact ? "" : " (closest model)"}: ${decision.move.why}`)
    return { move: decision.move }
  }
  if (pending.length) d.record((x) => { if (x.pending) delete x.pending[a.agentId] })
  if (decision.kind === "drop") {
    d.log(`${tag}: ${decision.why}: ${decision.model}`)
    return { dropModel: decision.model }
  }
  d.log(`${tag}: not moved: ${decision.why}${decision.tried.length ? ` (${decision.tried.map((t) => `${t.cli}: ${t.why}`).join("; ")})` : ""}`)
  return {}
}

const tierOf = (cli: CliProvider): string => PROVIDER_TIER[cli]
