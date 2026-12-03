import { Command } from "commander"
import { loadDaemonConfig } from "@/daemon/config"
import { runHeavy } from "@/admission/heavy-run"

// --- agentx heavy — run heavy work when the node has room for it (#3026) ---
//
//   agentx heavy --mem 2048 --disk 1024 -- pnpm build
//
// Books the memory and disk in the node's admission queue, waits its turn
// (printing why and its place), runs the command in its own process group
// and temp folder, then stops what it left running, deletes the folder and
// frees the booking. `agentx queue` shows heavy work running and waiting.

export const heavy = new Command()
  .name("heavy")
  .description("run heavy work (build, install, encode, browser, dev server) when the node has room, then clean up")
  .option("--mem <MB>", "memory the work needs, MB", "1024")
  .option("--disk <MB>", "disk the work needs, MB", "0")
  .option("--label <text>", "short text for the queue view (default: the command)")
  .option("--agent <id>", "agent running the work (default: $AGENTX_AGENT_ID)")
  .option("-c, --config <path>", "daemon config file")
  .option("--node <url>", "daemon URL (default: dashboard.daemonUrl)")
  .argument("<command...>", "the command to run, after --")
  .action(async (command: string[], opts: { mem: string; disk: string; label?: string; agent?: string; config?: string; node?: string }) => {
    const memMB = Number(opts.mem), diskMB = Number(opts.disk)
    if (!Number.isFinite(memMB) || memMB < 0 || !Number.isFinite(diskMB) || diskMB < 0) {
      process.stderr.write("agentx heavy: --mem and --disk take a number of MB, 0 or more\n")
      process.exit(2)
    }
    let baseUrl = opts.node || ""
    let token = ""
    try {
      const cfg = loadDaemonConfig(opts.config)
      if (!baseUrl) baseUrl = cfg.dashboard?.daemonUrl || ""
      token = cfg.dashboard?.token || ""
    } catch { /* defaults below */ }
    baseUrl = (baseUrl || "http://localhost:18800").replace(/\/+$/, "")
    const code = await runHeavy({
      command, memMB, diskMB, label: opts.label, baseUrl, token,
      agentId: opts.agent || process.env.AGENTX_AGENT_ID || process.env.USER || "unknown",
      say: (line) => process.stderr.write(line + "\n"),
    })
    process.exit(code)
  })
