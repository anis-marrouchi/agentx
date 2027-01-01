import { createAgentContext } from "@/agent"
import { PLAN_TOOL_TEXT } from "@/workflows/required"
import { detectTechStack, formatTechStack } from "@/agent/context/tech-stack"
import { detectSchemas, formatSchemas } from "@/agent/context/schema"
import { loadLocalSkills, matchSkillsToTask } from "@/agent/skills/loader"
import { resolveOutputType } from "@/agent/outputs/types"
import { generate } from "@/agent"
import type { OutputType } from "@/agent/providers/types"
import { existsSync, readFileSync } from "fs"
import { describeQueue } from "@/daemon/voice-queue-api"
import { describeScreen, type ScreenView } from "@/daemon/screen-api"
import { describeComputer } from "@/daemon/computer-api"
import type { QueueView } from "@/voice/speaking-queue"
import { randomUUID } from "crypto"
import { execFile } from "child_process"
import { promisify } from "util"
import { resolve } from "path"
import { busyText, callerHeaders, QUIET_NOTE } from "@/calls/service"
import { SITUATION_TOOL, SITUATION_TOOL_DESCRIPTION, SITUATION_TOOL_ENV, SITUATION_TOOL_SCHEMA } from "@/situations/tool"
import { SOURCES_TOOL, SOURCES_TOOL_DESCRIPTION, SOURCES_TOOL_ENV, SOURCES_TOOL_SCHEMA } from "@/situations/sources-tool"
import { READ_TOOL_NAMES, type McpToolSet } from "./tool-names"
import { callerEnv, currentCaller, runAsCaller, type McpCaller } from "./caller"
import { HUB_NAME } from "@/daemon/ui/hub-name"
import { standardEventsLine } from "@/events/standard"
import { listenerLine } from "@/events/listener-line"
import { HUB_CHANNEL } from "@/attach/types"
import { hubMessageText } from "@/attach/hub-talk"
import { proposalLine, type CronProposal } from "@/events/cron-proposals"

// --- MCP Server: expose agentx as a Model Context Protocol server ---
// This allows Claude Code, Cursor, Windsurf, and any MCP client to use
// agentx's capabilities as tools.

// JSON-RPC types
interface JsonRpcRequest {
  jsonrpc: "2.0"
  id: number | string
  method: string
  params?: Record<string, unknown>
}

interface JsonRpcResponse {
  jsonrpc: "2.0"
  id: number | string | null
  result?: unknown
  error?: { code: number; message: string; data?: unknown }
}

interface JsonRpcNotification {
  jsonrpc: "2.0"
  method: string
  params?: Record<string, unknown>
}

// MCP protocol constants
const SERVER_INFO = {
  name: "agentx",
  version: "0.1.0",
}

/** The protocol versions this server speaks, oldest first. `initialize`
 *  answers with the client's version when it is one of these, and with
 *  the fallback otherwise (#794). */
export const SUPPORTED_PROTOCOL_VERSIONS: readonly string[] = ["2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25"]
const FALLBACK_PROTOCOL_VERSION = "2024-11-05"

export function negotiateProtocolVersion(requested: unknown): string {
  return typeof requested === "string" && SUPPORTED_PROTOCOL_VERSIONS.includes(requested)
    ? requested
    : FALLBACK_PROTOCOL_VERSION
}

const CAPABILITIES = {
  tools: {},
  elicitation: { form: {} },
}

/**
 * Request information from the user via MCP elicitation.
 * Returns the user's response or null if declined/cancelled.
 */
async function elicit(
  message: string,
  schema: Record<string, unknown>,
): Promise<Record<string, unknown> | null> {
  // Not a counter: in the daemon several callers wait at once (#3811).
  const id = randomUUID()

  // Send elicitation request (server → client)
  send({
    jsonrpc: "2.0",
    id: `elicit-${id}`,
    method: "elicitation/create",
    params: {
      mode: "form",
      message,
      requestedSchema: schema,
    },
  } as any)

  // Wait for response (blocking — MCP is request/response)
  return new Promise((resolve) => {
    elicitationResolvers.set(`elicit-${id}`, (result: any) => {
      if (result?.action === "accept" && result.content) {
        resolve(result.content)
      } else {
        resolve(null)
      }
    })

    // Timeout after 60s
    setTimeout(() => {
      if (elicitationResolvers.has(`elicit-${id}`)) {
        elicitationResolvers.delete(`elicit-${id}`)
        resolve(null)
      }
    }, 60_000)
  })
}

/** Pending elicitation response handlers */
const elicitationResolvers = new Map<string, (result: any) => void>()

// --- Where the daemon is listening ---
//
// This used to be a hardcoded `http://localhost:19900`, which is one node's
// port, not a universal default. Every daemon-backed tool here (channel.reply,
// send, task, crons, …) failed with a bare "fetch failed" on any node bound
// elsewhere — the agent sees a dead tool and no reason why.
//
// The server already knows: `serve --stdio --cwd <dir>` chdirs into the
// agentx install, so the same agentx.json the daemon booted from is readable
// right here. Resolution order:
//
//   1. AGENTX_DAEMON_URL      — explicit wins, incl. pointing at a remote node
//   2. node.bind in the config — what the daemon is actually listening on
//   3. localhost:18800         — last-resort default, the daemon's own
//                                default port (#794)
//
// Resolved lazily and memoized: this module is imported before
// commands/serve.ts applies `process.chdir(--cwd)`, so reading the config at
// import time would look in the wrong directory.
const DEFAULT_DAEMON_URL = "http://localhost:18800"

let daemonUrlCache: string | undefined

function resolveDaemonUrl(): string {
  if (process.env.AGENTX_DAEMON_URL) return process.env.AGENTX_DAEMON_URL
  // Read the raw config rather than going through loadDaemonConfig(): the
  // only field needed is node.bind, and a schema failure somewhere else in
  // the file must not cost every tool its daemon connection.
  for (const rel of ["agentx.json", ".agentx/config.json"]) {
    try {
      const path = resolve(process.cwd(), rel)
      if (!existsSync(path)) continue
      const bind = JSON.parse(readFileSync(path, "utf-8"))?.node?.bind
      if (typeof bind !== "string" || !bind.includes(":")) continue
      {
        const idx = bind.lastIndexOf(":")
        const host = bind.slice(0, idx)
        const port = bind.slice(idx + 1)
        // 0.0.0.0 / :: are bind-side wildcards, not dialable addresses.
        const dialable = !host || host === "0.0.0.0" || host === "::" || host === "*"
          ? "127.0.0.1"
          : host
        if (port) return `http://${dialable}:${port}`
      }
    } catch { /* unreadable or unparseable — try the next candidate */ }
  }
  return DEFAULT_DAEMON_URL
}

function daemonUrl(): string {
  if (daemonUrlCache === undefined) daemonUrlCache = resolveDaemonUrl()
  return daemonUrlCache
}

// --- The token every daemon call carries (#794) ---
//
// Loopback callers pass the daemon's mesh gate without one, but a node
// reached through AGENTX_DAEMON_URL, or one that gates a route for every
// caller, answers 401 to a call with no Authorization header. Resolution:
//
//   1. AGENTX_TOKEN            — explicit wins
//   2. MESH_TOKEN              — the environment, then the install's .env
//   3. dashboard.token         — from the same config the URL came from
//
// Memoized like the URL, for the same chdir reason.
let daemonTokenCache: string | undefined

function readDotEnvValue(key: string): string {
  try {
    const path = resolve(process.cwd(), ".env")
    if (!existsSync(path)) return ""
    for (const raw of readFileSync(path, "utf-8").split("\n")) {
      const line = raw.trim().replace(/^export\s+/, "")
      if (!line.startsWith(`${key}=`)) continue
      const value = line.slice(key.length + 1).trim()
      return /^(["']).*\1$/.test(value) ? value.slice(1, -1) : value
    }
  } catch { /* unreadable — no token from here */ }
  return ""
}

function resolveDaemonToken(env: NodeJS.ProcessEnv = process.env): string {
  if (env.AGENTX_TOKEN) return env.AGENTX_TOKEN
  if (env.MESH_TOKEN) return env.MESH_TOKEN
  const fromDotEnv = readDotEnvValue("MESH_TOKEN")
  if (fromDotEnv) return fromDotEnv
  for (const rel of ["agentx.json", ".agentx/config.json"]) {
    try {
      const path = resolve(process.cwd(), rel)
      if (!existsSync(path)) continue
      const token = JSON.parse(readFileSync(path, "utf-8"))?.dashboard?.token
      if (typeof token === "string" && token) return token
    } catch { /* try the next candidate */ }
  }
  return ""
}

function daemonToken(): string {
  if (daemonTokenCache === undefined) daemonTokenCache = resolveDaemonToken()
  return daemonTokenCache
}

/** `fetch` for daemon calls: adds `Authorization: Bearer <token>` when a
 *  token is known. A header the caller set itself is kept. */
const daemonFetch: typeof fetch = (input, init) => {
  const token = daemonToken()
  if (!token) return fetch(input, init)
  const headers = new Headers(init?.headers)
  if (!headers.has("Authorization")) headers.set("Authorization", `Bearer ${token}`)
  return fetch(input, { ...init, headers })
}

/** Which running turn is delegating (#277). The AgentX runtime exports
 *  these to the processes an agent launches; the daemon uses them to find
 *  the caller's turn and, when a person started it, answer at once and
 *  call back later. Never taken from model-supplied arguments. */
export function callerFields(env: NodeJS.ProcessEnv = callerEnv()): Record<string, string> {
  const out: Record<string, string> = {}
  if (env.AGENTX_TASK_ID) out.callerTaskId = env.AGENTX_TASK_ID
  if (env.AGENTX_CHANNEL) out.callerChannel = env.AGENTX_CHANNEL
  if (env.AGENTX_CHAT_ID) out.callerChatId = env.AGENTX_CHAT_ID
  return out
}

/** The intent-graph path of the turn this process belongs to, from the
 *  daemon, with the configured retrieval weight. Undefined outside a
 *  running turn, before it is classified, or when the daemon is away. */
async function runningIntentPath(): Promise<{ path?: string[]; graphWeight?: number } | undefined> {
  const agent = callerEnv().AGENTX_AGENT_ID
  const caller = callerFields()
  if (!agent || !caller.callerChannel || !caller.callerChatId) return undefined
  try {
    const q = new URLSearchParams({ channel: caller.callerChannel, chatId: caller.callerChatId })
    const res = await daemonFetch(`${daemonUrl()}/agents/${encodeURIComponent(agent)}/intent-path?${q}`, {
      signal: AbortSignal.timeout(2000),
    })
    if (!res.ok) return undefined
    const body = (await res.json()) as { path?: string[] | null; graphWeight?: number }
    return {
      ...(Array.isArray(body.path) && body.path.length ? { path: body.path } : {}),
      ...(typeof body.graphWeight === "number" ? { graphWeight: body.graphWeight } : {}),
    }
  } catch {
    return undefined
  }
}

/** The agentId a channel write carries: the one the caller named, else on
 *  GitLab the running agent, whose token and signature the note should have.
 *  Other channels keep their own default: there an agentId picks the agent's
 *  bound Telegram bot, which may not be in the chat, or its GitHub token. */
function postingAgentId(channel: string, args: Record<string, unknown>): string | undefined {
  const running = callerEnv().AGENTX_AGENT_ID || undefined
  // In an app chat an agent only ever posts as itself (#2492): a named
  // agentId never overrides the running agent there.
  if (channel === "app" && running) return running
  const named = args.agentId as string | undefined
  if (named) return named
  // To the owner, the running agent: its told row and a voice talk name it (#3181).
  return channel === "gitlab" || channel === "owner" || channel === "app" ? running : undefined
}

/** Test seams. `_reset…` drops the memoized value so a caller can change
 *  env/cwd; `_resolve…` exposes the uncached resolution itself. */
export function _resetDaemonUrlForTesting(): void {
  daemonUrlCache = undefined
  daemonTokenCache = undefined
}

export function _resolveDaemonUrlForTesting(): string {
  return resolveDaemonUrl()
}

export function _resolveDaemonTokenForTesting(env: NodeJS.ProcessEnv = process.env): string {
  return resolveDaemonToken(env)
}

export const _daemonFetchForTesting = daemonFetch

export function _handleToolCallForTesting(name: string, args: Record<string, unknown>) {
  return handleToolCall(name, args)
}

/** How long agentx_send_agent waits for the daemon. It answers once the
 *  task is queued, which takes well under a second (#847). */
export const SEND_AGENT_TIMEOUT_MS = 10_000

/** Errors that mean the request never reached the daemon. */
const UNREACHED_CODES = new Set(["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "EHOSTUNREACH", "ENETUNREACH"])

/**
 * What agentx_send_agent tells the agent when its fetch throws (#847). A
 * daemon that could not be reached got nothing: that is a failure. Any
 * other error (a timeout, a reset connection) came after the request was
 * sent, so the task is most likely queued; resending it is safe anyway,
 * since the daemon returns the first task id for a repeat.
 */
export function sendAgentFetchError(agentId: string, e: unknown): string {
  const err = e as { name?: string; message?: string; code?: string; cause?: { code?: string } }
  const code = err?.cause?.code ?? err?.code
  if (code && UNREACHED_CODES.has(code)) {
    return `Error: the AgentX daemon could not be reached (${code}); the message to ${agentId} was not sent.`
  }
  const why = err?.name === "TimeoutError" || err?.name === "AbortError" ? "no answer in time" : (err?.message || String(e))
  return (
    `Probably delivered to ${agentId}: the daemon did not confirm (${why}), but the request was sent and is most likely queued. ` +
    `Do not treat this as a failure. If unsure, send the same message again: within 10 minutes a repeat returns the existing task id ` +
    `instead of a second task, and delivers it if the first never arrived. ` +
    `A busy ${agentId} shows no trace until its turn starts; later, \`agentx trace list --agent ${agentId} --since 1h\` or the daemon log ("[send/agent]") shows it.`
  )
}

// Strip ANSI escape codes from CLI output (we re-invoke the CLI for tools
// that shell out — chalk colors its output, MCP clients want plain text).
// eslint-disable-next-line no-control-regex
const ANSI_RE = /\x1B\[[0-9;]*[A-Za-z]/g
function stripAnsi(s: string): string { return s.replace(ANSI_RE, "") }

/** agentx_recent without a chatId: the calling agent's own chats of today,
 *  newest first, grouped by chat. Stands in for the cross-chat context a
 *  lean session (#615) is not handed up front. */
async function recentAcrossChats(agent: string, channel: string | undefined, limit: number | undefined) {
  const res = await daemonFetch(`${daemonUrl()}/recall`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ agent, channel, limit: Math.min(Math.max(limit ?? 30, 1), 100) }),
  })
  const data = await res.json().catch(() => ({})) as any
  if (!res.ok) return { content: [{ type: "text" as const, text: `Error: ${data.error || res.statusText}` }] }
  const turns = (data.turns || []) as Array<{ ts: string; role: string; senderName: string; content: string; channel: string; chatId: string }>
  const scope = channel ? `on ${channel}` : "on any channel"
  if (turns.length === 0) return { content: [{ type: "text" as const, text: `No other messages ${scope} today for ${agent}.` }] }
  return { content: [{ type: "text" as const, text: renderTurnsByChat(turns, Boolean(data.hasMore)) }] }
}

/** Exported for tests. */
export function renderTurnsByChat(
  turns: Array<{ ts: string; role: string; senderName: string; content: string; channel: string; chatId: string }>,
  hasMore: boolean,
): string {
  const byChat = new Map<string, typeof turns>()
  for (const t of turns) {
    const key = `${t.channel}/${t.chatId}`
    if (!byChat.has(key)) byChat.set(key, [])
    byChat.get(key)!.push(t)
  }
  const blocks: string[] = []
  for (const [key, list] of byChat) {
    const lines = [...list].sort((a, b) => a.ts.localeCompare(b.ts)).map((t) => {
      const who = t.role === "agent" ? "you" : (t.senderName || "user")
      return `  [${t.ts.slice(11, 16)}] ${who}: ${t.content.slice(0, 300)}`
    })
    blocks.push(`From ${key}:\n${lines.join("\n")}`)
  }
  if (hasMore) blocks.push("[older turns exist — pass a chatId, or call /recall with before=<ts>]")
  return blocks.join("\n\n")
}

/** The landscape text an agent would have been given in its prompt. */
async function fetchLandscape(agent: string): Promise<string> {
  const res = await daemonFetch(`${daemonUrl()}/agents/${encodeURIComponent(agent)}/landscape`)
  const data = await res.json().catch(() => ({})) as any
  if (!res.ok) return `No landscape: ${data.error || res.statusText}`
  return (data.landscape as string) || `No landscape for ${agent}.`
}

/** Plain-text answer for agentx_events. Exported for tests. */
export function renderEventsAnswer(
  agentId: string,
  data: { subscriptions?: number; events?: any[]; next?: string },
  format: (e: any) => string,
): string {
  if (!data.subscriptions) return `${agentId} has no event subscriptions. Add agents.${agentId}.subscriptions to agentx.json to receive events.`
  const events = data.events ?? []
  if (events.length === 0) return `No new events match ${agentId}'s subscriptions.${data.next ? ` next: ${data.next}` : ""}`
  return [...events.map((e) => `- ${format(e)} [id ${e.id}, root ${e.rootId}]`), `next: ${data.next}`].join("\n")
}

// Tool definitions
const TOOLS = [
  {
    name: "agentx_generate",
    description:
      "Generate code, components, pages, APIs, documents, tests, workflows, schemas, emails, diagrams, and more using AI. Understands the project's tech stack, schemas, and skills automatically.",
    inputSchema: {
      type: "object" as const,
      properties: {
        task: {
          type: "string",
          description:
            "Describe what to generate (e.g., 'a responsive pricing card', 'REST API for users', 'GitHub Actions CI pipeline')",
        },
        type: {
          type: "string",
          description:
            "Output type: component, page, api, website, document, script, config, skill, media, report, test, workflow, schema, email, diagram, auto",
          default: "auto",
        },
        output_dir: {
          type: "string",
          description: "Optional output directory (relative to project root)",
        },
        cwd: {
          type: "string",
          description: "Project working directory (defaults to current directory)",
        },
      },
      required: ["task"],
    },
  },
  {
    name: "agentx_inspect",
    description:
      "Analyze a project and return its tech stack, frameworks, databases, schemas, installed skills, and dependencies. Use this to understand a project before generating code.",
    inputSchema: {
      type: "object" as const,
      properties: {
        cwd: {
          type: "string",
          description: "Project working directory (defaults to current directory)",
        },
      },
    },
  },
  {
    name: "agentx_skill_match",
    description:
      "Find installed skills that are relevant to a given task description. Returns matched skills with relevance scores.",
    inputSchema: {
      type: "object" as const,
      properties: {
        task: {
          type: "string",
          description: "The task to match skills against",
        },
        cwd: {
          type: "string",
          description: "Project working directory",
        },
      },
      required: ["task"],
    },
  },
  {
    name: "agentx_detect_output_type",
    description:
      "Auto-detect the best output type for a given task description based on keyword analysis.",
    inputSchema: {
      type: "object" as const,
      properties: {
        task: {
          type: "string",
          description: "The task description to analyze",
        },
      },
      required: ["task"],
    },
  },

  // --- Daemon tools (require running daemon) ---

  {
    name: "agentx_channel_reply",
    description:
      "Reply to a channel (GitLab issue/MR comment, GitHub issue/PR comment, Telegram/WhatsApp message). PREFER THIS over raw curl/glab/HTTP — it auto-applies agent identity from agentMappings, the cascade-prevention marker, intent-ledger audit, and a 60s body-hash dedupe so an accidental retry within the window is a no-op. Returns the posted message id. For agent-to-agent delegation use agentx_send_agent. For arbitrary outbound sends use agentx_send.",
    inputSchema: {
      type: "object" as const,
      properties: {
        channel: {
          type: "string",
          description: "Channel name. gitlab | github | telegram | whatsapp | discord | slack | app (one of your own phone app chats, chatId 'app:…')",
        },
        chatId: {
          type: "string",
          description: "Stable chat id you received in this task's context. GitLab: 'org/repo:issue:123' or 'org/repo:merge_request:123'. GitHub: 'org/repo:issue:123' or 'org/repo:pull:123'. Telegram: numeric. WhatsApp: '+phone@s.whatsapp.net'.",
        },
        text: {
          type: "string",
          description: "Reply body. Markdown for gitlab/github/discord; plain for sms/whatsapp.",
        },
        agentId: {
          type: "string",
          description: "Optional posting identity. On GitLab it defaults to the running agent (AGENTX_AGENT_ID). Elsewhere it defaults to channel-adapter resolution.",
        },
        accountId: {
          type: "string",
          description: "Multi-account adapters (telegram) need this when the chat is reachable from more than one bot.",
        },
        replyTo: {
          type: "string",
          description: "Optional reply-to message id for threaded channels.",
        },
        idempotencyKey: {
          type: "string",
          description: "Optional explicit dedupe key. When omitted, a body hash is used. Use a stable key for 'overwrite my last status update' patterns.",
        },
      },
      required: ["channel", "chatId", "text"],
    },
  },
  {
    name: "agentx_situation",
    description: SITUATION_TOOL_DESCRIPTION,
    inputSchema: SITUATION_TOOL_SCHEMA,
  },
  {
    name: "agentx_sources",
    description: SOURCES_TOOL_DESCRIPTION,
    inputSchema: SOURCES_TOOL_SCHEMA,
  },
  {
    name: "agentx_channel_label",
    description:
      "Add and/or remove labels on a GitLab issue or merge_request through the canonical adapter (per-agent token, ledger). Use this instead of curl when changing labels on the entity that triggered the current task.",
    inputSchema: {
      type: "object" as const,
      properties: {
        channel: { type: "string", description: "Currently 'gitlab'.", default: "gitlab" },
        project: { type: "string", description: "GitLab project path — 'org/repo'." },
        kind: { type: "string", description: "'issue' or 'merge_request'." },
        iid: { type: "string", description: "Numeric iid as a string." },
        add: { type: "array", items: { type: "string" }, description: "Labels to add." },
        remove: { type: "array", items: { type: "string" }, description: "Labels to remove." },
        agentId: { type: "string", description: "Optional posting identity. Defaults to the running agent (AGENTX_AGENT_ID)." },
      },
      required: ["project", "kind", "iid"],
    },
  },
  {
    name: "agentx_send",
    description:
      "Low-level outbound send when you ALREADY have a channel-native chatId (Telegram numeric chat id, GitLab 'group/project:issue:123', WhatsApp '+phone@s.whatsapp.net'). " +
      "To send the OWNER something (a result, a picture, a question) use channel 'owner' and no chatId: the daemon sends it where he is now (a live voice talk, the desktop, the phone app, else Telegram) and says where it went. Do not pick his channel yourself. " +
      "To send a picture or any file, set file (a local path or an https address): text becomes its caption. Never call a channel's bot API directly (curl to api.telegram.org or the like): that skips the told-the-owner check. " +
      "For sending to another agent by name, use agentx_send_agent instead. For sending to a human contact by name, use agentx_send_contact instead.",
    inputSchema: {
      type: "object" as const,
      properties: {
        channel: {
          type: "string",
          description: "Target channel: owner (where the owner is now), telegram, whatsapp, gitlab, discord, app (one of your own phone app chats: chatId 'app:…', text only)",
        },
        chatId: {
          type: "string",
          description: 'Chat ID; leave it out for channel "owner". Telegram: numeric ("-1001234567890"). GitLab: "group/project:issue:123". WhatsApp: "+phone@s.whatsapp.net".',
        },
        text: {
          type: "string",
          description: "Message text to send. With file or media, the file's caption.",
        },
        file: {
          type: "string",
          description: "Optional file to send on Telegram or WhatsApp: a local path (absolute, ~/..., or relative to your folder) or an https address. Pictures (.jpg, .png, .webp) go as a photo, video and audio as such, anything else as a document.",
        },
        media: {
          type: "object",
          description: "Optional file with its kind set by hand: {type: image|document|audio|video, url (https or a local file path), caption?, fileName?}. Prefer file.",
          properties: {
            type: { type: "string", enum: ["image", "document", "audio", "video"] },
            url: { type: "string" },
            caption: { type: "string" },
            fileName: { type: "string" },
          },
          required: ["type", "url"],
        },
        agentId: {
          type: "string",
          description: "Agent ID to send as (determines bot account on Telegram, GitLab token, etc.). On GitLab it defaults to the running agent (AGENTX_AGENT_ID).",
        },
        new: {
          type: "boolean",
          description: "Only after a send to the owner was refused because another agent already told him the same thing: true when your message has news he does not have yet. Leave it out otherwise.",
        },
      },
      required: ["channel", "chatId", "text"],
    },
  },
  {
    name: "agentx_send_agent",
    description:
      "Use it to ask another agent for work or a decision. To learn what a colleague is on or where a piece of work stands, use agentx_lookup instead: it starts no run on their side. To pass on information that needs no answer, set notice=true. " +
      "Send a message to ANOTHER AGENT by exact agentId — uses the AgentX A2A mesh (or local registry when the agent lives on this daemon). This is the deterministic path for agent-to-agent communication; it never falls through to a contact lookup, so an unknown agentId returns 404 with the list of known agents instead of silently sending to a similarly-named human. Use this when the target is a registered agent. The call returns at once with a task id once the message is queued; do not send the same message again. When a person started this conversation, tell the person who you asked, end your turn, and the answer arrives later as a new message in this conversation.",
    inputSchema: {
      type: "object" as const,
      properties: {
        agentId: {
          type: "string",
          description: "Exact agentId of the target agent (e.g. 'peer', 'atlas'). Must match an agent in this daemon's registry or in a healthy mesh peer's directory.",
        },
        text: {
          type: "string",
          description: "Message to send to the target agent",
        },
        senderAgentId: {
          type: "string",
          description: "Optional. The agentId on whose behalf this call is being made. Recorded in route_traces and (with A2A protocolVersion >= 2) validated by the receiving daemon.",
        },
        taskType: {
          type: "string",
          description: "Optional. The kind of task (e.g. 'code-change', 'report'). It is recorded in the run's context.",
        },
        home: {
          type: "string",
          description: "Optional but recommended for follow-ups: the issue or merge request this work is about (its link, or 'group/project#12'). A new message on the same home to the same agent waits for the run already on it and continues that session, instead of starting a second one beside it.",
        },
        headline: {
          type: "string",
          description: "Recommended: what the work is, for the reader of the Jobs page, as verb + object, under 80 characters (e.g. \"Fix the Jobs page titles for 1 Dec\"). No ids, links or times.",
        },
        notice: {
          type: "boolean",
          description: "Information only, no answer needed (a status, an FYI). The agent gets it at the start of its next run instead of a run of its own. Its own machine only.",
        },
        priority: {
          type: "string",
          enum: ["critical"],
          description: "Optional. \"critical\" only for an alert that must not wait (a failing battery, a full disk): the target's machine starts it even while its swap or load is high. Low memory, low disk and the session limit still hold it. Leave out for normal work.",
        },
      },
      required: ["agentId", "text"],
    },
  },
  {
    name: "agentx_recent",
    description:
      "Read the most recent messages from a chat across ALL agents that have sessions for it. Returns inbound + each agent's replies in chronological order, so you can see what's actually been said in a Telegram chat / GitLab thread / WhatsApp DM regardless of which agent recorded it. Use this BEFORE speculating about what was sent — the cx/devops/marketing thread on 2026-04-29 about a Marketing/CX bot mixup would have been resolved in one call instead of three agents speculating. Bounded by sinceISO (default: last 24h) and limit (default: 30, max: 200). " +
      "Without chatId: your own chats of today (all channels, or one when channel is given), newest first, grouped by chat — the cross-chat context a lean session is not handed up front.",
    inputSchema: {
      type: "object" as const,
      properties: {
        channel: {
          type: "string",
          description: "Channel name. Examples: telegram, whatsapp, gitlab, github, discord, cron, api, a2a. Optional when chatId is omitted.",
        },
        chatId: {
          type: "string",
          description: "Channel-native chat id. Telegram: numeric (e.g. \"1816212449\" for a DM, \"-1001234567890\" for a group). GitLab: \"group/project:issue:123\". WhatsApp: \"+phone@s.whatsapp.net\". Omit to read across your own chats of today instead.",
        },
        agentId: {
          type: "string",
          description: "Whose chats to read when chatId is omitted. Ignored when the AgentX runtime already identifies you (AGENTX_AGENT_ID).",
        },
        sinceISO: {
          type: "string",
          description: "Optional ISO timestamp lower bound. Defaults to 24h ago.",
        },
        limit: {
          type: "number",
          description: "Optional cap on returned messages. Default 30, max 200.",
        },
      },
    },
  },
  {
    name: "agentx_events",
    description:
      "Read what happened on this node that matches your event subscriptions (agents.<id>.subscriptions in agentx.json): tasks other agents finished or failed, workflow runs, mesh hand-offs. " +
      "Use it to catch up after being idle instead of asking. Returns short summaries only (no prompts or answers), oldest first, at most 50. " +
      "Pass the `next` value from the previous answer as `since` to read only newer events.",
    inputSchema: {
      type: "object" as const,
      properties: {
        since: { type: "string", description: "An event id (events after it) or an ISO time. Default: the newest events in memory." },
        limit: { type: "number", description: "Most events to return. Default 20, max 50." },
        agentId: { type: "string", description: "Whose subscriptions to read. Ignored when the AgentX runtime already identifies you (AGENTX_AGENT_ID)." },
      },
    },
  },
  {
    name: "agentx_emit",
    description:
      "Publish a named event on this node, for example `render:ready` or `build:done`, so agents subscribed to it move on without being asked. " +
      "An agent whose subscription lists the name with delivery `notice` gets it at the head of its next run (urgent: a run now); with `wake` it starts a turn; others can read it with agentx_events. " +
      "Use it when you finish something another agent or a later step is waiting for: a cue instead of a message. Your own event never wakes you. " +
      `Standard names: ${standardEventsLine()}.`,
    inputSchema: {
      type: "object" as const,
      properties: {
        name: { type: "string", description: "The event name: 1-64 letters, digits or : . _ -, for example `render:ready`." },
        summary: { type: "string", description: "One short line on what happened, for example `batch 3 done`." },
        ref: { type: "string", description: "Optional pointer to the details: an issue, a file path, a run id." },
        expiresIn: { type: "string", description: "Optional deadline, for example `90s`, `5m` or `2h`: a woken turn that has not started by then is dropped. Use it for time-bound warnings." },
        urgent: { type: "boolean", description: "Optional. True only when subscribers must act now: a `notice` subscriber then gets a run instead of a notice. Costs a run per subscriber; leave it off for news. `pr.merged` and `deploy.done` wake only who waits on that ref, urgent or not." },
      },
      required: ["name"],
    },
  },
  {
    name: "agentx_listen",
    description:
      "Your standing listeners (#3194): events that wake you, or wait for your next run, without a schedule. " +
      "`list` shows them (agentx.json ones are locked) and your newest wakes. `add` one: kinds (event names such as `job.state`, `handoff.answered`, `issue.commented`, `pr.commented`, `pr.reviewed`, `pr.merge_ready`), " +
      "and narrow it with refs (exact: `group/project#12`, `owner/repo#12` or its link, a hand-off id, a job id), agents or match. `pr.merged` and `deploy.done` start a run only for a listener whose refs name that exact pull request, version or run; without it they come as a notice. delivery `wake` (default) starts a run, `notice` puts it at the head of your next run, `pull` only keeps it readable. " +
      "Say why, and the number that shows it is still useful. `remove`, `pause` or `resume` one by id. " +
      "You do not need one for a job you declared waiting: that job is woken by the answer to its hand-off, its child job's end or a person on its home issue. " +
      "`proposals` reads your schedules and proposes, for each one that only watches an issue, a merge request or a hand-off, the listener that would replace it; nothing is added or changed until you add it.",
    inputSchema: {
      type: "object" as const,
      properties: {
        action: { type: "string", enum: ["list", "add", "remove", "pause", "resume", "proposals"], description: "What to do. Default list." },
        id: { type: "string", description: "add (optional, a short name), remove, pause, resume: the listener's id." },
        kinds: { type: "array", items: { type: "string" }, description: "add: event types or kinds, for example [\"handoff.answered\"]." },
        refs: { type: "array", items: { type: "string" }, description: "add, optional: only events with one of these refs." },
        agents: { type: "array", items: { type: "string" }, description: "add, optional: only events from these agents." },
        match: { type: "string", description: "add, optional: only events whose summary contains this text." },
        delivery: { type: "string", enum: ["wake", "notice", "pull", "digest"], description: "add: wake (default), notice, pull or digest." },
        prompt: { type: "string", description: "add, optional: what to do when it arrives; given to the woken run." },
        maxPerHour: { type: "number", description: "add, optional: most wakes an hour (default 4)." },
        why: { type: "string", description: "add: why you listen." },
        number: { type: "string", description: "add, optional: the tracked number that shows it is still useful." },
      },
    },
  },
  {
    name: "agentx_signal",
    description:
      "Stop a running agent task cleanly, or resume one that was stopped (#857). " +
      "`stop`: the task ends with status stopped, the agent writes a resume plan (done, left, next action, half-applied), and the task waits. " +
      "`resume`: the task runs again in the same chat with its plan prepended. `list`: stopped tasks and their plans. " +
      "You may signal tasks you dispatched, or any task when signals.allowAgents names you. Never your own task. " +
      "Set `node` to signal a task on another mesh node.",
    inputSchema: {
      type: "object" as const,
      properties: {
        action: { type: "string", enum: ["stop", "resume", "list"], description: "stop a running task, resume a stopped one, or list stopped tasks." },
        taskId: { type: "string", description: "stop: the running task id (from agentx_agents or the live page)." },
        agentId: { type: "string", description: "stop: with channel and chatId, the agent whose only task on that chat to stop." },
        channel: { type: "string", description: "stop: the task's channel." },
        chatId: { type: "string", description: "stop: the task's chat id." },
        id: { type: "string", description: "resume: the stopped task's id (from list)." },
        reason: { type: "string", description: "Why: shown to the agent, in the plan and on the live page." },
        node: { type: "string", description: "A mesh node's name, when the task runs there." },
      },
      required: ["action"],
    },
  },
  {
    name: "agentx_waiting",
    description:
      "Say that this run ends to WAIT for something before the work is done: a build, a deploy, a monitor, another agent's answer, a time. " +
      "Call it before you end the run instead of reporting the work as done. The agent that asked you is then told the work is waiting for that, not finished; " +
      "give when the wait should end. When the wait is over, finish the work and report it with its proof.",
    inputSchema: {
      type: "object" as const,
      properties: {
        on: { type: "string", description: "What the work waits for, in plain words (e.g. 'the release build to finish', 'the reviewer's verdict')." },
        due: { type: "string", description: "Optional. When the wait should be over: an ISO time (2030-01-31T17:00:00Z). Past it, the asker is told." },
      },
      required: ["on"],
    },
  },
  {
    name: "agentx_job_state",
    description:
      "State the job's state before you end a run of agent work (a hand-off from another agent, a scheduled job, a reminder, an event). " +
      "One of: done (with its proof: a link, an id, what you checked), continue (what is left and when it carries on), " +
      "waiting (on whom or what, until when) or blocked (why). The agent that asked you hears it with your answer. " +
      "A run that states nothing is asked once; still nothing, the job is reported stalled. " +
      "Instead of the tool you may end your reply with one line: 'State: done — <proof>'.",
    inputSchema: {
      type: "object" as const,
      properties: {
        state: { type: "string", enum: ["done", "continue", "waiting", "blocked"], description: "The job's state as this run ends." },
        proof: { type: "string", description: "done: the proof (a link, an id, what you checked)." },
        left: { type: "string", description: "continue: what is left." },
        when: { type: "string", description: "continue: when it carries on." },
        on: { type: "string", description: "waiting: on whom or what." },
        until: { type: "string", description: "waiting: until when, as an ISO time (2026-12-14T01:00:00Z). A time written only in `on` is not read: with no until the job is looked at again in an hour." },
        why: { type: "string", description: "blocked: why." },
        jobId: { type: "string", description: "Only for another job of yours, not this run's: its id from the notice (job-…, or a hand-off's dlg-… id). Leave out for this run's own job." },
      },
      required: ["state"],
    },
  },
  {
    name: "agentx_send_contact",
    description:
      "Send a message to a HUMAN CONTACT by name. Resolves through .agentx/contacts.json (id → exact alias → fuzzy substring). Refuses fuzzy matches without confirmed:true so the agent must ask the user to disambiguate before sending. Refuses when the name also matches a registered agent (use agentx_send_agent for those). Use this when the target is a person, not a bot.",
    inputSchema: {
      type: "object" as const,
      properties: {
        contactName: {
          type: "string",
          description: "Free-form contact name. Tried as id first, then alias, then fuzzy substring.",
        },
        text: {
          type: "string",
          description: "Message to send to the contact",
        },
        channel: {
          type: "string",
          description: "Optional explicit channel (telegram | whatsapp | gitlab | discord). Defaults to the first channel configured for the contact.",
        },
        confirmed: {
          type: "boolean",
          description: "Pass true ONLY after the user has confirmed a fuzzy match. Without it, fuzzy matches return 409 with the candidate so you can ask the user.",
        },
        agentId: {
          type: "string",
          description: "Optional agent identity used for the outbound send (determines bot account / token).",
        },
      },
      required: ["contactName", "text"],
    },
  },
  {
    name: "agentx_task",
    description:
      "Send a task to a specific agent on the daemon. The agent processes it and returns a response. Use to delegate work to specialized agents. " +
      "When a person started this conversation, the call returns at once with a task id instead: tell the person who you asked and why, then end your turn. The answer arrives later as a new message in this same conversation.",
    inputSchema: {
      type: "object" as const,
      properties: {
        agent: {
          type: "string",
          description: "Agent ID to send the task to",
        },
        message: {
          type: "string",
          description: "Task message for the agent",
        },
        senderAgentId: {
          type: "string",
          description: "Optional caller agent id. Defaults to AGENTX_AGENT_ID when the MCP server was launched by an AgentX runtime.",
        },
        freshSession: {
          type: "boolean",
          description: "Start the target agent with a clean AgentX-side conversation. Defaults to true for agent-to-agent delegation.",
        },
        chatId: {
          type: "string",
          description: "Optional stable chat/session id for this delegated task. Omit for a one-off isolated delegation.",
        },
        taskType: {
          type: "string",
          description: "Optional. The kind of task (e.g. 'code-change', 'report'). It is recorded in the run's context.",
        },
        home: {
          type: "string",
          description: "Optional but recommended for follow-ups: the issue or merge request this work is about (its link, or 'group/project#12'). A follow-up on the same home to the same agent continues the session already on it instead of starting a second one, and a run that starts while another works on it is told so.",
        },
      },
      required: ["agent", "message"],
    },
  },
  {
    name: "agentx_agents",
    description:
      "List all agents registered on the daemon with their status (active tasks, total tasks, errors, tier). " +
      "With landscape=true, also your landscape: the team on this node with handles and roles, agents on mesh peers, channels and the rules for working with them — what a lean session is not handed up front.",
    inputSchema: {
      type: "object" as const,
      properties: {
        landscape: {
          type: "boolean",
          description: "Also return the landscape text for the calling agent (AGENTX_AGENT_ID, or agentId).",
        },
        agentId: {
          type: "string",
          description: "Whose landscape to return when landscape=true. Ignored when the AgentX runtime already identifies you.",
        },
      },
    },
  },
  {
    name: "agentx_lookup",
    description:
      "Look up a colleague's work instead of asking them, the way you check the board before interrupting someone. " +
      "agent=<id>: what that agent is on now, its open requests from the owner, its hand-offs still running, and what it finished in the last 48 hours with the start of each answer. " +
      "work=<issue or merge request link, group/project#12 or group/project!12, or a req- id>: the owner's requests about it (open, or closed in the last 7 days) and every run about it in the last 7 days, newest first. " +
      "handoff=<dlg- id from a receipt or a notice>: that hand-off of yours, how it ended and its answer (you must be its asking agent or the one that did the work). " +
      "It starts no run and asks nobody. Use it before agentx_send_agent whenever you only need to know a status; message the agent only when you need work or a decision. " +
      "Runs from a person's own chat show that they happened, not what was said.",
    inputSchema: {
      type: "object" as const,
      properties: {
        agent: { type: "string", description: "Exact agentId of the colleague, here or on a mesh peer." },
        work: { type: "string", description: "An issue or merge request link, a group/project#12 or group/project!12 ref, or an owner's request id (req-…)." },
        handoff: { type: "string", description: "A hand-off id (dlg-…) from a receipt or a notice: read how it ended and its answer." },
      },
    },
  },
  {
    name: "agentx_voice_queue",
    description:
      "See what this host is saying out loud and what waits to be said: every agent's spoken answers, narration, talks and lessons share one speaking queue. It also says who holds the floor (a demo, a recording): while it is held, your spoken lines wait and the character does not move for you. Use it before speaking at length, or when asked who is talking.",
    inputSchema: {
      type: "object" as const,
      properties: {},
    },
  },
  {
    name: "agentx_screen",
    description:
      "See what is in front of the owner right now: decision cards waiting for an answer, notices held by Focus or a call, " +
      "lines waiting to be spoken, and open requests waiting on the owner. Titles and who raised each, never the bodies. " +
      "Read it before you put something new in front of the owner (a card, a notice, a call, a spoken line): " +
      "if the same thing is already there, do not add it again, and if a lot is waiting, ask yourself whether yours can wait.",
    inputSchema: {
      type: "object" as const,
      properties: {},
    },
  },
  {
    name: "agentx_computer",
    description:
      "Use this computer's screen with the owner, live (#2955). look: the controls and text in the front window (the window under the AgentX orb when the orb is in front). " +
      "look with target (and ocr: true): also matches, every place those words are written, each with its own tight rect, also inside a longer sentence; mark words with those rects, not an item's whole line. " +
      "point: your own drawn cursor glides to target (the words on it) or rect and puts an animated green square on it, text in its bubble; it never moves the owner's mouse or blocks clicks. The square stays until the next point, clear, or 60 s; style changes it. " +
      "scroll: text 'down 5', 'up', 'page down', 'a little down', 'to the top' or 'bottom', over target when given; until: words to scroll to, a step at a time, answered with where they showed (refused at the end of the page). open: target a web address (github.com) or a file or folder path. " +
      "click: target; button right, middle, back or forward, clicks 2 (double) or 3, or modifiers cmd/shift/alt when asked. A button that is only an icon is found by its picture when you name it in English (the gear icon, the star): that is a guess, so say so, and when it answers with guesses instead of a click, ask which one, then call again with the same target and that rect. click with no target and rect or x, y: clicks that exact place, for a canvas with no words (CAD, games, maps); a send, pay or delete control there still needs confirmed. A plain click leaves the owner's mouse where it is when it can; drive: true uses the real mouse, for when the owner asks to see it move or a background click changed nothing. type: target (the field) and text; with no target it types where the cursor is (dictation), refused when that is not an editable field. " +
      "hold: keys (one key) held for seconds (default 1, up to 10), or the mouse held down on target (button, modifiers), checked as a click. " +
      "key: keys like cmd+l, tab, down, pageup, home, end, forwarddelete, f5 to f20, cmd+plus, cmd+-, cmd+[, capslock, a lone shift or cmd, keypad5, keypadenter, volumeup, volumedown, mute, brightnessup, brightnessdown, playpause, nexttrack, previoustrack. " +
      "key with sequence (up, right, down, left): several keys in one call, delayMs apart (default 60), repeated for forSeconds (up to 30) when given; far faster than one call per key. " +
      "key with app (and title, words of the window's title): goes to that app, in the background when another one is in front, so the owner can keep working there; with only title, refused unless that window is in front. Name the app whenever another window could have come forward. " +
      "A held key does not repeat: for a long scroll use scroll with until, for repeats a key sequence. " +
      "It answers 'keys had no effect' (a hold: 'hold had no effect') when the window did not change (a dialog may be in the way): look before sending more. click, key, a key sequence and a held key answer effect: changed, no change or unknown (not watched); say done only on changed. A click that changed nothing is refused as not done, unless you pass expectNoChange: true for a click meant to change nothing. " +
      "type and select with edit read the field back: changed means the text is there; refused as not done means it is not, so do not type it again, look and correct it. When a dialog is named as open, say so and deal with it or ask, never click through it. " +
      "App switcher (cmd+tab), Spotlight (cmd+space), hide, minimise, quit, Mission Control and Spaces (ctrl+arrows) need the owner's spoken yes: then confirmed: true. " +
      "hover: puts their real mouse on target or rect, or nudges it with text like 'left 40' or 'a bit down'. " +
      "window: app (and title) to a tile, a rect or a display (an index, main, or words of its name); a closed app is started. " +
      "app: app by name (Photoshop, Freeform) and do open (default), focus, minimize, restore, fullscreen, hide, close or quit; open takes a target file or address to open in it, and profile for Chrome; minimize and close answer only once the window left the screen, and close with two matching windows asks which one. " +
      "When the name is not one app for sure you get the close matches: ask which, never guess. quit needs the owner's spoken yes: then confirmed: true. " +
      "layout: items [{app or url, tile, display?}] places several windows in one call (four quarters: top-left, top-right, bottom-left, bottom-right). " +
      "open with display (and tile) opens it on that display. drag: from target or rect to to or toRect, modifiers (alt, shift, cmd) held the whole way, button right or middle to drag with that button (orbit, pan). drag with points [[x,y],…] (2 to 200): mouse down at the first, moved through each, up at the last, to draw a stroke on a canvas. For click, move, click tools: click at x, y, hover at the next x, y, click again. " +
      "down, move, up: the mouse in parts at x, y (button left, right, middle, back or forward; modifiers): down presses, move goes there (a drag while down), up lets go; a button left down is let go by itself after 15 s. " +
      "down with keys (shift, space, w+d) and no point: those keys stay down together across your next steps, beside a mouse button too, modifiers joined to clicks and drags; down again adds keys, up with keys lets those go, up with nothing named lets go of everything. " +
      "steer: the mouse keeps moving until the next steer: text left, up and right 300 (points a second), faster, slower, straight, or dx, dy. For a game, hold and steer, look, steer again. " +
      "stop: every key and button up and all movement over, at once; call it as soon as the person says stop. What is held is also let go when a step fails, another app comes to the front, the voice talk ends, or after 15 s with no new held command. " +
      "screenshot: all displays, a display, an app's window or a framed rect; returns a PNG path, Notes, Messages, Mail and excluded apps covered. screenshot with grid {cols, rows} answers a grid of colours instead, fast, for a board with no readable text. " +
      "draw: shapes [{kind: line|arrow|path|rect|ellipse|underline|highlight|text|focus, points [[x,y],…] or rect, text, color, width, fill, id, label, labelAt, group}] on a see-through layer over the screen, in screen points from a look; " +
      "focus is the animated square of point, as a mark: several can show at once, each with its own style. label puts a card with an arrow beside a rect, ellipse, highlight or focus mark. " +
      "A text mark brings its own card, dark or light to suit its colour, so it reads on any screen; in one draw, filled shapes are painted under the text. " +
      "To teach a concept, draw a focus with a short label on each part as you explain it, in one group per idea, then clear that group before the next. " +
      "with target, a shape without points or rect goes at it. Marks stay until clear (all, an id, or a group), their fade, or 10 minutes; they never touch the app or the mouse and are left out of screenshots unless marks: true. " +
      "Draw step by step as you explain (draw the road, then add the sun); reuse an id to move a mark. " +
      "show: text (words or emoji, like ✊ ✋ ✌️) in very large type on a dark card over the screen, for the person to read from afar; size XXS, XS, S, M, L (default), XL or XXL, at center (default), top, bottom, a corner or pointer, seconds (default 30, 0 until closed). " +
      "When they say bigger or smaller, call show with size bigger or smaller and no text: the same panel one size up or down. close: true takes it off. One panel at a time; a new show replaces it. Hidden from your screenshots unless marks: true. " +
      "zoom: text in, out or reset on the front app, steps up to 5. select: target the words as they read on screen; they are selected and read back, then edit replace (with text) or delete changes them; delete needs confirmed. " +
      "menu: target a menu path in the front app like Image > Adjustments > Gradient Map, with app the one you mean (refused if another is in front); an unknown path lists what the menu holds; Quit, Close and Delete items need confirmed. undo: cmd+z in the app you last acted in, and it says what it undid; refused in another app. " +
      "look, point, scroll, open, draw, show, clear and screenshot always work; click, type, key, hold, hover, app, zoom, select, menu, undo, window, layout and drag only when the owner allowed actions for you, else point and let them do it. " +
      "Before you move or open windows (window, layout, drag, open on a display), say what you will open or move and where, ask, and pass confirmed: true only once they said yes. " +
      "Send, submit, pay, delete, Enter and a new line in typed text need the owner's spoken yes in this turn: then pass confirmed: true. Typing into a message or email body needs a yes too; that yes covers writing the draft, never sending it, and new lines are kept in the body of an email only; another message box refuses them, because a new line sends there. After a click on a field, type with no target goes into that field or types nothing. " +
      "watch: app keeps one live stream of that app's windows open (only them, cropped, up to 4 frames a second, and only frames that changed are kept), ending by itself after seconds; frames: the changed frames of the last seconds as JPEG paths, the first whole and each later one only the area that changed, with no new screenshot wait; unwatch stops it; Notes, Messages, Mail and excluded apps are never watched. Watch when you will look at the same app again and again (a game, a long page), then read frames instead of screenshot. " +
      "wait: target words (or none: the screen to stop changing) up to seconds; answers ready, or that the page is slow, then say so and ask before pressing anything. When several things read the same, nothing is pressed: ask the person one short question, which one they mean. " +
      "page: changes the web page itself in the agent Chrome's front tab while you animate, client side only (#3027). do annotate: an outline on the element whose words are target, text its label. " +
      "do carry: lifts the element (target) and moves it to to (words) or toRect, your drawn cursor travelling with it. do restore: puts the page back. " +
      "Nothing is clicked, sent or saved; every change is undone after seconds (default 60), by restore, or by a reload. Other windows: point or draw instead. " +
      "Asked to show, find, scroll, open, click, fill or draw something on screen, use this tool; do not say you cannot. Each answer says how many ms it took.",
    inputSchema: {
      type: "object" as const,
      properties: {
        action: { type: "string", enum: ["look", "point", "scroll", "open", "click", "type", "key", "hover", "window", "layout", "drag", "screenshot", "draw", "clear", "app", "zoom", "select", "menu", "undo", "hold", "show", "down", "move", "steer", "up", "stop", "page", "wait", "watch", "unwatch", "frames"] },
        do: { type: "string", enum: ["open", "focus", "minimize", "restore", "fullscreen", "hide", "quit", "close", "annotate", "carry"], description: "app: what to do to it. Default open. page: annotate, carry or restore." },
        profile: { type: "string", description: "app open, Chrome only: the profile's name as in Chrome's profile menu." },
        button: { type: "string", enum: ["left", "right", "middle", "back", "forward"], description: "click, hold, drag, down, move, up: which mouse button. Default left; back and forward are the side buttons." },
        clicks: { type: "number", description: "click: 2 for a double-click." },
        modifiers: { type: "string", description: "click, hold or drag: keys held while clicking, holding or dragging, like cmd, alt or cmd+shift." },
        seconds: { type: "number", description: "page: until the change is undone by itself, 1 to 600. Default 60. hold: how long, 0.1 to 10. Default 1. watch: when the watch ends by itself, 5 to 600. Default 120. frames: how far back, default 3. show: how long the panel stays, default 30, 0 until closed. wait: the most to wait, 1 to 30, default 10." },
        until: { type: "string", description: "scroll: the words to scroll to; it scrolls a step (text) at a time, up to 12, until they show." },
        target: { type: "string", description: "The words on the control or text (point, scroll, click, type, select, draw), or the address or path (open; a long compose link goes in whole, up to 8192 characters, longer is refused). look: the words to find, listed in matches." },
        text: { type: "string", description: "type: what to type, up to 2000 characters in one call (longer is refused, never cut). zoom: in, out or reset. select with edit replace: the new words. scroll: up/down/left/right and lines. point: the bubble line. show: the words or emoji on the panel." },
        say: { type: "string", description: "click, scroll, open, draw: a short line, like \"Opening Files changed\". It shows in the bubble and is said aloud as the action starts, in a live voice talk. Skip saying it again afterwards." },
        keys: { type: "string", description: "key or hold: one key with modifiers, like cmd+l or shift+tab. down / up: the keys to keep down, then let go; several joined with +, like w+d." },
        sequence: { type: "array", items: { type: "string" }, description: "key: several keys in order, like [\"up\", \"right\", \"down\"], sent in one go (up to 50)." },
        delayMs: { type: "number", description: "key with sequence: ms between presses, 20 to 1000. Default 60." },
        forSeconds: { type: "number", description: "key with sequence: repeat the keys for this long, up to 30 s. It stops early only when the window stays the same for about a second (or one pass of the sequence, if longer); a few keys that change nothing do not stop it." },
        grid: { type: "object", description: "screenshot: {cols, rows} (each 1 to 32) answers a grid of average colours (hex rrggbb per cell) of the app window or rect, in one fast capture with no text reading, instead of a picture. Use it to read a board with no readable text, like 2048 tiles, between moves. Refused when a private window is in the area." },
        board: { type: "object", description: "click, key, drag, hold: {cols, rows, rect?} (each 1 to 32) for a board with no words (CAD, a drawing, a map, 2048). A colour grid is read before and after the act, and the answer says which cells changed, where, the new grid and how old that frame is. Decide the next act from it, not from an older look. Refused, and nothing pressed, when a private window is in the area." },
        steps: { type: "number", description: "zoom: how many steps in or out, 1 to 5. Default 1." },
        edit: { type: "string", enum: ["replace", "delete"], description: "select: what to do with the words once read back. replace types text over them; delete needs confirmed." },
        rect: { type: "object", description: "point or scroll: {x, y, width, height} from a look, to skip reading the screen again (fastest). click or type: with target, which one when several read the same; nothing is pressed when no match is at that rect. click with no target: the place to click. point, scroll, click, hover, drag: a bare {x, y} is that point. window: where the window goes. drag: where it starts. screenshot: the framed region." },
        app: { type: "string", description: "app, window, screenshot or watch: the app, like Safari or Chrome. key: the app the key is meant for; it need not be in front." },
        title: { type: "string", description: "window, screenshot, key, or app minimize/fullscreen/close: words in the window's title, when the app has several." },
        tile: { type: "string", enum: ["left", "right", "top", "bottom", "top-left", "top-right", "bottom-left", "bottom-right", "full", "center"], description: "window, open: the part of the display's visible area (no menu bar, no Dock)." },
        display: { type: "string", description: "window, open, layout, screenshot: a display index, main, or words of its name. Default: the window's own display." },
        items: { type: "array", items: { type: "object" }, description: "layout: up to 6 of {app or url, tile, display?, title?}." },
        x: { type: "number", description: "click, hover, point, scroll, drag, down, move or up: a screen point to act at, with y, instead of rect." },
        y: { type: "number", description: "With x: the screen point." },
        dx: { type: "number", description: "steer: points a second to the right, negative for left; 0 with dy 0 stops the movement." },
        dy: { type: "number", description: "steer: points a second down, negative for up." },
        points: { type: "array", items: { type: "array", items: { type: "number" } }, description: "drag: a mouse path [[x,y],…], 2 to 200 screen points: down at the first, through each, up at the last." },
        to: { type: "string", description: "drag, page carry: the words on where it goes." },
        toRect: { type: "object", description: "drag, page carry: {x, y, width, height} where it goes, in screen points." },
        ocr: { type: "boolean", description: "look: also read the words off the window (web pages publish little). Slower (~0.7 s)." },
        shapes: { type: "array", items: { type: "object" }, description: "draw: up to 50 of {kind, points?, rect?, text?, color?, width?, fill?, size?, id?, style? (focus), label?, labelAt? (above|below|left|right), group?, follow? (true: the mark moves with the page when the person scrolls; not on focus or panel)}. Colours: #RRGGBB or red, orange, yellow, green, blue, purple, pink, white, black." },
        fade: { type: "number", description: "draw: seconds until these marks go by themselves. Default: they stay." },
        style: { type: "object", description: "point, and draw's focus marks: {shape: square|rounded|circle, color or colors (a gradient, up to 6), animate: spin|pulse|both|none, width 1-12, seconds (how long it stays; 0 = until cleared)}. Default: the green spinning square." },
        group: { type: "string", description: "draw: the group of these marks (a shape's own group wins). clear: only the marks of this group." },
        id: { type: "string", description: "clear: only the mark with this id. Default: every mark and the point square." },
        size: { type: "string", enum: ["XXS", "XS", "S", "M", "L", "XL", "XXL", "bigger", "smaller"], description: "show: the panel's text size; bigger or smaller with no text: one step from what is up." },
        at: { type: "string", enum: ["center", "top", "bottom", "top-left", "top-right", "bottom-left", "bottom-right", "pointer"], description: "show: where the panel goes, on the display under the mouse; pointer: beside the mouse pointer." },
        close: { type: "boolean", description: "show: take the panel off the screen." },
        marks: { type: "boolean", description: "screenshot: include the drawn marks (they are left out by default)." },
        confirmed: { type: "boolean", description: "The owner said yes, in this turn, to the send, submit, pay, delete, Enter, new line or message draft this does. A yes to a draft is no yes to send it." },
        drive: { type: "boolean", description: "click: move and press the real mouse instead of clicking without it. key with app: only when that app is in front, never in the background." },
        expectNoChange: { type: "boolean", description: "click: nothing on screen is meant to change (focusing an already focused field, a toggle shown elsewhere), so no change is not refused." },
      },
      required: ["action"],
    },
  },
  {
    name: "agentx_call_owner",
    description:
      "Ring the owner for a live voice call on their desktop widget. A call interrupts them: place one only when they asked you to call, " +
      "or when you are blocked on something only they can decide and a message would be too slow. Otherwise send a message. " +
      "When they answer you speak first, so give the reason in one line. Only agents the owner allowed (calls.allow) can call; " +
      "a few calls an hour at most. urgency 'urgent' rings through Focus: use it only for something that cannot wait. " +
      "If the owner is busy in another call, they get a call-waiting notice and your call waits and rings by itself when they are free: " +
      "the result says so, do not call again. cancel: true withdraws your waiting call, for example to send a message instead. " +
      "Returns how it rang, or why it did not.",
    inputSchema: {
      type: "object" as const,
      properties: {
        reason: { type: "string", description: "Why you are calling, in one line (at most 200 characters)." },
        urgency: { type: "string", enum: ["normal", "urgent", "critical"], description: "Default normal: held as a missed call during Focus. In quiet hours (the owner asleep, default 23:00–07:00 their time) every call is held until they end, urgent too; only critical rings, and needs criticalReason." },
        criticalReason: { type: "string", description: "With urgency critical: why this cannot wait until the owner is awake. Logged." },
        cancel: { type: "boolean", description: "true: withdraw your call that is still waiting or ringing. No reason needed." },
      },
    },
  },
  {
    name: "agentx_camera_ask",
    description:
      "Ask the owner to show you their phone camera, when you need to see something (a rack, a cable, a document). " +
      "The ask shows on their phone; the camera opens only if they tap Show. Same allowlist and hourly limit as calls (calls.allow). " +
      "Once they share, call agentx_camera_look for the newest picture. Returns whether the owner was told, or why not.",
    inputSchema: {
      type: "object" as const,
      properties: {
        reason: { type: "string", description: "What you want to see, in one line (at most 200 characters)." },
        urgency: { type: "string", enum: ["normal", "urgent"], description: "Default normal: held during Focus." },
      },
      required: ["reason"],
    },
  },
  {
    name: "agentx_camera_look",
    description:
      "The newest picture from the owner's phone camera while they share it with you, saved as a PNG. " +
      "Open the returned path with your Read tool to look at it. Fails when no share is live for you.",
    inputSchema: {
      type: "object" as const,
      properties: {},
    },
  },
  {
    name: "agentx_camera_hands",
    description:
      "Read the owner's hand from this Mac's camera, on the device, for rock paper scissors: no picture is sent to you and it costs no tokens. " +
      "A fair round has three calls. open: turns the camera on (seconds is the most it stays on, default 120, then it stops by itself). " +
      "commit: fix YOUR move (rock, paper or scissors) BEFORE the owner says go. read: after the go, with goAgoMs = how many ms ago the go ended (0 to 1000, default 0); " +
      "it reads the hand in the frame from that moment and returns your move, the hand, both times and who won. A move fixed after the go is refused. " +
      "When the hand is not clear the answer is unsure: say so, do not guess. close: turns the camera off.",
    inputSchema: {
      type: "object" as const,
      properties: {
        action: { type: "string", enum: ["open", "commit", "read", "close"] },
        move: { type: "string", enum: ["rock", "paper", "scissors"], description: "commit: your move." },
        goAgoMs: { type: "number", description: "read: milliseconds since the go ended, 0 to 1000." },
        seconds: { type: "number", description: "open: the most seconds the camera stays on." },
      },
      required: ["action"],
    },
  },
  {
    name: "agentx_health",
    description:
      "Get the daemon health status including node info, agents, crons, mesh peers, and uptime.",
    inputSchema: {
      type: "object" as const,
      properties: {},
    },
  },
  {
    name: "agentx_node",
    description:
      "What this node knows about its own environment, live: the machine (OS, version, CPU, memory, disk, swap, load), " +
      "installed programs and their versions, the Claude account (which credential, plan windows with reset times, " +
      "usage-limit holds and holds lifted recently), the work running or waiting now, and \"This run\": the CLI, account and model you run on, " +
      "its plan use with reset times, and for each other CLI whether it is installed and signed in, its use and the model you would use there. " +
      "Every section has its check time. " +
      "Call it before you state or act on any of these facts (\"is there a usage limit right now?\", \"what machine am I on?\", " +
      "\"is gh installed?\"), answer from it, and quote the check time. Never answer them from memory or earlier messages: " +
      "notes about limits and resets go stale within hours. " +
      "With `move` (a CLI: codex, claude): ask that your next new session runs on that CLI, when the owner allowed it for you. " +
      "It is checked now (switch on, CLI allowed, installed, signed in, read, room, model, fit check) and refused with the reason, " +
      "or kept as your one pending move (a new one replaces it; it expires after an hour).",
    inputSchema: {
      type: "object" as const,
      properties: {
        format: {
          type: "string",
          enum: ["text", "json"],
          description: "\"text\" (default) is a short report; \"json\" is the full GET /api/node body.",
        },
        move: { type: "string", description: "A CLI to move your next new session to (codex, claude)." },
        reason: { type: "string", description: "With move: why, in a few words (logged, names only)." },
      },
    },
  },
  {
    name: "agentx_attach_next",
    description:
      "Take the next message queued for the agent identity THIS session is attached to (attach mode). Returns the message plus who sent it and on which channel, or nothing when the inbox is empty. After calling this, just answer normally — your reply is captured automatically and sent back to the channel. Use when the user runs /inbox or asks you to check for waiting messages.",
    inputSchema: {
      type: "object" as const,
      properties: {},
    },
  },
  {
    name: "agentx_attach_answer",
    description:
      "Explicitly answer the message currently claimed by this session (attach mode). Usually unnecessary — replying normally after agentx_attach_next is captured automatically. Use this only when your reply to the channel should differ from what you told the user in the terminal.",
    inputSchema: {
      type: "object" as const,
      properties: {
        text: {
          type: "string",
          description: "The reply to send back to the channel, verbatim.",
        },
      },
      required: ["text"],
    },
  },
  {
    name: "agentx_crons",
    description:
      "List cron jobs and their health. Shows healthy, failing, disabled counts and per-job status with consecutive error counts.",
    inputSchema: {
      type: "object" as const,
      properties: {},
    },
  },
  {
    name: "agentx_schedule",
    description:
      "Manage recurring routines (schedules) in plain English. Actions: list, create, pause, resume, delete, change, retire, recommend, verdict. " +
      "create and delete are REQUESTS: nothing takes effect until the operator approves (the operator is sent the parsed cron and next fire time). " +
      "Tell the user it is pending approval. You can manage only routines you run (agent) or created, unless you are an admin agent. " +
      "change (with a reason) edits the brief (prompt), time (when), goal or value and goes in the job's change log; a time that runs more often than the approved one is a request. " +
      "retire (with a reason) ends a job for good. recommend answers the daemon's goal-check question: {action:'recommend', id, choice:'keep'|'change'|'drop', why}. " +
      "verdict: at the end of a run of your own job, one line on how it is doing: {action:'verdict', id, text}. " +
      "Example: {action:'create', when:'every monday at 10am', prompt:'Check the open invoices and summarise'}.",
    inputSchema: {
      type: "object" as const,
      properties: {
        action: {
          type: "string",
          enum: ["list", "create", "pause", "resume", "delete", "change", "retire", "recommend", "verdict"],
          description: "What to do. Default: list.",
        },
        id: { type: "string", description: "Schedule id. Required for pause/resume/delete; optional for create (auto-generated)." },
        when: {
          type: "string",
          description: "create / change: plain-English timing, e.g. 'every monday at 10am', 'weekdays at 6pm', 'every 15 minutes', '1st of every month at noon'.",
        },
        prompt: { type: "string", description: "create / change: what the agent should do at each run." },
        goal: { type: "string", description: "change: the goal record id the job serves." },
        value: { type: "object", description: "change: {why, metric, number?}: why it runs and the number that proves it." },
        reason: { type: "string", description: "change / retire: why (goes in the job's change log)." },
        until: { type: "string", description: "change: ISO time after which a recurring job ends for good; \"none\" clears it." },
        text: { type: "string", description: `verdict: one line on how your job is doing (max 200 characters); shown on the ${HUB_NAME}.` },
        choice: { type: "string", enum: ["keep", "change", "drop"], description: "recommend: your recommendation for the job's goal card." },
        why: { type: "string", description: "recommend: one line why (max 200 characters)." },
        agent: { type: "string", description: "create: agent that runs the routine. Default: you." },
        timezone: { type: "string", description: "create: IANA timezone. Default: the node's schedule default." },
        notify: {
          type: "string",
          description: "create: where results/failures go. 'here' (default: the current chat), 'none', or 'channel:chatId'.",
        },
        report: {
          type: "string",
          enum: ["always", "exceptions"],
          description: "create: 'exceptions' sends a run's answer only when something is wrong; a run with nothing to report answers NOTHING_TO_REPORT and sends nothing. Default: always.",
        },
        mine: { type: "boolean", description: "list: only routines you created." },
        channel: { type: "string", description: "Current chat's channel, from your task context. Used as the default notify target when the runtime didn't provide it." },
        chatId: { type: "string", description: "Current chat id, from your task context." },
        accountId: { type: "string", description: "Optional bot account for multi-account channels." },
        callerAgentId: { type: "string", description: "Your agent id. Ignored when the AgentX runtime already identifies you (AGENTX_AGENT_ID)." },
      },
    },
  },
  {
    name: "agentx_approval",
    description:
      "Ask the operator for a yes/no decision by raising a decision card in their Approvals inbox, instead of asking in chat. " +
      "Lead with your recommendation. Every card expires: say what should happen if nobody answers (if_silent). " +
      "You get a message with the result when it is decided or expires. You cannot approve anything with this tool, except that a card you mark decision:'internal' (not a client decision) is approved under the owner's standing approval. " +
      "Actions: create (default), status, resolve. " +
      "If the operator answers the same question in chat and you act on it, close your card with resolve (id and reason, e.g. 'approved in chat, done'), so it is not asked again. " +
      "A no on a card whose action you already carried out does not undo it by itself: ask the requester one clear question first. " +
      "To offer ready-made answers, add choices (and optionally a draft message); the operator's pick and final text come back with the result. " +
      "Example: {title:'Publish the launch post draft', ask:'Publish the draft on Monday?', recommend:'Yes: it is reviewed and the date is agreed', if_silent:'discard', expires:'2d', source:'https://example.com/drafts/42'}.",
    inputSchema: {
      type: "object" as const,
      properties: {
        action: { type: "string", enum: ["create", "status", "resolve"], description: "create (default), status, or resolve (close your own pending card because the operator already answered it in chat and you acted on it)." },
        title: { type: "string", description: "create: what it is, in one line (max 120 characters)." },
        ask: { type: "string", description: "create: the yes/no question, one question only (max 300 characters)." },
        recommend: { type: "string", description: "create: your advice and why, in one line (max 300 characters). With choices, start with the exact label you advise: the Mac card marks it and opens with it picked." },
        if_silent: { type: "string", enum: ["discard", "keep", "pause"], description: "create: what applies if nobody answers before it expires. A card never approves itself: only the operator says yes." },
        expires: { type: "string", description: "create: when the default applies. ISO date/time, or relative like '12h' or '3d'. Default: the node's setting (3 days)." },
        source: { type: "string", description: "create: link to the draft, PR or issue." },
        choices: { type: "array", items: { type: "string" }, description: "create, optional: 1-3 ready-made answers the operator picks from (e.g. three free meeting slots). A yes then carries the pick." },
        followup: { type: "string", enum: ["resurface", "bring-back", "weekly", "cleanup"], description: "create, optional: mark a follow-up card (a parked item coming back, an expired ask brought back, the weekly card, the clean-up card). Follow-up cards share a budget of 5 a day, at most 3 resurface; past it the card is refused until tomorrow." },
        decision: { type: "string", enum: ["client", "internal"], description: "create: whose decision it is. client: it concerns a client (give client); it reaches the operator. internal: not a client decision; it is approved at once under the owner's standing approval and does not reach the operator. Left out: the operator decides. One decision per card: raise one card per client." },
        client: { type: "string", description: "create, with decision client: the one client's name. A list of clients is refused." },
        version: {
          type: "object",
          description: "create, when you ask the operator to approve a design, page or draft: the exact version. Their yes or no is then recorded on it. {work: issue or change link, or owner/repo#12; link: where to see it; hash: full git commit or SHA-256, or file: path to hash}. Not with choices.",
          properties: { work: { type: "string" }, link: { type: "string" }, hash: { type: "string" }, file: { type: "string" } },
        },
        draft: { type: "string", description: "create, optional: a suggested message the operator may edit before approving. {choice} is replaced by the pick. On yes you get the final text: send exactly that." },
        say: { type: "string", description: "create, optional: one short line the Mac popup speaks (max 160 characters). Default: the title." },
        context: { type: "string", description: "create, optional: a few lines of background shown above the question, e.g. what the other person said (max 600 characters)." },
        id: { type: "string", description: "status, resolve: the card id you got from create." },
        reason: { type: "string", description: "resolve: where the operator answered and what you did, e.g. 'approved in chat, done' (max 300 characters)." },
        channel: { type: "string", description: "Current chat's channel, from your task context, so the result can mention it." },
        chatId: { type: "string", description: "Current chat id, from your task context." },
        callerAgentId: { type: "string", description: "Your agent id. Ignored when the AgentX runtime already identifies you (AGENTX_AGENT_ID)." },
      },
    },
  },
  {
    name: "agentx_org",
    description:
      "Change the org chart when the owner asks in chat (who reports to whom, dotted lines, acts-for, members, roles). You never write the chart: propose sends the changes to the owner's Approvals inbox as one card, and on their yes the daemon applies them. Only a turn the owner started may propose. " +
      "Actions: show (default: every member with its ref, every line, and who is not in the chart yet), propose. " +
      "Call show first and take the refs from it; never guess an id. A new boss for someone who has one replaces the old line. A refused change comes back as a plain sentence: tell the owner. " +
      "Example: {action:'propose', changes:[{op:'add-relation', from:'agent:support', type:'reports-to', to:'agent:sales'}], why:'The owner asked in chat'}.",
    inputSchema: {
      type: "object" as const,
      properties: {
        action: { type: "string", enum: ["show", "propose"], description: "show (default) or propose." },
        changes: {
          type: "array",
          description: "propose: 1-5 changes, applied in order, all or nothing. Each has op: add-member {member, role}, set-role {member, role}, remove-member {member}, add-relation {from, type, to}, remove-relation {from, type, to}, set-schedule {member, start, end, days}. Members are refs from show (agent:<id> or person:<id>); type is reports-to, dotted-line or acts-for.",
          items: { type: "object" },
        },
        newAgent: {
          type: "object",
          description: "propose, optional: a new agent to create in the same yes, before the changes. {id, name, role, reportsTo} with reportsTo a ref from show. It starts after the next daemon restart.",
          properties: { id: { type: "string" }, name: { type: "string" }, role: { type: "string" }, reportsTo: { type: "string" } },
        },
        why: { type: "string", description: "propose, optional: one line on why, shown on the card as your advice." },
        channel: { type: "string", description: "Current chat's channel, from your task context, so the result can mention it." },
        chatId: { type: "string", description: "Current chat id, from your task context." },
        callerAgentId: { type: "string", description: "Your agent id. Ignored when the AgentX runtime already identifies you (AGENTX_AGENT_ID)." },
      },
    },
  },
  {
    name: "agentx_content",
    description:
      "Draft posts in the owner's voice for LinkedIn or X, and hold them for approval. You never publish: the owner's yes in the Approvals inbox posts it (or saves it ready to paste when no connector is set). " +
      "Actions: voice (the owner's past posts in voice/ closest to a topic), calendar (planned posts in calendar.md), draft (default: raise a post for approval), status (what happened to a draft). " +
      "Before drafting, call voice, read the sample files it names and follow them. Every draft must name in `samples` the files it followed. " +
      "Example: {action:'draft', platform:'linkedin', topic:'Lessons from our first year', date:'2026-11-02', samples:['2026-03-launch.md'], text:'...'}.",
    inputSchema: {
      type: "object" as const,
      properties: {
        action: { type: "string", enum: ["voice", "calendar", "draft", "status"], description: "draft (default), voice, calendar or status." },
        platform: { type: "string", enum: ["linkedin", "x"], description: "draft: where the post goes. X takes 280 characters, LinkedIn 3000." },
        text: { type: "string", description: "draft: the whole post, exactly as it should be published." },
        samples: { type: "array", items: { type: "string" }, description: "draft: the file names in voice/ this post follows (1-10)." },
        topic: { type: "string", description: "draft, voice: what the post is about, in a few words." },
        date: { type: "string", description: "draft: the calendar date it is planned for, YYYY-MM-DD. Its calendar row moves to 'drafted'." },
        n: { type: "number", description: "voice: how many samples (1-10, default 3)." },
        id: { type: "string", description: "status: the draft id you got from draft." },
        callerAgentId: { type: "string", description: "Your agent id. Ignored when the AgentX runtime already identifies you (AGENTX_AGENT_ID)." },
      },
    },
  },
  {
    name: "agentx_integration_read",
    description:
      "Read data from an outside API the owner connected for you (analytics such as page or channel insights). Read-only: there is no way to post or change anything. " +
      "Without `read`, lists your connected integrations and the named reads each allows, with their parameters. With `kind` and `read`, runs that read and returns the API's JSON (cut at 16,000 characters). " +
      "Only the listed parameters and values are accepted. You never see a token. " +
      "Example: {kind:'example', read:'account_report', params:{metric:'views,reach', since:'2026-10-01'}}.",
    inputSchema: {
      type: "object" as const,
      properties: {
        kind: { type: "string", description: "Integration kind, as listed. Required with read." },
        read: { type: "string", description: "Named read to run. Omit to list what you can read." },
        label: { type: "string", description: "Which integration, when you have more than one of the same kind." },
        params: { type: "object", description: "The read's parameters, e.g. {metric:'views,reach'}." },
        callerAgentId: { type: "string", description: "Your agent id. Ignored when the AgentX runtime already identifies you (AGENTX_AGENT_ID)." },
      },
    },
  },
  {
    name: "agentx_picture",
    description:
      `Set or remove your own profile picture, shown on the ${HUB_NAME}, the Org page and Settings instead of your initials. ` +
      "Use it when the owner asks you to pick or make a picture for yourself: save the image as a file first, then set it. " +
      "PNG, JPEG or WebP, 1 MB at most; it is cut to a square and its metadata is dropped. Only your own picture: another agent's is refused. " +
      "Example: {action:'set', file:'avatar.png'}.",
    inputSchema: {
      type: "object" as const,
      properties: {
        action: { type: "string", enum: ["set", "remove"], description: "set (default) or remove: remove brings your initials back." },
        file: { type: "string", description: "set: path to the picture, absolute or relative to your workspace." },
      },
    },
  },
  {
    name: "agentx_note",
    description:
      "Put an idea for the owner into their notes app (Apple Notes, folder AgentX), instead of sending it in chat. " +
      "Use it for ideas and suggestions the owner can read when they have time, not for questions (use agentx_approval) or work (use agentx_request). " +
      "Off unless the owner turned it on; a few notes a day per agent at most. The note is signed with your agent id and the date. " +
      "Example: {title:'Idea: weekly digest of client replies', body:'Most client replies arrive on Thursday...'}.",
    inputSchema: {
      type: "object" as const,
      properties: {
        title: { type: "string", description: "The idea in one line (max 120 characters)." },
        body: { type: "string", description: "The idea in a few short paragraphs (max 4000 characters)." },
        callerAgentId: { type: "string", description: "Your agent id. Ignored when the AgentX runtime already identifies you (AGENTX_AGENT_ID)." },
      },
      required: ["title", "body"],
    },
  },
  {
    name: "agentx_version",
    description:
      "Record which exact version of a piece of work the owner was shown, and what they answered in this chat or talk, so the next agent on it knows. " +
      "Use answer when the owner says yes or no here to a design, page or draft: words must be their exact words, checked against their recorded message. " +
      "If they could mean two versions, ask which one; never pick. An edited file is a new version. If you ask with an approval card, give the card the version instead: it records by itself. " +
      "Actions: shown (you put a version in front of the owner), answer, list (what is recorded for a work item). " +
      "Example: {action:'answer', work:'acme/pages#7', link:'https://example.com/preview/7', file:'landing.html', answer:'yes', words:'yes, go with this one'}.",
    inputSchema: {
      type: "object" as const,
      properties: {
        action: { type: "string", enum: ["shown", "answer", "list"], description: "shown, answer or list." },
        work: { type: "string", description: "The issue, merge request or pull request: its link, or owner/repo#12." },
        link: { type: "string", description: "shown, answer: http(s) link where this version can be seen." },
        hash: { type: "string", description: "shown, answer: the full git commit (40 characters) or SHA-256 (64) of the version. Or give file." },
        file: { type: "string", description: "shown, answer: path of the file that was shown, to compute its hash." },
        maker: { type: "string", description: "shown, answer, optional: who made it. Default: you." },
        answer: { type: "string", enum: ["yes", "no"], description: "answer: what the owner decided." },
        words: { type: "string", description: "answer: the owner's exact words, not a summary." },
        callerAgentId: { type: "string", description: "Your agent id. Ignored when the AgentX runtime already identifies you (AGENTX_AGENT_ID)." },
      },
      required: ["action", "work"],
    },
  },
  {
    name: "agentx_request",
    description:
      "Say what you are doing with a request the owner gave you, so it stays on their list of open requests until it is closed. " +
      "Use accept when the work goes on after this turn; wait when the next step is the owner's answer (give the question); " +
      "done when it is finished (give a link to the evidence, and say what the owner now sees: 'the Settings button opens the new page', with a screenshot of it; a version answer, a merge or a green build alone does not show that); decline when you will not do it (give the reason). " +
      "When newer work or a later instruction of the owner replaced the request, decline it with reasonKind:'superseded' and link (the newer work or the owner's later message): never send older work just to close it. " +
      "list shows what is still open, oldest first: use it when the owner asks what is still open. " +
      "flow gives the daily flow rate (requests closed, done or dropped, out of those asked), today first then one line per day, with the stuck, waiting and dropped counts: use it when the owner asks how the requests are flowing or what the rate is. " +
      "When the request serves a larger goal (a launch, a client project, a quarter's target), name it on accept with goal {id, title}; goals lists every goal with its open and done requests, how far along it is and what it cost. " +
      "A goal is also a record of its own: goal with goalAction create (goal {id, title}, doneWhen, optional check: a closeWhen, {kind:'count', provider, project, what, max} or {kind:'number', number:'<id>', atLeast or atMost: n}) makes it, with you as its owner; show reads it; close (evidence) or drop (reason) ends it. A goal with a check closes by itself when the check is met, and crons that name the goal (crons.<id>.goal) stop running. " +
      "Without an id, the action applies to the request of the turn you are in; for an older request pass its id (list shows them). You cannot drop a request; only the owner can. " +
      "When the request takes two or more steps done by different agents or at different times (build, deploy, check it is live, tell the client), accept it with steps: a tracked plan. " +
      "The daemon hands each step to its agent in order, nudges a step that goes quiet, sends an owner-approved message itself, and tells the owner at the end or when a step is blocked. " +
      "Every accept says what the work is: work (code, research, writing…) and estimateMinutes. " +
      "Before you start code work, or work you expect to take longer than the owner's limit, write the plan: accept with steps too. " +
      "An accept of such work without steps is refused (the owner sets which kinds and the limit). " +
      "Report on a step you own with action step (status progress, done with evidence, or blocked with a note). " +
      "When you commit to something for someone (the owner, another agent, an outside person: 'I will send the file by Friday'), record it with promise (owedTo, text, due, closeWhen): it stays open until it is kept. " +
      "When the work must be signed off by QA before it counts, pass needsQa:true on accept, wait, promise or describe. " +
      "A QA agent records its verdict with qa: {action:'qa', id, verdict:'block'|'risk'|'pass', note}; block and risk need the note (what is wrong). It works on any agent's request, open or closed, and sends nothing. " +
      "On accept, wait or promise, give headline (what it is, in a few plain words: it titles the owner's card, push and Desk line instead of their own transcript) and need (the one thing you need from them, or 'Nothing, just so you know.'); describe changes them later. " +
      "When the owner gives a standing order ('every day', 'every week'), it is a recurring job, not a one-off: mark it with standing (number: the tracked number that proves each period, cron: the cron that runs it). A standing order cannot be closed with done or decline: report each period's number instead; only the owner ends it. " +
      "Example: {action:'done', evidence:'https://example.com/pull/42'}. " +
      "Describe example: {action:'accept', work:'research', estimateMinutes:20, headline:'Compare three hosting offers', need:'Nothing, just so you know.'}. " +
      "Plan example: {action:'accept', steps:[{name:'Build the fix', done:'PR merged'}, {name:'Deploy', agent:'devops', kind:'deploy', done:'release live', check:{url:'https://example.com/version', contains:'1.2.3'}}, {name:'Look at it', kind:'verify', done:'the Settings button opens the new page, screenshot taken'}, {name:'Tell the client', kind:'message', message:'The fix is live.', to:{channel:'telegram', chatId:'123'}}]}.",
    inputSchema: {
      type: "object" as const,
      properties: {
        action: { type: "string", enum: ["accept", "wait", "done", "decline", "step", "promise", "describe", "qa", "list", "goals", "goal", "flow", "standing", "project", "read"], description: "list (default), accept, wait, done, decline, step, promise, describe, qa, goals, goal (one goal record: see goalAction), flow (the daily flow rate: requests closed out of those asked, per day), standing (mark a recurring order: see number), project (move a request to a project: see project) or read (a request's thread: hand-off answers, plan events, messages; give id, and after: the last id you read)." },
        after: { type: "number", description: "read, optional: the last thread id you read; only newer rows come back (at most 50). Default 0, the start." },
        project: { type: "string", description: "project: the project the request belongs to, as its key (such as group/project), or \"none\" for No project. Any agent may move any request, open or closed; pass id for one that is not this turn's." },
        number: { type: "string", description: "standing: the id of the tracked number (agentx_numbers) that proves each period. Its rhythm is the order's." },
        cron: { type: "string", description: "standing, optional: the id of the cron that runs the work." },
        rhythm: { type: "string", enum: ["daily", "weekly", "monthly"], description: "standing, optional: must match the number's rhythm." },
        goalAction: { type: "string", enum: ["show", "create", "close", "drop"], description: "goal: show (default; give id), create (give goal {id, title}, doneWhen, optional check), close (give id and evidence) or drop (give id and reason). Only the goal's owner closes or drops it." },
        doneWhen: { type: "string", description: "goal create: what done means, in words (at most 300 characters)." },
        check: { type: "object", description: "goal create, optional: what the daemon checks to close the goal by itself: a closeWhen spec, or {kind:'count', provider:'github'|'gitlab', project:'owner/repo', what:'issues'|'prs'|'all', max:0}, or {kind:'number', number:'<number id>', atLeast:1000} (or atMost): the newest reading of a tracked number (agentx_numbers) crosses it." },
        days: { type: "integer", minimum: 1, maximum: 90, description: "flow, optional: how many days, today last (default 7)." },
        goal: {
          type: "object",
          description: "accept, optional: the goal this request serves (its record is made if it is new); goal create: the goal to make. {id, title}: id a short name (letters, digits, dashes), title a few plain words. A title alone gives the id. Reuse the id of a goal goals lists.",
          properties: { id: { type: "string" }, title: { type: "string" } },
          required: ["title"],
        },
        needsQa: { type: "boolean", description: "accept, wait, promise, describe, optional: true marks the request as needing a QA verdict (again, after a fix); false clears the mark." },
        verdict: { type: "string", enum: ["block", "risk", "pass"], description: "qa: block (must not ship as it is), risk (can ship, with a named risk) or pass (signed off)." },
        headline: { type: "string", description: "accept, wait, promise, describe: what the request is, in a few plain words (at most 80 characters, no bare ids or links). Not a result: 'Put the new page live', not 'New page is live', unless a plan step checks it. Titles the owner's card, push and Desk line." },
        need: { type: "string", description: "accept, wait, promise, describe: the one thing you need from the owner (at most 160 characters), or 'Nothing, just so you know.'" },
        id: { type: "string", description: "The request id, when it is not the request of this turn. Always pass it for step." },
        steps: {
          type: "array",
          description: "accept, optional: two or more steps, in the order they run. Each: name; done (what proves it is finished; at least one step names what the owner sees, not only a version or health answer); agent (owner, default you); kind (task, deploy, verify, message…, default task); for kind message: message (the text) and to {channel, chatId}; optional check {url, contains} the daemon polls, or check {count: {provider:'github'|'gitlab', project:'owner/repo', what:'issues'|'prs'|'all', max:0}}: the step is done when that many or fewer are open; optional stallMinutes; optional depends_on: the earlier step numbers it waits for ([] = none, so it can run beside others; without it, every earlier step); optional proof: 'pr-merged@1' or 'test-pass@1', the typed proof its done report must then carry.",
          items: {
            type: "object",
            properties: {
              name: { type: "string" },
              done: { type: "string" },
              agent: { type: "string" },
              kind: { type: "string" },
              message: { type: "string" },
              to: { type: "object", properties: { channel: { type: "string" }, chatId: { type: "string" }, accountId: { type: "string" } } },
              check: { type: "object", properties: { url: { type: "string" }, contains: { type: "string" }, count: { type: "object" } } },
              stallMinutes: { type: "number" },
              depends_on: { type: "array", items: { type: "number" } },
              proof: { type: "string", enum: ["pr-merged@1", "test-pass@1"] },
            },
            required: ["name"],
          },
        },
        work: { type: "string", description: "accept and done: what kind of work it is, one short word: code, ops, review, research, writing, reply (a short answer)… Every request needs one: an accept always says it, and a done says it when the request has none yet. Code work needs steps." },
        estimateMinutes: { type: "number", description: "accept, promise: how many minutes you expect the work to take. Over the configured limit an accept needs steps. Where the node gives due times, the daemon places it in your queue and answers with the due time." },
        step: { type: "number", description: "step: the step's number in the plan (1 is the first)." },
        status: { type: "string", enum: ["progress", "done", "blocked"], description: "step: progress (still under way), done (give evidence) or blocked (give note)." },
        note: { type: "string", description: "step: what is happening, or why it is blocked. qa: why, in a sentence; needed for block and risk." },
        reassign: { type: "string", description: "step, instead of status: give the step to this agent id when the plan named the wrong one. Only the plan's writer or the request's agent; needs note (why). A finished step keeps its agent. The new agent gets the step's turn; the old one is told." },
        waitUntil: { type: "string", description: "step with status progress, optional: the step waits until then (ISO time, at most 7 days ahead), e.g. a 24 h measurement. No nudge before it; after it the stall time counts from it. A later progress report without it ends the wait." },
        question: { type: "string", description: "wait: what you are asking the owner." },
        evidence: { type: "string", description: "done: a link to the proof (PR, issue, message, deploy). On a step, its first link is the step's proof and may not be the request's own home; a done step takes a new proof when you report done again with a new first link." },
        proof: {
          type: "object",
          description: "done, optional: the typed proof it is finished. One of {kind:'link', url}, {kind:'test', passed:<n>, failed:0, command}, {kind:'output', text}, {kind:'check', value:<the check that ran and what it found>, ranAt?}. " +
            "A promise closed with a proof leaves a dated fact in the wiki, so 'is it done?' has an answer. A link given as evidence counts as a link proof.",
        },
        proofs: {
          type: "array",
          items: { type: "object" },
          description: "step or done, optional, for a request with no plan: one proof link per thing the owner asked for, as [{deliverable:<number in the request's deliverables list, or its name>, link:'<url of the note, comment, commit or deploy that shows it done>'}]. " +
            "When the owner named several things, a close by check waits for a link for each. The request's own issue is no proof. Give them on step (no step number) as you go. " +
            "Work in a git repo with no remote: link 'commit:<sha>' (your workspace repo) or 'commit:<sha>@<repo path>'; it must be a commit in that repo. A repo with a remote takes its http(s) commit URL instead.",
        },
        reason: { type: "string", description: "decline: why you will not do it." },
        reasonKind: {
          type: "string",
          enum: ["superseded"],
          description: "decline, optional: superseded when newer work or a later instruction of the owner replaced the request. Needs link. " +
            "The close check reads it as done unless the owner asked for the old version anyway; after the check reopened the request once, it goes to the owner as one question instead.",
        },
        link: { type: "string", description: "decline with reasonKind superseded: the http or https link to the newer work or the owner's later instruction." },
        owedTo: { type: "string", description: "promise: who you owe it to: \"owner\", an agent id, or a person id." },
        text: { type: "string", description: "promise: what you promised, in one sentence." },
        due: { type: "string", description: "promise, accept, wait, optional: when you will have it done, as an ISO date. Yours is the one current due time of the work; a later accept with a new due replaces it, and the old one is kept as history. A time anyone else writes is shown as a guess. With no due it reads 'no estimate yet'. Past it, the owner sees it as stalled. To say a due time anywhere, read it from the request (list), never from memory." },
        priority: { type: "string", enum: ["critical", "high", "normal", "low"], description: "promise, accept, optional: how urgent the work is against the rest of the queue. Default normal. Critical goes ahead of everything and moves later due times: only on an accept of a request the owner made; on your own promise it is refused (mode on) or counted as high (shadow). Use high for urgent work of your own." },
        dueSource: {
          type: "object",
          description: "promise, accept, with due: optional: whose words or what fact your time rests on, as {kind:'requester', text:'<their words>'} (the human owner or the agent that asked named it) or {kind:'fact', text:'<the posting slot, the meeting>'}.",
        },
        makeRoom: { type: "boolean", description: "promise, accept, with due and dueSource: the requester chose to move other work so their time holds. Send it only after they chose." },
        closeWhen: {
          type: "object",
          description: "promise, accept, wait, optional: what proves it is finished; the daemon checks it and closes the loop when it is met, and refuses your done while it is not. " +
            "One of {kind:'url', url, contains?}, {kind:'issue', provider:'github'|'gitlab', ref:'owner/repo#12', state?:'closed'|'merged'|'open', notePattern?:<plain text a comment written after now contains, 8+ characters and not only digits, e.g. the request id>}, " +
            "{kind:'git-ancestor', repo:<name>, commit, ref?}, {kind:'reply', channel, chatId, from:<person id, or on an a2a chat one of its two agents>}, " +
            "{kind:'checks', provider:'github'|'gitlab', ref:'owner/repo#12' or, on GitLab, 'group/project!12', commit:<full hash you pushed>}. " +
            "Use checks instead of a sleep loop or a watch command after a push: open the loop, end your turn, and you are woken once with the result (green or red) when every check of that commit has finished. " +
            "It does not close the loop; after a new push, give accept a new closeWhen with the new commit.",
        },
        home: {
          type: "object",
          description: "accept, wait, done, optional: where the work lives, so the owner's \"what did I ask today\" list shows where it landed. kind: issue (the issue URL), idea (the ideas/ file), approval (the card id), erp (the ERP record), card (the Desk card id); link: that URL, path or id.",
          properties: { kind: { type: "string", enum: ["issue", "idea", "approval", "erp", "card"] }, link: { type: "string" } },
          required: ["kind", "link"],
        },
        channel: { type: "string", description: "Current chat's channel, from your task context." },
        chatId: { type: "string", description: "Current chat id, from your task context." },
        callerAgentId: { type: "string", description: "Your agent id. Ignored when the AgentX runtime already identifies you (AGENTX_AGENT_ID)." },
      },
    },
  },
  {
    name: "agentx_sprint",
    description:
      "Hand AgentX a sprint: several lanes worked side by side, each with one agent and an ordered list of items (issues). " +
      "AgentX gives each lane its first item now and the next one each time the lane's turn ends, so the lanes go on after your session ends. " +
      "Use it instead of keeping the queue in a plan comment or in your own memory. " +
      "A lane whose turn fails, or that sits idle with items left, is told to the owner. Held items are passed over until released. " +
      "start: title, ref (the plan's link), lanes. list: active and recent sprints. show: one sprint (id). " +
      "block: stop a lane with a note (the lane's agent or the lead). retry, skip, hold, release: the lead moves a lane on (id, lane, optional item). cancel: the lead stops the sprint. " +
      "Start example: {action:'start', title:'Sprint 12', ref:'https://example.com/issues/10#plan', lanes:[{name:'A', agent:'coder', items:['#11', {ref:'#12', brief:'Open a draft PR only.'}]}, {name:'B', agent:'reviewer', items:['#13', {ref:'#14', held:'waits on the design call'}]}]}.",
    inputSchema: {
      type: "object" as const,
      properties: {
        action: { type: "string", enum: ["start", "list", "show", "block", "retry", "skip", "hold", "release", "cancel"], description: "list (default), show, start, block, retry, skip, hold, release or cancel." },
        id: { type: "string", description: "The sprint's id (spr-…), for every action but start and list." },
        title: { type: "string", description: "start: the sprint in a few words." },
        ref: { type: "string", description: "start, optional: where the plan lives (an issue or comment link)." },
        idleMinutes: { type: "number", description: "start, optional: minutes a lane may sit idle with items left before the owner is told (default: the node's setting)." },
        lanes: {
          type: "array",
          description: "start: the lanes. Each: name (A, B, review…), agent (an agent on this node), items (in order: an issue ref or link, or {ref, title?, brief?, held?}).",
          items: {
            type: "object",
            properties: {
              name: { type: "string" },
              agent: { type: "string" },
              items: { type: "array", items: {} },
            },
            required: ["agent", "items"],
          },
        },
        lane: { type: "string", description: "block, retry, skip, hold, release: the lane's name." },
        item: { type: "number", description: "retry, skip, hold, release, optional: the item's number in its lane (1 is the first). Default: the lane's current item." },
        note: { type: "string", description: "block: why the lane cannot go on. Others, optional: why." },
        callerAgentId: { type: "string", description: "Your agent id. Ignored when the AgentX runtime already identifies you (AGENTX_AGENT_ID)." },
      },
    },
  },
  {
    name: "agentx_numbers",
    description:
      "Track a number over time: content reach per channel or product, a step of the client journey, a CX or growth measure. " +
      "A number has an id, a name, an owner agent, a unit, an optional target with a direction (up: higher is better, down: lower is better), a rhythm (daily, weekly or monthly), tags such as channel:youtube or product:shop, and a source. " +
      "Each reading has a value and the window it covers (from, to: whole days, both included). " +
      "Its status is on target, missed, missed twice, no reading (none yet, the newest read failed, or the last period has none) or no target. A failed read is never 0. " +
      "list: tracked numbers with status and newest reading (tags narrows to numbers with every tag). review: only the numbers that are missed, missed twice or have no reading, worst first, with their missed-twice card. show: one number and its readings (id). " +
      "A number that misses its target twice in a row raises one decision card for its owner agent; none again until it meets the target and misses twice again. " +
      "create: make or change a number you own (id, name, unit, target, direction, rhythm, tags, source). " +
      "source: {kind:'manual'} (default: you record readings), {kind:'count', provider:'github'|'gitlab', project, what:'issues'|'prs'|'all', state:'open'|'closed'|'all', labels:[…], window:'none'|'created'|'closed'}, or {kind:'http-json', url, path} (url may hold {start} and {end}). The daemon reads count and http-json once per period. " +
      "record: a reading (id, value, from, to, note); without from it is the last whole period of the number's rhythm. archive: stop tracking it (its readings stay). " +
      "A goal can close on a number: agentx_request goal check {kind:'number', number:'<id>', atLeast:<n>} or atMost. " +
      "Example: {action:'create', id:'yt-views', name:'YouTube views', unit:'views', target:1000, rhythm:'weekly', tags:['channel:youtube','product:shop']}.",
    inputSchema: {
      type: "object" as const,
      properties: {
        action: { type: "string", enum: ["list", "review", "show", "create", "record", "archive"], description: "list (default), review, show, create, record or archive." },
        id: { type: "string", description: "The number's id: letters, digits, dashes, dots or colons." },
        name: { type: "string", description: "create: what it counts, in a few plain words." },
        unit: { type: "string", description: "create, optional: views, clients, %, h…" },
        target: { type: "number", description: "create, optional: the value it should reach." },
        direction: { type: "string", enum: ["up", "down"], description: "create, optional: up (default, higher is better) or down (lower is better)." },
        rhythm: { type: "string", enum: ["daily", "weekly", "monthly"], description: "create, optional: how often it gets a reading (default weekly; weeks start on Monday, UTC)." },
        tags: { type: "array", items: { type: "string" }, description: "create: tags such as channel:youtube. list, review: only numbers with every tag." },
        source: { type: "object", description: "create, optional: where readings come from (see the description). Default manual." },
        owner: { type: "string", description: "create, optional: the owner agent (default: you)." },
        value: { type: "number", description: "record: the value read." },
        from: { type: "string", description: "record, optional: first day of the window (YYYY-MM-DD)." },
        to: { type: "string", description: "record, optional: last day of the window (YYYY-MM-DD, included). Default: from." },
        note: { type: "string", description: "record, optional: where the value was read." },
        archived: { type: "boolean", description: "list: include numbers no longer tracked." },
        callerAgentId: { type: "string", description: "Your agent id. Ignored when the AgentX runtime already identifies you (AGENTX_AGENT_ID)." },
      },
    },
  },
  {
    name: "agentx_workflow",
    description:
      "Run a request that has several steps as a workflow, so AgentX follows it to the end instead of you chasing each step. " +
      "match: saved workflows that fit the request (give `request`). start: start one by workflowId, or build one from the owner's own description with `title` and `steps`; " +
      "always give `title` (the request in a few words) and `tags` saying what it concerns (client:<name>, employee:<name>, project:<name>, idea:<name>). " +
      "Step types: agent {agentId, prompt}, owner.notify {text}, owner.ask {ask, recommend?, draft?, choices?}, person.message {to, channel, chatId, text} (the owner approves it), " +
      "person.wait {channel, chatId, timeout:'2d', remindAfter:'4h', reminds:'<person.message step id>'}, branch, transform, timer.boundary. Use {{stepId.field}} for what an earlier step produced, e.g. {{reply.text}}. " +
      "Once started, do not run its steps by hand. done: your agent step is finished (runId, step, evidence). blocked: your step needs the owner (runId, reason). " +
      "status: one run (runId). list: every follow-up still going, by tag. propose: ask the owner to keep a workflow as a template (title + steps, or fromRun: a run you built). " +
      PLAN_TOOL_TEXT + " " +
      "Example: {action:'start', title:'Contract for the new hire', tags:['employee:sam'], steps:[{id:'ask_doc', type:'person.message', config:{to:'Sam', channel:'telegram', chatId:'123', text:'Please send the signed contract.'}}, {id:'doc', type:'person.wait', config:{reminds:'ask_doc', timeout:'2d', remindAfter:'1d'}}, {id:'tell', type:'owner.notify', config:{text:'Sam sent: {{doc.text}}'}}]}.",
    inputSchema: {
      type: "object" as const,
      properties: {
        action: { type: "string", enum: ["match", "start", "status", "list", "done", "blocked", "propose", "plan", "step"], description: "list (default), match, start, status, done, blocked, propose, plan or step." },
        request: { type: "string", description: "match: the owner's request, in their words." },
        workflowId: { type: "string", description: "start: the saved workflow to start." },
        title: { type: "string", description: "start / propose: what this run or workflow is for, in a few words." },
        description: { type: "string", description: "propose: when to use this workflow." },
        tags: { type: "array", items: { type: "string" }, description: "start: what the run concerns, as kind:name (client:acme, employee:sam, project:site, idea:newsletter)." },
        inputs: { type: "object", description: "start: values the steps read as {{start.<name>}}." },
        steps: { type: "array", items: { anyOf: [{ type: "object" }, { type: "string" }] }, description: "start / propose: [{id, type, config}] in order, when building a workflow. plan: the step titles, in order (strings)." },
        edges: { type: "array", items: { type: "object" }, description: "Optional: [{from, to, fromPort?}] instead of running the steps in order. Ports: owner.ask yes/no/expired, person.message sent/declined, person.wait reply/timeout." },
        approval: { type: "string", enum: ["start", "step"], description: "start / propose: the owner approves messages to people all at once at the start, or each before it is sent." },
        autoStart: { type: "boolean", description: "propose: start without telling the owner first." },
        runId: { type: "string", description: "status / done / blocked / plan / step: the run." },
        step: { type: "string", description: "done / blocked / step: the step id (default: the one the run waits on)." },
        status: { type: "string", enum: ["started", "done", "failed"], description: "step: what happened to the step." },
        evidence: { type: "string", description: "done: the proof (a link, an id, what you checked)." },
        note: { type: "string", description: "done: anything the next step should know." },
        reason: { type: "string", description: "blocked: what the owner must do. plan: why the plan changed." },
        fromRun: { type: "string", description: "propose: a run you built, to keep its workflow." },
        requestId: { type: "string", description: "start: the open request this serves (default: the request of this turn)." },
        channel: { type: "string", description: "Current chat's channel, from your task context." },
        chatId: { type: "string", description: "Current chat id, from your task context." },
        callerAgentId: { type: "string", description: "Your agent id. Ignored when the AgentX runtime already identifies you (AGENTX_AGENT_ID)." },
      },
    },
  },
  {
    name: "agentx_debug",
    description:
      "Toggle debug mode on the daemon. Enable verbose logging for specific categories (webhook, agent, channel, cron, mesh, context, memory, all) or disable it.",
    inputSchema: {
      type: "object" as const,
      properties: {
        action: {
          type: "string",
          description: '"on", "off", or "status"',
          default: "status",
        },
        categories: {
          type: "string",
          description: 'Comma-separated categories to enable (e.g. "webhook,agent"). Only used with action=on.',
        },
      },
    },
  },
  {
    name: "agentx_wiki_query",
    description:
      "Query the agentx institutional wiki: a cross-agent knowledge base organized by article type (person, project, place, concept, event, decision, pattern). Use this BEFORE grep/memory-search when the question is about who / what happened / what we decided / how we do something. The query picks pages from their one-line summaries, reads the live state of what they name (issue, merge request, release, running version) from the configured sources, and returns an answer with citations and the lines it read live. Where no summaries exist it walks the catalog + wikilink graph.",
    inputSchema: {
      type: "object" as const,
      properties: {
        question: {
          type: "string",
          description: "The question to answer from the wiki, in natural language.",
        },
        query: {
          type: "string",
          description: "Another name for `question`. Used only when `question` is empty.",
        },
        agent: {
          type: "string",
          description: "Which agent's wiki to search first (default: the calling agent, else the first agent with a catalog). Each agent has its own wiki dir under .agentx/wiki/agents/<id>/; the shared wiki (other agents' readable articles) is always searched too.",
        },
        wiki_dir: {
          type: "string",
          description: "Wiki root dir (default: <cwd>/.agentx/wiki).",
        },
        max_hops: {
          type: "number",
          description: "Wikilink hops from candidates (default 2, max 3). Used by the catalog method only.",
          default: 2,
        },
      },
      // Not `required`: a call that names it `query` must reach the
      // handler, which takes either name and errors when both are empty (#1062).
    },
  },
  {
    name: "agentx_wiki_patch",
    description:
      "Edit a single wiki article via an LLM-applied instruction and write the result. Use this for targeted fixes, additions, or clarifications to an existing article when you already know what's wrong. For brand-new articles, use `agentx_wiki_interview` instead.",
    inputSchema: {
      type: "object" as const,
      properties: {
        agent: {
          type: "string",
          description: "Agent ID whose wiki owns the article (required).",
        },
        title_or_path: {
          type: "string",
          description: "Article title (case-insensitive) or relative path like 'people/alex.md'.",
        },
        instruction: {
          type: "string",
          description: "Plain-English edit instruction (e.g. 'Add a section on the KSA Supabase rollout'). The LLM makes the minimum edit that satisfies it.",
        },
        model: {
          type: "string",
          description: "Claude model for the patch (default: sonnet).",
          default: "sonnet",
        },
        dry_run: {
          type: "boolean",
          description: "Preview the patched body without writing.",
          default: false,
        },
      },
      required: ["agent", "title_or_path", "instruction"],
    },
  },
  {
    name: "agentx_wiki_interview",
    description:
      "Run a scripted wiki interview — synthesize ONE typed article from a list of Q&A answers, and save it. Non-interactive: caller supplies the answers upfront. Use for capturing tacit knowledge (person/project/decision/pattern/...) that never hit a channel. For editing an existing article, use `agentx_wiki_patch`.",
    inputSchema: {
      type: "object" as const,
      properties: {
        agent: {
          type: "string",
          description: "Agent ID that will own the new article (required).",
        },
        topic: {
          type: "string",
          description: "What the article is about — e.g. 'Globex deployment procedure', 'Jane Doe', 'DemoSite KSA migration'.",
        },
        type: {
          type: "string",
          description: "Article type: person | project | place | concept | event | decision | pattern",
        },
        answers: {
          type: "array",
          description: "Answers to the type-specific question bank (one per question, in order). Empty string = skip that question. Final entry is typically 'save'.",
          items: { type: "string" },
        },
        model: {
          type: "string",
          description: "Synthesis model (default: sonnet).",
          default: "sonnet",
        },
        commit: {
          type: "boolean",
          description: "Write the article (true) or just preview (false).",
          default: true,
        },
      },
      required: ["agent", "topic", "type", "answers"],
    },
  },
  {
    name: "agentx_graph_review",
    description:
      "Triage pending intent-graph classifications via the configured review agent. The review agent sees each pending classification, may call `wiki query` for institutional context, and decides approve/reject/skip. Structural changes (new org, new unit) gate here; leaf additions auto-approve without this step.",
    inputSchema: {
      type: "object" as const,
      properties: {
        max: {
          type: "number",
          description: "Cap reviews this run (default 20).",
          default: 20,
        },
        dry_run: {
          type: "boolean",
          description: "Show decisions but don't apply approvals/rejections.",
          default: false,
        },
        agent: {
          type: "string",
          description: "Override the review agent (defaults to graph.reviewAgent or graph.draftAgent).",
        },
      },
    },
  },
]

/** Waits without blocking: in the daemon other calls go on meanwhile (#3811). */
const execFileAsync = promisify(execFile)

// Tool handlers
async function handleToolCall(
  name: string,
  args: Record<string, unknown>
): Promise<{ content: { type: string; text: string }[]; isError?: boolean }> {
  const cwd = (args.cwd as string) || process.cwd()

  switch (name) {
    case "agentx_generate": {
      const task = args.task as string
      const outputType = (args.type as string) || "auto"
      const outputDir = args.output_dir as string | undefined

      const result = await generate({
        task,
        outputType: outputType as OutputType,
        outputDir,
        cwd,
        overwrite: true,
        dryRun: false,
        context7: true,
        interactive: false,
        maxSteps: 5,
      })

      const summary: string[] = []
      if (result.content) summary.push(result.content)
      if (result.files.written.length) {
        summary.push(
          `\nCreated ${result.files.written.length} file(s):\n${result.files.written.map((f) => `  - ${f}`).join("\n")}`
        )
      }
      if (result.files.skipped.length) {
        summary.push(
          `\nSkipped ${result.files.skipped.length} existing file(s):\n${result.files.skipped.map((f) => `  - ${f}`).join("\n")}`
        )
      }
      if (result.followUp) {
        summary.push(`\nNeeds clarification: ${result.followUp}`)
      }

      return {
        content: [{ type: "text", text: summary.join("\n") || "Generation complete." }],
      }
    }

    case "agentx_inspect": {
      const context = await createAgentContext(cwd, "inspect", {
        context7: { enabled: false },
      })

      const info: Record<string, unknown> = {
        languages: context.techStack.languages,
        frameworks: context.techStack.frameworks,
        packageManager: context.techStack.packageManager,
        databases: context.techStack.databases,
        styling: context.techStack.styling,
        testing: context.techStack.testing,
        deployment: context.techStack.deployment,
        monorepo: context.techStack.monorepo,
        srcDir: context.techStack.srcDir,
        dependencyCount: Object.keys(context.techStack.dependencies).length,
        devDependencyCount: Object.keys(context.techStack.devDependencies).length,
        schemas: {
          database: context.schemas.database
            ? {
                type: context.schemas.database.type,
                tables: context.schemas.database.tables,
              }
            : null,
          api: context.schemas.api ? { type: context.schemas.api.type } : null,
          env: context.schemas.env
            ? { variableCount: context.schemas.env.variables.length }
            : null,
          models: context.schemas.models?.map((m) => m.path) || [],
        },
        skills: context.skills.map((s) => ({
          name: s.frontmatter.name,
          description: s.frontmatter.description,
          source: s.source,
        })),
      }

      return {
        content: [
          {
            type: "text",
            text: `Project analysis:\n\n${formatTechStack(context.techStack)}\n\n${JSON.stringify(info, null, 2)}`,
          },
        ],
      }
    }

    case "agentx_skill_match": {
      const task = args.task as string
      const skills = await loadLocalSkills(cwd)
      const matches = matchSkillsToTask(skills, task)

      if (!matches.length) {
        return {
          content: [
            {
              type: "text",
              text: "No matching skills found. Add skills with the runtime's own command, for example: npx -y skills add <owner/repo>",
            },
          ],
        }
      }

      const text = matches
        .map(
          (m) =>
            `- **${m.skill.frontmatter.name}** (relevance: ${(m.relevance * 100).toFixed(0)}%)\n  ${m.skill.frontmatter.description}\n  Match: ${m.matchReason}`
        )
        .join("\n\n")

      return {
        content: [{ type: "text", text: `Matching skills:\n\n${text}` }],
      }
    }

    case "agentx_detect_output_type": {
      const task = args.task as string
      const type = resolveOutputType(undefined, task)
      return {
        content: [
          {
            type: "text",
            text: `Detected output type: ${type}`,
          },
        ],
      }
    }

    // --- Daemon tools ---

    case "agentx_channel_reply": {
      const channel = args.channel as string | undefined
      const chatId = args.chatId as string | undefined
      const text = args.text as string | undefined
      if (!channel || !chatId || !text) {
        return { content: [{ type: "text", text: "Error: channel, chatId, and text are required." }] }
      }
      const res = await daemonFetch(`${daemonUrl()}/api/actions/builtin/channel.reply`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          channel, chatId, text,
          agentId: postingAgentId(channel, args),
          accountId: args.accountId,
          replyTo: args.replyTo,
          idempotencyKey: args.idempotencyKey,
        }),
      })
      const data = await res.json() as any
      if (!res.ok || data.error) {
        return { content: [{ type: "text", text: `Error: ${data.error || res.statusText}` }] }
      }
      const messageId = data?.output?.messageId ?? data?.messageId ?? null
      return { content: [{ type: "text", text: messageId ? `Reply posted. messageId=${messageId}` : "Reply suppressed by dedupe (same body within 60s window)." }] }
    }

    case "agentx_channel_label": {
      const channel = (args.channel as string | undefined) ?? "gitlab"
      const project = args.project as string | undefined
      const kind = args.kind as string | undefined
      const iid = args.iid as string | undefined
      if (!project || !kind || !iid) {
        return { content: [{ type: "text", text: "Error: project, kind, and iid are required." }] }
      }
      const res = await daemonFetch(`${daemonUrl()}/api/actions/builtin/channel.label`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          channel, project, kind, iid,
          add: Array.isArray(args.add) ? args.add : [],
          remove: Array.isArray(args.remove) ? args.remove : [],
          agentId: postingAgentId(channel, args),
        }),
      })
      const data = await res.json() as any
      if (!res.ok || data.error) {
        return { content: [{ type: "text", text: `Error: ${data.error || res.statusText}` }] }
      }
      const labels = data?.output?.labels ?? []
      return { content: [{ type: "text", text: `Labels updated. Current: ${Array.isArray(labels) ? labels.join(", ") : "(unknown)"}` }] }
    }

    case "agentx_send": {
      let channel = args.channel as string | undefined
      let chatId = args.chatId as string | undefined
      let text = args.text as string | undefined
      // To the owner the daemon picks the chat (#3181 PR 2).
      if (channel === "owner" && !chatId) chatId = "main"

      // Elicit missing required params
      if (!channel || !chatId || !text) {
        const channelsRes = await daemonFetch(`${daemonUrl()}/channels`).catch(() => null)
        const channels = channelsRes ? await channelsRes.json() as string[] : ["telegram", "whatsapp", "gitlab", "discord"]

        const response = await elicit(
          "Please provide the message details:",
          {
            type: "object",
            properties: {
              channel: { type: "string", title: "Channel", description: "Target channel", enum: channels, default: channel || channels[0] },
              chatId: { type: "string", title: "Chat ID", description: "Telegram: numeric ID. GitLab: group/project:issue:123", default: chatId || "" },
              text: { type: "string", title: "Message", description: "Message text to send", default: text || "" },
            },
            required: ["channel", "chatId", "text"],
          },
        )
        if (!response) return { content: [{ type: "text", text: "Send cancelled." }] }
        channel = response.channel as string
        chatId = response.chatId as string
        text = response.text as string
      }

      const res = await daemonFetch(`${daemonUrl()}/send`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // An agent's own message in the chat: it counts as its reply (#1892).
        // A file (#3209) goes through /send too, so the told gate sees it.
        body: JSON.stringify({
          channel, chatId, text, agentId: postingAgentId(channel, args), countsAsReply: true,
          ...(args.media ? { media: args.media } : {}),
          ...(typeof args.file === "string" && args.file.trim() ? { file: (await import("@/channels/file-media")).fileAddress(args.file) } : {}),
          ...(args.new === true ? { told: { new: true } } : {}),
        }),
      })
      const data = await res.json().catch(() => ({})) as any
      // Never "ok" in place of a missing ID: that hid lost GitLab notes (#984).
      const { sendResultText } = await import("@/daemon/send-answer")
      return { content: [{ type: "text", text: sendResultText(res.ok, data, res.statusText, channel === "a2a" ? chatId : undefined) }] }
    }

    case "agentx_send_agent": {
      const agentId = args.agentId as string | undefined
      const text = args.text as string | undefined
      const senderAgentId = args.senderAgentId as string | undefined
      const taskType = typeof args.taskType === "string" && args.taskType.trim() ? args.taskType.trim() : undefined
      const home = typeof args.home === "string" && args.home.trim() ? args.home.trim() : undefined
      const headline = typeof args.headline === "string" && args.headline.trim() ? args.headline.trim() : undefined
      const notice = args.notice === true
      const priority = args.priority === "critical" ? "critical" : undefined
      if (!agentId || !text) {
        return { content: [{ type: "text", text: "Error: agentId and text are required." }] }
      }
      // retro:01M4DJTC01FK0BVCMFKT5K4SRQ (#847) — the daemon answers as soon
      // as the task is queued, so a short timeout is enough. A timeout or a
      // dropped connection after the request went out most likely means the
      // task is queued: say so, never "failed", so the agent does not resend.
      let res: Response
      try {
        res = await daemonFetch(`${daemonUrl()}/send/agent`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ agentId, text, senderAgentId: senderAgentId || callerEnv().AGENTX_AGENT_ID, ...(taskType ? { taskType } : {}), ...(home ? { home } : {}), ...(headline ? { headline } : {}), ...(notice ? { notice: true } : {}), ...(priority ? { priority } : {}), ...callerFields() }),
          signal: AbortSignal.timeout(SEND_AGENT_TIMEOUT_MS),
        })
      } catch (e) {
        return { content: [{ type: "text", text: sendAgentFetchError(agentId, e) }] }
      }
      const data = await res.json().catch(() => ({})) as any
      if (res.status === 202 && data?.accepted && data.status === "notice") {
        return { content: [{ type: "text", text: `Notice kept for ${agentId}: it reads it at the start of its next run (${data.waiting} waiting). No run was started and no answer will come.` }] }
      }
      if (res.status === 202 && data?.accepted) {
        return { content: [{ type: "text", text: data.note || `Delegated to ${agentId} (task ${data.taskId}).` }] }
      }
      if (!res.ok) {
        const known = Array.isArray(data?.known) ? ` Known agents: ${data.known.join(", ")}.` : ""
        return { content: [{ type: "text", text: `Error: ${data.error || res.statusText}.${known}` }] }
      }
      const peerInfo = data.peer ? ` (via mesh peer ${data.peer})` : ""
      return { content: [{ type: "text", text: `Message sent to agent ${agentId}${peerInfo}. ID: ${data.messageId || "ok"}` }] }
    }

    case "agentx_recent": {
      const channel = args.channel as string | undefined
      const chatId = args.chatId as string | undefined
      const sinceISO = args.sinceISO as string | undefined
      const limit = args.limit as number | undefined
      if (!chatId) {
        const agent = callerEnv().AGENTX_AGENT_ID || (args.agentId as string | undefined)
        if (!agent) return { content: [{ type: "text", text: "Error: chatId is required, or agentId to read across your own chats." }] }
        return recentAcrossChats(agent, channel, limit)
      }
      if (!channel) {
        return { content: [{ type: "text", text: "Error: channel is required with chatId." }] }
      }
      const res = await daemonFetch(`${daemonUrl()}/chat/recent`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ channel, chatId, sinceISO, limit }),
      })
      const data = await res.json() as any
      if (!res.ok) {
        return { content: [{ type: "text", text: `Error: ${data.error || res.statusText}` }] }
      }
      const messages = (data.messages || []) as Array<{ ts: string; role: string; senderName: string; content: string; agentId: string }>
      if (messages.length === 0) {
        return { content: [{ type: "text", text: `No messages in ${channel}/${chatId} within the requested window.` }] }
      }
      // Render as a readable transcript with agentId attribution so the
      // caller can distinguish who said what.
      const lines = messages.map((m) => {
        const time = m.ts.slice(11, 16) // HH:MM
        const day = m.ts.slice(0, 10)
        const who = m.role === "agent" ? `${m.agentId}` : (m.senderName || "user")
        return `[${day} ${time}] ${who}: ${m.content}`
      })
      return { content: [{ type: "text", text: lines.join("\n") }] }
    }

    case "agentx_send_contact": {
      const contactName = args.contactName as string | undefined
      const text = args.text as string | undefined
      const channel = args.channel as string | undefined
      const confirmed = args.confirmed === true
      const agentId = args.agentId as string | undefined
      if (!contactName || !text) {
        return { content: [{ type: "text", text: "Error: contactName and text are required." }] }
      }
      const res = await daemonFetch(`${daemonUrl()}/send/contact`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ contactName, text, channel, confirmed, agentId, countsAsReply: true }),
      })
      const data = await res.json() as any
      if (res.status === 409) {
        // Surface the resolution result so the caller can ask the user to disambiguate.
        return { content: [{ type: "text", text: `Refused: ${JSON.stringify(data, null, 2)}` }] }
      }
      if (!res.ok) {
        return { content: [{ type: "text", text: `Error: ${data.error || res.statusText}` }] }
      }
      return { content: [{ type: "text", text: `Message sent to contact ${data.contactId} via ${data.channel}. ID: ${data.messageId || "ok"}` }] }
    }

    case "agentx_task": {
      let agent = args.agent as string | undefined
      let message = args.message as string | undefined
      const senderAgentId = (args.senderAgentId as string | undefined) || callerEnv().AGENTX_AGENT_ID
      const explicitFresh = typeof args.freshSession === "boolean" ? args.freshSession as boolean : undefined
      const freshSession = explicitFresh !== undefined ? explicitFresh : (senderAgentId ? true : undefined)
      const explicitChatId = args.chatId as string | undefined
      const taskType = typeof args.taskType === "string" && args.taskType.trim() ? args.taskType.trim() : undefined
      const home = typeof args.home === "string" && args.home.trim() ? args.home.trim() : undefined

      // Elicit missing params
      if (!agent || !message) {
        const agentsRes = await daemonFetch(`${daemonUrl()}/agents`).catch(() => null)
        const agentList = agentsRes ? (await agentsRes.json() as any[]).map((a: any) => a.id) : []

        const response = await elicit(
          "Which agent should handle this task?",
          {
            type: "object",
            properties: {
              agent: { type: "string", title: "Agent", description: "Agent ID", ...(agentList.length ? { enum: agentList } : {}), default: agent || "" },
              message: { type: "string", title: "Task", description: "Task message for the agent", default: message || "" },
            },
            required: ["agent", "message"],
          },
        )
        if (!response) return { content: [{ type: "text", text: "Task cancelled." }] }
        agent = response.agent as string
        message = response.message as string
      }

      const chatId = explicitChatId || (senderAgentId
        ? `mcp:${senderAgentId}:${agent}:${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`
        : undefined)
      const context = chatId ? {
        channel: "mcp",
        sender: senderAgentId ? `agent:${senderAgentId}` : "mcp",
        chatId,
        ...(home ? { home } : {}),
      } : undefined

      const res = await daemonFetch(`${daemonUrl()}/task`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ agent, message, senderAgentId, freshSession, context, ...(taskType ? { taskType } : {}), ...(home ? { home } : {}), ...callerFields() }),
      })
      const data = await res.json() as any
      // #277 — the daemon took it in the background (a person is waiting
      // on this conversation); the answer comes back as a new turn.
      if (res.status === 202 && data?.accepted) {
        return { content: [{ type: "text", text: data.note || `Delegated to ${agent} (task ${data.taskId}).` }] }
      }
      if (data.error) {
        return { content: [{ type: "text", text: `Agent error: ${data.error}` }] }
      }
      return { content: [{ type: "text", text: data.content || "Task completed." }] }
    }

    case "agentx_agents": {
      const res = await daemonFetch(`${daemonUrl()}/agents`)
      const agents = await res.json() as any[]
      const lines = agents.map((a: any) =>
        `${a.id} (${a.name}) — ${a.tier}, active: ${a.active}/${a.total}, errors: ${a.errors}`
      )
      const text = lines.join("\n") || "No agents."
      if (args.landscape !== true) return { content: [{ type: "text", text }] }
      const agent = callerEnv().AGENTX_AGENT_ID || (args.agentId as string | undefined)
      if (!agent) return { content: [{ type: "text", text: `${text}\n\nNo landscape: pass agentId to say whose to return.` }] }
      return { content: [{ type: "text", text: `${text}\n\n${await fetchLandscape(agent)}` }] }
    }

    case "agentx_lookup": {
      const agent = typeof args.agent === "string" ? args.agent.trim() : ""
      const work = typeof args.work === "string" ? args.work.trim() : ""
      const handoff = typeof args.handoff === "string" ? args.handoff.trim() : ""
      if ([agent, work, handoff].filter(Boolean).length !== 1) return { content: [{ type: "text", text: "Error: give one of agent, work or handoff." }] }
      // A hand-off is read as this agent: only its own rows (#2007).
      const self = callerEnv().AGENTX_AGENT_ID
      const as = self ? `&as=${encodeURIComponent(self)}` : ""
      const q = agent ? `agent=${encodeURIComponent(agent)}`
        : handoff || /^dlg-/.test(work) ? `handoff=${encodeURIComponent(handoff || work)}${as}`
        : `work=${encodeURIComponent(work)}`
      const res = await daemonFetch(`${daemonUrl()}/lookup?${q}`, { signal: AbortSignal.timeout(20_000) })
      const data = await res.json().catch(() => ({})) as any
      if (!res.ok) return { content: [{ type: "text", text: `Error: ${data.error || res.statusText}` }] }
      return { content: [{ type: "text", text: String(data.text ?? "") }] }
    }

    case "agentx_voice_queue": {
      const res = await daemonFetch(`${daemonUrl()}/voice/queue`)
      if (!res.ok) return { content: [{ type: "text", text: `Could not read the speaking queue: HTTP ${res.status}` }] }
      return { content: [{ type: "text", text: describeQueue(await res.json() as QueueView) }] }
    }

    case "agentx_screen": {
      const res = await daemonFetch(`${daemonUrl()}/screen`)
      if (!res.ok) return { content: [{ type: "text", text: `Could not read what is on the owner's screen: HTTP ${res.status}` }] }
      return { content: [{ type: "text", text: describeScreen(await res.json() as ScreenView) }] }
    }

    case "agentx_computer": {
      const agentId = callerEnv().AGENTX_AGENT_ID
      if (!agentId) return { content: [{ type: "text", text: "Not done: only an agent's own run can use the screen (AGENTX_AGENT_ID is not set)." }] }
      if (args.action === "watch" || args.action === "unwatch" || args.action === "frames") {
        return { content: [{ type: "text", text: await screenWatch(args) }] }
      }
      const res = await daemonFetch(`${daemonUrl()}/computer`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...callerHeaders(callerEnv()) },
        body: JSON.stringify({ ...args, agentId }),
      })
      const data = await res.json().catch(() => ({})) as any
      return { content: [{ type: "text", text: describeComputer(data, res.status) }] }
    }

    case "agentx_call_owner": {
      // The daemon checks this against a running turn of the agent.
      const agentId = callerEnv().AGENTX_AGENT_ID
      if (!agentId) return { content: [{ type: "text", text: "Call not placed: only an agent's own run can call (AGENTX_AGENT_ID is not set)." }] }
      if (args.cancel === true) {
        const res = await daemonFetch(`${daemonUrl()}/calls/cancel`, {
          method: "POST",
          headers: { "Content-Type": "application/json", ...callerHeaders(callerEnv()) },
          body: JSON.stringify({ agentId }),
        })
        const data = await res.json().catch(() => ({})) as any
        return { content: [{ type: "text", text: res.ok ? `Call ${data.call?.id} withdrawn. It will not ring.` : `Not withdrawn: ${data?.error || `HTTP ${res.status}`}` }] }
      }
      const res = await daemonFetch(`${daemonUrl()}/calls`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...callerHeaders(callerEnv()) },
        body: JSON.stringify({ agentId, reason: args.reason, urgency: args.urgency, criticalReason: args.criticalReason }),
      })
      const data = await res.json().catch(() => ({})) as any
      if (!res.ok) return { content: [{ type: "text", text: `Call not placed: ${data?.error || `HTTP ${res.status}`}` }] }
      const how = data.call?.note === QUIET_NOTE ? `It did not ring: ${data.call.ringWhy}. It rings by itself then; do not call again. If a message will do, withdraw it (cancel: true) and send the message.`
        : data.rang === "widget" && data.call?.ringOn === "phone" ? "The owner is away from the Mac, so it is ringing on their phone (and on the desktop orb). When they answer you will be asked to open the conversation."
        : data.rang === "widget" ? `It is ringing on the owner's ${data.call?.ringOn === "orb" ? "desktop orb" : "desktop widget"}. When they answer you will be asked to open the conversation.`
        : data.rang === "notify" ? "The desktop widget is not running, so it is ringing on the owner's phone instead."
        : data.rang === "waiting" && data.busy ? `${busyText(data.busy)} If a message will do, withdraw the call (cancel: true) and send the message.`
        : data.rang === "in-talk" ? "The owner is already talking live with you in another session, so it did not ring: your reason is said in that talk once the answer under way is finished (if the talk ends first, the call rings as usual). Do not call again for this."
        : `It did not ring (${data.call?.note ?? "held"}); the owner sees it as a missed call.`
      return { content: [{ type: "text", text: `Call ${data.call?.id} placed. ${how}` }] }
    }

    case "agentx_camera_ask": {
      const agentId = callerEnv().AGENTX_AGENT_ID
      if (!agentId) return { content: [{ type: "text", text: "Not asked: only an agent's own run can ask to see (AGENTX_AGENT_ID is not set)." }] }
      const res = await daemonFetch(`${daemonUrl()}/calls`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...callerHeaders(callerEnv()) },
        body: JSON.stringify({ agentId, reason: args.reason, urgency: args.urgency, kind: "camera" }),
      })
      const data = await res.json().catch(() => ({})) as any
      if (!res.ok) return { content: [{ type: "text", text: `Not asked: ${data?.error || `HTTP ${res.status}`}` }] }
      const how = data.rang
        ? "The owner's phone was told. If they tap Show, the camera opens and you can call agentx_camera_look; you will not be told when, so look when they say they are ready, or try in a moment."
        : `It did not reach them now (${data.call?.note ?? "held"}); they see it as a missed ask.`
      return { content: [{ type: "text", text: `Ask ${data.call?.id} placed. ${how}` }] }
    }

    case "agentx_camera_look": {
      const agentId = callerEnv().AGENTX_AGENT_ID
      if (!agentId) return { content: [{ type: "text", text: "No picture: only an agent's own run can look (AGENTX_AGENT_ID is not set)." }] }
      const res = await daemonFetch(`${daemonUrl()}/webrtc/camera/look`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...callerHeaders(callerEnv()) },
        body: JSON.stringify({ agentId }),
      })
      const data = await res.json().catch(() => ({})) as any
      if (!res.ok) return { content: [{ type: "text", text: `No picture: ${data?.error || `HTTP ${res.status}`}` }] }
      const f = data.frame
      return { content: [{ type: "text", text: `The newest frame (${f.width}x${f.height}, taken ${new Date(f.takenAt).toLocaleTimeString()}) is at:\n${f.path}\nOpen it with your Read tool.` }] }
    }

    case "agentx_camera_hands": {
      const agentId = callerEnv().AGENTX_AGENT_ID
      if (!agentId) return { content: [{ type: "text", text: "Not done: only an agent's own run can use the camera (AGENTX_AGENT_ID is not set)." }] }
      return { content: [{ type: "text", text: await cameraHands(args) }] }
    }

    case "agentx_health": {
      const res = await daemonFetch(`${daemonUrl()}/health`)
      const data = await res.json() as any
      return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] }
    }

    case "agentx_node": {
      if (typeof args.move === "string") {
        if (!callerEnv().AGENTX_AGENT_ID) return { content: [{ type: "text", text: "move needs an agent run (AGENTX_AGENT_ID is not set)." }] }
        const res = await daemonFetch(`${daemonUrl()}/api/node/move`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ agent: callerEnv().AGENTX_AGENT_ID, cli: args.move, reason: args.reason }),
        })
        const data = await res.json().catch(() => ({})) as any
        const text = res.ok
          ? `Pending: your next new session runs on ${data.pending?.cli} (${data.pending?.reason}). It expires in an hour if unused.`
          : data.error ?? `The node did not answer: HTTP ${res.status}`
        return { content: [{ type: "text", text }] }
      }
      const json = args.format === "json"
      // The calling agent's own "This run" section (#2351): its CLI, model and plan use, and the other CLIs.
      const q = new URLSearchParams({ ...(json ? {} : { format: "text" }), ...(callerEnv().AGENTX_AGENT_ID && { agent: callerEnv().AGENTX_AGENT_ID }) }).toString()
      const res = await daemonFetch(`${daemonUrl()}/api/node${q ? `?${q}` : ""}`)
      if (!res.ok) {
        return { content: [{ type: "text", text: `The node did not answer: HTTP ${res.status}${res.status === 404 ? " (the daemon is older than this tool; ask the owner to update AgentX)" : ""}` }] }
      }
      const text = json ? JSON.stringify(await res.json(), null, 2) : await res.text()
      return { content: [{ type: "text", text }] }
    }

    // Attach mode. The session id comes from the environment Claude Code
    // exports, not from the model — an attached session must never be able to
    // drain or answer on behalf of a DIFFERENT session by passing an id.
    case "agentx_attach_next": {
      const sessionId = callerEnv().CLAUDE_CODE_SESSION_ID
      if (!sessionId) {
        return { content: [{ type: "text", text: "Not running inside a Claude Code session — attach mode is unavailable here." }] }
      }
      const res = await daemonFetch(`${daemonUrl()}/attach/next`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId }),
      })
      const data = await res.json() as any
      if (!data?.item) {
        return { content: [{ type: "text", text: "Inbox empty — nothing queued for this session." }] }
      }
      const i = data.item
      // A message typed in the Hub to this session (#2109 S3): no agent to
      // answer as, the reply shows in the Hub.
      const text = i.channel === HUB_CHANNEL ? hubMessageText(i, data.pending) : [
        `Message for "${i.agentId}" via ${i.channel} from ${i.sender}:`,
        "",
        i.text,
        "",
        `Answer as "${i.agentId}". Your reply is sent back to ${i.channel} verbatim.`,
        data.pending > 0 ? `(${data.pending} more waiting after this one.)` : "",
      ].filter(Boolean).join("\n")
      return { content: [{ type: "text", text }] }
    }

    case "agentx_attach_answer": {
      const sessionId = callerEnv().CLAUDE_CODE_SESSION_ID
      if (!sessionId) {
        return { content: [{ type: "text", text: "Not running inside a Claude Code session — attach mode is unavailable here." }] }
      }
      const res = await daemonFetch(`${daemonUrl()}/attach/answer`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId, text: String(args.text ?? "") }),
      })
      const data = await res.json() as any
      if (!res.ok) {
        return { content: [{ type: "text", text: `Could not answer: ${data?.error ?? res.status}` }] }
      }
      const more = data.pending > 0 ? ` ${data.pending} still queued.` : ""
      return { content: [{ type: "text", text: `Sent to ${data.item?.channel}.${more}` }] }
    }

    case "agentx_events": {
      const agentId = callerEnv().AGENTX_AGENT_ID || (args.agentId as string | undefined)
      if (!agentId) {
        return { content: [{ type: "text", text: "Error: agentId is required (no AGENTX_AGENT_ID in this session)." }] }
      }
      const qs = new URLSearchParams()
      if (typeof args.since === "string" && args.since) qs.set("since", args.since)
      if (typeof args.limit === "number") qs.set("limit", String(args.limit))
      const res = await daemonFetch(`${daemonUrl()}/agents/${encodeURIComponent(agentId)}/events?${qs}`, { signal: AbortSignal.timeout(10_000) })
      const data = await res.json().catch(() => ({})) as any
      if (!res.ok) {
        return { content: [{ type: "text", text: `Error: ${data.error || res.statusText}` }] }
      }
      const { formatEventLine } = await import("@/events/subscriptions")
      return { content: [{ type: "text", text: renderEventsAnswer(agentId, data, formatEventLine) }] }
    }

    case "agentx_emit": {
      const name = typeof args.name === "string" ? args.name.trim() : ""
      if (!name) return { content: [{ type: "text", text: "Error: name is required." }] }
      const res = await daemonFetch(`${daemonUrl()}/events`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...callerHeaders(callerEnv()) },
        body: JSON.stringify({
          name,
          ...(typeof args.summary === "string" ? { summary: args.summary } : {}),
          ...(typeof args.ref === "string" ? { ref: args.ref } : {}),
          ...(typeof args.expiresIn === "string" || typeof args.expiresIn === "number" ? { expiresIn: args.expiresIn } : {}),
          ...(args.urgent === true ? { urgent: true } : {}),
          senderAgentId: callerEnv().AGENTX_AGENT_ID,
          ...(callerEnv().AGENTX_AGENT_ID ? { by: callerEnv().AGENTX_AGENT_ID } : {}),
          ...callerFields(),
        }),
        signal: AbortSignal.timeout(10_000),
      }).catch((e: any) => ({ ok: false, status: 0, json: async () => ({ error: e?.message ?? String(e) }) }) as any)
      const data = await res.json().catch(() => ({})) as any
      if (!res.ok) return { content: [{ type: "text", text: `Error: ${data.error || `HTTP ${res.status}`}` }] }
      return { content: [{ type: "text", text: `Emitted ${data.event?.type ?? name} on ${data.event?.node ?? "this node"} (event ${data.event?.id ?? "?"}).` }] }
    }

    case "agentx_listen": {
      const me = callerEnv().AGENTX_AGENT_ID
      if (!me) return { content: [{ type: "text", text: "Error: no agent id in this session (AGENTX_AGENT_ID)." }] }
      const action = typeof args.action === "string" && args.action ? args.action : "list"
      const url = `${daemonUrl()}/agents/${encodeURIComponent(me)}/listeners`
      const fail = (e: any) => ({ ok: false, status: 0, json: async () => ({ error: e?.message ?? String(e) }) }) as any
      const read = action === "list" || action === "proposals"
      const res = read
        ? await daemonFetch(`${url}?proposals=1`, { headers: { ...callerHeaders(callerEnv()) }, signal: AbortSignal.timeout(10_000) }).catch(fail)
        : await daemonFetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json", ...callerHeaders(callerEnv()) },
          body: JSON.stringify({ ...args, action, senderAgentId: me, ...callerFields() }),
          signal: AbortSignal.timeout(10_000),
        }).catch(fail)
      const data = await res.json().catch(() => ({})) as any
      if (!res.ok) return { content: [{ type: "text", text: `Error: ${data.error || `HTTP ${res.status}`}` }] }
      if (!read) return { content: [{ type: "text", text: `Listener ${action}: ${listenerLine(data.listener)}` }] }
      const proposals = (data.proposals ?? []) as CronProposal[]
      const fitting = proposals.filter((p) => p.listener)
      if (action === "proposals") {
        if (!proposals.length) return { content: [{ type: "text", text: "You have no schedules." }] }
        return { content: [{ type: "text", text: [
          `${fitting.length} of your ${proposals.length} schedules could wake you on an event instead. Nothing was added or changed: add the ones you want with agentx_listen add, then pause or end the schedule yourself.`,
          ...proposals.map(proposalLine),
        ].join("\n") }] }
      }
      const rows = (data.listeners ?? []) as any[]
      const wakes = (data.wakes ?? []) as any[]
      const lines = [rows.length ? `Your listeners (${rows.length}):` : "You have no standing listeners.", ...rows.map(listenerLine)]
      if (wakes.length) {
        lines.push("", "Newest wakes:", ...wakes.slice(0, 10).map((w) =>
          `- ${new Date(w.at).toISOString().slice(0, 16).replace("T", " ")} ${w.outcome}${w.reason ? ` (${w.reason})` : ""} by ${w.listenerId ?? "?"} for event ${w.eventId}`))
      }
      const taken = new Set(rows.map((r) => r.id))
      // A paused schedule wakes nobody, so there is nothing to replace.
      const open = fitting.filter((p) => p.enabled && !taken.has(p.listener!.id)).length
      if (open) lines.push("", `${open} of your schedules could be listeners instead: agentx_listen proposals.`)
      return { content: [{ type: "text", text: lines.join("\n") }] }
    }

    case "agentx_waiting": {
      const on = typeof args.on === "string" ? args.on.trim() : ""
      if (!on) return { content: [{ type: "text", text: "Error: say what the work waits for (on)." }] }
      const due = typeof args.due === "string" && args.due.trim() ? args.due.trim() : undefined
      const res = await daemonFetch(`${daemonUrl()}/runs/waiting`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...callerHeaders(callerEnv()) },
        body: JSON.stringify({ on, ...(due ? { due } : {}), senderAgentId: callerEnv().AGENTX_AGENT_ID, ...callerFields() }),
        signal: AbortSignal.timeout(10_000),
      }).catch((e: any) => ({ ok: false, status: 0, json: async () => ({ error: e?.message ?? String(e) }) }) as any)
      const data = await res.json().catch(() => ({})) as any
      if (!res.ok) return { content: [{ type: "text", text: `Error: ${data.error || `HTTP ${res.status}`}` }] }
      return { content: [{ type: "text", text: String(data.note ?? "Recorded.") }] }
    }

    case "agentx_job_state": {
      const res = await daemonFetch(`${daemonUrl()}/runs/state`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...callerHeaders(callerEnv()) },
        body: JSON.stringify({ ...args, senderAgentId: callerEnv().AGENTX_AGENT_ID, ...callerFields() }),
        signal: AbortSignal.timeout(10_000),
      }).catch((e: any) => ({ ok: false, status: 0, json: async () => ({ error: e?.message ?? String(e) }) }) as any)
      const data = await res.json().catch(() => ({})) as any
      if (!res.ok) return { content: [{ type: "text", text: `Error: ${data.error || `HTTP ${res.status}`}` }] }
      return { content: [{ type: "text", text: String(data.note ?? "Recorded.") }] }
    }

    case "agentx_signal": {
      const action = String(args.action ?? "")
      const self = callerEnv().AGENTX_AGENT_ID
      const proof = callerHeaders(callerEnv())
      // An agent's own run proves who it is; one that cannot is refused
      // rather than taken for the owner.
      if (self && Object.keys(proof).length === 0) {
        return { content: [{ type: "text", text: "Signal not sent: this run cannot prove which task it is (no AGENTX_TASK_ID or AGENTX_CHANNEL/AGENTX_CHAT_ID)." }] }
      }
      const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined)
      if (action === "list") {
        const qs = new URLSearchParams({ limit: "20" })
        const node = str(args.node)
        if (node) qs.set("node", node)
        const res = await daemonFetch(`${daemonUrl()}/api/signals/stopped?${qs}`, { headers: proof, signal: AbortSignal.timeout(20_000) })
        const data = await res.json().catch(() => ({})) as any
        if (!res.ok) return { content: [{ type: "text", text: `Error: ${data.error || res.statusText}` }] }
        const tasks: any[] = data.tasks || []
        if (!tasks.length) return { content: [{ type: "text", text: "No stopped tasks." }] }
        const lines = tasks.map((t) => [
          `- ${t.id} ${t.agentId} on ${t.channel} — ${t.state}, stopped by ${t.stoppedBy} at ${t.stoppedAt}${t.reason ? ` (${t.reason})` : ""}`,
          `  Request: ${t.request}`,
          t.plan ? `  Plan (${t.plan.author}):\n${String(t.plan.text).split("\n").map((l: string) => `    ${l}`).join("\n")}` : "  Plan: not written yet",
        ].join("\n"))
        return { content: [{ type: "text", text: lines.join("\n") }] }
      }
      if (action !== "stop" && action !== "resume") {
        return { content: [{ type: "text", text: "Error: action must be stop, resume or list." }] }
      }
      const body = action === "stop"
        ? { taskId: str(args.taskId), agentId: str(args.agentId), channel: str(args.channel), chatId: str(args.chatId), reason: str(args.reason), node: str(args.node), from: self }
        : { id: str(args.id), reason: str(args.reason), node: str(args.node), from: self }
      const res = await daemonFetch(`${daemonUrl()}/api/signals/${action}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...proof },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(30_000),
      })
      const data = await res.json().catch(() => ({})) as any
      if (!res.ok) return { content: [{ type: "text", text: `Signal not sent: ${data.error || `HTTP ${res.status}`}` }] }
      return {
        content: [{
          type: "text",
          text: action === "stop"
            ? `Stopped task ${data.id} of ${data.agentId}. It is writing its resume plan; resume it with agentx_signal action=resume id=${data.id}.`
            : `Resumed task ${data.id} of ${data.agentId}. Its answer goes to ${data.delivery ?? "the chat it came from"}.`,
        }],
      }
    }

    case "agentx_crons": {
      const res = await daemonFetch(`${daemonUrl()}/crons/health`)
      const data = await res.json() as any
      const summary = `Healthy: ${data.healthy}, Failing: ${data.failing}, Disabled: ${data.disabled}, Missed: ${data.missed}`
      const jobs = (data.jobs || []).map((j: any) =>
        `  ${j.id}: ${j.status}${j.consecutiveErrors ? ` (${j.consecutiveErrors} errors)` : ""}${j.lastError ? ` — ${j.lastError.slice(0, 100)}` : ""}`
      ).join("\n")
      return { content: [{ type: "text", text: `${summary}\n\n${jobs}` }] }
    }

    case "agentx_schedule": {
      const { runScheduleTool, resolveScheduleCaller } = await import("@/crons/schedule-tool")
      const text = await runScheduleTool(args, resolveScheduleCaller(args, callerEnv()), {
        notifyOperator: async (dest, message) => {
          const res = await daemonFetch(`${daemonUrl()}/send`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ channel: dest.channel, chatId: dest.chatId, accountId: dest.accountId, text: message }),
            signal: AbortSignal.timeout(10_000),
          })
          if (!res.ok) {
            const data = await res.json().catch(() => ({})) as any
            throw new Error(data?.error || `HTTP ${res.status}`)
          }
        },
      })
      return { content: [{ type: "text", text }] }
    }

    case "agentx_approval": {
      const { runApprovalTool } = await import("@/approvals/tool")
      const text = await runApprovalTool(args, { daemonUrl: daemonUrl(), fetch: daemonFetch, env: callerEnv() })
      return { content: [{ type: "text", text }] }
    }

    case "agentx_org": {
      const { runOrgTool } = await import("@/business/org-tool")
      const text = await runOrgTool(args, { daemonUrl: daemonUrl(), fetch: daemonFetch, env: callerEnv() })
      return { content: [{ type: "text", text }] }
    }

    case "agentx_content": {
      const { runContentTool } = await import("@/content/tool")
      const text = await runContentTool(args, { daemonUrl: daemonUrl(), fetch: daemonFetch, env: callerEnv() })
      return { content: [{ type: "text", text }] }
    }

    case "agentx_integration_read": {
      const { runIntegrationTool } = await import("@/integrations/tool")
      const text = await runIntegrationTool(args, { daemonUrl: daemonUrl(), fetch: daemonFetch, env: callerEnv() })
      return { content: [{ type: "text", text }] }
    }

    case "agentx_picture": {
      const { setOwnPicture } = await import("@/pictures/self")
      const remove = String(args.action || "set").toLowerCase() === "remove"
      const file = typeof args.file === "string" ? args.file.trim() : ""
      if (!remove && !file) return { content: [{ type: "text", text: "Error: `file` is required to set your picture." }] }
      const r = await setOwnPicture(remove ? null : file, undefined, { daemonUrl: daemonUrl(), fetch: daemonFetch, env: callerEnv() })
      return { content: [{ type: "text", text: r.ok ? r.message : `Error: ${r.message}` }] }
    }

    case "agentx_note": {
      const { runNoteTool } = await import("@/native/note-tool")
      const text = await runNoteTool(args, { daemonUrl: daemonUrl(), fetch: daemonFetch, env: callerEnv() })
      return { content: [{ type: "text", text }] }
    }

    case "agentx_version": {
      const { runVersionTool } = await import("@/precedents/version-tool")
      const text = await runVersionTool(args, { daemonUrl: daemonUrl(), fetch: daemonFetch, env: callerEnv() })
      return { content: [{ type: "text", text }] }
    }

    case "agentx_situation": {
      const { runSituationTool } = await import("@/situations/tool")
      const text = await runSituationTool(args, { daemonUrl: daemonUrl(), fetch: daemonFetch, env: callerEnv() })
      return { content: [{ type: "text", text }] }
    }

    case "agentx_sources": {
      const { runSourcesTool } = await import("@/situations/sources-tool")
      const text = await runSourcesTool(args, { daemonUrl: daemonUrl(), fetch: daemonFetch, env: callerEnv() })
      return { content: [{ type: "text", text }] }
    }

    case "agentx_request": {
      const { runRequestTool } = await import("@/requests/tool")
      const text = await runRequestTool(args, { daemonUrl: daemonUrl(), fetch: daemonFetch, env: callerEnv() })
      return { content: [{ type: "text", text }] }
    }

    case "agentx_sprint": {
      const { runSprintTool } = await import("@/requests/sprint-tool")
      const text = await runSprintTool(args, { daemonUrl: daemonUrl(), fetch: daemonFetch, env: callerEnv() })
      return { content: [{ type: "text", text }] }
    }

    case "agentx_numbers": {
      const { runNumbersTool } = await import("@/numbers/tool")
      const text = await runNumbersTool(args, { daemonUrl: daemonUrl(), fetch: daemonFetch, env: callerEnv() })
      return { content: [{ type: "text", text }] }
    }

    case "agentx_workflow": {
      const { runWorkflowTool } = await import("@/workflows/follow-up-tool")
      const text = await runWorkflowTool(args, { daemonUrl: daemonUrl(), env: callerEnv() })
      return { content: [{ type: "text", text }] }
    }

    case "agentx_wiki_query": {
      // `query` is taken as another name for `question` (#1062).
      const question = String(args.question || args.query || "").trim()
      const { WikiHub } = await import("@/wiki")
      const { agenticQuery, sharedQueryEnabled } = await import("@/wiki/query")
      const { loadQuerySettings, toolNoteSourceFor } = await import("@/wiki/query-settings")
      const { resolve } = await import("path")
      const { existingWikiDir } = await import("@/wiki/hub")
      const askedDir = (args.wiki_dir as string) || resolve(process.cwd(), ".agentx/wiki")
      // Read only: a wiki_dir with no wiki in it gets an error, not a new
      // empty wiki (#1820). A node's folder finds its .agentx/wiki.
      const wikiDir = existingWikiDir(askedDir)
      if (!wikiDir) {
        return { content: [{ type: "text", text: `Error: no wiki at ${askedDir}. Leave wiki_dir out to use this node's wiki.` }], isError: true }
      }
      const hub = new WikiHub(wikiDir, undefined, "graph")
      // The calling agent, when the runtime says who it is: its own wiki
      // first, then the shared wiki (#824).
      let agentId = (args.agent as string) || callerEnv().AGENTX_AGENT_ID || ""
      if (!agentId) {
        // Fall back to first agent with a catalog
        const { existsSync } = await import("fs")
        for (const id of hub.listAgents()) {
          const catPath = resolve(hub.getAgentWiki(id).baseDir, "_index.md")
          if (existsSync(catPath)) { agentId = id; break }
        }
      }
      // Counted in _query-runs.jsonl beside CLI queries, so `wiki query-runs`
      // sees the queries agents make through this tool too.
      const { QUERY_RUNS_FILE, recordQueryRun, timedQuery } = await import("@/wiki/query-runs")
      const runsFile = resolve(hub.getBaseDir(), QUERY_RUNS_FILE)
      if (!question) {
        // A tool error, counted like the other failures, so a caller that
        // sends the wrong argument shows in `wiki query-runs` (#1062).
        recordQueryRun(runsFile, { at: new Date().toISOString(), agent: agentId, status: "no-question", source: "tool", wallMs: 0 })
        return { content: [{ type: "text", text: "Error: `question` is required (the question to answer from the wiki)." }], isError: true }
      }
      if (!agentId) {
        recordQueryRun(runsFile, { at: new Date().toISOString(), agent: "", status: "no-catalog", source: "tool", wallMs: 0 })
        return { content: [{ type: "text", text: "Error: no agent has a wiki catalog yet. Run `agentx wiki absorb` first." }], isError: true }
      }
      const store = hub.getAgentWiki(agentId)
      const maxHops = typeof args.max_hops === "number" ? Math.min(3, Math.max(0, args.max_hops)) : 2
      // The request this tool serves was classified into the intent graph
      // on its way in. Articles on the same branch rank higher; without
      // this the graph weight of the retrieval score multiplied zero. The
      // daemon answers for the turn that is running now, or with nothing
      // while that turn's classification is still in flight: reading the
      // classification log here would hand back the previous request's
      // path, since classification runs alongside the turn.
      const branch = await runningIntentPath()
      // `wiki.query` decides the method: page summaries plus a live read
      // once summaries exist, the catalog walk until then (#855).
      const settings = await loadQuerySettings()
      const shared = (await sharedQueryEnabled()) ? hub.sharedScope(agentId) : undefined
      const result = await timedQuery(runsFile, agentId, "tool", () => agenticQuery(question, store, agentId, {
        maxHops,
        shared,
        messagePath: branch?.path,
        ...(branch?.graphWeight !== undefined ? { graphWeight: branch.graphWeight } : {}),
        method: settings.method,
        summaries: settings.summaries,
        // Notes only for the agent this runtime runs as: `agent` is the
        // caller's word, and another agent's notes are private to it (#867).
        notes: toolNoteSourceFor(settings, agentId),
      }))
      if (result.status !== "ok") {
        // A query that could not run is a tool error, so the trace ledger
        // and the agent tell it apart from "the wiki has no page" (#1820).
        const { queryFailed } = await import("@/wiki/query-runs")
        return {
          content: [{ type: "text", text: `Query returned status "${result.status}"${result.error ? `: ${result.error}` : ""}` }],
          ...(queryFailed(result.status) ? { isError: true } : {}),
        }
      }
      const cites = result.citations.map(c => `  - ${c.title} [${c.type || "?"}] (${c.path})`).join("\n")
      const walkCount = result.walked.length
      const live = result.live?.length ? `\n\nRead live at the source just now:\n${result.live.map((l) => `  - ${l.line}`).join("\n")}` : ""
      const sources = result.basis === "search"
        ? "No wiki page was used: the answer comes from a search at the source."
        : `Citations (${walkCount} article${walkCount === 1 ? "" : "s"} walked):\n${cites}`
      const body = `${result.answer}\n\n${sources}${live}`
      return { content: [{ type: "text", text: body }] }
    }

    case "agentx_wiki_patch": {
      const agent = String(args.agent || "").trim()
      const titleOrPath = String(args.title_or_path || "").trim()
      const instruction = String(args.instruction || "").trim()
      if (!agent || !titleOrPath || !instruction) {
        return { content: [{ type: "text", text: "Error: `agent`, `title_or_path`, and `instruction` are required." }] }
      }
      const model = String(args.model || "sonnet")
      const dry = args.dry_run === true
      const flags = ["wiki", "patch", agent, titleOrPath, instruction, "--patch-model", model, ...(dry ? ["--no-commit"] : ["--yes"])]
      try {
        const { stdout: out } = await execFileAsync(process.execPath, [process.argv[1], ...flags], {
          cwd,
          env: callerEnv(),
          encoding: "utf-8",
          timeout: 180_000,
          maxBuffer: 8 * 1024 * 1024,
        })
        return { content: [{ type: "text", text: stripAnsi(out).trim() || "(no output)" }] }
      } catch (e: any) {
        const combined = [e.stdout, e.stderr, e.message].filter(Boolean).map((s: any) => stripAnsi(String(s))).join("\n").trim()
        return { content: [{ type: "text", text: `patch failed:\n${combined.slice(0, 2000)}` }] }
      }
    }

    case "agentx_wiki_interview": {
      const agent = String(args.agent || "").trim()
      const topic = String(args.topic || "").trim()
      const type = String(args.type || "").trim().toLowerCase()
      const answers = Array.isArray(args.answers) ? (args.answers as any[]).map(a => String(a ?? "")) : null
      if (!agent || !topic || !type || !answers || answers.length === 0) {
        return { content: [{ type: "text", text: "Error: `agent`, `topic`, `type`, and non-empty `answers[]` are required." }] }
      }
      const model = String(args.model || "sonnet")
      const commit = args.commit !== false
      // Last line in --answers is typically the save/edit/scrap verdict — default save.
      const terminal = answers[answers.length - 1]?.toLowerCase()
      const finalAnswers = ["save", "edit", "scrap"].includes(terminal) ? answers : [...answers, "save"]
      const { writeFileSync, mkdtempSync } = await import("fs")
      const { tmpdir } = await import("os")
      const { join } = await import("path")
      const tmp = mkdtempSync(join(tmpdir(), "agentx-mcp-interview-"))
      const answersPath = join(tmp, "answers.txt")
      writeFileSync(answersPath, finalAnswers.join("\n"))
      const flags = [
        "wiki", "interview",
        "--agent", agent,
        "--topic", topic,
        "--type", type,
        "--model", model,
        "--answers", answersPath,
        ...(commit ? [] : ["--no-commit"]),
      ]
      try {
        const { stdout: out } = await execFileAsync(process.execPath, [process.argv[1], ...flags], {
          cwd,
          env: callerEnv(),
          encoding: "utf-8",
          timeout: 240_000,
          maxBuffer: 8 * 1024 * 1024,
        })
        return { content: [{ type: "text", text: stripAnsi(out).trim() || "(no output)" }] }
      } catch (e: any) {
        const combined = [e.stdout, e.stderr, e.message].filter(Boolean).map((s: any) => stripAnsi(String(s))).join("\n").trim()
        return { content: [{ type: "text", text: `interview failed:\n${combined.slice(0, 2000)}` }] }
      }
    }

    case "agentx_graph_review": {
      const max = typeof args.max === "number" ? Math.max(1, args.max as number) : 20
      const dry = args.dry_run === true
      const agent = args.agent ? String(args.agent) : ""
      const flags = ["graph", "review", "--max", String(max), ...(dry ? ["--dry-run"] : []), ...(agent ? ["--agent", agent] : [])]
      try {
        const { stdout: out } = await execFileAsync(process.execPath, [process.argv[1], ...flags], {
          cwd,
          env: callerEnv(),
          encoding: "utf-8",
          timeout: 600_000,
          maxBuffer: 8 * 1024 * 1024,
        })
        return { content: [{ type: "text", text: stripAnsi(out).trim() || "(no output)" }] }
      } catch (e: any) {
        const combined = [e.stdout, e.stderr, e.message].filter(Boolean).map((s: any) => stripAnsi(String(s))).join("\n").trim()
        return { content: [{ type: "text", text: `graph review failed:\n${combined.slice(0, 2000)}` }] }
      }
    }

    case "agentx_debug": {
      const action = (args.action as string) || "status"
      if (action === "on") {
        const cats = (args.categories as string) || "all"
        await daemonFetch(`${daemonUrl()}/debug/on?categories=${cats}`, { method: "POST" })
        return { content: [{ type: "text", text: `Debug enabled: ${cats}` }] }
      } else if (action === "off") {
        await daemonFetch(`${daemonUrl()}/debug/off`, { method: "POST" })
        return { content: [{ type: "text", text: "Debug disabled." }] }
      } else {
        const res = await daemonFetch(`${daemonUrl()}/debug`)
        const data = await res.json() as any
        return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] }
      }
    }

    default:
      throw new Error(`Unknown tool: ${name}`)
  }
}

// --- Stdio transport ---

/** Parse one frame + dispatch. Shared between the header-framed and
 *  newline-framed paths so the routing is in one place. */
async function dispatch(raw: string, log: (...args: unknown[]) => void): Promise<void> {
  let msg: any
  try {
    msg = JSON.parse(raw)
  } catch (e) {
    log("Failed to parse message:", e)
    return
  }
  if (msg.id && typeof msg.id === "string" && msg.id.startsWith("elicit-") && msg.result) {
    const resolver = elicitationResolvers.get(msg.id)
    if (resolver) {
      elicitationResolvers.delete(msg.id)
      resolver(msg.result)
    }
    return
  }
  await handleMessage(msg, log).catch((e) => log("Error:", e))
}

/** The tool set this server runs with, from `agentx serve --tools`. */
let activeToolSet: McpToolSet = "full"
const currentToolSet = (): McpToolSet => currentCaller()?.toolSet ?? activeToolSet

/** Answer one message for a caller that is not this process (#3811): the
 *  daemon does this for the light helper. Done when the answer is sent. */
export function answerMcpMessage(raw: string, caller: McpCaller, log: (...args: unknown[]) => void = () => {}): Promise<void> {
  return runAsCaller(caller, () => dispatch(raw, log))
}

export async function startMcpServer(opts: { tools?: McpToolSet } = {}): Promise<void> {
  // Use stderr for logging (stdout is reserved for JSON-RPC)
  const log = (...args: unknown[]) => console.error("[agentx-mcp]", ...args)
  activeToolSet = opts.tools ?? "full"

  log(`Starting MCP server (stdio transport, ${activeToolSet} tools)...`)

  let buffer = ""

  process.stdin.setEncoding("utf8")
  process.stdin.on("data", (chunk: string) => {
    buffer += chunk

    // MCP stdio transport is newline-delimited JSON. Some legacy clients
    // (LSP-style) use `Content-Length: N\r\n\r\n<body>` framing, so we
    // accept both: prefer header framing when the start of the buffer
    // looks like a header, otherwise fall back to NDJSON.
    while (buffer.length > 0) {
      const looksLikeHeader = buffer.startsWith("Content-Length:")
      if (looksLikeHeader) {
        const headerEnd = buffer.indexOf("\r\n\r\n")
        if (headerEnd === -1) break
        const header = buffer.slice(0, headerEnd)
        const m = header.match(/Content-Length:\s*(\d+)/)
        if (!m) {
          // Malformed header; drop up to the separator and continue.
          buffer = buffer.slice(headerEnd + 4)
          continue
        }
        const contentLength = parseInt(m[1], 10)
        const bodyStart = headerEnd + 4
        const bodyEnd = bodyStart + contentLength
        if (buffer.length < bodyEnd) break
        const body = buffer.slice(bodyStart, bodyEnd)
        buffer = buffer.slice(bodyEnd)
        dispatch(body, log)
      } else {
        const newlineIdx = buffer.indexOf("\n")
        if (newlineIdx === -1) break
        const line = buffer.slice(0, newlineIdx).trim()
        buffer = buffer.slice(newlineIdx + 1)
        if (line) dispatch(line, log)
      }
    }
  })

  process.stdin.on("end", () => {
    log("stdin closed, shutting down.")
    process.exit(0)
  })
}

/** The tools `tools/list` returns. A lean session names a short list in
 *  AGENTX_MCP_TOOLS (#699; see src/agents/session-profile.ts) so its first
 *  turn carries fewer descriptions. Unset, or naming no known tool: every
 *  tool. Calls are not filtered; the list only decides what is described. */
export function listedTools(env: NodeJS.ProcessEnv = callerEnv(), toolSet: McpToolSet = currentToolSet()): typeof TOOLS {
  // agentx_situation (#1892 phase 6) is listed only where the daemon said
  // agent fill is on (AGENTX_SITUATION_TOOL, set per agent process), so a
  // node that has it off carries no schema for it.
  // agentx_sources (phase 7) likewise, only while a per-request source is on.
  const offered = toolSetTools(toolSet).filter((t) =>
    (t.name !== SITUATION_TOOL || env[SITUATION_TOOL_ENV] === "1") &&
    (t.name !== SOURCES_TOOL || env[SOURCES_TOOL_ENV] === "1"))
  const wanted = new Set((env.AGENTX_MCP_TOOLS ?? "").split(",").map((t) => t.trim()).filter(Boolean))
  if (!wanted.size) return offered
  const kept = offered.filter((t) => wanted.has(t.name))
  return kept.length ? kept : offered
}

/** `tools` with the ones named in AGENTX_MCP_START_TOOLS marked to load at
 *  the start (#3881). Claude Code puts a marked tool's full description in
 *  the first turn instead of leaving it to ToolSearch; other clients ignore
 *  the mark. Unset: no tool is marked. */
export function withStartTools<T extends { name: string }>(tools: readonly T[], env: NodeJS.ProcessEnv = callerEnv()): Array<T & { _meta?: Record<string, unknown> }> {
  const atStart = new Set((env.AGENTX_MCP_START_TOOLS ?? "").split(",").map((t) => t.trim()).filter(Boolean))
  return tools.map((t) => atStart.has(t.name) ? { ...t, _meta: { "anthropic/alwaysLoad": true } } : t)
}

/** Every tool in a set (#794). Unlike AGENTX_MCP_TOOLS, a set is a
 *  boundary: a call to a tool outside it is refused, not only unlisted. */
export function toolSetTools(toolSet: McpToolSet): typeof TOOLS {
  if (toolSet === "full") return TOOLS
  const allowed = new Set(READ_TOOL_NAMES)
  return TOOLS.filter((t) => allowed.has(t.name))
}

export function toolInSet(name: string, toolSet: McpToolSet = currentToolSet()): boolean {
  return toolSet === "full" || READ_TOOL_NAMES.includes(name)
}

function send(message: JsonRpcResponse | JsonRpcNotification): void {
  const caller = currentCaller()
  if (caller) return caller.send(message)
  // MCP stdio: newline-delimited JSON. Modern MCP clients (Claude Code,
  // Cursor, Windsurf) all expect this. Content-Length framing is LSP-era
  // and no observed client requires it; if one does, they can parse the
  // trailing newline harmlessly.
  process.stdout.write(JSON.stringify(message) + "\n")
}

async function handleMessage(
  msg: JsonRpcRequest,
  log: (...args: unknown[]) => void
): Promise<void> {
  const { method, id, params } = msg

  log(`Received: ${method}`)

  switch (method) {
    case "initialize": {
      send({
        jsonrpc: "2.0",
        id,
        result: {
          protocolVersion: negotiateProtocolVersion((params as any)?.protocolVersion),
          capabilities: CAPABILITIES,
          serverInfo: SERVER_INFO,
        },
      })
      break
    }

    case "notifications/initialized": {
      log("Client initialized.")
      break
    }

    case "tools/list": {
      send({
        jsonrpc: "2.0",
        id,
        result: { tools: withStartTools(listedTools()) },
      })
      break
    }

    case "tools/call": {
      const toolName = (params as any)?.name as string
      const toolArgs = ((params as any)?.arguments || {}) as Record<string, unknown>

      try {
        if (!toolInSet(toolName)) {
          throw new Error(`${toolName} is not in the "${currentToolSet()}" tool set. Restart the server with --tools full to use it.`)
        }
        const result = await handleToolCall(toolName, toolArgs)
        send({
          jsonrpc: "2.0",
          id,
          result,
        })
      } catch (error: any) {
        send({
          jsonrpc: "2.0",
          id,
          result: {
            content: [{ type: "text", text: `Error: ${error.message}` }],
            isError: true,
          },
        })
      }
      break
    }

    case "ping": {
      send({ jsonrpc: "2.0", id, result: {} })
      break
    }

    default: {
      if (id !== undefined) {
        send({
          jsonrpc: "2.0",
          id,
          error: { code: -32601, message: `Method not found: ${method}` },
        })
      }
    }
  }
}

/** agentx_camera_hands: read a hand on the device, a fair round in three calls (#3458). */
async function cameraHands(args: any): Promise<string> {
  const url = `${daemonUrl()}/camera/hands`
  const err = async (res: Response) => ((await res.json().catch(() => ({}))) as any)?.error || `HTTP ${res.status}`
  if (args.action === "close") {
    const res = await daemonFetch(url, { method: "DELETE", headers: { ...callerHeaders(callerEnv()) } })
    if (!res.ok) return `Not closed: ${await err(res)}`
    return ((await res.json()) as any).stopped ? "The camera is off." : "The camera was not on."
  }
  if (!["open", "commit", "read"].includes(args.action)) return "Not done: action must be open, commit, read or close."
  const res = await daemonFetch(url, {
    method: "POST", headers: { "Content-Type": "application/json", ...callerHeaders(callerEnv()) },
    body: JSON.stringify({ action: args.action, move: args.move, goAgoMs: args.goAgoMs, seconds: args.seconds }),
  })
  if (!res.ok) return `Not done: ${await err(res)}`
  const d = (await res.json()) as any
  if (args.action === "open") return `The camera is on until ${new Date(d.session.endsAt).toLocaleTimeString()} (then it stops by itself). Fix your move with commit before the go.`
  if (args.action === "commit") return `Your move is fixed: ${d.agentMove}, at ${new Date(d.committedAt).toLocaleTimeString()}. Now the owner can say go; then call read.`
  const r = d.round
  const hand = r.hand.move === "unsure"
    ? `the hand was not clear (${r.hand.reason ?? `${r.hand.fingers} finger(s) seen, confidence ${r.hand.confidence}`}): say it was unsure, do not guess`
    : `their hand read as ${r.hand.move} (${r.hand.fingers} finger(s), confidence ${r.hand.confidence})`
  const says = { "agent-wins": "You win.", "person-wins": "They win.", draw: "A draw.", unsure: "No result." }[r.outcome as string]
  return `You played ${r.agentMove}, fixed at ${new Date(r.committedAt).toLocaleTimeString()}, before the go at ${new Date(r.goAt).toLocaleTimeString()}; ${hand}. ${says} No picture was sent to you.`
}

/** agentx_computer watch / unwatch / frames: the live stream of one app (#3458). */
async function screenWatch(args: any): Promise<string> {
  const base = `${daemonUrl()}/screen`
  const err = async (res: Response) => ((await res.json().catch(() => ({}))) as any)?.error || `HTTP ${res.status}`
  if (args.action === "watch") {
    if (!args.app) return "Not watching: say which app (app)."
    const res = await daemonFetch(`${base}/stream`, {
      method: "POST", headers: { "Content-Type": "application/json", ...callerHeaders(callerEnv()) },
      body: JSON.stringify({ app: args.app, seconds: args.seconds }),
    })
    if (!res.ok) return `Not watching: ${await err(res)}`
    const s = ((await res.json()) as any).stream
    return `Watching ${s.app} live at up to ${s.fps} frames a second, until ${new Date(s.endsAt).toLocaleTimeString()} (then it stops by itself). Read the newest changes with frames; stop with unwatch.`
  }
  if (args.action === "unwatch") {
    const res = await daemonFetch(`${base}/stream`, { method: "DELETE", headers: { ...callerHeaders(callerEnv()) } })
    if (!res.ok) return `Not stopped: ${await err(res)}`
    const d = (await res.json()) as any
    return d.stopped ? `Stopped watching ${d.stream.app}.` : "Nothing was being watched."
  }
  const seconds = Number(args.seconds) > 0 ? Number(args.seconds) : 3
  const res = await daemonFetch(`${base}/recent?seconds=${seconds}`, { headers: { ...callerHeaders(callerEnv()) } })
  if (!res.ok) return `No frames: ${await err(res)}`
  const d = (await res.json()) as any
  if (!d.frames?.length) return "No frames yet."
  const lines = d.frames.map((f: any) => {
    const part = f.area && f.full && (f.area.w < f.full.w || f.area.h < f.full.h)
      ? `, only the changed area at x ${f.area.x}, y ${f.area.y} of the ${f.full.w}x${f.full.h} frame` : ""
    return `${f.path} (${f.width}x${f.height}${part}, ${f.ageMs} ms ago)`
  })
  const what = d.stream ? `${d.stream.app}, live` : "the screen buffer"
  const how = d.stream ? " The first is the whole picture; each later one shows only what changed since the one before." : ""
  return `${d.frames.length} changed frame(s) of ${what}, oldest first; the last is what shows now.${how} Open them with your Read tool:\n${lines.join("\n")}`
}
