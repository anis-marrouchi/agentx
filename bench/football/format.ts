// Match formats for the football bench (#2567). A format is config, not a
// fork: the engine and referee read it, nothing else changes.

import { DEFAULT_PITCH } from "./engine"
import type { MatchOptions } from "./referee"

export type MatchFormat = Omit<MatchOptions, "seed">

export const FORMATS: Record<string, MatchFormat> = {
  /** The scripted baselines of #2568: 12x8, 4 a side, 200 ticks, say and move in one tick. */
  baseline: { pitch: DEFAULT_PITCH, ticks: 200, messageBudget: 2 },
  /** Phase 1 with agents: 15x9, keeper, defender and striker a side, 80 turns,
   *  one move or one message per player per turn, $10 per team hard stop.
   *  Seats are asked one at a time: each call is a CLI process. */
  phase1: {
    pitch: { width: 15, height: 9, playersPerTeam: 3 },
    ticks: 80,
    messageBudget: 3,
    oneActPerTurn: true,
    teamBudgetUsd: 10,
    concurrency: 1,
  },
}

/** Keeper is player 1, the striker the last one, everyone between defends. */
export function roleOf(playerId: string, playersPerTeam: number): "keeper" | "defender" | "striker" {
  const n = Number(playerId.slice(1))
  if (n === 1) return "keeper"
  return n === playersPerTeam ? "striker" : "defender"
}
