import { a2a } from "@/commands/a2a"
import { desktop } from "@/commands/desktop"
import { monitor as monitorCmd } from "@/commands/monitor"
import { Command } from "commander"
import { daemon } from "@/commands/daemon"
import { init } from "@/commands/init"
import { setup } from "@/commands/setup"
import { start } from "@/commands/start"
import { token } from "@/commands/token"
import { appCmd } from "@/commands/app"
import { doctor } from "@/commands/doctor"
import { agent, channel, cron, mesh, skillCmd, references, hook, migrate, configCmd } from "@/commands/manage"
import { db as dbCmd } from "@/commands/db"
import { ledger as ledgerCmd } from "@/commands/ledger"
import { decisions as decisionsCmd } from "@/commands/decisions"
import { routing as routingCmd } from "@/commands/routing"
import { trace as traceCmd } from "@/commands/trace"
import { retro as retroCmd } from "@/commands/retro"
import { guard as guardCmd } from "@/commands/guard"
import { point as pointCmd } from "@/commands/point"
import { express as expressCmd } from "@/commands/express"
import { look as lookCmd } from "@/commands/look"
import { screen as screenCmd } from "@/commands/screen"
import { paste as pasteCmd } from "@/commands/paste"
import { notify as notifyCmd } from "@/commands/notify"
import { call as callCmd } from "@/commands/call"
import { camera as cameraCmd } from "@/commands/camera"
import { decide as decideCmd } from "@/commands/decide"
import { teach as teachCmd } from "@/commands/teach"
import { talk as talkCmd, narrate as narrateCmd } from "@/commands/talk"
import { voice as voiceCmd } from "@/commands/voice"
import { attach as attachCmd } from "@/commands/attach"
import { process_ as processCmd } from "@/commands/process"
import { signalCmd } from "@/commands/signal"
import { situationCmd } from "@/commands/situation"
import { queue } from "@/commands/queue"
import { sessions } from "@/commands/sessions"
import { incidents, selfCareCmd } from "@/commands/incidents"
import { heavy } from "@/commands/heavy"
import { background } from "@/commands/background"
import { node as nodeCmd } from "@/commands/node"
import { reviewGateCmd } from "@/commands/review-gate"
import { cloudSessionsCmd } from "@/commands/cloud-sessions"
import { rag as ragCmd } from "@/commands/rag"
import { backlog } from "@/commands/backlog"
import { schedule } from "@/commands/schedule"
import { team } from "@/commands/team"
import { sales } from "@/commands/sales"
import { approvals } from "@/commands/approvals"
import { people } from "@/commands/people"
import { videoCmd } from "@/commands/video"
import { requests } from "@/commands/requests"
import { coord } from "@/commands/coord"
import { precedents } from "@/commands/precedents"
import { improve } from "@/commands/improve"
import { connect } from "@/commands/connect"
import { usage } from "@/commands/usage"
import { archiveCmd } from "@/commands/archive"
import { board } from "@/commands/board"
import { wiki } from "@/commands/wiki"
import { graph } from "@/commands/graph"
import { procedure } from "@/commands/procedure"
import { workflow } from "@/commands/workflow"
import { webhook } from "@/commands/webhook"
import { business } from "@/commands/business"
import { plan } from "@/commands/plan"
import { numbers } from "@/commands/numbers"
import { notifications } from "@/commands/notifications"
import { mail } from "@/commands/mail"
import { retention } from "@/commands/retention"
import { quality } from "@/commands/quality"
import { actions as actionsCmd } from "@/commands/actions"
import { watch } from "@/commands/watch"
import { eventsCmd } from "@/commands/events"
import { tui } from "@/commands/tui"
import { chat } from "@/commands/chat"
import { memory as memoryCmd } from "@/commands/memory"
import { serve } from "@/commands/serve"
import { demo } from "@/commands/demo"
import { exec as execCmd } from "@/commands/exec"
import { bench as benchCmd } from "@/commands/bench"
import { whatsapp } from "@/commands/whatsapp"
import { content } from "@/commands/content"
import { mirage } from "@/commands/mirage"
import { plugin as pluginCmd } from "@/commands/plugin"
import { completion } from "@/commands/completion"
import { contribute } from "@/commands/contribute"
import { getPackageInfo } from "@/utils/get-package-info"
import { commandPath, recordSurfaceUse, shouldRecordCommand } from "@/observability/surface-usage"

/**
 * Build the full commander tree. Shared between the CLI entrypoint and the
 * `completion` command (which walks the tree to emit a shell completion script).
 */
export async function buildProgram(): Promise<Command> {
  const packageInfo = await getPackageInfo()

  const program = new Command()
    .name("agentx")
    .description(
      "self-hosted multi-agent orchestrator — Telegram, WhatsApp, crons, A2A mesh, wiki knowledge"
    )
    .version(
      packageInfo.version || "1.0.0",
      "-v, --version",
      "display the version number"
    )

  // Count which commands operators actually run. Names only — never args.
  // The 46-command surface has no usage data behind it, so decisions about
  // what to keep are currently opinion; this makes them evidence.
  // See docs/architecture/surface-reduction.md.
  program.hook("preAction", (_thisCommand, actionCommand) => {
    const path = commandPath(actionCommand as any)
    if (shouldRecordCommand(path)) recordSurfaceUse("cli", path)
  })

  // --- Core: what `agentx --help` shows -----------------------------------
  //
  // Getting set up, running the daemon, and the handful of things an operator
  // reaches for while the fleet is live.
  for (const cmd of [
    start, setup, init, connect, desktop, // get running
    appCmd,                      // the phone app
    daemon, doctor,              // operate
    queue,                       // what runs on this node, what waits, why
    sessions,                    // move a chat's session to another computer
    incidents, selfCareCmd,      // what the sensors raised, who has it; the owner's fixes
    heavy,                       // heavy work: wait for room, run, clean up
    background,                  // a long command that wakes its agent when it ends
    nodeCmd,                     // what the node knows about its machine and account
    agent, channel, schedule,    // configure the things that carry work
    team,                        // ready-made teams, installed in one step
    sales,                       // the sales team's leads, opt-outs and competitor watch
    approvals,                   // decisions waiting for you
    requests,                    // what you asked for that is not finished
    coord,                       // who may read, post, claim or complete on a home
    improve,                     // failure signals, counted (#1783)
    attachCmd, monitorCmd, tui,  // connect editor sessions and terminal UI
    guardCmd,                    // safety
    pointCmd,                    // computer use: point, never click
    expressCmd,                  // the character shows a state by name
    lookCmd,                     // computer use: see state the tree cannot report
    screenCmd,                   // computer use: capture at the right moment
    pasteCmd,                    // clipboard, reshaped for where it lands
    notifyCmd,                   // tell the operator, unless they are in Focus
    callCmd,                     // an agent rings the operator for a live voice call
    cameraCmd,                   // an agent asks to see through the phone camera
    decideCmd,                   // typed decisions, for agents
    teachCmd,                    // talk and point, at the same time
    talkCmd, narrateCmd,         // agents talking out loud; narrated work
    voiceCmd,                    // which voice each agent speaks with
    usage,                       // what it cost, what gets used
    serve,                       // MCP
    token, configCmd, completion,
    contribute,                  // file a clear issue, with your agent's help
  ]) program.addCommand(cmd)

  // --- Advanced: registered, documented, hidden from the default help ------
  //
  // 268 commands and subcommands accumulated here. The evidence for cutting
  // the list down is unusually direct: on peer — the node carrying 95% of
  // fleet traffic — `~/.bash_history` contains ZERO `agentx <subcommand>`
  // invocations. Production is operated with systemctl, journalctl, a text
  // editor and the dashboard. The CLI is a development surface.
  //
  // So these are hidden, NOT removed. Every one still runs, still has its own
  // `--help`, and still completes in the shell; they just stop competing for
  // attention with the fifteen commands above. Hiding is reversible in a line
  // and costs nobody anything, which is the right trade while the usage soak
  // is still young — see docs/architecture/surface-reduction.md.
  //
  // The help footer below names them all, so nothing here is secret.
  for (const cmd of ADVANCED) program.addCommand(cmd, { hidden: true })

  program.addHelpText("after", () => {
    const names = ADVANCED.map((c) => c.name()).sort()
    return [
      "",
      `Advanced (${names.length}, hidden — run \`agentx <command> --help\` for any of them):`,
      wrapNames(names, 74, "  "),
      "",
    ].join("\n")
  })

  return program
}

/** Registered and fully functional, just not in the default help listing. */
const ADVANCED = [
  // Knowledge + memory
  wiki, graph, memoryCmd, procedure, references, ragCmd,
  // Workflow / BPM
  workflow, webhook, board, backlog, business, plan,
  // Tracked numbers and their readings
  numbers,
  // Observability + forensics
  ledgerCmd, decisionsCmd, routingCmd, precedents, traceCmd, retroCmd, processCmd, signalCmd, situationCmd, reviewGateCmd, cloudSessionsCmd, watch, eventsCmd, dbCmd, quality,
  // Fleet + extension
  mesh, a2a, skillCmd, pluginCmd, hook, actionsCmd, people,
  // Scheduling internals (`schedule` is the friendly front door)
  cron,
  // Housekeeping
  migrate, retention, notifications, mail, archiveCmd,
  // Channel-specific + demo
  whatsapp, demo,
  // Posts drafted in your voice (the content team)
  content,
  // Videos an agent shows, searches and explains in Lumen
  videoCmd,
  // A Mirage Studio's typed-change tracker: the log, and typing off per address or browser
  mirage,
  // One-shot task for scripts and benchmarks
  execCmd,
  // Benchmark baselines: freeze a window's runs as fixed numbers and cases
  benchCmd,
  // Deprecated — superseded by `agentx attach`
  chat,
]

/** Pack names into indented lines of at most `width` characters. */
function wrapNames(names: string[], width: number, indent: string): string {
  const lines: string[] = []
  let line = ""
  for (const n of names) {
    if (line && (line.length + n.length + 2) > width) {
      lines.push(indent + line)
      line = ""
    }
    line += (line ? ", " : "") + n
  }
  if (line) lines.push(indent + line)
  return lines.join("\n")
}
