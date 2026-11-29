// `agentx_node move` (#2351 S3): an agent asks to run its next new session
// on another CLI. It is checked now, like the rule would check it, and
// stored as the agent's one pending move (a second one replaces it). The
// agent's next cold start uses it up; it expires after PENDING_MOVE_TTL_MS.

import type { DaemonConfig } from "@/daemon/config"
import { changeLimitSwitch, CLI_ACCOUNTS_FILE, CLI_PROVIDERS, readCliAccounts, type CliProvider } from "./cli-accounts"
import { PROVIDER_TIER } from "./engine-move"
import { checkMoveRequest, cliMarkedFull } from "./limit-switch"
import { fitLosses } from "./limit-switch-fit"
import { roomOf } from "./limit-switch-turn"
import type { RunSensor } from "@/node-env/run-sensor"

export type MoveRequestResult =
  | { ok: true; pending: { cli: CliProvider; reason: string; at: number } }
  | { ok: false; status: number; error: string }

export async function requestMove(
  body: { agent?: unknown; cli?: unknown; reason?: unknown },
  agents: DaemonConfig["agents"],
  sensor: (agentId: string) => Promise<RunSensor | null>,
  now: number = Date.now(),
  file: string = CLI_ACCOUNTS_FILE,
): Promise<MoveRequestResult> {
  const agentId = typeof body.agent === "string" ? body.agent : ""
  const agent = (agents ?? {})[agentId]
  if (!agent) return { ok: false, status: 404, error: `no agent named ${agentId || "(none)"}` }
  const cli = body.cli
  if (typeof cli !== "string" || !Object.prototype.hasOwnProperty.call(CLI_PROVIDERS, cli)) {
    return { ok: false, status: 400, error: `cli must be ${Object.keys(CLI_PROVIDERS).join(", ")}` }
  }
  const reason = typeof body.reason === "string" && body.reason.trim() ? body.reason.trim().slice(0, 200) : "asked by the agent"
  const uses = new Map(((await sensor(agentId).catch(() => null))?.others ?? []).map((u) => [u.engine, u]))
  const why = checkMoveRequest(
    { agentId, tier: agent.tier ?? "claude-code", model: agent.model, guarded: false, settings: readCliAccounts(file).limitSwitch, now },
    cli as CliProvider,
    { room: (c) => roomOf(uses.get(PROVIDER_TIER[c])), losses: (c) => fitLosses(agent.workspace, PROVIDER_TIER[c]), full: cliMarkedFull },
  )
  if (why) return { ok: false, status: 409, error: `move to ${cli} refused: ${why}` }
  const pending = { cli: cli as CliProvider, reason, at: now }
  changeLimitSwitch((ls) => { ls.pending = { ...ls.pending, [agentId]: pending } }, file)
  return { ok: true, pending }
}
