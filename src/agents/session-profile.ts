import { existsSync, readFileSync } from "fs"
import { resolve } from "path"
import { agentxToolServer, type McpServerConfig, type McpServerMap } from "./agent-mcp"

// --- Session profiles (#615) ---
//
// A session's first turn used to carry the same start whatever started it:
// every MCP server the user has, every user-level skill and plugin, the
// global CLAUDE.md, plus the landscape, chat history and cross-chat
// context AgentX pushes into the prompt. A GitHub label event or a one-line
// agent-to-agent reply paid all of it. The `lean` profile gives such
// sessions only what the task needs up front and leaves the rest a tool
// call away:
//
//   claude flags   --strict-mcp-config --mcp-config {agentx (+ named)}
//                  --setting-sources project,local
//   prompt         no landscape / history / cross-chat; one line names the
//                  agentx MCP tools that fetch each on demand
//   system prompt  the project CLAUDE.md is not appended when Claude Code
//                  loads it from the workspace itself
//
// Chat channels (telegram, whatsapp, dashboard …) keep the `full` start;
// only the channels listed in `session.profileByChannel`, or in
// DEFAULT_LEAN_CHANNELS when unlisted, are lean. Voice is lean since #2902.
//
// A full claude-code session gets one flag of its own (#668): `--mcp-config`
// with this install's agentx tool server, on top of whatever the user and
// the workspace load. Without it the tools (agentx_approval among them)
// depended on the workspace .mcp.json being both written and approved,
// which a node with no user-level MCP servers never had.

export type SessionProfileName = "full" | "lean"

export type SettingSource = "user" | "project" | "local"

export interface LeanProfileConfig {
  mcpServers: string[]
  settingSources: SettingSource[]
  contextOnDemand: boolean
  /** Built-in Claude Code tools a lean session gets (`--tools`). Empty or
   *  `["*"]`: every built-in tool. leanConfig fills DEFAULT_START_TOOLS
   *  when no list is set (#2891). ToolSearch is always added to a list, so
   *  the agentx MCP tools stay deferred (see withToolSearch). */
  tools: string[]
  /** Per-channel tool lists; a non-empty entry wins over `tools`. */
  toolsByChannel: Record<string, string[]>
  /** The `agentx_` MCP tools a lean session lists (#699). Empty: every
   *  agentx tool, as today. While ToolSearch is available (always, since
   *  #700) Claude Code defers them and a short list saves only their
   *  names, about 300 tokens; it saves about 5.5k only where tool search
   *  is off. A tool left off is not findable at all, so this is opt-in. */
  agentxTools: string[]
  /** Per-channel agentx tool lists; a non-empty entry wins over
   *  `agentxTools`. */
  agentxToolsByChannel: Record<string, string[]>
  /** From `session.agentxToolsAtStart`: see SessionProfileConfig. */
  agentxToolsAtStart: string[]
}

export interface SessionProfileConfig {
  profileByChannel: Record<string, SessionProfileName>
  lean: Omit<LeanProfileConfig, "agentxToolsAtStart">
  /** Built-in tools for full and lean starts alike (#2009 part 2, Q2);
   *  replaces `lean.tools`, which is read while this is empty. */
  tools?: string[]
  /** The same per channel; an entry here wins over `lean.toolsByChannel`. */
  toolsByChannel?: Record<string, string[]>
  /** agentx tools whose full description is in the first turn, so the agent
   *  calls them without a ToolSearch step first (#3881). Full and lean
   *  starts alike. Empty: every agentx tool is deferred. */
  agentxToolsAtStart?: string[]
}

/** Channels that are lean unless `session.profileByChannel` says otherwise. */
export const DEFAULT_LEAN_CHANNELS: readonly string[] = ["github", "a2a", "workflow", "cron", "voice"]

/** Spoken channels (#2902): the person waits in silence for the first
 *  word, so a turn starts lean, skips the skill and intent steps, and a
 *  fresh start still gets the last few lines of the talk pushed. */
export const isSpokenChannel = (channel: string): boolean => channel === "voice"

/** How much of the talk a fresh spoken start is given (#2902). */
export const SPOKEN_HISTORY_CAP = { maxMessages: 6, maxChars: 2400 } as const

/** Tiers whose sessions can reach the agentx MCP tools, so a lean start
 *  can hand them context on demand. Other tiers always start full. */
const LEAN_CAPABLE_TIERS: readonly string[] = ["claude-code", "codex-cli"]

export const DEFAULT_LEAN: LeanProfileConfig = {
  mcpServers: ["agentx"],
  settingSources: ["project", "local"],
  contextOnDemand: true,
  tools: [],
  toolsByChannel: {},
  agentxTools: [],
  agentxToolsByChannel: {},
  agentxToolsAtStart: [],
}

/** The agentx tool server reads its tool list from this variable. */
export const AGENTX_MCP_TOOLS_ENV = "AGENTX_MCP_TOOLS"

/** The agentx tool server marks the tools named here to load at the start. */
export const AGENTX_MCP_START_TOOLS_ENV = "AGENTX_MCP_START_TOOLS"

/** agentx tools a shortened list always keeps: AgentX's own prompts ask
 *  for them by name, whatever started the session — request follow-ups
 *  (requests/sweep.ts, requests/tracker.ts), approval cards, the event
 *  digest and wake text (events/subscriptions.ts, events/wake.ts),
 *  queued attachments (attach/service.ts) and workflow steps and nudges
 *  (workflows/nodes/follow-up.ts), and saying a run ends waiting rather
 *  than done (agentx_waiting, #1100), drafting posts for approval
 *  from the content team's weekly schedule (agentx_content, #1291),
 *  and sprint lane turns stopping their lane (agentx_sprint, #1241),
 *  and the node-facts rule in every prompt (agentx_node, #1531),
 *  and the job's state an agent-channel run ends with (agentx_job_state, #1861),
 *  and the [Situation] line asking the agent to name its talk (agentx_situation, #1892),
 *  and the answer to a per-request source ask that says how to read (agentx_sources, #1892 phase 7),
 *  and a held job's goal check asking its owner to recommend, change or retire it (agentx_schedule, #863),
 *  and the voice instruction to show, scroll, open, click or fill on screen (agentx_computer, #2955),
 *  and a stopped publish asking for the owner's words on a version (agentx_version, #3727).
 *  A tool left off the list is
 *  not even findable through ToolSearch, so a prompt naming it would
 *  send the agent after a tool it cannot call. The test scans src/ for
 *  prompts naming any other tool. */
export const AGENTX_CORE_TOOLS: readonly string[] = ["agentx_approval", "agentx_request", "agentx_events", "agentx_attach_next", "agentx_workflow", "agentx_waiting", "agentx_content", "agentx_sprint", "agentx_node", "agentx_job_state", "agentx_situation", "agentx_sources", "agentx_schedule", "agentx_computer", "agentx_version"]

/** The tools the `[Context on demand]` line names, and agentx_numbers,
 *  which a standing order's refusal points to; kept whenever
 *  a lean start relies on that line. */
export const AGENTX_ON_DEMAND_TOOLS: readonly string[] = ["agentx_agents", "agentx_recent", "agentx_wiki_query", "agentx_lookup", "agentx_numbers"]

/** The built-in tools a lean session on `channel` gets: the channel's own
 *  list when one is set, else the shared `tools` list. Empty means every
 *  built-in tool (no `--tools` flag). An all-tools-off list is never
 *  produced: `--tools ""` is not a saving, it makes Claude Code load every
 *  MCP tool schema instead. */
export function leanTools(lean: LeanProfileConfig, channel?: string): string[] {
  const own = channel ? lean.toolsByChannel?.[channel] : undefined
  const list = own && own.length ? own : (lean.tools ?? [])
  if (list.includes(ALL_TOOLS)) return []
  return Array.from(new Set(list.map((t) => t.trim()).filter(Boolean)))
}

/** A tool list of `["*"]` keeps every built-in tool (no `--tools`). */
export const ALL_TOOLS = "*"

/** The built-in tools a claude-code start gets when no list is set (#2891).
 *  Every built-in tool called in a 7-day count of this node's Claude Code
 *  sessions (2026-11-25 to 12-02) but ListAgents, which costs ~1.3k tokens
 *  for 26 calls (SendMessage reaches an agent by name). Left out: Cron*,
 *  DesignSync, Enter/ExitWorktree, ListAgents, McpTaskCheck, NotebookEdit,
 *  PushNotification, RemoteTrigger, ReportFindings, ScheduleWakeup and
 *  Workflow: about 5.4k tokens of every turn on Claude Code 2.1.334.
 *  WebFetch is kept for Claude Code versions that still have it (a name a
 *  version does not have is ignored). ToolSearch is added to every list. */
export const DEFAULT_START_TOOLS: readonly string[] = [
  "Bash", "Read", "Edit", "Write", "Agent", "Skill", "WebSearch", "WebFetch", "TaskStop", "Monitor", "SendMessage",
]

/** The agentx MCP tools a lean session on `channel` lists: the channel's
 *  own list when one is set, else the shared `agentxTools` list, plus the
 *  tools daemon prompts name (AGENTX_CORE_TOOLS, and the on-demand context
 *  tools when `contextOnDemand` is on) and the ones loaded at the start.
 *  Empty means every agentx tool. */
export function leanAgentxTools(lean: LeanProfileConfig, channel?: string): string[] {
  const own = channel ? lean.agentxToolsByChannel?.[channel] : undefined
  const list = (own && own.length ? own : (lean.agentxTools ?? [])).map((t) => t.trim()).filter(Boolean)
  if (!list.length) return []
  const kept = [...AGENTX_CORE_TOOLS, ...(lean.contextOnDemand ? AGENTX_ON_DEMAND_TOOLS : []), ...list, ...lean.agentxToolsAtStart]
  return Array.from(new Set(kept))
}

/** `server` told to list only `tools`. Only a stdio server can be told:
 *  an http entry is returned as it is and lists every tool. Claude Code
 *  merges a stanza's `env` over its own environment (checked on 2.1.291:
 *  the server still gets PATH and the daemon's variables), so adding the
 *  one variable does not cut the server off from the rest. */
export function withAgentxToolList(server: McpServerConfig, tools: string[]): McpServerConfig {
  return withToolNames(server, AGENTX_MCP_TOOLS_ENV, tools)
}

/** `server` told to load `tools` at the start (#3881), with the same limit:
 *  an http entry is returned as it is and defers every tool. */
export function withAgentxStartTools(server: McpServerConfig, tools: string[]): McpServerConfig {
  return withToolNames(server, AGENTX_MCP_START_TOOLS_ENV, tools)
}

function withToolNames(server: McpServerConfig, key: string, tools: string[]): McpServerConfig {
  if (!tools.length || server.type === "http") return server
  return { ...server, env: { ...(server.env ?? {}), [key]: tools.join(",") } }
}

/** The profile a channel's sessions start with. Listed channels win;
 *  unlisted ones fall back to DEFAULT_LEAN_CHANNELS. */
export function resolveSessionProfile(
  config: Partial<SessionProfileConfig> | undefined,
  channel: string,
  tier: string,
): SessionProfileName {
  if (!LEAN_CAPABLE_TIERS.includes(tier)) return "full"
  const listed = config?.profileByChannel?.[channel]
  if (listed) return listed
  return DEFAULT_LEAN_CHANNELS.includes(channel) ? "lean" : "full"
}

/** The lean settings with every default filled in. The tool lists come
 *  from `session.tools` / `session.toolsByChannel` (#2009 part 2), with
 *  the old `lean.*` keys read where the new ones say nothing. */
export function leanConfig(config: Partial<SessionProfileConfig> | undefined): LeanProfileConfig {
  const lean = { ...DEFAULT_LEAN, ...(config?.lean ?? {}) }
  // Neither list set: the lean default (#2891); `["*"]` keeps every tool.
  const shared = config?.tools?.length ? config.tools : lean.tools?.length ? lean.tools : [...DEFAULT_START_TOOLS]
  const byChannel = { ...lean.toolsByChannel }
  for (const [channel, list] of Object.entries(config?.toolsByChannel ?? {})) {
    if (list.length) byChannel[channel] = list
  }
  return { ...lean, tools: shared, toolsByChannel: byChannel, agentxToolsAtStart: config?.agentxToolsAtStart ?? [] }
}

/** The built-in tools a claude-code start on `channel` gets, full or lean:
 *  one list for both profiles (#2009 part 2, Q2). Empty: no `--tools`. */
export function startTools(config: Partial<SessionProfileConfig> | undefined, channel?: string): string[] {
  return leanTools(leanConfig(config), channel)
}

/** Whether a lean session's Claude Code reads the workspace itself, so the
 *  project CLAUDE.md must not also be appended to the system prompt. */
export function leanLoadsWorkspace(lean: LeanProfileConfig): boolean {
  return lean.settingSources.includes("project")
}

/** The MCP servers a lean session loads: this install's `agentx` tool
 *  server plus the workspace .mcp.json entries named in `lean.mcpServers`.
 *  An operator-owned .mcp.json is read the same way; only the names decide. */
export function leanMcpServers(
  workspace: string,
  lean: LeanProfileConfig,
  agentx: McpServerConfig = agentxToolServer(),
  channel?: string,
): McpServerMap {
  const declared = readWorkspaceMcp(workspace)
  const kept: McpServerMap = {}
  for (const name of lean.mcpServers) {
    if (declared[name]) kept[name] = declared[name]
  }
  const listed = withAgentxToolList(kept.agentx ?? declared.agentx ?? agentx, leanAgentxTools(lean, channel))
  kept.agentx = withAgentxStartTools(listed, lean.agentxToolsAtStart)
  return kept
}

function readWorkspaceMcp(workspace: string): McpServerMap {
  const file = resolve(workspace, ".mcp.json")
  if (!existsSync(file)) return {}
  try {
    const parsed = JSON.parse(readFileSync(file, "utf-8"))
    const servers = parsed?.mcpServers
    return servers && typeof servers === "object" ? servers as McpServerMap : {}
  } catch {
    return {}
  }
}

/** Flags appended to a lean `claude` spawn. `--strict-mcp-config` makes
 *  `--mcp-config` the only MCP source (no user-level connectors); the
 *  setting sources drop everything the operator's home directory would
 *  otherwise add. Resumed sessions carry them too: the flags describe the
 *  process, not the turn. */
export function leanClaudeArgs(
  workspace: string,
  lean: LeanProfileConfig,
  agentx: McpServerConfig = agentxToolServer(),
  channel?: string,
): string[] {
  const mcp = leanMcpServers(workspace, lean, agentx, channel)
  const args = [
    "--strict-mcp-config",
    "--mcp-config", JSON.stringify({ mcpServers: mcp }),
    "--setting-sources", lean.settingSources.join(","),
  ]
  // Only ever next to --strict-mcp-config above: measured on its own,
  // `--tools` tripled the first turn by loading every MCP schema (#615).
  const tools = leanTools(lean, channel)
  if (tools.length) args.push("--tools", withToolSearch(tools).join(","))
  return args
}

/** Flags for an isolated `claude` spawn (AgentTask.isolated, #990): no
 *  MCP server at all (so none of the agentx tools that read other chats or
 *  memory) and no built-in tool either. The reviewer's whole input is its
 *  prompt, and its workspace is not the PR checkout, so a file tool gains
 *  it nothing and would let an injected diff read local files whose text
 *  the verdict then posts to the PR. `--tools ""` loads no MCP schemas
 *  here because `--strict-mcp-config` leaves none. */
export function isolatedClaudeArgs(): string[] {
  return [
    "--strict-mcp-config",
    "--mcp-config", JSON.stringify({ mcpServers: {} }),
    "--setting-sources", "project,local",
    "--tools", "",
  ]
}

/** The agentx tools a live talk's quick talk model gets (#3410): only the
 *  screen tool, for a one-step show, scroll or click it does itself.
 *  Everything else is handed over (TALK_MODEL_RULE), so it needs no other. */
export const TALK_ONLY_AGENTX_TOOLS: readonly string[] = ["agentx_computer"]

/** Flags for a live talk's quick talk model (AgentTask.talkOnly, #3410):
 *  no built-in tool and the agentx server with only TALK_ONLY_AGENTX_TOOLS.
 *  A lean voice start read ~44k tokens per request with every built-in
 *  tool, the Skill list and the core agentx tools, and a turn that used
 *  them looped up to 361k tokens before its first word. `--tools ""` is
 *  safe here: `--strict-mcp-config` leaves one stdio server listing one
 *  tool, so its one schema loads in full and no other. */
export function talkOnlyClaudeArgs(
  workspace: string,
  lean: LeanProfileConfig,
  agentx: McpServerConfig = agentxToolServer(),
): string[] {
  const declared = readWorkspaceMcp(workspace)
  const server = withAgentxToolList(declared.agentx ?? agentx, [...TALK_ONLY_AGENTX_TOOLS])
  return [
    "--strict-mcp-config",
    "--mcp-config", JSON.stringify({ mcpServers: { agentx: server } }),
    "--setting-sources", lean.settingSources.join(","),
    "--tools", "",
  ]
}

/** A talk model's session rotates once a turn's context reaches this
 *  (#3410: "talk-model turn reads <= 40k tokens"). The voice channel's own
 *  limit (80k) stays for the handed-over work, which needs its history. */
export const TALK_CONTEXT_CAP_TOKENS = 40_000
/** Turns a talk session keeps before the cap may rotate it, so a start
 *  that is already over the cap is not rotated (and respawned) every turn. */
export const TALK_ROTATE_MIN_TURNS = 2

/** Whether a talk model's session should start fresh before this turn. */
export function shouldRotateTalk(s: { contextTokens: number; turns: number }): boolean {
  return s.turns >= TALK_ROTATE_MIN_TURNS && s.contextTokens >= TALK_CONTEXT_CAP_TOKENS
}

/** Claude Code tool that loads a deferred tool's description on demand. */
export const TOOL_SEARCH = "ToolSearch"

/** A `--tools` list with ToolSearch kept in it. Claude Code defers MCP
 *  tools (names only in the prompt) only while ToolSearch is available; a
 *  list without it loads every agentx tool description in full, about 9k
 *  tokens on Claude Code 2.1.291, which cancelled what the short list
 *  saved (#615). */
export function withToolSearch(tools: string[]): string[] {
  return tools.includes(TOOL_SEARCH) ? tools : [...tools, TOOL_SEARCH]
}

/** Flags appended to a full `claude` spawn: this install's agentx tool
 *  server, added to the user-level and workspace MCP servers rather than
 *  replacing them (no `--strict-mcp-config`). An `agentx` entry the
 *  operator declared in the workspace .mcp.json wins, as in lean sessions.
 *  Resumed sessions carry it too: the flag describes the process.
 *  With a tool list (`startTools`, #2009 part 2) it also passes `--tools`,
 *  always with ToolSearch: without `--strict-mcp-config` the user-level
 *  MCP servers still load, and ToolSearch is what keeps all their schemas
 *  deferred (#615 measured `--tools` without it tripling the first turn).
 *  An empty list adds no flag; it never becomes `--tools ""`. */
export function fullClaudeArgs(
  workspace: string,
  agentx: McpServerConfig = agentxToolServer(),
  tools: string[] = [],
  atStart: string[] = [],
): string[] {
  const declared = readWorkspaceMcp(workspace)
  const server = withAgentxStartTools(declared.agentx ?? agentx, atStart)
  const args = ["--mcp-config", JSON.stringify({ mcpServers: { agentx: server } })]
  if (tools.length) args.push("--tools", withToolSearch(tools).join(","))
  return args
}

/** The one line a lean prompt carries in place of the landscape, the chat
 *  history and the cross-chat context. Names the tool for each so the
 *  agent fetches only what the task turns out to need. */
export function onDemandContextNote(channel: string, chatId: string, opts: { historyPushed?: boolean } = {}): string {
  // A full start (#2009) still pushes the chat history and other chats,
  // so its note offers only what it left out.
  const history = opts.historyPushed
    ? ""
    : `earlier messages on this chat (agentx_recent with channel="${channel}", chatId="${chatId}"), ` +
      `today's other chats of yours (agentx_recent without chatId), `
  return [
    "[Context on demand]",
    `Not pushed into this prompt, fetch with agentx MCP tools when the task needs them: ` +
    `the agent landscape (agentx_agents with landscape=true), ` +
    history +
    `stored knowledge (agentx_wiki_query), ` +
    `a colleague's or a work item's status (agentx_lookup, before asking them), ` +
    `and this machine, its programs, Claude usage limits and running work (agentx_node: answer from it with its check time, never from memory). ` +
    // The miss path (#2009 condition 4): a tool or fact left out of the
    // start is named and looked up, not guessed around.
    `If you need a tool or fact that is not loaded, say which and look it up.`,
  ].join("\n")
}

/** What a lean start changes, for logs and the context benchmark. The
 *  tool list is the one passed to `--tools`, ToolSearch included. */
export function describeProfile(profile: SessionProfileName, lean: LeanProfileConfig, channel?: string): string {
  const atStart = lean.agentxToolsAtStart.length ? [`agentx-at-start=${lean.agentxToolsAtStart.length}`] : []
  if (profile === "full") {
    const tools = leanTools(lean, channel)
    const parts = [...(tools.length ? [`tools=${withToolSearch(tools).join("+")}`] : []), ...atStart]
    return parts.length ? `full (${parts.join(" ")})` : "full"
  }
  const parts = [
    `mcp=${lean.mcpServers.join("+") || "agentx"}`,
    `settings=${lean.settingSources.join(",") || "none"}`,
    lean.contextOnDemand ? "context=on-demand" : "context=pushed",
  ]
  const tools = leanTools(lean, channel)
  if (tools.length) parts.push(`tools=${withToolSearch(tools).join("+")}`)
  const agentxTools = leanAgentxTools(lean, channel)
  if (agentxTools.length) parts.push(`agentx-tools=${agentxTools.length}`)
  parts.push(...atStart)
  return `lean (${parts.join(" ")})`
}
