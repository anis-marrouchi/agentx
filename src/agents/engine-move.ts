// One engine per turn for a chat moved to another CLI (#2351 PR 3).
//
// A chat moved when its own CLI was near a limit stores the move on its
// session (sessions.ts engineMove). Each turn then runs on that CLI: the
// registry takes the def this returns for every tier and model check of the
// turn (the rotation check, the dispatch gates, the prompt build, the run
// itself), so a moved chat does not rotate back on its next turn (review
// 7258031528, blocker 2).
//
// A guarded turn (autonomy report/propose, or person limits) never follows
// the move: only claude-code carries its guard hook (runtime.ts
// executeRestrictedTask). It runs on the agent's own def, starts no resume,
// and stores nothing on the moved session (review C2, C7).

import type { AgentDef } from "@/daemon/config"
import type { AgentTask } from "./runtime"
import type { EngineMove } from "./sessions"
import type { CliProvider } from "./conventions"
import { isRestricted } from "@/guard/autonomy"

/** True when a task must run under claude-code's per-spawn guard hook (same rule as runtime.ts). */
export function isGuardedTask(task: Pick<AgentTask, "autonomy" | "personLimits">): boolean {
  return isRestricted(task.autonomy) || !!task.personLimits
}

/** The tier each CLI account provider runs as. */
export const PROVIDER_TIER: Record<CliProvider, AgentDef["tier"]> = {
  claude: "claude-code",
  codex: "codex-cli",
  antigravity: "antigravity-cli",
} as Record<CliProvider, AgentDef["tier"]>

export function providerOfTier(tier: string | undefined): CliProvider | undefined {
  return (Object.keys(PROVIDER_TIER) as CliProvider[]).find((p) => PROVIDER_TIER[p] === tier)
}

/** The def this turn runs on: the moved CLI and its model, or the agent's own. */
export function effectiveEngine(def: AgentDef, move: EngineMove | undefined, guarded: boolean): AgentDef {
  if (!move || guarded || move.tier === def.tier) return def
  return { ...def, tier: move.tier as AgentDef["tier"], model: move.model }
}

/** A guarded turn inside a moved chat: it runs fresh on claude-code and leaves the moved session as it is (C7). */
export function guardedInMovedChat(move: EngineMove | undefined, guarded: boolean): boolean {
  return Boolean(move) && guarded
}
