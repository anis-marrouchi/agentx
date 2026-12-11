import { Command } from "commander"
import chalk from "chalk"
import { daemonBase } from "@/commands/daemon-http"

// --- agentx sessions move — run one chat on another computer (#3261) ---
//
//   agentx sessions move <agent> <channel> <chatId> --to <peer>
//   agentx sessions move <agent> <channel> <chatId> --here

export const sessions = new Command()
  .name("sessions")
  .description("move a chat's session to another computer in your mesh, or bring it back")

sessions
  .command("move")
  .description("move an idle chat's session to a mesh peer; its next runs happen there")
  .argument("<agent>", "agent id")
  .argument("<channel>", "the chat's channel, such as github or telegram")
  .argument("<chatId>", "the chat's id")
  .option("--to <peer>", "mesh peer to run the chat on")
  .option("--here", "run the chat on this computer again (turns made on the peer stay there)")
  .option("-c, --config <path>", "daemon config file")
  .action(async (agent: string, channel: string, chatId: string, opts: { to?: string; here?: boolean; config?: string }) => {
    if (!opts.to === !opts.here) {
      console.log(chalk.red("  give one of: --to <peer>, or --here"))
      process.exit(1)
    }
    const base = daemonBase(opts.config)
    let reply: { runsOn?: string; was?: string; error?: string }
    let ok = false
    try {
      const res = await fetch(`${base}/sessions/move`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ agent, channel, chatId, to: opts.here ? "here" : opts.to }),
        signal: AbortSignal.timeout(150_000),
      })
      ok = res.ok
      reply = await res.json().catch(() => ({ error: `the daemon answered ${res.status} (is it older than this command?)` })) as typeof reply
    } catch (e) {
      console.log(chalk.red(`  could not reach the daemon at ${base}: ${(e as Error).message}`))
      process.exit(1)
    }
    if (!ok) {
      console.log(chalk.red(`  ${reply.error ?? "not moved"}`))
      process.exit(1)
    }
    console.log(reply.was
      ? `  ${agent}'s chat runs on this computer again (it was on ${reply.was}).`
      : `  ${agent}'s chat now runs on ${reply.runsOn}.`)
  })
