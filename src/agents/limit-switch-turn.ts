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
//   With `spread` on (the owner 2026-12-07): a moved chat that starts a new
//   session while its own CLI is still held is placed again, so new
//   sessions spread over the CLIs with room; Codex counts its least used
//   account, and a move to Codex makes that account the active one.
// No model-made rotation memo on either change (design blocker 5); a move
// off Antigravity pins the node's own memo of its work (agy-move-memo.ts, #3077).

import { MIN_STAY_MS } from "./account-auto-switch"
import { PROVIDER_TIER, providerOfTier } from "./engine-move"
import { cliMarkedFull, decideMove, smallerModel, type CliRoom, type PendingOutcome } from "./limit-switch"
import type { LimitSwitch } from "./limit-switch-store"
import type { EngineMove } from "./sessions"
import type { CliProvider } from "./conventions"
import { matchModel } from "./conventions/model-match"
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
  /** Codex accounts with room, least used first (spread). Absent: only the active account's reading counts. */
  codexAccounts?: () => Promise<{ name: string; fullest: number }[]>
  /** Make a Codex account the active one (spread, before a move to Codex). */
  useCodexAccount?: (name: string, why: string) => void
  /** Codex trial gate (#2891, codex-gate.ts): asked on a cold start on
   *  claude-code with no move. Absent or null: no trial. */
  codexTrial?: () => Promise<{ codex: boolean; move: boolean; why: string } | null>
}

/** A move the Codex trial made: it lasts one session (see turnEngine). */
export const CODEX_TRIAL_WHY = "codex trial"
export const isCodexTrialMove = (m: EngineMove | undefined): boolean => Boolean(m?.why.startsWith(CODEX_TRIAL_WHY))

export interface TurnEngine { move?: EngineMove; dropModel?: string }

/** Room for one engine from its sensor reading: read, and every window under 100%. */
export function roomOf(use: EngineUse | undefined): CliRoom {
  if (!use) return { installed: null, signedIn: null, reading: "unread", room: false }
  const fullest = use.reading === "ok" ? Math.max(0, ...use.windows.map((w) => w.usedPercent)) / 100 : undefined
  return { installed: use.installed, signedIn: use.signedIn, reading: use.reading, room: use.reading === "ok" && use.windows.every((w) => w.usedPercent < 100), ...(fullest !== undefined && { fullest }) }
}

export async function turnEngine(a: TurnEngineArgs, d: TurnEngineDeps): Promise<TurnEngine> {
  if (a.guarded) return { move: d.getMove() }
  const tag = `[${a.agentId}] cli switch ${a.channel}:${a.chatId}`
  let move = d.getMove()
  let heldNow: { window?: string; why?: string } | null | undefined
  if (move && isCodexTrialMove(move) && !d.resumeId(move.tier)) {
    // A Codex trial move covers one session: a new session is picked again.
    d.endMove(); d.rotated("engine-return")
    d.log(`${tag}: codex trial session over, picked again`)
    move = undefined
  }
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
    } else if (!d.resumeId(move.tier) && d.settings()?.spread && (heldNow = await d.ownHold(true))) {
      // A new session while its own CLI is still held: placed again below,
      // so new sessions spread over the CLIs with room.
      d.endMove()
      move = undefined
    } else {
      return { move }
    }
  }

  if (a.tier === "claude-code" && d.codexTrial && !d.resumeId(a.tier)) {
    const pick = await d.codexTrial().catch(() => null)
    if (pick?.codex) {
      const m = matchModel(a.model, a.tier, PROVIDER_TIER.codex)
      if (!m) d.log(`${tag}: codex trial: no matching Codex model for ${a.model ?? "the default model"}, stays`)
      else if (!pick.move) d.log(`${tag}: codex trial (shadow): would move to codex on ${m.model}: ${pick.why}`)
      else if (cliMarkedFull("codex", d.now)) d.log(`${tag}: codex trial: codex is at its limit, stays`)
      else {
        const trial: EngineMove = { tier: PROVIDER_TIER.codex, model: m.model, why: `${CODEX_TRIAL_WHY}: ${pick.why}`, at: d.now }
        d.setMove(trial); d.rotated("engine-move")
        d.log(`${tag}: codex trial: moved to codex on ${m.model}: ${pick.why}`)
        return { move: trial }
      }
    } else if (pick) d.log(`${tag}: codex trial: stays on claude: ${pick.why}`)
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
  const hold = heldNow ?? await d.ownHold()
  if (!hold && !hasPending) return {}
  if (hold?.why) d.log(`${tag}: ${a.tier} held: ${hold.why}`)

  const sensor = await d.sensor().catch(() => null)
  const uses = new Map<string, EngineUse>((sensor?.others ?? []).map((u) => [u.engine, u]))
  // Spread: Codex has room when any of its accounts has (the least used one
  // is made active before the run), not only the active one.
  const codexBest = ls.spread && d.codexAccounts ? (await d.codexAccounts().catch(() => []))[0] : undefined
  const room = (cli: CliProvider): CliRoom => {
    const r = roomOf(uses.get(tierOf(cli)))
    if (cli !== "codex" || !codexBest || r.installed === false || r.signedIn === false) return r
    return { ...r, reading: "ok", room: codexBest.fullest < 1, fullest: codexBest.fullest }
  }
  const pending: PendingOutcome[] = []
  const decision = decideMove(
    { agentId: a.agentId, tier: a.tier, model: a.model, guarded: false, holdWindow: hold?.window, held: Boolean(hold), settings: ls, now: d.now },
    { room, losses: (cli) => d.losses(tierOf(cli)), full: cliMarkedFull },
    (p) => pending.push(p),
  )
  for (const p of pending) d.log(`${tag}: ${p.why}`)

  if (decision.kind === "move") {
    if (decision.cli === "codex" && codexBest && d.useCodexAccount) d.useCodexAccount(codexBest.name, "spread: least used Codex account")
    d.setMove(decision.move); d.rotated("engine-move")
    d.record((x) => {
      x.lastMove = { ...x.lastMove, [a.agentId]: { from: providerOfTier(a.tier) ?? "claude", to: decision.cli, model: decision.move.model, why: decision.move.why, at: d.now } }
      if (x.pending) delete x.pending[a.agentId]
    })
    // Every CLI the rule skipped is named with its reason (#3131).
    const skipped = decision.tried.length ? `; skipped ${decision.tried.map((t) => `${t.cli}: ${t.why}`).join("; ")}` : ""
    d.log(`${tag}: moved to ${decision.cli} on ${decision.move.model}${decision.exact ? "" : " (closest model)"}: ${decision.move.why}${skipped}`)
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
