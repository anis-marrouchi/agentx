import { Command } from "commander"
import chalk from "chalk"
import { daemonBase } from "@/commands/daemon-http"

// --- agentx sessions — run one chat on another computer (#3261) ---
//
//   agentx sessions move <agent> <channel> <chatId> --to <peer>
//   agentx sessions move <agent> <channel> <chatId> --here [--force]
//   agentx sessions take <agent> <channel> <chatId> [--force]

export const sessions = new Command()
  .name("sessions")
  .description("move a chat's session to another computer in your mesh, or bring it back")

type Reply = { runsOn?: string; was?: string; worktree?: string; stagedAt?: string; error?: string }

/** POSTs to this computer's daemon; prints the error and exits when it fails. */
async function ask(path: string, body: Record<string, unknown>, config?: string): Promise<Reply> {
  const base = daemonBase(config)
  let reply: Reply
  let ok = false
  try {
    const res = await fetch(`${base}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(600_000),
    })
    ok = res.ok
    reply = await res.json().catch(() => ({ error: `the daemon answered ${res.status} (is it older than this command?)` })) as Reply
  } catch (e) {
    console.log(chalk.red(`  could not reach the daemon at ${base}: ${(e as Error).message}`))
    process.exit(1)
  }
  if (!ok) {
    console.log(chalk.red(`  ${reply.error ?? "nothing changed"}`))
    process.exit(1)
  }
  return reply
}

sessions
  .command("move")
  .description("move an idle chat's session, and its task worktree, to a mesh peer; its next runs happen there")
  .argument("<agent>", "agent id")
  .argument("<channel>", "the chat's channel, such as github or telegram")
  .argument("<chatId>", "the chat's id")
  .option("--to <peer>", "mesh peer to run the chat on")
  .option("--here", "run the chat on this computer again (turns made on the peer stay there)")
  .option("--force", "with --here: the peer is gone for good, do not ask it to give the chat back")
  .option("-c, --config <path>", "daemon config file")
  .action(async (agent: string, channel: string, chatId: string, opts: { to?: string; here?: boolean; force?: boolean; config?: string }) => {
    if (!opts.to === !opts.here || (opts.force && !opts.here)) {
      console.log(chalk.red("  give one of: --to <peer>, or --here (--force goes with --here)"))
      process.exit(1)
    }
    const reply = await ask("/sessions/move", { agent, channel, chatId, to: opts.here ? "here" : opts.to, ...(opts.force ? { force: true } : {}) }, opts.config)
    console.log(reply.was
      ? `  ${agent}'s chat runs on this computer again (it was on ${reply.was}).`
      : `  ${agent}'s chat now runs on ${reply.runsOn}${reply.worktree ? `, in its worktree on ${reply.worktree}` : ""}.`)
  })

sessions
  .command("take")
  .description("run a chat here from the copy another computer staged, when that computer is asleep")
  .argument("<agent>", "agent id")
  .argument("<channel>", "the chat's channel, such as github or telegram")
  .argument("<chatId>", "the chat's id")
  .option("--force", "take it even though the other computer answers or ran it in the last 10 minutes")
  .option("-c, --config <path>", "daemon config file")
  .action(async (agent: string, channel: string, chatId: string, opts: { force?: boolean; config?: string }) => {
    const reply = await ask("/sessions/take", { agent, channel, chatId, ...(opts.force ? { force: true } : {}) }, opts.config)
    console.log(`  ${agent}'s chat now runs on this computer (it was on ${reply.was}; the copy is from ${reply.stagedAt}).`)
  })
