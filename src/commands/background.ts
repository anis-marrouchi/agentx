import { Command } from "commander"
import { existsSync } from "node:fs"
import { join } from "node:path"
import { loadDaemonConfig } from "@/daemon/config"
import { OUTPUT_FILE, SHELL, startDetached } from "@/background/run"

// --- agentx background — a long command that wakes you when it ends (#3881) ---
//
//   agentx background -- pnpm build
//   agentx background --label "nightly export" -- ssh build-host './export.sh'
//
// Run by an agent from its own run. Returns at once; the daemon wakes the
// agent once, with the exit code, when the command ends or dies.

/** Body of POST /background: the label and the turn this shell runs in. */
export function backgroundBody(label: string, env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const body: Record<string, string> = { label }
  if (env.AGENTX_AGENT_ID) body.senderAgentId = env.AGENTX_AGENT_ID
  if (env.AGENTX_TASK_ID) body.callerTaskId = env.AGENTX_TASK_ID
  if (env.AGENTX_CHANNEL) body.callerChannel = env.AGENTX_CHANNEL
  if (env.AGENTX_CHAT_ID) body.callerChatId = env.AGENTX_CHAT_ID
  return body
}

export const background = new Command()
  .name("background")
  .description("start a long command (build, render, job over ssh) and wake the agent once when it ends, with its exit code")
  .option("--label <text>", "short name for the command (default: the command)")
  .option("-c, --config <path>", "daemon config file")
  .option("--node <url>", "daemon URL on this machine (default: dashboard.daemonUrl)")
  .argument("<command...>", "the command to run, after --")
  .action(async (command: string[], opts: { label?: string; config?: string; node?: string }) => {
    const fail = (why: string) => { process.stderr.write(`agentx background: not started: ${why}\n`); process.exitCode = 1 }
    if (!existsSync(SHELL)) return fail(`it needs ${SHELL}, which this machine does not have`)
    let baseUrl = opts.node || ""
    let token = ""
    try {
      const cfg = loadDaemonConfig(opts.config)
      if (!baseUrl) baseUrl = cfg.dashboard?.daemonUrl || ""
      token = cfg.dashboard?.token || ""
    } catch { /* defaults below */ }
    baseUrl = (baseUrl || "http://localhost:18800").replace(/\/+$/, "")
    let reply: { id?: string; dir?: string; error?: string }
    try {
      const res = await fetch(`${baseUrl}/background`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify(backgroundBody(opts.label || command.join(" "))),
        signal: AbortSignal.timeout(10_000),
      })
      reply = await res.json().catch(() => ({})) as typeof reply
      if (!res.ok || !reply.id || !reply.dir) return fail(reply.error || `the daemon answered HTTP ${res.status}`)
    } catch (e: any) {
      return fail(`the daemon at ${baseUrl} cannot be reached, so nothing could wake you (${e?.message ?? e})`)
    }
    if (!existsSync(reply.dir)) return fail(`the daemon at ${baseUrl} is on another machine`)
    try { await startDetached(command, reply.dir) } catch (e: any) { return fail(e?.message ?? String(e)) }
    process.stdout.write(`Started ${reply.id}. You are woken once when it ends, with its exit code. You can end this run now.\nOutput: ${join(reply.dir, OUTPUT_FILE)}\n`)
  })
