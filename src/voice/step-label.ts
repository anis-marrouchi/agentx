/**
 * What the agent is doing, in words a person reads at a glance (#2838).
 *
 * While a voice turn works in silence the orb shows one short line:
 * "Searching the web", "Messaging another agent". This is the daemon's copy
 * of apps/mac-voice/Sources/AgentXVoice/StepLabel.swift, with one change:
 * the line never carries the tool's input. A path, a command, an id or a key
 * would be read out on a screen anyone can see, so only the tool's NAME is
 * used (a skill's name aside, which is a plain word).
 *
 * No model call: steps arrive several times a second and the mapping is a
 * fixed table.
 */

import { toolUsesOf } from "@/workflows/required"

/** The line for a tool nobody mapped. */
export const GENERAL_LINE = "Working on it"

const VERBS: Record<string, string> = {
  Bash: "Running a command",
  Read: "Reading a file",
  Edit: "Editing a file",
  MultiEdit: "Editing a file",
  Write: "Writing a file",
  NotebookEdit: "Editing a notebook",
  Glob: "Looking for files",
  Grep: "Searching the code",
  WebSearch: "Searching the web",
  WebFetch: "Reading a web page",
  TodoWrite: "Updating the plan",
  Task: "Handing work to a helper",
  Agent: "Handing work to a helper",
  Skill: "Using a skill",
  ToolSearch: "Finding the right tool",
  SendMessage: "Messaging another agent",
  ListAgents: "Checking who is available",
  ScheduleWakeup: "Scheduling a follow-up",
  Monitor: "Watching for something to finish",
  TaskOutput: "Checking on background work",
  TaskList: "Checking on background work",
  KillShell: "Stopping a command",
  BashOutput: "Checking a command's output",
}

/** agentx's own MCP tools, by the name after `agentx_`. */
const AGENTX_VERBS: Record<string, string> = {
  task: "Handing work to another agent",
  send: "Sending a message",
  send_agent: "Messaging another agent",
  send_contact: "Sending a message",
  channel_reply: "Replying on the channel",
  channel_label: "Labelling the conversation",
  recent: "Reading recent messages",
  agents: "Checking who is available",
  lookup: "Looking something up",
  health: "Checking the system",
  node: "Checking this computer",
  crons: "Checking scheduled jobs",
  debug: "Checking the logs",
  inspect: "Inspecting the setup",
  generate: "Generating something",
  skill_match: "Finding a matching skill",
  wiki_query: "Searching the wiki",
  wiki_patch: "Updating the wiki",
  wiki_interview: "Working through the wiki",
  request: "Updating the request",
  workflow: "Updating the workflow",
  approval: "Asking for a decision",
}

/** MCP servers people know by name: "Checking GitHub". */
const SERVERS: Record<string, string> = {
  github: "Checking GitHub",
  gitlab: "Checking GitLab",
  "chrome-devtools": "Using the browser",
  playwright: "Using the browser",
}

/** The line for a server's name as a team wrote it: "acme_gitlab_server"
 *  is a GitLab, whoever named it. */
function serverLabel(server: string): string | undefined {
  const name = server.replace(/^plugin_[^_]+_/, "")
  return SERVERS[server] ?? SERVERS[name] ?? SERVERS[name.split(/[_-]/).find((p) => p === "github" || p === "gitlab") ?? ""]
}

/** A plain line for one tool call, or null when it is not worth showing. */
export function stepLabel(tool: string, input?: Record<string, unknown>): string | null {
  if (!tool || tool === "tool_use") return null
  if (tool === "Skill") {
    const name = typeof input?.skill === "string" ? input.skill.split(":").pop() ?? "" : ""
    // A skill name is a short slug; anything else stays out of the line.
    return /^[a-z0-9][a-z0-9-]{0,40}$/i.test(name) ? `Using the ${name} skill` : VERBS.Skill
  }
  if (VERBS[tool]) return VERBS[tool]
  if (tool.startsWith("mcp__")) {
    const [server = "", ...rest] = tool.slice(5).split("__")
    const name = rest.join("_").replace(/^agentx_/, "")
    if (server === "agentx" && AGENTX_VERBS[name]) return AGENTX_VERBS[name]
    const known = serverLabel(server)
    if (known) return known
  }
  return GENERAL_LINE
}

/** The line for the newest tool call in one stream event, or null. */
export function stepLabelOf(event: unknown): string | null {
  // A partial message opens the tool_use block first (its name is known,
  // its input not yet): the line can show before the snapshot comes.
  const inner = (event as { type?: string; event?: any } | null)?.type === "stream_event" ? (event as any).event : null
  if (inner?.type === "content_block_start" && inner.content_block?.type === "tool_use") {
    const name = inner.content_block.name
    return typeof name === "string" && name !== "Skill" ? stepLabel(name) : null
  }
  const uses = toolUsesOf(event)
  const last = uses[uses.length - 1]
  return last ? stepLabel(last.name, last.input) : null
}
