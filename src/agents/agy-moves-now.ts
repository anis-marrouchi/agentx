// The agents on Antigravity whose runs go to another CLI now (req-01M994FXNAGWKSZZSWQ5N4YSXM).
//
// GET /usage/plan carries it as `agyMoves`, so the Hub's usage panel lists
// such an agent under the engine its runs really use, with why. Read from
// the same reading and switch settings the turn uses (limit-switch-turn.ts).
// Names only: no token, no folder, no prompt text.

import { agyMovesNow, type AgyMoveNow } from "./antigravity-guard"
import type { AgyPlanUsage } from "./antigravity-plan-usage"
import { readCliAccounts } from "./cli-accounts"
import { cliMarkedFull } from "./limit-switch"

export function agyMovesForNode(
  agents: Record<string, { tier?: string; model?: string }>,
  usage: AgyPlanUsage | null,
  now: number = Date.now(),
): AgyMoveNow[] {
  const ls = readCliAccounts().limitSwitch
  if (!ls?.cli) return []
  return agyMovesNow(Object.entries(agents).map(([id, a]) => ({ id, tier: a.tier, model: a.model })), usage, now, {
    allowed: (id) => Boolean(ls.agents[id]?.clis.length),
    full: cliMarkedFull("antigravity", now),
    lastTo: (id) => {
      const m = ls.lastMove?.[id]
      return m && m.from === "antigravity" ? m.to : undefined
    },
  })
}
