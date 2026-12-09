import { Command } from "commander"
import { resolve } from "path"
import chalk from "chalk"
import {
  installAttachHooks,
  uninstallAttachHooks,
  attachHooksInstalled,
  userSettingsPath,
  configuredDaemonPort,
} from "@/attach/install"
import { OTHER_TOOLS, installOtherHooks, otherHooksInstalled, otherSettingsPath, uninstallOtherHooks, type OtherTool } from "@/attach/install-other"
import { toolHookEvents } from "@/attach/local-sessions"
import { resolveDaemonRoot } from "@/utils/daemon-root"
import { DELIVERY_MODES, isDeliveryMode, type AttachSession, type DeliveryMode } from "@/attach"

// --- agentx attach ---
//
// Wear an agentx identity in the Claude Code session you already have open.
//
// Normally the daemon spawns a `claude` subprocess per task. Attach inverts
// that: this session registers as the agent, and channel messages addressed
// to it are queued here instead of spawning anything. agentx keeps doing what
// it is actually good at — identity, routing, memory, guard, channels — and
// the loop is the one you are already typing into.
//
// Binding is a runtime operation against the daemon. The hooks (installed
// once, at user scope) are dumb pipes that ask the daemon on every event, so
// attach/detach takes effect immediately with no file edits and no restart.

export const attach = new Command()
  .name("attach")
  .description("wear an agentx agent identity in this Claude Code session")

const DEFAULT_URL =
  process.env.AGENTX_DAEMON_URL || `http://127.0.0.1:${configuredDaemonPort()}`

/** Claude Code exports its session id into the shell of every Bash tool call.
 *  That is what lets `agentx attach` bind the exact session it is running
 *  inside rather than guessing from cwd. It is undocumented, so `--session`
 *  stays available and the error text explains the fallback. */
function currentSessionId(explicit?: string): string | undefined {
  return explicit || process.env.CLAUDE_CODE_SESSION_ID || undefined
}

async function api(url: string, path: string, body?: unknown): Promise<any> {
  const res = await fetch(`${url}${path}`, {
    method: body ? "POST" : "GET",
    headers: { "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  })
  const text = await res.text()
  let json: any = null
  try {
    json = text ? JSON.parse(text) : null
  } catch {
    /* non-JSON body */
  }
  if (!res.ok) throw new Error(json?.error || text || `HTTP ${res.status}`)
  return json
}

function daemonHint(e: unknown): string {
  const msg = (e as any)?.message ?? String(e)
  if (/ECONNREFUSED|fetch failed/i.test(msg)) {
    return `daemon not reachable — start it with ${chalk.cyan("agentx daemon start")}`
  }
  return msg
}

function modeColor(m: DeliveryMode): (s: string) => string {
  if (m === "auto") return chalk.yellow
  if (m === "manual") return chalk.gray
  return chalk.green
}

function printSession(s: AttachSession & { pending?: number }, mark = false): void {
  const who = s.agentIds.length ? s.agentIds.join(", ") : chalk.gray("(not bound)")
  const pending = s.pending ? chalk.yellow(`${s.pending} pending`) : chalk.gray("empty")
  const here = mark ? chalk.cyan(" ← this session") : ""
  console.log(
    `  ${chalk.bold(who)}  ${modeColor(s.mode)(s.mode)}  ${pending}  ${chalk.gray(s.sessionId)}${here}`,
  )
  if (s.cwd) console.log(`    ${chalk.gray(s.cwd)}`)
}

/** Split sessions for `attach list`: those answering for an identity,
 *  watchers (#167), and the count of registered sessions doing neither.
 *  Exported for tests. */
export function groupSessions<T extends AttachSession>(sessions: T[]): { bound: T[]; watching: T[]; idle: number } {
  const bound = sessions.filter((s) => s.agentIds.length > 0)
  const watching = sessions.filter((s) => s.watch && s.agentIds.length === 0)
  return { bound, watching, idle: sessions.length - bound.length - watching.length }
}

/** One watcher row: its filter instead of an identity and a backlog. */
function printWatcher(s: AttachSession, mark = false): void {
  const filter = s.watch?.subscriptions.map((sub) => sub.kinds.join("|")).join(", ") || "default"
  const here = mark ? chalk.cyan(" ← this session") : ""
  console.log(`  ${chalk.bold("watching")}  ${chalk.gray(filter)}  ${chalk.gray(s.sessionId)}${here}`)
  if (s.cwd) console.log(`    ${chalk.gray(s.cwd)}`)
}

// ---------------------------------------------------------------------------
// agentx attach <agent>   — bind this session
// ---------------------------------------------------------------------------
attach
  .command("as <agent>", { isDefault: true })
  .description("bind this Claude Code session to an agent identity")
  .option("-m, --mode <mode>", `delivery mode: ${DELIVERY_MODES.join(" | ")}`, "notify")
  .option("--session <id>", "Claude Code session id (defaults to $CLAUDE_CODE_SESSION_ID)")
  .option("--url <url>", "daemon base url", DEFAULT_URL)
  .action(async (agent: string, opts) => {
    const sessionId = currentSessionId(opts.session)
    if (!sessionId) {
      console.error(chalk.red("Could not determine the Claude Code session id."))
      console.error(
        `Run this inside a Claude Code session, or pass ${chalk.cyan("--session <id>")} ` +
          `(list them with ${chalk.cyan("agentx attach list")}).`,
      )
      process.exit(1)
    }
    if (!isDeliveryMode(opts.mode)) {
      console.error(chalk.red(`Invalid mode "${opts.mode}". Expected one of: ${DELIVERY_MODES.join(", ")}`))
      process.exit(1)
    }

    if (!attachHooksInstalled()) {
      console.error(chalk.yellow("Attach hooks are not installed yet."))
      console.error(`Run ${chalk.cyan("agentx attach install")} once, then try again.`)
      process.exit(1)
    }

    try {
      const r = await api(opts.url, "/attach/bind", {
        sessionId,
        agentId: agent,
        mode: opts.mode,
        cwd: process.cwd(),
      })
      console.log(
        `${chalk.green("✓")} This session is now wearing ${chalk.bold(agent)} ` +
          `(${modeColor(opts.mode)(opts.mode)}).`,
      )
      const pending = Number(r?.pending ?? 0)
      if (pending > 0) {
        console.log(chalk.yellow(`  ${pending} message(s) already queued for it.`))
      }
      console.log(
        chalk.gray(
          opts.mode === "auto"
            ? "  Queued messages will be answered automatically at the end of each turn."
            : opts.mode === "notify"
              ? "  You'll be told when messages arrive; run /inbox to answer them."
              : "  Nothing will interrupt you; run /inbox to check for messages.",
        ),
      )
    } catch (e) {
      console.error(chalk.red(`Bind failed: ${daemonHint(e)}`))
      process.exit(1)
    }
  })

// ---------------------------------------------------------------------------
// agentx attach watch   — stay aware of the mesh without answering for it
// ---------------------------------------------------------------------------

/** Split "a,b , c" into ["a", "b", "c"]. */
function csv(v: string | undefined): string[] | undefined {
  const parts = (v ?? "").split(",").map((s) => s.trim()).filter(Boolean)
  return parts.length ? parts : undefined
}

/** The filter `agentx attach watch` sends, or undefined for the daemon's
 *  default (failures, completions, approvals waiting, peers down).
 *  Exported for tests. */
export function watchFilterFromOptions(opts: { kinds?: string; agents?: string; match?: string }): Array<Record<string, unknown>> | undefined {
  const kinds = csv(opts.kinds)
  const agents = csv(opts.agents)
  if (!kinds && !agents && !opts.match) return undefined
  const sub: Record<string, unknown> = { kinds: kinds ?? ["*"] }
  if (agents) sub.agents = agents
  if (opts.match) sub.match = opts.match
  return [sub]
}

attach
  .command("watch")
  .description("watch this session: no identity, no messages, a short event digest on each prompt")
  .option("--kinds <list>", "event kinds or types to include, comma separated (default: failures, completions, approvals waiting, peers down)")
  .option("--agents <list>", "only events for these agents, comma separated")
  .option("--match <text>", "only events whose summary contains this text")
  .option("--session <id>", "Claude Code session id (defaults to $CLAUDE_CODE_SESSION_ID)")
  .option("--url <url>", "daemon base url", DEFAULT_URL)
  .action(async (opts) => {
    const sessionId = currentSessionId(opts.session)
    if (!sessionId) {
      console.error(chalk.red("Could not determine the Claude Code session id."))
      console.error(`Run this inside a Claude Code session, or pass ${chalk.cyan("--session <id>")}.`)
      process.exit(1)
    }
    if (!attachHooksInstalled()) {
      console.error(chalk.yellow("Attach hooks are not installed yet."))
      console.error(`Run ${chalk.cyan("agentx attach install")} once, then try again.`)
      process.exit(1)
    }
    try {
      await api(opts.url, "/attach/watch", {
        sessionId,
        cwd: process.cwd(),
        subscriptions: watchFilterFromOptions(opts),
      })
      console.log(`${chalk.green("✓")} This session is now ${chalk.bold("watching")}. It answers for no agent.`)
      console.log(chalk.gray("  Each time you send a prompt, it gets a short list of new events."))
      console.log(chalk.gray(`  Stop with ${chalk.cyan("agentx attach detach")}.`))
    } catch (e) {
      console.error(chalk.red(`Watch failed: ${daemonHint(e)}`))
      process.exit(1)
    }
  })

// ---------------------------------------------------------------------------
// agentx attach detach
// ---------------------------------------------------------------------------
attach
  .command("detach")
  .description("stop wearing an identity or watching in this session (queued work falls back to spawned agents)")
  .option("--agent <id>", "release only this identity (default: all)")
  .option("--session <id>", "Claude Code session id (defaults to $CLAUDE_CODE_SESSION_ID)")
  .option("--url <url>", "daemon base url", DEFAULT_URL)
  .action(async (opts) => {
    const sessionId = currentSessionId(opts.session)
    if (!sessionId) {
      console.error(chalk.red("Could not determine the Claude Code session id. Pass --session <id>."))
      process.exit(1)
    }
    try {
      await api(opts.url, "/attach/detach", { sessionId, agentId: opts.agent })
      console.log(`${chalk.green("✓")} Detached. New messages will spawn agents the normal way.`)
    } catch (e) {
      console.error(chalk.red(`Detach failed: ${daemonHint(e)}`))
      process.exit(1)
    }
  })

// ---------------------------------------------------------------------------
// agentx attach list / status
// ---------------------------------------------------------------------------
attach
  .command("list")
  .alias("status")
  .description("show every attached session on this machine")
  .option("--url <url>", "daemon base url", DEFAULT_URL)
  .option("--json", "raw JSON output")
  .action(async (opts) => {
    const here = currentSessionId()
    try {
      const r = await api(opts.url, "/attach/sessions")
      const sessions: Array<AttachSession & { pending: number }> = r?.sessions ?? []
      if (opts.json) {
        console.log(JSON.stringify({ hooksInstalled: attachHooksInstalled(), sessions }, null, 2))
        return
      }

      console.log()
      console.log(
        attachHooksInstalled()
          ? `${chalk.green("✓")} Attach hooks installed  ${chalk.gray(userSettingsPath())}`
          : `${chalk.yellow("!")} Attach hooks not installed — run ${chalk.cyan("agentx attach install")}`,
      )
      for (const tool of ["codex", "gemini"] as const) {
        if (otherHooksInstalled(tool)) console.log(`${chalk.green("✓")} ${toolName(tool)} status hooks installed`)
      }
      console.log()

      const { bound, watching, idle } = groupSessions(sessions)
      console.log(chalk.bold("  Identities"))
      if (bound.length === 0) {
        console.log(chalk.gray("  No session is wearing an identity right now."))
      } else {
        for (const s of bound) printSession(s, s.sessionId === here)
      }
      if (watching.length > 0) {
        console.log()
        console.log(chalk.bold("  Watchers"))
        for (const s of watching) printWatcher(s, s.sessionId === here)
      }
      if (idle > 0) console.log(chalk.gray(`\n  ${idle} registered session(s) with no binding.`))
      console.log()
    } catch (e) {
      console.error(chalk.red(`Could not read attach state: ${daemonHint(e)}`))
      process.exit(1)
    }
  })

// ---------------------------------------------------------------------------
// agentx attach install / uninstall
// ---------------------------------------------------------------------------
attach
  .command("install")
  .description("wire the attach hooks into ~/.claude/settings.json (one time, all sessions)")
  .option("--port <n>", "daemon port the hooks should call (default: node.bind in agentx.json)")
  .option("--path <file>", "settings file to patch (default: ~/.claude/settings.json)")
  .option("--no-guard", "skip the PreToolUse guard hook (not recommended)")
  .option("--root <dir>", "daemon folder the guard reads its rules from (default: the folder the daemon runs in)")
  .option("--codex", "also add status-only hooks to ~/.codex/hooks.json, so Codex sessions show in the Hub")
  .option("--gemini", "also add status-only hooks to ~/.gemini/settings.json, so Gemini CLI sessions show in the Hub")
  .action((opts) => {
    try {
      const root = opts.root ? resolve(opts.root) : resolveDaemonRoot()
      const port = String(opts.port || configuredDaemonPort(root))
      const r = installAttachHooks(port, { path: opts.path, withGuard: opts.guard, root })
      console.log(
        r.changed
          ? `${chalk.green("✓")} Installed attach hooks in ${chalk.gray(r.path)}`
          : `${chalk.green("✓")} Attach hooks already up to date in ${chalk.gray(r.path)}`,
      )
      console.log(chalk.gray(`  Events: ${r.events.join(", ")} → 127.0.0.1:${port}`))
      if (r.guardInstalled) {
        console.log(chalk.gray(`  PreToolUse guard installed at user scope (rules from ${root}).`))
        console.log(
          chalk.gray(
            "  (An attached session runs under your permissions, not the agent's workspace\n" +
              "   settings — without this an attached production identity would be less\n" +
              "   guarded than a spawned one.)",
          ),
        )
      } else {
        console.log(
          chalk.yellow(
            "  ! Guard hook skipped. An attached production identity will run unguarded.",
          ),
        )
      }
      for (const tool of chosenTools(opts)) {
        // Say what goes in before writing it (research note §5).
        console.log(chalk.gray(`  Adding ${toolName(tool)} status hooks to ${otherSettingsPath(tool)}: ${toolHookEvents(tool).join(", ")}`))
        const o = installOtherHooks(tool, port)
        console.log(
          `${chalk.green("✓")} ${o.changed ? "Installed" : "Already up to date:"} ${toolName(tool)} status hooks in ${chalk.gray(o.path)}`,
        )
        console.log(chalk.gray(`  Events: ${o.events.join(", ")} → 127.0.0.1:${port} (status only, never answers the session)`))
        if (tool === "codex") console.log(chalk.gray("  Codex asks you to trust a new hook once, in Codex itself."))
      }
      console.log()
      console.log(`Next: ${chalk.cyan("agentx attach <agent>")} inside a Claude Code session.`)
    } catch (e: any) {
      console.error(chalk.red(`Install failed: ${e?.message ?? e}`))
      process.exit(1)
    }
  })

attach
  .command("uninstall")
  .description("remove the attach hooks from ~/.claude/settings.json, and the Codex and Gemini CLI status hooks if present")
  .option("--path <file>", "settings file to patch (default: ~/.claude/settings.json)")
  .option("--remove-guard", "also remove the PreToolUse guard hook")
  .option("--codex", "also remove the Codex status hooks from ~/.codex/hooks.json")
  .option("--gemini", "also remove the Gemini CLI status hooks from ~/.gemini/settings.json")
  .action((opts) => {
    try {
      // --codex / --gemini take out only those; the Claude Code hooks stay.
      // A plain uninstall takes out everything attach put in, those too.
      const named = chosenTools(opts)
      const others = named.length ? named : OTHER_TOOLS.filter((t) => otherHooksInstalled(t))
      for (const tool of others) {
        const o = uninstallOtherHooks(tool)
        console.log(o.changed ? `${chalk.green("✓")} Removed ${toolName(tool)} status hooks from ${chalk.gray(o.path)}` : chalk.gray(`No ${toolName(tool)} status hooks to remove.`))
      }
      if (named.length) return
      const r = uninstallAttachHooks({ path: opts.path, keepGuard: !opts.removeGuard })
      console.log(
        r.changed
          ? `${chalk.green("✓")} Removed attach hooks from ${chalk.gray(r.path)} (${r.events.join(", ")})`
          : `${chalk.gray("Nothing to remove.")}`,
      )
      if (!opts.removeGuard) {
        console.log(chalk.gray("  PreToolUse guard left in place — pass --remove-guard to drop it too."))
      }
    } catch (e: any) {
      console.error(chalk.red(`Uninstall failed: ${e?.message ?? e}`))
      process.exit(1)
    }
  })

/** The tools named with --codex / --gemini (#2109 S2). */
function chosenTools(opts: { codex?: boolean; gemini?: boolean }): OtherTool[] {
  return [opts.codex ? "codex" : null, opts.gemini ? "gemini" : null].filter((t): t is OtherTool => t !== null)
}

function toolName(tool: OtherTool): string {
  return tool === "codex" ? "Codex" : "Gemini CLI"
}
