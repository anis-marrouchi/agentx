// The owner's view and edits of "switch CLI on low limit" (#2351 PR 4).
//
// GET /api/admin/hub/limit-switch reads it, POST changes it; Settings ›
// Machine draws it. Design 7257588874: the agent list starts empty, and
// every Claude Code agent shows as a suggestion with what each other CLI
// would not load for it (the fit check, C3), so the owner ticks "may move,
// losing: …" knowing the list. The losses are read live.
//
// Names only: no token, no folder, no prompt text.

import { changeLimitSwitch, CLI_ACCOUNTS_FILE, CLI_PROVIDERS, readCliAccounts, type CliProvider } from "./cli-accounts"
import { PROVIDER_TIER, providerOfTier } from "./engine-move"
import { fitLosses } from "./limit-switch-fit"
import { emptyLimitSwitch, type EngineMoveRecord, type LimitSwitch, type PendingMove } from "./limit-switch-store"

/** A CLI an agent can move to (Antigravity is refused by the rule, S3). */
export interface LimitSwitchCli { provider: CliProvider; label: string; usable: boolean; why?: string }

export interface LimitSwitchAgentView {
  id: string
  name?: string
  /** CLIs the owner allowed, in the owner's order; empty = not allowed to move. */
  clis: CliProvider[]
  accepted: string[]
  /** What each other CLI would not load, read now. */
  losses: Partial<Record<CliProvider, string[]>>
  /** Losses of an allowed CLI that are not ticked: the move to it is refused. */
  unticked: string[]
  lastMove?: EngineMoveRecord
  pending?: PendingMove
}

export interface LimitSwitchView {
  cli: boolean
  mayDropModel: boolean
  /** Of the CLIs with room, the least used wins (limit-switch.ts). */
  spread: boolean
  order: CliProvider[]
  clis: LimitSwitchCli[]
  agents: LimitSwitchAgentView[]
}

type Agents = Record<string, { name?: string; tier?: string; workspace: string }>

const ANTIGRAVITY_WHY = "No MCP and no usage reader yet (#2348)."

/** Each CLI with an account, and whether the rule may move an agent to it. */
export function limitSwitchClis(): LimitSwitchCli[] {
  return (Object.keys(CLI_PROVIDERS) as CliProvider[]).map((p) => ({
    provider: p, label: CLI_PROVIDERS[p].label, usable: p !== "antigravity", ...(p === "antigravity" && { why: ANTIGRAVITY_WHY }),
  }))
}

/** The view the Settings section draws. Only Claude Code agents: the rule moves from there. */
export function limitSwitchView(agents: Agents, file = CLI_ACCOUNTS_FILE, losses = fitLosses): LimitSwitchView {
  const ls = readCliAccounts(file).limitSwitch ?? emptyLimitSwitch()
  const clis = limitSwitchClis()
  const out: LimitSwitchAgentView[] = []
  for (const [id, a] of Object.entries(agents ?? {})) {
    const own = providerOfTier(a.tier ?? "claude-code")
    if (own !== "claude") continue
    const set = ls.agents[id]
    const lost: Partial<Record<CliProvider, string[]>> = {}
    for (const c of clis) if (c.usable && c.provider !== own) lost[c.provider] = safeLosses(losses, a.workspace, PROVIDER_TIER[c.provider])
    const accepted = set?.accepted ?? []
    const unticked = [...new Set((set?.clis ?? []).flatMap((c) => lost[c] ?? []))].filter((l) => !accepted.includes(l)).sort()
    out.push({
      id, ...(a.name && { name: a.name }), clis: set?.clis ?? [], accepted, losses: lost, unticked,
      ...(ls.lastMove?.[id] && { lastMove: ls.lastMove[id] }), ...(ls.pending?.[id] && { pending: ls.pending[id] }),
    })
  }
  out.sort((x, y) => (y.clis.length ? 1 : 0) - (x.clis.length ? 1 : 0) || x.id.localeCompare(y.id))
  return { cli: ls.cli, mayDropModel: ls.mayDropModel, spread: ls.spread === true, order: ls.order, clis, agents: out }
}

/** The newest CLI move of any agent, for the bottom bar and the Accounts picker. */
export function latestMove(file = CLI_ACCOUNTS_FILE): (EngineMoveRecord & { agent: string; label: string }) | undefined {
  const moves = Object.entries(readCliAccounts(file).limitSwitch?.lastMove ?? {})
  if (!moves.length) return undefined
  const [agent, m] = moves.reduce((a, b) => (b[1].at > a[1].at ? b : a))
  return { agent, ...m, label: CLI_PROVIDERS[m.to]?.label ?? m.to }
}

function safeLosses(losses: typeof fitLosses, workspace: string, tier: string): string[] {
  try { return losses(workspace, tier) } catch { return [] }
}

/** A refused change: the status and the line the owner reads. */
export class LimitSwitchChangeError extends Error {
  constructor(message: string, readonly status = 400) { super(message) }
}

/**
 * One owner edit, checked, then written with changeLimitSwitch (the one
 * writer of the key). Body: {cli?, mayDropModel?, spread?, order?, agent?: {id, clis?, accepted?}}.
 * `accepted` may only hold losses the agent has now (the view's list).
 */
export function changeLimitSwitchFromOwner(body: unknown, agents: Agents, file = CLI_ACCOUNTS_FILE, losses = fitLosses): LimitSwitch {
  const b = (body && typeof body === "object" ? body : {}) as Record<string, unknown>
  const usable = limitSwitchClis().filter((c) => c.usable).map((c) => c.provider)
  const cliList = (v: unknown, what: string): CliProvider[] => {
    if (!Array.isArray(v) || v.some((c) => typeof c !== "string" || !usable.includes(c as CliProvider))) {
      throw new LimitSwitchChangeError(`${what} must list only ${usable.join(", ")}`)
    }
    return [...new Set(v as CliProvider[])]
  }
  const flag = (k: "cli" | "mayDropModel" | "spread"): boolean | undefined => {
    if (b[k] === undefined) return undefined
    if (typeof b[k] !== "boolean") throw new LimitSwitchChangeError(`${k} must be true or false`)
    return b[k] as boolean
  }
  const cli = flag("cli")
  const mayDropModel = flag("mayDropModel")
  const spread = flag("spread")
  const order = b.order === undefined ? undefined : cliList(b.order, "order")

  let agent: { id: string; clis?: CliProvider[]; accepted?: string[] } | undefined
  if (b.agent !== undefined) {
    const a = (b.agent && typeof b.agent === "object" ? b.agent : {}) as Record<string, unknown>
    const id = typeof a.id === "string" ? a.id : ""
    const def = (agents ?? {})[id]
    if (!def) throw new LimitSwitchChangeError(`no agent named ${id || "(none)"}`, 404)
    if (providerOfTier(def.tier ?? "claude-code") !== "claude") throw new LimitSwitchChangeError(`${id} does not run on Claude Code, so it is never moved`)
    const clis = a.clis === undefined ? undefined : cliList(a.clis, "clis").filter((c) => c !== "claude")
    let accepted: string[] | undefined
    if (a.accepted !== undefined) {
      if (!Array.isArray(a.accepted) || a.accepted.some((x) => typeof x !== "string")) throw new LimitSwitchChangeError("accepted must be a list of losses")
      const live = new Set(usable.filter((c) => c !== "claude").flatMap((c) => safeLosses(losses, def.workspace, PROVIDER_TIER[c])))
      const stale = (a.accepted as string[]).filter((x) => !live.has(x))
      if (stale.length) throw new LimitSwitchChangeError(`${id} does not have ${stale.join(", ")} now: read the list again`, 409)
      accepted = [...new Set(a.accepted as string[])].sort()
    }
    agent = { id, ...(clis && { clis }), ...(accepted && { accepted }) }
  }
  if (cli === undefined && mayDropModel === undefined && spread === undefined && !order && !agent) throw new LimitSwitchChangeError("nothing to change")

  return changeLimitSwitch((ls) => {
    if (cli !== undefined) ls.cli = cli
    if (mayDropModel !== undefined) ls.mayDropModel = mayDropModel
    if (spread !== undefined) { if (spread) ls.spread = true; else delete ls.spread }
    if (order) ls.order = order
    if (agent) {
      const cur = ls.agents[agent.id] ?? { clis: [], accepted: [] }
      const next = { clis: agent.clis ?? cur.clis, accepted: agent.accepted ?? cur.accepted }
      // An agent with no CLI and nothing ticked is off the list (it starts empty, Q2).
      if (!next.clis.length && !next.accepted.length) delete ls.agents[agent.id]
      else ls.agents[agent.id] = next
    }
  }, file)
}
