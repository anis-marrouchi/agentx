// One football bench seat call (#2567): a bare `claude -p` with no tools,
// MCP, hooks, session or extended thinking. Shared by the bench's local
// seats and the daemon's POST /mesh/bench/seat, so both teams make the
// same call on the same model.

import { tmpdir } from "node:os"
import { execa } from "execa"
import { buildCliGenerateArgs, describeCliFailure } from "../agent/providers/claude-code"
import { claudeBillingEnv, withToolPath, type ClaudeBilling } from "../utils/workspace-env"

export const SEAT_MODEL = "claude-haiku-5-5"
export const SEAT_TIMEOUT_MS = 20_000

export interface SeatRequest { agentId: string; system: string; prompt: string }
export interface SeatReply {
  text: string
  inputTokens?: number
  outputTokens?: number
  costUsd?: number
  node: string
  /** Who paid: the shared subscription login or an API key. */
  billing?: "subscription" | "key"
}

/** Runs one seat call somewhere: on this node, or on a mesh peer. */
export type SeatCall = (req: SeatRequest) => Promise<SeatReply>

export function cliSeatCall(opts: { model?: string; timeoutMs?: number; billing?: ClaudeBilling; node?: string } = {}): SeatCall {
  const billing = opts.billing ?? "subscription"
  return async (req) => {
    const args = buildCliGenerateArgs({ model: opts.model ?? SEAT_MODEL, systemPrompt: req.system, prompt: req.prompt, bare: true })
    const env = claudeBillingEnv(withToolPath({ ...process.env }), billing)
    delete env.CLAUDECODE
    // A seat picks one of a few moves: no extended thinking, it only adds time and cost.
    env.MAX_THINKING_TOKENS = "0"
    const r = await execa("claude", args, {
      env, extendEnv: false, reject: false, stdin: "ignore", cwd: tmpdir(), timeout: opts.timeoutMs ?? SEAT_TIMEOUT_MS,
    })
    // describeCliFailure reads stderr/stdout, never the env, so a key cannot leak through it.
    if (r.exitCode !== 0) throw new Error(`claude -p failed: ${describeCliFailure(r).slice(0, 300)}`)
    const out = JSON.parse(String(r.stdout)) as { result?: string; total_cost_usd?: number; usage?: { input_tokens?: number; output_tokens?: number } }
    return {
      text: out.result ?? "",
      inputTokens: out.usage?.input_tokens,
      outputTokens: out.usage?.output_tokens,
      costUsd: out.total_cost_usd,
      node: opts.node ?? "local",
      billing: billing === "api" ? "key" : "subscription",
    }
  }
}
