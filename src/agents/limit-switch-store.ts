// Settings and records for "switch CLI on low limit" (#2351 PR 3).
//
// They live in cli-accounts.json under one top-level key, `limitSwitch`, next
// to the vendor keys (design 7257588874, blocker 1 answer 7258081586). This
// module only shapes and cleans the value; cli-accounts.ts reads and writes
// the file, so every writer of that file keeps the key.
//
// Names only: no token, no folder, no prompt text.

import type { CliProvider } from "./conventions"

/** One agent the owner allowed to move (the list starts empty, review Q2). */
export interface LimitSwitchAgent {
  /** CLIs this agent may move to, in the owner's order. */
  clis: CliProvider[]
  /** The fit-check losses the owner ticked "may move, losing: …" for. */
  accepted: string[]
}

/** The last move of one agent (review C5: per agent). */
export interface EngineMoveRecord { from: CliProvider; to: CliProvider; model: string; why: string; at: number }

/** A move asked for with `agentx_node move`; the agent's next new run uses it up (S3, C6). */
export interface PendingMove { cli: CliProvider; reason: string; at: number }

export interface LimitSwitch {
  /** Move a held agent to another CLI with the same model. Off by default. */
  cli: boolean
  /** When no CLI has room, run on a smaller model of the same CLI. Off by default. */
  mayDropModel: boolean
  /** The CLIs tried, in order. */
  order: CliProvider[]
  /** Spread the moves: of the CLIs with room, the least used wins, not the first in `order` (the owner 2026-12-07). Off by default. */
  spread?: boolean
  agents: Record<string, LimitSwitchAgent>
  lastMove?: Record<string, EngineMoveRecord>
  pending?: Record<string, PendingMove>
}

/** A pending move older than this is dropped, with a log line (C6). */
export const PENDING_MOVE_TTL_MS = 60 * 60_000

const AGENT_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/i
const LOSS_RE = /^[\w.:@/ -]{1,120}$/

export function emptyLimitSwitch(): LimitSwitch {
  return { cli: false, mayDropModel: false, order: [], agents: {} }
}

/**
 * The stored value, cleaned: bad agent ids, unknown CLIs and bad fields are
 * dropped, the rest is kept. Undefined when the file has no usable key.
 */
export function readLimitSwitch(raw: unknown, isCli: (p: unknown) => p is CliProvider): LimitSwitch | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined
  const r = raw as Record<string, any>
  const clis = (v: unknown): CliProvider[] => [...new Set((Array.isArray(v) ? v : []).filter(isCli))]
  const entries = (v: unknown): [string, any][] =>
    Object.entries(v && typeof v === "object" && !Array.isArray(v) ? v : {}).filter(([id, x]) => AGENT_RE.test(id) && x && typeof x === "object")
  const agents: Record<string, LimitSwitchAgent> = {}
  for (const [id, a] of entries(r.agents)) {
    agents[id] = { clis: clis(a.clis), accepted: (Array.isArray(a.accepted) ? a.accepted : []).filter((x: unknown) => typeof x === "string" && LOSS_RE.test(x)) }
  }
  const lastMove: Record<string, EngineMoveRecord> = {}
  for (const [id, m] of entries(r.lastMove)) {
    if (isCli(m.from) && isCli(m.to) && typeof m.model === "string" && typeof m.why === "string" && typeof m.at === "number") {
      lastMove[id] = { from: m.from, to: m.to, model: m.model, why: m.why, at: m.at }
    }
  }
  const pending: Record<string, PendingMove> = {}
  for (const [id, p] of entries(r.pending)) {
    if (isCli(p.cli) && typeof p.reason === "string" && typeof p.at === "number") pending[id] = { cli: p.cli, reason: p.reason, at: p.at }
  }
  return {
    cli: r.cli === true,
    mayDropModel: r.mayDropModel === true,
    order: clis(r.order),
    ...(r.spread === true && { spread: true }),
    agents,
    ...(Object.keys(lastMove).length && { lastMove }),
    ...(Object.keys(pending).length && { pending }),
  }
}
