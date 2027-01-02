import { z } from "zod"
import { cronValueSchema } from "@/crons/value-line"
import { parseNumberInput } from "@/numbers/input"
import { parseFunnel } from "@/numbers/funnel"
import { GOAL_ID_MAX } from "@/requests/goals"
import { readFileSync, existsSync } from "fs"
import { resolve } from "path"
import { businessConfigSchema } from "@/business/config"
import { boardsConfigSchema, dashboardConfigSchema } from "@/boards/config"
import { monthlyBudgetSchema } from "@/agents/budget-schema"
import { CACHE_TTL_MINUTES } from "@/agents/prompt-cache"
import { autonomyLevelSchema } from "@/guard/autonomy"
import { sshServerSchema } from "@/agents/ssh-run"
import { agyModelProblem } from "@/agents/antigravity-guard"
import { DEFAULT_HOTKEYS, hotkeyError } from "@/voice/hotkey"
import { DEFAULT_PALETTE, ORB_PALETTE_IDS, VOICE_ANIMATIONS, VOICE_LOOKS, VOICE_READY_SOUNDS } from "@/voice/orb-palettes"
import { LIVE_ENGINES, PHONE_VOICE_MODES, QWEN_LIVE_DEFAULT_MODEL, QWEN_LIVE_KEY_ENV, QWEN_LIVE_REGIONS } from "@/voice/live-settings"
import { DEFAULT_END_MS, TURN_PAUSE_MAX_MS, TURN_PAUSE_MIN_MS } from "@/voice/live/endpointer"
import { VOICE_KEY_ENVS, VOICE_PROVIDER_IDS, type VoiceProviderId } from "@/voice/providers/ids"
import { SPOKEN_MAX_CHARS } from "@/voice/speakable"
import { LANGUAGE_ENGINES } from "@/voice/stt-by-language"
import { TALK_EFFORTS } from "@/voice/talk-model"
import { NOISE_MARKERS } from "@/voice/noise"
import { FLOOR_DEFAULTS } from "@/voice/floor"
import { whatsappTriageSchema } from "@/whatsapp-triage/config"
import { peopleProblem } from "@/people/people"
import { unknownAgentxTools } from "@/mcp/tool-names"
import { isPhoneLink } from "@/notify/phone-link"
import { situationsConfigSchema } from "@/situations/config"
import { sensorProblems, sensorsConfigSchema } from "@/sensors/config"
import { allowedHostJobsSchema } from "@/crons/host-jobs"
import { neverMatches } from "@/publish-stop/command"
import { machineTimeZone } from "@/utils/time-zone"
import { parseDotEnv } from "@/utils/workspace-env"

/** Keys this process took from .env, with the value it took (#2487 C1). */
const fromDotEnv = new Map<string, string>()

/** Load .env into process.env. A key the shell set wins. A key that came
 *  from .env earlier takes the file's new value when it changed, so a token
 *  replaced in Settings (or by hand) works at the next reload (#2487 C1).
 *  The daemon and the dashboard must load .env with this and nothing else:
 *  a key another loader took looks set by the shell, and a replaced one
 *  would never be used (#3962). */
export function loadDotEnv(dir: string, env: NodeJS.ProcessEnv = process.env): void {
  const envPath = resolve(dir, ".env")
  if (!existsSync(envPath)) return

  const done = new Set<string>()
  for (const [key, value] of parseDotEnv(readFileSync(envPath, "utf-8"))) {
    // Written twice: the first line with a value counts.
    if (done.has(key)) continue
    if (value) done.add(key)
    const ours = fromDotEnv.get(key)
    if (!env[key] || (ours !== undefined && env[key] === ours)) {
      env[key] = value
      fromDotEnv.set(key, value)
    }
  }
}

/** True when a variable was set where AgentX is started, not by .env: that
 *  value wins, so one saved to .env would change nothing. Also when both
 *  hold the same value today. Only right in a process that loaded .env with
 *  loadDotEnv. */
export function setOutsideDotEnv(key: string, env: NodeJS.ProcessEnv = process.env): boolean {
  return !!env[key] && env[key] !== fromDotEnv.get(key)
}

/** Use a value just written to .env in this process too, as loadDotEnv would.
 *  A key set where AgentX is started stays marked as such. */
export function useDotEnvValue(key: string, value: string, env: NodeJS.ProcessEnv = process.env): void {
  if (!setOutsideDotEnv(key, env)) fromDotEnv.set(key, value)
  env[key] = value
}

/** The environment for a daemon or dashboard this process starts: without the
 *  keys it took from .env. The child loads .env itself; an inherited key would
 *  look set by the shell there, and a replaced one would never be used (#3962). */
export function envWithoutDotEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([key, value]) => !value || fromDotEnv.get(key) !== value))
}

// --- Daemon configuration schema & loader ---

/** A list of agentx MCP tool names (session.lean.agentxTools,
 *  session.agentxToolsAtStart). An unknown
 *  name is an error, not ignored: a misspelt `agentx_channel_reply` would
 *  otherwise leave a lean GitHub session with no way to reply. */
const agentxToolListSchema = z.array(z.string().min(1)).superRefine((list, ctx) => {
  const unknown = unknownAgentxTools(list)
  if (unknown.length) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: `not an agentx tool: ${unknown.join(", ")}. Use the names the agentx server lists, without "mcp__agentx__".`,
    })
  }
})

const providerConfigSchema = z.object({
  apiKey: z.string().optional(),
  defaultModel: z.string().optional(),
  baseUrl: z.string().optional(),
  /** Toggle thinking-mode output on backends that support it (DeepSeek
   *  V4 `reasoning_content`). When `true` (the DeepSeek default), the
   *  agent streams its reasoning live in the dashboard task modal and
   *  the agentic round-trip echoes it back on the next iteration. Set
   *  to `false` to disable for cost/latency-sensitive agents. Ignored
   *  on backends that don't speak the thinking-mode protocol. */
  thinking: z.boolean().optional(),
})

/** The only tools of an MCP server an agent may use (#1698). Exact names
 *  as the server lists them, `*` as a wildcard. Left out, every tool is
 *  allowed; an empty list allows none. */
/** Percent of a plan window (0-100) past which a run class is held (#2161). */
const planThresholdsSchema = z.object({
  fiveHour: z.number().min(0).max(100).optional(),
  weekly: z.number().min(0).max(100).optional(),
}).strict()

const mcpAllowToolsSchema = z.array(z.string().min(1)).optional()

const mcpStdioServerSchema = z.object({
  type: z.literal("stdio").optional(),
  command: z.string(),
  args: z.array(z.string()).default([]),
  env: z.record(z.string(), z.string()).optional(),
  allowTools: mcpAllowToolsSchema,
  /** Listed tools that only read though their names do not say so; they
   *  skip the write confirmation card (#1736). */
  readTools: mcpAllowToolsSchema,
})

const mcpHttpServerSchema = z.object({
  type: z.literal("http"),
  url: z.string().url(),
  headers: z.record(z.string(), z.string()).optional(),
  /** Header name -> NAME of an environment variable holding its value
   *  (#1698). Read at connect time; written to .mcp.json only as a
   *  `${NAME}` placeholder, never as the secret. */
  headersEnv: z
    .record(z.string(), z.string().regex(/^[A-Z_][A-Z0-9_]*$/, "use an uppercase environment variable name, such as CONNECTOR_API_KEY"))
    .optional(),
  allowTools: mcpAllowToolsSchema,
  /** Listed tools that only read though their names do not say so; they
   *  skip the write confirmation card (#1736). */
  readTools: mcpAllowToolsSchema,
})

// HTTP variant first so a record with `type: "http"` matches the HTTP
// shape; stdio is the default fallback when `type` is absent (keeps the
// original `{ command, args, env }` configs valid without a migration).
const mcpServerSchema = z.union([mcpHttpServerSchema, mcpStdioServerSchema])

/**
 * Per-agent integration registration. Declares which third-party services
 * an agent has credentials for — e.g. "@cx-bot has a Telegram bot token,
 * a HubSpot private app token, and a Gmail account". The actual secret is
 * NEVER stored in agentx.json: only an env-var reference (`tokenEnv`) or a
 * keyring directive. Skills, channel adapters, and the action layer read
 * from this registry to discover what an agent can use.
 *
 * The `kind` field is open-string (well-known values listed below in
 * INTEGRATION_KINDS) so new services can be declared without a schema
 * bump. Doctor warns on unknown kinds.
 */
const integrationCredentialsSchema = z.object({
  /** Env var holding the secret. Uppercase identifier; daemon resolves at use-time. */
  tokenEnv: z.string().regex(/^[A-Z][A-Z0-9_]*$/).optional(),
  /** Alternate env-var keys for credential schemes that need >1 secret
   *  (e.g. HubSpot private app + portal id, OAuth refresh tokens). */
  privateAppTokenEnv: z.string().regex(/^[A-Z][A-Z0-9_]*$/).optional(),
  apiKeyEnv: z.string().regex(/^[A-Z][A-Z0-9_]*$/).optional(),
  refreshTokenEnv: z.string().regex(/^[A-Z][A-Z0-9_]*$/).optional(),
  clientIdEnv: z.string().regex(/^[A-Z][A-Z0-9_]*$/).optional(),
  clientSecretEnv: z.string().regex(/^[A-Z][A-Z0-9_]*$/).optional(),
  /** OS keyring directive — credential lives in macOS Keychain / Linux
   *  Secret Service / Windows Credential Manager. The skill that reads
   *  this integration is responsible for resolving the keyring entry
   *  (typically keyed by agentId+kind). */
  auth: z.literal("keyring").optional(),
  /** File-based session directory (WhatsApp, Telegram MTProto, etc.). */
  sessionDir: z.string().optional(),
}).strict()

const integrationSchema = z.object({
  /** Service identifier — open string, well-known values in INTEGRATION_KINDS. */
  kind: z.string().min(1),
  /** Human-readable label (e.g. "@cx_bot", "Acme CRM", "alex@example.com"). Unique per (agent, kind). */
  label: z.string().min(1),
  credentials: integrationCredentialsSchema.default({}),
  /** Non-secret metadata — username, email, host URL, portal id, JID, etc.
   *  Visible in the dashboard and to skills. */
  metadata: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])).default({}),
  /** Operator-set toggle without removing the entry. */
  enabled: z.boolean().default(true),
})

export type Integration = z.infer<typeof integrationSchema>

/**
 * Canonical kind list — for autocomplete + doctor validation. Open string
 * schema so new services drop in without a bump; doctor warns when a kind
 * is outside this list.
 */
export const INTEGRATION_KINDS = [
  // Inbound channels
  "telegram-bot",
  "whatsapp",
  // Code platforms (user-scoped tokens, not channel routing)
  "gitlab-user",
  "github-user",
  // Email
  "gmail",
  "hotmail",
  "smtp",
  // CRM / ERP
  "hubspot",
  "salesforce",
  "pipedrive",
  "odoo",
  // Project management
  "trello",
  "linear",
  "asana",
  "jira",
  "notion",
  // Payments
  "stripe",
  // Observability / hosting
  "sentry",
  "vercel",
  // Voice / SMS
  "twilio",
  // Social posting (content team: approved drafts post here)
  "linkedin",
  "x",
  // Catch-all
  "custom",
] as const

const voiceProviderSchema = z.enum(["system", "elevenlabs"])

/** One voice job's pick (#2859): a provider, and its model and voice by id. */
const voiceJobSchema = z.object({
  provider: z.enum(VOICE_PROVIDER_IDS),
  model: z.string().trim().min(1).max(120).optional(),
  voice: z.string().trim().min(1).max(120).optional(),
}).strict()

/** A macOS voice: a name ("Daniel", "Ava (Premium)") or identifier;
 *  "system" for the OS default voice (the only way to get a Siri voice);
 *  or one per language, picked by the language of each line:
 *  { "en": "Samantha", "fr": "Thomas", "ar": "Majed" }. */
const systemVoiceSchema = z.union([z.string(), z.record(z.string(), z.string())])

/** Notes that the owner wrote voice.live.turnPauseMs: after the parse a
 *  value they chose and the default look the same. */
const markTurnPauseSet = (live: unknown): unknown =>
  live && typeof live === "object" && (live as { turnPauseMs?: unknown }).turnPauseMs !== undefined ? { ...live, turnPauseSet: true } : live

/** A keyboard shortcut for AgentX Voice, e.g. "opt+space" or
 *  "ctrl+opt+1". See src/voice/hotkey.ts. */
const hotkeySchema = z.string().superRefine((s, ctx) => {
  const error = hotkeyError(s)
  if (error) ctx.addIssue({ code: z.ZodIssueCode.custom, message: `shortcut ${error}` })
})

const voiceSchema = z.object({
  /** Overrides the global voice.provider for this agent. */
  provider: voiceProviderSchema.optional(),
  /** See systemVoiceSchema. Unset: one is assigned, of the agent's
   *  gender when set, different from every other agent's. */
  system: systemVoiceSchema.optional(),
  /** Voices to try, in order, when `system` names one that is not
   *  installed (e.g. ["Ava (Premium)", "Allison"]). Unset, or none
   *  installed: the best installed voice of its language and gender. */
  fallbacks: z.array(z.string().min(1)).optional(),
  elevenlabsVoiceId: z.string().optional(),
  gender: z.enum(["female", "male", "neutral"]).optional(),
  /** The Qwen Live voice of this agent in a live talk (#2796), e.g.
   *  "daniel", "eric_v3.1", "hannah". Unset: a man's voice, or a woman's
   *  when gender is female. Qwen's error lists the voices it accepts. */
  qwen: z.string().min(1).optional(),
  /** A few words on manner, e.g. "warm, upbeat, a little playful". */
  style: z.string().optional(),
  /** The one-line self-introduction used on first contact. */
  intro: z.string().optional(),
  /** Speak short updates from this agent's real tool steps while it
   *  works: "on" for everything but cron, "all" to include cron. */
  narrate: z.enum(["off", "on", "all"]).optional(),
  /** Speaking speed, 1 = normal. System voices: 175 words a minute times
   *  this. ElevenLabs accepts 0.7 to 1.2 and is held to that range. */
  rate: z.number().min(0.75).max(1.5).optional(),
  /** Place in the speaking queue: "high" lines go ahead of waiting
   *  "normal" ones, "low" lines after them. Unset: normal. */
  priority: z.enum(["high", "normal", "low"]).optional(),
  /** AgentX Voice: hold this shortcut and speak to ask this agent, without
   *  changing the agent picked in the menu. */
  hotkey: hotkeySchema.optional(),
})

/** One event subscription (src/events/subscriptions.ts). An envelope
 *  matches when its kind or type is in `kinds` and every other set filter
 *  agrees. Every subscription is readable with `agentx_events`; `digest`
 *  also briefs a fresh session, `notice` puts the event at the head of the
 *  agent's next run (a run of its own only when the event is urgent,
 *  #2654) and `wake` also starts a turn. */
export const eventSubscriptionSchema = z.object({
  /** Envelope `kind` ("agent", "run") or `type` ("task:completed"); "*" matches all. */
  kinds: z.array(z.string().min(1)).min(1),
  /** Only events published for these agent ids. */
  agents: z.array(z.string().min(1)).optional(),
  /** Only events published by these nodes (`node.name`). */
  nodes: z.array(z.string().min(1)).optional(),
  /** Only events whose summary contains this text (case-insensitive). */
  match: z.string().min(1).optional(),
  /** Only events whose `ref` is one of these, compared exactly after
   *  trimming, lower-casing and dropping a trailing slash (#3194 B4):
   *  `group/project#12`, a hand-off id, a job id. */
  refs: z.array(z.string().min(1)).optional(),
  delivery: z.enum(["pull", "digest", "notice", "wake"]).default("pull"),
  /** wake, and notice on an urgent event: no wake when the agent was
   *  already woken this many times in the past hour. Unset: 4, or 2 for
   *  an event from a peer (events/wake.ts, #1062 Event E). */
  maxPerHour: z.number().int().min(1).max(60).optional(),
  /** wake only: what to do next when this event arrives. Added to the
   *  woken turn's message after the event itself (#1284). */
  prompt: z.string().min(1).max(2000).optional(),
  /** wake only: drop the wake when its turn has not started this many
   *  minutes after the event, for example because the agent stayed busy
   *  (#1596). An event's own `expiresAt` applies too; the earlier wins. */
  maxDelayMin: z.number().int().min(1).max(1440).optional(),
})


export const agentConfigSchema = z.object({
  name: z.string(),
  workspace: z.string(),
  tier: z.enum(["claude-code", "codex-cli", "opencode", "antigravity-cli", "sdk", "orchestrator"]).default("claude-code"),
  provider: z.string().optional(),
  model: z.string().optional(),
  systemPrompt: z.string().optional(),
  mentions: z.array(z.string()).default([]),
  /** The team this agent was installed with (`agentx team add`, #1164).
   *  `agentx team list` groups agents by it and `agentx team export <name>`
   *  packs the agents that carry it. No effect on how the agent runs. */
  team: z.string().regex(/^[a-z0-9][a-z0-9-]*$/).optional(),
  /** Phase 5 — typed capabilities (drop-condition fallback). Free-form
   *  list of intent strings this agent is allowed to handle. When set,
   *  the org-chart `canHandle(agentId, project, intent)` check rejects
   *  dispatches with intents not in this list. When empty/unset
   *  (the default), the agent is permissive — handles any intent.
   *  Intent matching is exact-string for now; a glob/prefix layer can
   *  come later if it produces real rejections.
   *  Example: ["issue.opened", "issue.commented", "merge_request.opened"]
   *  Example: ["cron.fired", "message.received"]              */
  intents: z.array(z.string()).default([]),
  /** Phase 8 — capability-bounded security. Max distinct upstream
   *  agents in the delegation chain on the same (project, subject)
   *  before a dispatch to THIS agent is refused. The ledger itself
   *  provides the chain — `decideAndCommit` walks recent decisions on
   *  the subject and counts distinct agents. Default 5; set to 0 to
   *  disable for an agent that's always called as the bottom of a
   *  chain. The check prevents cascade loops where A → B → A → B → ...
   *  blows past sane chain depth. */
  maxDelegationDepth: z.number().int().min(0).max(50).default(5),
  /** What this agent can reach (#2467 item 4). A hand-off that asks for
   *  ssh to a host, or a merge on a repo (owner/repo), that a declared
   *  list does not hold is refused before it starts, and the caller is
   *  told which agent declares it. A list left out is not checked; "*"
   *  holds everything of its kind.
   *  Example: { hosts: ["web-1", "db.example.com"], merge: ["acme/app"] } */
  reach: z
    .object({
      hosts: z.array(z.string().min(1)).optional(),
      merge: z.array(z.string().min(1)).optional(),
    })
    .strict()
    .optional(),
  /** MCP servers this agent's Claude Code session should load. Synced
   *  to <workspace>/.mcp.json at boot and on config reload (agent-mcp.ts). Operator
   *  edits to .mcp.json are respected (see SyncResult.skipped-operator-owned). */
  mcp: z
    .record(z.string(), mcpServerSchema)
    .optional()
    .superRefine((servers, ctx) => {
      // The guard hook matches `mcp__<name>__…`; a name Claude Code would
      // write differently never matches, and its tools would run unchecked.
      for (const [name, server] of Object.entries(servers ?? {})) {
        if (server.allowTools && !/^[A-Za-z0-9_-]+$/.test(name)) {
          ctx.addIssue({ code: "custom", path: [name], message: "an MCP server with allowTools needs a name of letters, digits, _ or - only" })
        }
      }
    }),
  /** Enable CodeGraph (https://github.com/colbymchenry/codegraph) for this
   *  agent's claude-code or codex-cli workspace. When true, agentx (a) adds
   *  a codegraph MCP server to <workspace>/.mcp.json, (b) extends
   *  .claude/settings.json permissions.allow with the codegraph_* tools,
   *  (c) appends a CodeGraph instruction section to the managed CLAUDE.md,
   *  and (d) background-indexes the workspace at daemon boot if .codegraph/
   *  is missing. Off by default — flip on for coding agents (globex-v2-coder,
   *  initech-v2-coder, umbrella-coding, etc.) where token-volume on exploration
   *  loops is the bottleneck. */
  codegraph: z.boolean().default(false),
  /** Per-agent override for the global `session.contextStrategy`. Lets
   *  one agent run `planner` (smaller upfront context, more tool-driven
   *  exploration) while siblings stay on `layered`. Used for agents that
   *  consistently bloat their cache via large workspace reads. */
  contextStrategy: z.enum(["layered", "planner"]).optional(),
  /** When true, the registry resolves references-recipes for this agent's
   *  workspace and renders a deterministic [Verified References] block at
   *  priority 4.7. Off by default — flip on per agent (pm-initech, ops-agent,
   *  etc.) once a `references/` registry exists in the agent's workspace
   *  or repo root. See src/agents/references/. */
  contextReferences: z.boolean().default(false),
  /** Whether this agent may emit in-band `agentx:ui` rich-message directives
   *  (buttons/polls/media) on chat channels. Default true — set false to make
   *  the render layer strip any directive and send plain text only. */
  richMessages: z.boolean().default(true),
  /** Whether this agent's answers come with a visual when one helps (#3967).
   *  Left out, the top-level `visualAnswers` decides. */
  visualAnswers: z.boolean().optional(),
  /** The start prompt of a fresh Claude Code session. "full"
   *  (default) sends every instruction file, the MEMORY.md tail and the wiki
   *  catalog. "thin" sends each instruction section once, only the MEMORY.md
   *  lines that match the message (at most 6) and a one-line wiki note,
   *  without IDENTITY.md and USER.md (src/agents/thin-start.ts). Set per
   *  agent for a measured trial; the files on disk are not changed. */
  startPrompt: z.enum(["full", "thin"]).default("full"),
  /** #2891: the context size, in tokens, at which this agent's Claude Code
   *  sessions compact. Every call of a run re-reads the whole context, so a
   *  long run is cheaper when it compacts sooner. Unset: Claude Code's own
   *  window. Claude Code takes no value under 100000. */
  autoCompactWindow: z.number().int().min(100_000).max(1_000_000).optional(),
  /** Structured output format for JSON-only agents (`"json_object"`,
   *  `{ type: "json_object" }`, or `{ type: "json_schema", name, schema }`).
   *  When set, AgentX forwards `response_format` to OpenAI-compatible/DeepSeek
   *  providers and suppresses conversational rules, landscape, and tool wrappers. */
  responseFormat: z.union([
    z.literal("json_object"),
    z.object({ type: z.literal("json_object") }),
    z.object({
      type: z.literal("json_schema"),
      name: z.string().min(1),
      schema: z.record(z.string(), z.unknown()),
      strict: z.boolean().optional(),
    }),
  ]).optional(),
  /** Per-agent task rate limit overrides (`session.rateLimit` sets the
   *  default across agents: 30/min, 300/hour). Applies on save. */
  rateLimit: z.object({
    maxPerMinute: z.number().int().min(1).max(600).optional(),
    maxPerHour: z.number().int().min(1).max(10_000).optional(),
  }).optional(),
  maxConcurrent: z.number().default(1),
  /** Hard wall-clock cap on a single Claude Code invocation. Exceeding the
   *  cap sends SIGTERM (exit 143). Default 20 min — bump for devops/coder
   *  agents that do long investigations or multi-file refactors. */
  maxExecutionMinutes: z.number().int().min(1).max(240).default(20),
  /** Time a run may spend between taking a slot and starting its agent
   *  process (request gate, classifier, compaction, context planning, model
   *  routing, dispatch gates). Past it the run is aborted, its slot freed and
   *  its record marked `timeout` with the step it was stuck in. Applies to
   *  every run, whatever started it. */
  preSpawnTimeoutSec: z.number().int().min(10).max(3600).default(300),
  /** How long a daemon stop waits for this agent's runs before cutting
   *  them off, when that is longer than shutdown.drainTimeoutSeconds. For
   *  agents whose runs are long (renders, builds). */
  drainTimeoutSeconds: z.number().int().min(0).max(86_400).optional(),
  /** Wiki settings for this agent. `contribute` turns on its daily wiki
   *  contribution (#824): `agentx wiki contribute --all` reviews the
   *  agent's work since its last run and queues sourced patches for the
   *  daily merge. Off by default. `maxPatches` and `maxCostUsd` cap one
   *  run; `model` overrides the wiki-wide model. `absorb` leaves the
   *  agent out of the bulk absorb. */
  wiki: z.object({
    contribute: z.object({
      enabled: z.boolean().default(false),
      maxPatches: z.number().int().min(1).max(200).default(30),
      maxCostUsd: z.number().min(0).max(20).optional(),
      model: z.string().optional(),
    }).default({}),
    /** Whether `agentx wiki absorb` without `--agent` compiles this
     *  agent's raw entries (#850). On by default. Off, the agent is skipped
     *  and named; its raw entries are still captured, so absorb can resume
     *  later with nothing lost. `--agent <id>` still runs it. */
    absorb: z.object({
      enabled: z.boolean().default(true),
    }).default({}),
    /** Where this agent's notes are, for `wiki query` when
     *  `wiki.query.notes.enabled` (#862). Unset: the AgentX note store,
     *  `.agentx/agent-memory/<agent>/`. A relative path is read from the
     *  folder AgentX runs in. */
    notes: z.object({
      dir: z.string().min(1).optional(),
    }).default({}),
  }).optional(),
  permissionMode: z.string().default("default"),
  /** How this agent's `claude` CLI is billed (claude-code tier). Default
   *  "subscription": the shared OAuth login, ANTHROPIC_API_KEY stripped.
   *  "api": bill ANTHROPIC_API_KEY instead and drop the OAuth token, so
   *  e.g. benchmark agents never draw on the fleet's subscription quota.
   *  An "api" agent with no key fails its task rather than falling back. */
  billing: z.enum(["subscription", "api"]).default("subscription"),
  /** Run GitHub coding tasks as Claude cloud sessions (`claude --cloud`)
   *  instead of local runs (#622). Off by default. Needs
   *  `channels.github.cloudSessions: true` too. Only a task from the GitHub
   *  channel for an issue or pull request of a repository this node has a
   *  checkout of (the project rule's `runbook` path, or the agent's
   *  workspace) goes to the cloud; everything else runs locally. The result
   *  is a pull request, not a reply. A launch that fails falls back to a
   *  local run. See src/agents/cloud-sessions.ts. */
  cloudSessions: z.object({
    enabled: z.boolean().default(false),
    /** Launches per calendar day for this agent; 0 = no cap. */
    maxPerDay: z.number().int().min(0).default(0),
    /** Hours a launched session counts as open: no local run starts for
     *  its issue, and comments on the issue are forwarded to it. */
    openHours: z.number().min(1).max(168).default(24),
    /** Seconds `claude --cloud` may take to print the session id before
     *  the launch is given up and the task runs locally. */
    launchTimeoutSeconds: z.number().int().min(10).max(600).default(120),
  }).default({}),
  /** Run each local task for an issue (GitHub, GitLab, Linear, Jira) in a
   *  git worktree of its own, on the branch `agentx/issue-<n>` (#1292).
   *  Off by default: turn it on for coding agents (#2102 review B4). It
   *  applies only when a checkout is found: the project rule's `runbook`
   *  path or the agent's workspace, whose origin, for a forge issue, must
   *  be the issue's repository. An issue already in progress (a kept
   *  session, an open request) with no worktree yet stays in the checkout.
   *  Pull and merge request tasks run on the change's source branch: in
   *  the folder that has it checked out (the checkout too), else in a new
   *  worktree; a fork's change, or one whose branch is unknown, runs in the
   *  checkout. A hand-off (a2a) whose named home is an issue runs in that
   *  issue's worktree too (#3260). See src/agents/task-worktrees.ts. */
  worktrees: z.object({
    enabled: z.boolean().default(false),
    /** Folder for the worktrees. Unset: `.agentx-worktrees/<checkout
     *  name>` beside the checkout. */
    root: z.string().min(1).optional(),
    /** A worktree no task used for this many days, with no uncommitted
     *  change, is removed. Its branch is kept. */
    maxAgeDays: z.number().min(1).max(365).default(14),
  }).default({}),
  /** A mesh peer that keeps a copy of each of this agent's chat sessions,
   *  its task worktree included, sent after every turn (#3261). On that
   *  peer, `agentx sessions take` runs a chat there when this node is
   *  asleep. Claude Code agents only. See src/agents/session-moves.ts. */
  stageSessionsTo: z.string().min(1).optional(),
  /** Improvement plan #3 — tool-use-required preset. When set,
   *  AgentX inspects the stream-json events from each task and
   *  fails the response with `tool_required_not_called: <name>`
   *  when none of the listed tool names was invoked. Catches the
   *  silent-degrade pattern observed when a model below the
   *  capability bar (e.g. Haiku on a Write-required prompt)
   *  produces a plausible-looking text response without ever
   *  calling the required tool. Caller can retry with a stronger
   *  model or sharpen the prompt.
   *
   *  Tool names match the canonical Claude Code names ("Write",
   *  "Edit", "Bash", "Read", …). Free-form so future tools work
   *  without a schema bump. Empty/unset means no enforcement
   *  (default — backward compatible). */
  toolUseRequired: z.array(z.string()).default([]),
  /** Monthly money budget for this agent (#1162). See monthlyBudgetSchema. */
  budget: monthlyBudgetSchema.optional(),
  /** Per-agent override for the channel-level `autoReplyLegacy` on
   *  gitlab/github. When set, it wins over `channels.<name>.autoReplyLegacy`
   *  for this agent's replies: `true` makes the daemon auto-post the agent's
   *  final text as a comment (right for coder agents that end their turn with
   *  a summary and don't call `agentx_channel_reply`); `false` suppresses it
   *  (right for chatty agents whose reasoning shouldn't land as a comment).
   *  Unset → fall back to the channel default. */
  gitlabAutoReply: z.boolean().optional(),
  /** Opt into process reuse for claude-code (stream-json) or codex-cli
   *  (app-server), or opencode (dedicated v2 server). Conversations have isolated processes. Unsupported Codex
   *  versions fall back to exec before submitting any turn. Other tiers
   *  ignore this flag. Codex loads the operator's Codex config, unlike exec's
   *  --ignore-user-config path: review additional MCP servers before enabling.
   *  Codex and OpenCode each use an 8-process cap and 5-minute idle eviction; processPool
   *  settings apply to Claude only. Default false for gradual rollout.
   *  A live talk with a claude-code agent reuses its process either way (#3410).
   *  See docs/architecture/persistent-codex-process.md and
   *  docs/architecture/persistent-claude-process.md and
   *  docs/architecture/persistent-opencode-process.md for details. */
  persistentProcess: z.boolean().default(false),
  queueMode: z.enum(["collect", "followup", "drop"]).default("collect"),
  heartbeat: z.object({
    enabled: z.boolean().default(false),
    intervalMinutes: z.number().default(30),
    prompt: z.string().default("Check inbox, pending tasks, and system health. Report anything that needs attention."),
    channel: z.string().default("heartbeat"),
  }).default({}),
  /** Reachability via the external public API.
   *   - "private" (default): this agent is daemon-internal + channel-bound only.
   *   - "public": external apps can POST /api/public/agents/<id>/messages
   *     with a scoped token (agent:<id> or agent:*). */
  access: z.enum(["private", "public"]).default("private"),
  /** Who may ask this agent for work (#2116). Unset: anyone, as before.
   *  Set: a person must be listed in `people` (by people[] id or name, or
   *  `*` for any listed person) and an agent caller in `agents` (a local
   *  agent id, or `*`). An unknown sender is refused; the owner and the
   *  agent's own schedules always pass. See people/people.ts askerRefusal. */
  askers: z.object({
    people: z.array(z.string().min(1)).default([]),
    agents: z.array(z.string().min(1)).default([]),
  }).optional(),
  /** Governance override for agent-facing management tools. An admin agent
   *  may pause, resume and request deletion of schedules created by other
   *  agents or by the operator. It never approves anything: approval of a
   *  create/delete request stays operator-only (`agentx schedule approve`). */
  admin: z.boolean().optional(),
  /** Events on the bus this agent wants to hear about (issue #165). */
  subscriptions: z.array(eventSubscriptionSchema).default([]),
  /** Per-agent third-party integrations registry. Declares which services
   *  this agent has credentials for (telegram-bot, hubspot, gitlab-user,
   *  gmail, etc.). Secrets stay in env vars / keyring; this block holds
   *  declarations + non-secret metadata only. Skills and channel adapters
   *  read from here to know what the agent can use. See INTEGRATION_KINDS. */
  integrations: z.array(integrationSchema).default([]),
  /** How this agent sounds when it speaks (voice widget, `agentx teach`).
   *  Every field is optional: no voice id falls back to the global
   *  AGENTX_VOICE_ID, no intro is derived from the system prompt. See
   *  src/voice/agent-voice.ts. */
  voice: voiceSchema.optional(),
  /** How this agent appears on screen: its own cursor, drawn by the Mac
   *  helper and click-through, never the person's real mouse. See
   *  src/voice/presence.ts. */
  presence: z.object({
    /** Cursor colour, as #RRGGBB. Default: derived from the agent id. */
    color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(),
    /** The voice orb's gradient, one of src/voice/orb-palettes.ts.
     *  Default: the palette nearest `color`. */
    palette: z.enum(ORB_PALETTE_IDS).optional(),
    /** One or two letters on the cursor. Default: from the name. */
    initial: z.string().max(2).optional(),
    /** Name shown under the cursor. Default: the agent's name. */
    label: z.string().optional(),
    /** May this agent click and type for the person (presence mode "act")?
     *  Off by default: without it, "act" becomes "teach". */
    allowActions: z.boolean().optional(),
  }).optional(),
})

const telegramAccountSchema = z.object({
  token: z.string(),
  agentBinding: z.string(),
  /** The bot's Telegram username, without "@" (#2667). Shown on the
   *  Channels row; the bot answers whatever Telegram says it is. */
  botUsername: z.string().optional(),
  /** Per-account sender allowlist. When set, OVERRIDES the global
   *  `policy.allowFrom`. Entries accept:
   *    - numeric user id  ("1816212449")         — matches sender (from.id)
   *    - numeric chat id  ("-1003861455814")     — matches chat (chat.id)
   *    - "@username"                             — matches sender username
   *    - "*"                                     — matches everyone (public bot)
   *  A message is dispatched iff at least one entry matches. */
  allowFrom: z.array(z.string()).optional(),
  /** When false, the daemon keeps the bot token registered so outbound
   *  `send()` / ring notifications work, but does NOT long-poll for inbound
   *  updates. Use this on nodes where the bound agent lives on a different
   *  daemon — otherwise two daemons race on the same `getUpdates` cursor and
   *  Telegram responds 409 Conflict on every poll.
   *  Defaults to true (poll) so existing single-node setups are unchanged. */
  pollInbound: z.boolean().default(true),
})

const mailServerSchema = z.object({
  host: z.string().min(1),
  port: z.number().int().min(1).max(65535),
  /** TLS from the first byte (993, 465). False: STARTTLS on 143 or 587. */
  secure: z.boolean().default(true),
  /** Login name. Default: the account's address. */
  user: z.string().optional(),
  /** Use `${ENV_VAR}`: the value stays in .env. */
  password: z.string().optional(),
})

/** One mailbox an agent answers (#1287). */
export const emailAccountSchema = z.object({
  /** The agent that answers mail sent to this address. */
  agent: z.string().min(1),
  /** The address customers write to; replies come from it. */
  address: z.string().email(),
  /** Display name on replies. Default: the agent's name. */
  name: z.string().optional(),
  imap: mailServerSchema.extend({ port: z.number().int().min(1).max(65535).default(993) }),
  /** Default: the IMAP login and password. */
  smtp: mailServerSchema.extend({ port: z.number().int().min(1).max(65535).default(465) }),
  mailbox: z.string().default("INBOX"),
  /** How often new mail is fetched. */
  pollSeconds: z.number().int().min(15).max(3600).default(60),
  /** Who may reach the agent: addresses, `@domain`, or `*`. Unset: nobody. */
  allowFrom: z.array(z.string()).optional(),
  /** `approve`: each reply waits in the Approvals inbox until you say yes.
   *  `auto`: replies are sent as soon as the agent writes them. */
  send: z.enum(["approve", "auto"]).default("approve"),
})

export type EmailAccountConfig = z.infer<typeof emailAccountSchema>

/** The one sender for mail AgentX itself sends, such as sign-in links (#1478).
 *  Not an agent's mailbox: it only sends. Any provider that takes SMTP. */
export const mailSenderSchema = z.object({
  kind: z.literal("smtp"),
  /** The address mail comes from, on the provider's sending domain. */
  from: z.string().email(),
  /** Display name. Default: "AgentX". */
  name: z.string().min(1).default("AgentX"),
  host: z.string().min(1),
  /** 587 with `secure: false` (STARTTLS), or 465 with `secure: true`. */
  port: z.number().int().min(1).max(65535).default(587),
  secure: z.boolean().default(false),
  /** `${ENV_VAR}` only: a literal value is refused when the config loads. */
  user: z.string().min(1),
  password: z.string().min(1),
})

export type MailSenderConfig = z.infer<typeof mailSenderSchema>

/** An agent watching the phone camera (#325 phase 2, src/camera/watch.ts). */
export const cameraBotSchema = z.object({
  /** Seconds between frames the agent gets by itself. 0: only when asked
   *  ("Look now" on the phone, or the agent's own `agentx camera look`).
   *  Each frame handed over by itself is a turn of the agent, so keep
   *  this high or off. */
  frameIntervalSeconds: z.number().int().min(0).max(3600).default(0),
  /** The agent's watch ends after this many minutes, whatever the phone does. */
  maxSessionMinutes: z.number().int().min(1).max(240).default(10),
  /** Frames are shrunk so their longer side is at most this many pixels
   *  before the agent sees them. */
  maxFrameEdge: z.number().int().min(160).max(3840).default(1024),
  /** Keep the frame files in the agent's workspace after the share ends.
   *  Off: every frame is deleted when the share ends. */
  keepFrames: z.boolean().default(false),
  /** "Keep watching" on the phone (#687): for a task that needs a stream
   *  ("watch while I do this"), the agent gets a frame every this many
   *  seconds, only while the owner has it on. */
  streamFrameSeconds: z.number().int().min(2).max(60).default(5),
  /** "Keep watching" stops by itself after this many seconds. */
  streamMaxSeconds: z.number().int().min(10).max(600).default(60),
}).default({})

export type CameraBotConfig = z.infer<typeof cameraBotSchema>

const channelsConfigSchema = z.object({
  telegram: z.object({
    enabled: z.boolean().default(false),
    accounts: z.record(z.string(), telegramAccountSchema).default({}),
    policy: z.object({
      dm: z.enum(["pair", "block"]).default("pair"),
      group: z.enum(["mention-required", "all"]).default("mention-required"),
      /** Global sender allowlist applied to every account that doesn't set
       *  its own `allowFrom`. When neither is configured, every incoming
       *  message is dropped — closed by default. Same entry forms as the
       *  per-account list (user id, chat id, @username, or "*" for everyone). */
      allowFrom: z.array(z.string()).optional(),
    }).default({}),
  }).default({}),
  whatsapp: z.object({
    enabled: z.boolean().default(false),
    sessionDir: z.string().default(".agentx/whatsapp-sessions"),
    defaultAgent: z.string().optional(),
    allowFrom: z.array(z.string()).optional(),
    /** Self-chat messages whose text starts with one of these (after leading
     *  spaces and direction marks) are dropped before any run, with one log
     *  line naming the message id. For pages that send to the owner's own
     *  number, e.g. sign-in codes. Empty: no change. */
    selfChatSkipPrefixes: z.array(z.string()).optional(),
    routes: z.array(z.object({
      contact: z.string().optional(),
      group: z.string().optional(),
      agent: z.string(),
    })).default([]),
    /** Data-source ingestion — turns WhatsApp from a messaging-only channel
     *  into a source that seeds the wiki with contact/group metadata (and
     *  optionally bounded message windows) per an explicit allowlist.
     *  Default-deny: `enabled: false` and empty allowlists mean nothing is
     *  ingested. See docs/reference/whatsapp-ingest.md for the full story. */
    ingest: z.object({
      enabled: z.boolean().default(false),
      /** `metadata-only` pulls contact/group info; `messages` additionally
       *  pulls the last `messageCap` messages per allowlisted chat. */
      mode: z.enum(["metadata-only", "messages"]).default("metadata-only"),
      /** Phone numbers or JIDs. Substring match, same semantics as allowFrom. */
      allowContacts: z.array(z.string()).default([]),
      allowGroups: z.array(z.string()).default([]),
      denyContacts: z.array(z.string()).default([]),
      denyGroups: z.array(z.string()).default([]),
      /** Per-chat cap when mode = "messages". Keeps the raw-entry size bounded. */
      messageCap: z.number().int().min(1).max(500).default(50),
      /** Max age (days) of messages to consider for the bounded window. */
      historyDays: z.number().int().min(1).max(365).default(30),
      /** Skip re-writing a contact entry unless this many days have passed
       *  OR the profile hash differs. Prevents churn on unchanged profiles. */
      contactRefreshDays: z.number().int().min(1).max(90).default(7),
      /** Safety rails on live Baileys reads — personal-account accounts
       *  can get throttled/banned under burst reads. */
      throttle: z.object({
        minMsBetweenCalls: z.number().int().min(100).default(1500),
        maxCallsPerMinute: z.number().int().min(1).default(20),
        maxChatsPerSweep: z.number().int().min(1).default(25),
      }).default({}),
      /** Purge absorbed raw entries older than this many days. `0` = never. */
      retentionDays: z.number().int().min(0).default(0),
    }).default({}),
  }).default({}),
  /** Slack (#2118): one bot per machine over Socket Mode. Tokens only as
   *  "${VAR}" with the value in .env (literalSecretProblems). */
  slack: z.object({
    enabled: z.boolean().default(false),
    botToken: z.string().optional(),
    appToken: z.string().optional(),
    /** The agent that answers when no `@agent` is named. */
    agentBinding: z.string().optional(),
    /** Slack user ids (U…), team ids (T…) or "*". Empty: every message is dropped. */
    allowFrom: z.array(z.string()).optional(),
    /** Only these channel ids. Empty: every channel the bot was invited to. */
    channels: z.array(z.string()).optional(),
    /** Take replies in a thread the bot is in without a new mention. */
    threadFollowUps: z.boolean().default(true),
  }).default({}),
  /** Email (#1287): IMAP in, SMTP out, one account per mailbox. */
  email: z.object({
    enabled: z.boolean().default(false),
    accounts: z.record(z.string().regex(/^[a-z0-9][a-z0-9_-]*$/i, "use letters, numbers, - and _"), emailAccountSchema).default({}),
  }).default({}),
  gitlab: z.object({
    enabled: z.boolean().default(false),
    webhookPort: z.number().default(18810),
    webhookSecret: z.string().optional(),
    host: z.string().default("https://gitlab.com"),
    token: z.string().optional(),
    /** Legacy auto-reply: when true (default), the router posts the agent's
     *  `response.content` as a comment automatically. When false, the agent
     *  must call the `channel.reply` action explicitly to reply — agent
     *  reasoning text is logged but not posted. Flip to false once the
     *  project's agents have migrated their gitlab skill to use channel.reply.
     *  Default true preserves today's behaviour for unmigrated projects. */
    autoReplyLegacy: z.boolean().default(true),
    /** Each agent run gets the agent's own GitLab token (agentMappings or
     *  integrations) in GITLAB_TOKEN, so glab and scripts in its shell
     *  write as that agent. False: runs keep the daemon's GITLAB_TOKEN. */
    ownTokenInAgentEnv: z.boolean().default(true),
    routes: z.array(z.object({
      project: z.string(),
      agent: z.string(),
    })).default([]),
    agentMappings: z.array(z.object({
      agentId: z.string(),
      gitlabUsernames: z.array(z.string()).default([]),
      keywords: z.array(z.string()).default([]),
      token: z.string().optional(),
      /** If set, the agent lives on a remote mesh peer (node id). Forces the
       *  username→agent map to resolve to this mapping even when a local
       *  agent's token resolves to the same GitLab user — prevents collisions
       *  like two agents both claiming @devops-acme. */
      node: z.string().optional(),
    })).default([]),
    /** Extra GitLab usernames each agent answers to, as prefixes. With
     *  ["team-"], an agent with no agentMappings row answers to @<id> and
     *  @team-<id>. Default: only @<id>. */
    agentUsernamePrefixes: z.array(z.string().min(1)).default([]),
    /** @mentions in agent-written notes (#3122 AC4): alias -> agent id or
     *  GitLab username. { "devops": "ops-agent" } turns "@devops" into
     *  the devops agent's real bot username. Agent ids become their bot
     *  username without an entry. */
    mentionAliases: z.record(z.string()).default({}),
    /** From Ready to live (#3122 AC3): an MR that leaves draft is handed
     *  to `reviewer`; the reviewer's PASS note hands it to `deployer`;
     *  it stays open on the reviewer's list until a note says it is live
     *  with the commit sha. No reviewer: off. `projects`: only these. */
    readyFlow: z.object({
      reviewer: z.string().optional(),
      deployer: z.string().optional(),
      projects: z.array(z.string()).default([]),
    }).default({}),
    /** An issue or MR carrying this label starts no run on any event or
     *  note, with or without a project rule. "" turns
     *  it off. */
    noWakeLabel: z.string().default("agent:no-wake"),
    /** The CI fix loop (#2102): red pipelines on an MR/PR wake the agent
     *  that owns it at most `fixAttempts` times in all (one wake per head
     *  commit; a green run resets), then one note asks a person to look.
     *  0 never wakes. The red runs of one commit within `holdSeconds` make
     *  one wake. */
    ci: z.object({
      fixAttempts: z.number().int().min(0).default(3),
      holdSeconds: z.number().min(0).max(3600).default(30),
    }).default({}),
  }).default({}),
  github: z.object({
    enabled: z.boolean().default(false),
    /** Legacy auto-reply — same semantics as gitlab.autoReplyLegacy.
     *  Defaults true; set false once agent skills use channel.reply. */
    autoReplyLegacy: z.boolean().default(true),
    /** Let agents whose `cloudSessions.enabled` is on send this channel's
     *  issue and pull request tasks to Claude cloud sessions (#622). Off by
     *  default: both this and the agent setting must be on. */
    cloudSessions: z.boolean().default(false),
    /** GitHub PAT or env var (${GITHUB_TOKEN}) for posting comments back. */
    token: z.string().optional(),
    /** Path to file containing the token (first line read at startup). */
    tokenFile: z.string().optional(),
    /** GitHub App ID (legacy issuer). */
    appId: z.number().optional(),
    /** GitHub App Client ID (preferred JWT issuer per GitHub's updated docs). */
    clientId: z.string().optional(),
    /** Path to the GitHub App private key PEM file. */
    privateKeyFile: z.string().optional(),
    /** Webhook secret for validating X-Hub-Signature-256. */
    webhookSecret: z.string().optional(),
    /** Repo → agent routing. Use "owner/repo" or "*" for default. */
    routes: z.array(z.object({
      repo: z.string(),
      agent: z.string(),
    })).default([]),
    /** Per-agent identity mappings (GitHub usernames, tokens, mesh nodes). */
    agentMappings: z.array(z.object({
      agentId: z.string(),
      githubUsernames: z.array(z.string()).default([]),
      token: z.string().optional(),
      tokenFile: z.string().optional(),
      node: z.string().optional(),
    })).default([]),
    // --- Which issue and pull request events start a run (#612) ---
    /** Issue actions that start a run. A project rule whose `actions`
     *  list is set replaces this list for its repository; a rule without
     *  one keeps it, so `closed` never starts a run unless asked for. */
    issueActions: z.array(z.string().min(1)).default(["opened", "reopened", "assigned"]),
    /** Pull request actions that start a run. Same precedence as issueActions. */
    pullRequestActions: z.array(z.string().min(1)).default(["opened", "reopened", "ready_for_review"]),
    /** A label, assignment, close or edit made by an account AgentX posts
     *  with (the App bot, a token owner, a mapped username, a mesh peer)
     *  does not start a run: the owner sweep's own `agent:<id>` label woke
     *  the agent it was filed for. Opened and reopened always count. */
    ignoreOwnChanges: z.boolean().default(true),
    /** Events on one issue or pull request within this many seconds become
     *  one run, carrying the latest state. The window restarts with each
     *  event. 0 starts a run per event. */
    debounceSeconds: z.number().min(0).max(3600).default(30),
    /** Adding this label to an issue or pull request starts a run, whoever
     *  adds it (#1719). A comment starts one only with an @-mention. */
    triggerLabel: z.string().min(1).default("agentx"),
    /** An issue or pull request carrying this label starts no run: not on
     *  opening, a label change or a comment, with or without a project
     *  rule. "" turns it off. */
    noWakeLabel: z.string().default("agent:no-wake"),
    /** The CI fix loop (#2102): red pipelines on an MR/PR wake the agent
     *  that owns it at most `fixAttempts` times in all (one wake per head
     *  commit; a green run resets), then one note asks a person to look.
     *  0 never wakes. The red runs of one commit within `holdSeconds` make
     *  one wake. */
    ci: z.object({
      fixAttempts: z.number().int().min(0).default(3),
      holdSeconds: z.number().min(0).max(3600).default(30),
      /** The green-PR review wait (#2227): an agent-owned PR all green with
       *  no review for `reviewWakeMinutes` wakes this agent; at
       *  `reviewOwnerMinutes` the PR's owner agent is told. Unset: off. */
      reviewer: z.string().min(1).optional(),
      reviewWakeMinutes: z.number().min(0).default(15),
      reviewOwnerMinutes: z.number().min(0).default(30),
    }).default({}),
  }).default({}),
  /** ntfy push notifications — outbound only. The operator-facing tap on
   *  the shoulder: cron failures, task errors, and anything an agent decides
   *  is worth interrupting a human for. `chatId` on an outgoing message is
   *  the topic; empty falls back to `topic` here. */
  ntfy: z.object({
    enabled: z.boolean().default(false),
    /** Self-hosted ntfy base URL. Defaults to the public server. */
    server: z.string().default("https://ntfy.sh"),
    /** Default topic. Treat it as a secret — on ntfy.sh, knowing the topic
     *  is the only thing needed to read or publish to it. */
    topic: z.string().optional(),
    /** Access token for protected topics. */
    token: z.string().optional(),
    /** 1 (min) .. 5 (max). ntfy's own default is 3. */
    defaultPriority: z.number().int().min(1).max(5).default(3),
    defaultTitle: z.string().optional(),
  }).default({}),
  /** Web Push to the phone app (/app) — outbound only. The node that hosts
   *  the app holds the subscriptions and sends; any other node sets
   *  `relayTo` and forwards over the mesh. `chatId` "default" means every
   *  subscribed phone, or a device id (tok_…) for one. */
  push: z.object({
    enabled: z.boolean().default(false),
    /** VAPID key pair written by `agentx app push-keys`. Relative paths
     *  resolve from the folder AgentX runs in (the one holding agentx.json). */
    keysFile: z.string().default(".agentx/push-keys.json"),
    /** Contact for the push services: `mailto:you@example.com` or an
     *  https:// URL. Required on the hosting node. */
    subject: z.string().regex(/^(mailto:|https:\/\/)/, "must start with mailto: or https://").optional(),
    /** Mesh peer (id or name) that hosts the phone app. Set it on every
     *  other node; leave it unset on the host. */
    relayTo: z.string().optional(),
    /** How long a push service keeps trying an offline phone. */
    ttlSeconds: z.number().int().min(0).max(2419200).default(86400),
    /** Recent pushes kept for the app's Alerts tab. */
    keepRecent: z.number().int().min(0).max(1000).default(50),
    /** Push-service hosts a phone may subscribe with (a host or any
     *  subdomain of it). The daemon POSTs to the stored address, so anything
     *  else is refused. Defaults cover Chrome/Android, Firefox, Safari/iOS
     *  and Edge. */
    allowedHosts: z.array(z.string().min(1)).default([
      "fcm.googleapis.com", "push.services.mozilla.com", "push.apple.com", "notify.windows.com",
    ]),
    /** FCM to the Android app (#2713): an agent's call wakes the app even
     *  when it and Chrome are closed. Sent next to the Web Push. Off unless
     *  `serviceAccountPath` names a Google service-account JSON file on this
     *  node (keep it mode 600, outside the repo). */
    fcm: z.object({
      serviceAccountPath: z.string().min(1).optional(),
      /** How long FCM keeps trying to deliver a ring; a later one never
       *  rings a call that is already over. Keep it near calls.ringSeconds. */
      ringTtlSeconds: z.number().int().min(10).max(600).default(60),
    }).default({}),
  }).default({}),
  webrtc: z.object({
    enabled: z.boolean().default(false),
    /** ICE STUN servers for NAT discovery. Default is Google's public STUN. */
    stunServers: z.array(z.string()).default(["stun:stun.l.google.com:19302"]),
    /** Optional TURN relays (required when both peers are behind symmetric NAT). */
    turnServers: z.array(z.object({
      urls: z.string(),
      username: z.string().optional(),
      credential: z.string().optional(),
    })).default([]),
    /** Peer names permitted to *initiate* a call into this daemon. Empty = allow all mesh peers. */
    allowedCallers: z.array(z.string()).default([]),
    /** Where to send "someone is calling" notifications when an inbound ring
     *  arrives. Each entry is delivered via the matching channel adapter —
     *  same plumbing as any other outbound message. Empty disables notifications. */
    ringNotify: z.array(z.object({
      channel: z.string(),
      chatId: z.string(),
      accountId: z.string().optional(),
    })).default([]),
    /** Base URL used when building the tap-to-join link in ring notifications.
     *  Defaults to `http://<node.bind>` — override when the daemon's public
     *  hostname differs (e.g. HTTPS-terminated tunnel, Tailscale MagicDNS). */
    callUrlBase: z.string().optional(),
    /** AI participant ("bot") joins calls when a browser opens with `?bot=<id>`.
     *  v1 is transcribe-only — bot consumes remote audio, transcribes via
     *  Whisper, posts chunks to the configured channel. No TTS-back. */
    bot: z.object({
      enabled: z.boolean().default(false),
      /** Default agent id used to attribute the transcript when the URL
       *  doesn't override via `?bot=<other-agent>`. */
      defaultAgentId: z.string().optional(),
      /** "auto" tries whisper.cpp, then OpenAI; explicit forces. A saved "mlx" (the Python Whisper, removed) is read as "cpp". */
      whisperBackend: z.enum(["auto", "cpp", "mlx", "openai"]).default("auto"),
      whisperModel: z.string().optional(),
      whisperLanguage: z.string().default("auto"),
      /** Not used any more (the Python Whisper was removed); kept so a saved config loads. */
      mlxBinary: z.string().optional(),
      /** Where to send each transcribed chunk. Same shape as ringNotify[]. */
      transcriptChannel: z.object({
        channel: z.string(),
        chatId: z.string(),
        accountId: z.string().optional(),
      }).optional(),
      /** Hard cap so a forgotten bot doesn't run forever. */
      maxCallMinutes: z.number().int().min(1).max(240).default(30),
    }).default({}),
    /** The phone app's Share camera (#325). The phone asks for this size and
     *  rate; the browser picks the nearest the camera supports. The share
     *  stops by itself after maxSeconds. */
    camera: z.object({
      width: z.number().int().min(160).max(3840).default(1280),
      height: z.number().int().min(120).max(2160).default(720),
      frameRate: z.number().int().min(1).max(60).default(15),
      maxSeconds: z.number().int().min(10).max(7200).default(600),
      /** Ask the watching agent by voice: hold or tap Talk (#687). Off: the
       *  phone shows the text box only. The microphone opens only while
       *  you talk and is never part of the share. */
      voiceInput: z.boolean().default(true),
      /** Say the watching agent's answers aloud on the phone, in the
       *  agent's voice or the phone's own. The owner can mute it there. */
      speakAnswers: z.boolean().default(true),
      /** An agent watching the phone camera. The bot keeps only the newest
       *  frame; the agent gets one when asked, and every
       *  frameIntervalSeconds when that is set. */
      bot: cameraBotSchema,
    }).default({}),
  }).default({}),
})

const cronJobSchema = z.object({
  enabled: z.boolean().default(true),
  /** Why the job runs and the number that proves it (#1183). Optional;
   *  shown as written on the Wall and Settings › Schedules. */
  value: cronValueSchema.optional(),
  /** The goal record it serves (#1568), by id. Once the goal is done or
   *  dropped the job stops running (its config is left as it is: the Wall
   *  asks whether to turn it off), and each run's prompt starts with the
   *  goal's current state instead of numbers written into the prompt. */
  goal: z.string().trim().min(1).max(GOAL_ID_MAX).regex(/^[a-z0-9][\w.:-]*$/i, "goal must be a goal id: letters, digits, dashes, dots or colons").optional(),
  schedule: z.string(),
  timezone: z.string().default("UTC"),
  agent: z.string(),
  prompt: z.string().default(""),
  /**
   * A shell command to run INSTEAD of dispatching the agent.
   *
   * Seven of this fleet's twenty-six crons were a single command wrapped
   * in an agent, and every one of them carried a paragraph like "Run this
   * EXACT command. Do NOT substitute, rewrite, shorten, or fall back to
   * alternative commands." That paragraph is a scar: it exists because
   * models kept substituting, and no amount of prompt severity makes a
   * language model a deterministic executor.
   *
   * Measured before this existed: ~$0.31 and ~24s per run to execute one
   * `node script.js` and repeat ten lines of its output — a 114k-token
   * context for a job with no judgement in it at all.
   *
   * When set, the scheduler runs the command directly. No model, no
   * tokens, no improvisation. `agent` is still required and is who gets
   * told when it fails.
   */
  command: z.string().optional(),
  /** A cheap check run before a prompt job wakes its agent (#2115). A
   *  `command` (run in the agent's workspace with its env, no shell) exits
   *  0 for "work to do" and 1 for "nothing to do"; a `url` answers 2xx
   *  with a body to run, 204 to skip. Any other answer, a timeout or an
   *  error runs the job anyway. It must be read-only: it decides whether to
   *  wake the agent and never does the job. See src/crons/precheck.ts. */
  precheck: z.object({
    command: z.string().trim().min(1).optional(),
    url: z.string().trim().regex(/^https?:\/\/\S+$/i, "precheck url must be an http(s) address").max(1000).optional(),
    timeoutSec: z.number().int().min(1).max(60).optional(),
    /** Let a `url` reach a private or loopback host, e.g. the daemon's own API. */
    allowPrivate: z.boolean().optional(),
  }).strict().refine((p) => Boolean(p.command) !== Boolean(p.url), {
    message: "precheck needs exactly one of command or url",
  }).optional(),
  timeout: z.number().default(600),
  model: z.string().optional(),
  /** Soft cap on output length. Claude Code CLI has no hard flag for this,
   *  but appending an instruction to the prompt is reliably honored. Use
   *  1500 for briefs, 500 for status pings, 300 for pure classifiers. */
  maxOutputTokens: z.number().int().min(50).max(8000).optional(),
  /** The task type of each run (`context.taskType`, #1049). */
  taskType: z.string().trim().min(1).max(64).optional(),
  /** The issue each run is about (`context.home`): a link or
   *  "group/project#12". A run on an issue placed on another machine runs
   *  there (#2104). */
  home: z.string().trim().min(1).max(300).optional(),
  /** How much this routine may do: `report` (read-only), `propose` (branch,
   *  commit, MR/draft; never merge/deploy/delete) or `act` (the agent's full
   *  permissions — the default). Enforced per run by the guard, not by the
   *  prompt; only the claude-code tier can enforce it, others refuse. */
  autonomy: autonomyLevelSchema.optional(),
  onError: z.union([
    z.enum(["log", "notify", "disable"]),
    z.array(z.enum(["log", "notify", "disable"])),
  ]).default("log").transform(v => Array.isArray(v) ? v : [v]),
  notify: z.object({
    channel: z.string(),
    chatId: z.string(),
    accountId: z.string().optional(),
  }).optional(),
  /** Whether each successful run's answer is sent to `notify` (failures
   *  are alerted there either way). Default on: a schedule with somewhere
   *  to report reports there, including the chat an agent's schedule was
   *  requested from (#738). `false` keeps `notify` for failure alerts only. */
  deliverResult: z.boolean().optional(),
  /** `exceptions`: the run decides whether there is anything to say. It is
   *  asked to answer exactly NOTHING_TO_REPORT when all is as expected, and
   *  such a quiet run sends nothing to `notify` (#1289). Failures are
   *  alerted either way. Unset or `always`: every answer is sent. */
  report: z.enum(["always", "exceptions"]).optional(),
  /** Check the answer before it is delivered: every line that states a
   *  fact must carry a source link, or the owner is told which do not
   *  (#1288). See src/sales/sources.ts. */
  requireSources: z.boolean().optional(),
  /** For a prompt that tells the agent to run a shell command: the agent
   *  is asked to end its answer with `EXIT=<code>`, and the run fails when
   *  that line is missing or not 0 (#1540). The agent run alone succeeds
   *  even when the command it ran failed. See src/crons/exit-check.ts. */
  expectExitZero: z.boolean().optional(),
  /** Minutes after the scheduled time in which a run held by a plan or
   *  usage limit, or by a full machine, is still retried once the hold
   *  ends (#2247). Unset: up to the next regular run. A run that cannot
   *  be retried in time is reported to the job's owner as missed.
   *  See src/crons/hold-retry.ts. */
  retryWindowMinutes: z.number().int().min(1).max(10_080).optional(),
  /** Secret that lets an external system fire this job now via
   *  `POST /routines/<id>/fire`. Reference an env var (`"${MY_TOKEN}"`);
   *  a job without one cannot be fired. See src/daemon/routine-fire.ts. */
  fireToken: z.string().optional(),
  /** One-time job (#2004): ISO time of its single run. The scheduler runs
   *  it then and switches it off (`enabled: false`). If the daemon was down
   *  at that time, it runs once when the daemon starts. `schedule` holds
   *  the same time as a cron, for display only. */
  runAt: z.string().refine((s) => !Number.isNaN(Date.parse(s)), { message: "runAt must be an ISO time" }).optional(),
  /** Recurring job (#863): ISO time after which it ends for good, the
   *  same way a retire does (`enabled: false` + `endedAt` + a ledger row). */
  until: z.string().refine((s) => !Number.isNaN(Date.parse(s)), { message: "until must be an ISO time" }).optional(),
  /** Set when the job was retired (retire, a drop answer, or `until`). A
   *  job with it never runs and is never switched back on (crons/retired.ts). */
  endedAt: z.string().optional(),
  /** The schedule the operator last approved (#863). A time change that
   *  fires more often than this over 31 days needs approval again. Unset:
   *  the current `schedule` counts as approved. */
  approvedSchedule: z.string().optional(),
  /** Agent id that created this job through the agent `schedule` tool.
   *  Absent for operator-created jobs. Drives the ownership rule: an agent
   *  manages only the routines it created, unless it is `admin`. */
  createdBy: z.string().optional(),
  /** Pending operator approval for an agent-requested change. While a
   *  `create` is pending the job never runs, whatever `enabled` says; a
   *  pending `delete` leaves the job as it was until approved. Cleared by
   *  `agentx schedule approve|reject <id>`. A pending `change` (#863) is a
   *  time that fires more often than `approvedSchedule`: the job keeps its
   *  current time until approved. */
  approval: z.object({
    action: z.enum(["create", "delete", "change"]),
    requestedBy: z.string(),
    requestedAt: z.string(),
    schedule: z.string().optional(),
    reason: z.string().optional(),
  }).optional(),
}).refine((j) => Boolean(j.command?.trim() || j.prompt?.trim()), {
  message: "a cron needs either a prompt (dispatch an agent) or a command (run it directly)",
}).refine((j) => !(j.command?.trim() && j.autonomy && j.autonomy !== "act"), {
  message: "autonomy applies to agent routines; a command cron runs no agent (remove autonomy or the command)",
}).refine((j) => !(j.command?.trim() && j.expectExitZero), {
  message: "expectExitZero applies to prompt crons; a command cron already fails on a non-zero exit (remove expectExitZero)",
}).refine((j) => !(j.command?.trim() && j.precheck), {
  message: "precheck applies to prompt crons; a command cron never wakes a model (remove precheck)",
})

/** Whether `expr` is a 5-field cron the scheduler can read: each field a
 *  `*`, a number or a range, with an optional `/step`, comma-separated,
 *  inside the field's bounds. */
export function isCronExpression(expr: string): boolean {
  const bounds: Array<[number, number]> = [[0, 59], [0, 23], [1, 31], [1, 12], [0, 6]]
  const fields = expr.trim().split(/\s+/)
  if (fields.length !== 5) return false
  return fields.every((field, i) => field.split(",").every((part) => {
    const m = /^(\*|(\d+)(?:-(\d+))?)(?:\/(\d+))?$/.exec(part)
    if (!m) return false
    const [min, max] = bounds[i]
    const a = m[2] === undefined ? min : Number(m[2])
    const b = m[3] === undefined ? a : Number(m[3])
    const step = m[4] === undefined ? 1 : Number(m[4])
    return a >= min && b <= max && a <= b && step >= 1
  }))
}

function isTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz })
    return true
  } catch {
    return false
  }
}

/** A repository a live read may name: `owner/name`, or a GitLab path. */
const wikiLiveRepoName = z.string().regex(/^(?!.*(?:^|\/)\.+(?:\/|$))[\w.-]+(\/[\w.-]+)+$/, "expected owner/name")
const wikiLiveRepoSchema = z.union([
  wikiLiveRepoName,
  z.object({
    repo: wikiLiveRepoName,
    /** What lives there, shown to the model so it names the right one. */
    about: z.string().max(200).optional(),
  }),
])
const wikiLiveTokenFields = {
  /** Name of the environment variable that holds the token. */
  tokenEnv: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/).optional(),
  /** File whose first line is the token. */
  tokenFile: z.string().optional(),
}
/** Where `wiki query` may read live state from (#855). Read-only: each
 *  read is one HTTP GET built by code (src/wiki/live-read.ts). */
const wikiLiveSourceSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("github"),
    apiUrl: z.string().url().default("https://api.github.com"),
    ...wikiLiveTokenFields,
    repos: z.array(wikiLiveRepoSchema).min(1),
  }),
  z.object({
    type: z.literal("gitlab"),
    /** The GitLab host. Unset: `channels.gitlab.host`. */
    url: z.string().url().optional(),
    ...wikiLiveTokenFields,
    repos: z.array(wikiLiveRepoSchema).min(1),
  }),
  z.object({
    type: z.literal("agentx"),
    /** The daemon to ask. Unset: this node. */
    url: z.string().url().optional(),
    /** Also ask each mesh peer the daemon lists. */
    peers: z.boolean().default(true),
  }),
])

/** Notes agents leave for the wiki observe/sweep run (#825, src/wiki/notes.ts).
 *  Off by default. Every node that should be able to post sets the same
 *  `inbox`; only the inbox agent's node lists `crons`. */
const wikiNotesSchema = z.object({
  enabled: z.boolean().default(false),
  /** Agent that runs the wiki observe/sweep schedule. Notes are addressed
   *  to it and kept on its node. */
  inbox: z.string().min(1).optional(),
  /** Schedule ids (keys of `crons`) that read the inbox when they start.
   *  Each must run as the inbox agent. Empty: notes are kept but no run
   *  reads them. */
  crons: z.array(z.string().min(1)).default([]),
  /** Agent whose `agentx wiki absorb` pass reads the inbox (#831). Absorb
   *  is one model call with no tools: it gets the notes in its prompt,
   *  answers each, and absorb applies the patches and records the
   *  outcome. Unset: absorb reads no notes. Must run on this node, the
   *  node that keeps the inbox. */
  absorbAgent: z.string().min(1).optional(),
  /** Most notes one run is given. The rest wait for the next run. */
  maxNotesPerRun: z.number().int().min(1).max(100).default(20),
  /** A note deferred this many times stops being offered (status
   *  `expired`), so notes nobody can check do not crowd out new ones. */
  maxDeferrals: z.number().int().min(1).max(20).default(3),
}).refine((n) => !n.enabled || Boolean(n.inbox), {
  message: "wikiNotes.enabled needs wikiNotes.inbox: the agent that runs the wiki observe/sweep schedule",
})

export type WikiNotesConfig = z.infer<typeof wikiNotesSchema>

const serviceSchema = z.object({
  name: z.string(),
  triggers: z.array(z.object({
    pattern: z.string(),
    channel: z.string().optional(),
  })),
  allowedContacts: z.array(z.string()).optional(),
  agent: z.string(),
  prompt: z.string(),
  schedule: z.string().optional(),
  timezone: z.string().default("UTC"),
  notify: z.object({
    channel: z.string(),
    chatId: z.string(),
    accountId: z.string().optional(),
  }).optional(),
})

const meshPeerSchema = z.object({
  url: z.string(),
  name: z.string(),
  token: z.string().optional(),
})

/** A named, operator-declared destination that remote mesh nodes may send
 *  to. Deliberately minimal: the published surface is the name and whether
 *  it accepts, so there is nothing here that could leak local state if it
 *  were echoed back. Which agent handles it stays private to this node. */
const meshInboxSchema = z.object({
  name: z.string(),
  agent: z.string(),
  enabled: z.boolean().default(true),
})

const meshConfigSchema = z.object({
  enabled: z.boolean().default(false),
  peers: z.array(meshPeerSchema).default([]),
  /** Empty by default — a node publishes no inboxes until an operator
   *  declares one, so this feature is opt-in per node. */
  inboxes: z.array(meshInboxSchema).default([]),
  discovery: z.enum(["static", "mdns"]).default("static"),
  healthCheck: z.object({
    interval: z.number().default(60),
    timeout: z.number().default(10),
  }).default({}),
  /** Peer event feed (#166): follow each healthy peer's /events and merge
   *  its own events into this node's bus. `skipTypes` are left out on the
   *  peer's side; per-step agent activity is too chatty to cross the mesh. */
  feed: z.object({
    enabled: z.boolean().default(true),
    skipTypes: z.array(z.string().min(1)).default(["task:step"]),
  }).default({}),
  /** Agent-to-agent delegation (#277), local or across peers. When a person
   *  started the conversation, a delegation returns at once and the answer
   *  comes back to the asking agent as a new turn in the same chat. */
  delegation: z.object({
    /** Off: every delegation waits for its answer, as before. */
    asyncWhenHuman: z.boolean().default(true),
    /** A delegation with no answer after this long is reported as timed out. */
    timeoutMinutes: z.number().int().min(1).max(240).default(30),
    /** A restart that stops the turn passing a delegation's answer on to
     *  the person (#846): run that turn once more after the next start,
     *  and if it fails again, tell the person and note the open request. */
    requeueRelayOnRestart: z.boolean().default(true),
    /** A hand-off to an agent on this machine that a restart stopped, or
     *  that was still out when the daemon started again (#2467), is sent
     *  to its callee once more after the restart instead of ending as an
     *  error or lost. Off: it ends as before. */
    resendAfterRestart: z.boolean().default(true),
    /** A hand-off to an agent on this machine whose run failed because
     *  the agent's plan is over its usage limit (#2467 item 2) stays open
     *  and is sent again after the limit resets (read from the limit
     *  message; 30 min when it gives no time), at most 3 times. The asking
     *  agent is told once. Off: it ends as an error, as before. */
    holdOnUsageLimit: z.boolean().default(true),
    /** The longest such a hand-off is held. A reset further away (a weekly
     *  limit) ends it as an error, as before. From 1 to 168. */
    limitHoldMaxHours: z.number().min(1).max(168).default(12),
    /** A hand-off to an agent on this machine whose every slot is busy
     *  (#3122) waits in the hand-off queue and is sent once the agent has
     *  a free slot, instead of ending as an error. Off: it ends as an
     *  error and is kept as a notice for the agent's next run, as before. */
    holdWhenBusy: z.boolean().default(true),
    /** A queued hand-off not started this many minutes after it was sent
     *  wakes the agent that sent it, once. From 5 to 1440. */
    busyDueMinutes: z.number().int().min(5).max(1440).default(60),
    /** The longest a hand-off waits in the queue; past it, it ends as an
     *  error. From 1 to 168. */
    busyHoldMaxHours: z.number().min(1).max(168).default(24),
    /** A hand-off that ended waiting (#3122 AC2) and is past its due time,
     *  or this many minutes after it ended when it named none, wakes the
     *  agent that waits on it; still waiting the same time after that, it
     *  wakes the agent that sent it. 0: off. From 0 to 1440. */
    waitingWakeMinutes: z.number().int().min(0).max(1440).default(60),
    /** A hand-off to an agent on this machine that asks for access the
     *  callee's `reach` does not declare (#2467 item 4): "refuse" answers
     *  409 with the agent to send it to instead; "warn" only logs it and
     *  counts a signal; "off" skips the check. */
    capabilityCheck: z.enum(["refuse", "warn", "off"]).default("refuse"),
    /** A /send/agent or /task request from this machine that names no
     *  sender (#2467 item 5): no `senderAgentId`, no `script`, and on /task
     *  no context channel or sender. "refuse" answers 400; "warn" lets it
     *  go, logs it and counts a `handoff_unnamed` signal; "off" skips the
     *  check. Requests from a mesh peer are not checked. */
    requireSender: z.enum(["refuse", "warn", "off"]).default("warn"),
    /** One owner per home (#2467 item 7): when more than this many agents
     *  acted on one issue or merge request in the last day (asked or were
     *  asked, the new hand-off included), the callee of a hand-off there
     *  is told the count and the home's one owner (the agent that took the
     *  most hand-offs on it), and the warning is logged once a day per
     *  home. 0: off. */
    homeAgentLimit: z.number().int().min(0).max(50).default(5),
    /** An agent's send_agent from a turn no person waits on (#1100): the
     *  answer, failure or timeout comes back as a turn in the asking
     *  agent's own chat, and a message the callee writes back to it lands
     *  there too. Off: such a send is queued and its answer only logged. */
    callbackSends: z.boolean().default(true),
    /** How long a finished delegation's answer waits for the other ones
     *  still running from the same chat, so the asking agent gets them in
     *  one turn instead of one turn each (#1749). 0: only answers that
     *  are already in are joined. */
    coalesceSeconds: z.number().int().min(0).max(3600).default(120),
    /** Topic sessions (#2010): a hand-off that names no home but whose
     *  message names exactly one issue or merge request continues the
     *  callee's last run on it, while that run's prompt cache is warm
     *  (session.resumeGate.cacheTtlMinutes). Off: only a "would continue"
     *  log line. Read at start: a change applies after a restart. */
    topicSessions: z.boolean().default(false),
    /** Hand-off budget for work no person started (#1756): agents that keep
     *  handing work to each other are told to finish it themselves or write
     *  to the owner once. Work a person started is never counted. 0: off. */
    agentChains: z.object({
      /** Hand-offs one agent may start in a rolling hour. */
      perAgentHour: z.number().int().min(0).max(1000).default(15),
      /** Hand-offs one chain (the same root) may make in a rolling day. */
      perChainDay: z.number().int().min(0).max(10000).default(40),
    }).default({}),
  }).default({}),
})

/** Intent Knowledge Graph — fixed-axis, LLM-proposed taxonomy used by the
 *  Intent layer in context.ts and (eventually) wiki retrieval. Off by default
 *  so existing installs see no change. */
const graphConfigSchema = z.object({
  enabled: z.boolean().default(false),
  /** Where the schema/nodes/classifications live. Relative to cwd. */
  baseDir: z.string().default(".agentx/graph"),
  /** Which agent makes LLM classification proposals. Falls back to
   *  `dashboard.draftAgent` at call sites if unset. */
  draftAgent: z.string().optional(),
  /** Agent used by `agentx graph review` to triage pending classifications.
   *  Should be an agent with the wiki skill so it can call `wiki query` for
   *  context before deciding approve/reject. Falls back to draftAgent. */
  reviewAgent: z.string().optional(),
  /** Structural auto-approval policy. Evaluated against each classification
   *  independently of `autoApproveConfidence`; either triggers approval.
   *    - "strict"        : never approve via structure — every classification
   *                        waits for human review
   *    - "extend-leaves" : auto-approve when the proposed path (a) reuses only
   *                        existing nodes, or (b) adds exactly one NEW node at
   *                        the deepest level. Structural changes (new mid-path
   *                        node, new root) still queue for review. Default.
   *    - "any"           : auto-approve every classification regardless of
   *                        structural change
   */
  autoApproveStructure: z.enum(["strict", "extend-leaves", "any"]).default("extend-leaves"),
  /** Minimum classifier confidence (0..1) to auto-approve. OR'd with the
   *  structural policy — either hitting the threshold lets the classification
   *  bypass the pending queue. 1.0 (default) disables this knob, so approval
   *  is driven by `autoApproveStructure` alone. Lower it to e.g. 0.7 if you
   *  also want high-confidence structural changes auto-approved. */
  autoApproveConfidence: z.number().min(0).max(1).default(1.0),
  /** Anthropic model id used for the direct classifier call (Phase 2 of
   *  classifier-retire). Default haiku — classification is metadata, not
   *  work, so we use the cheapest fast model. Override only if Haiku is
   *  rate-limited or you want to A/B test. */
  classifierModel: z.string().default("claude-haiku-4-5-20251001"),
  /** Weights for the wiki hybrid retrieval score. Path-ancestry match vs
   *  BM25 over article text. Sum need not be 1. */
  retrievalWeights: z.object({
    graph: z.number().min(0).default(0.6),
    bm25: z.number().min(0).default(0.4),
  }).default({}),
}).default({})

// --- Typed-decision seats (src/decisions) ---
//
// Everything here defaults off. A seat in "shadow" runs alongside the
// incumbent and only records; "active" lets its answer steer behaviour, and
// no seat should reach it before its calibration report says what threshold
// to use and what that threshold costs.
const decisionSeatSchema = z.object({
  /** off: the seat is unreachable. shadow: runs and records, incumbent stays
   *  authoritative. active: the answer is used. */
  mode: z.enum(["off", "shadow", "active"]).default("off"),
  /** Backend name from the decisions registry. Per-seat, so one seat can be
   *  graded against a different backend than another at the same time. */
  backend: z.string().optional(),
  /** Asked when `backend` fails or has no key, inside the same time limit.
   *  "none": nobody. Unset: nobody, except orb-side, whose two services
   *  stand in for each other. */
  second: z.string().optional(),
  model: z.string().optional(),
  /** Unset: 10 s (DEFAULT_SEAT_TIMEOUT_MS), except where a call site sets
   *  its own default, as request-gate and request-context do (3 s). Left
   *  without a schema default so those seats can tell a value the operator
   *  wrote from one nobody chose. */
  timeoutMs: z.number().int().min(100).optional(),
  /** Post-hoc temperature fitted on this seat's own labeled rows. 1 means
   *  "not calibrated yet", which is where every seat starts — see
   *  `agentx decisions calibrate`. */
  temperature: z.number().min(0.01).default(1),
  /** Fraction of would-be-skips to run anyway. Not a tuning knob: a skipped
   *  decision can never be graded, so without exploration an active seat's
   *  metrics are computed on the biased sample it selected for itself.
   *  Setting this to 0 in active mode means the calibration report stops
   *  being trustworthy the day you promote the seat. */
  explore: z.number().min(0).max(1).default(0.15),
  /** Fraction of turns that bypass the seat as a randomized control group.
   *  Unset lets the seat pick its own default; only seats that run an
   *  experiment read it (today: request-gate, default 0.1). */
  holdout: z.number().min(0).max(1).optional(),
}).default({})

const decisionsConfigSchema = z.object({
  enabled: z.boolean().default(false),
  dbPath: z.string().default(".agentx/decisions/decisions.sqlite"),
  /** State can contain message text. With this on, only the hash is kept,
   *  which costs the ability to replay a decision offline. */
  redactState: z.boolean().default(false),
  /** Keep the serialized state for this many rows per seat, then prune to
   *  hashes. Enough to replay and to grade an alternative backend on
   *  identical inputs, without growing without bound. */
  keepStateRows: z.number().int().min(0).default(2000),
  defaultBackend: z.string().default("local"),
  backends: z.object({
    local: z.object({
      provider: z.string().default("claude-code"),
      model: z.string().default("claude-haiku-4-5-20251001"),
      /** auto resolves to a forced tool where the provider guarantees one,
       *  and JSON-in-text otherwise (claude-code on OAuth cannot force a
       *  tool). Never resolves to logprobs: that costs one call per
       *  question, so it has to be asked for. */
      structureMode: z.enum(["auto", "tool", "text"]).default("auto"),
      normalizeProbabilities: z.boolean().default(true),
      nRetryMalformedStructure: z.number().int().min(0).max(3).default(1),
      maxStateChars: z.number().int().min(500).default(24_000),
    }).default({}),
    /** A simple-jev server (featherless-ai/simple-jev). Reads the model's
     *  next-token logits rather than asking it to write a probability, so
     *  the distribution is the model's posterior instead of a number it
     *  chose. Still not calibrated to correctness — that comes from
     *  `agentx decisions recalibrate`. */
    simpleJev: z.object({
      baseUrl: z.string().default("http://127.0.0.1:8000/v1"),
      model: z.string().optional(),
      apiKeyEnv: z.string().optional(),
      timeoutMs: z.number().int().min(100).default(30_000),
      maxStateChars: z.number().int().min(500).default(6_000),
      /** Their Choice takes 2-50 candidates, well under Jev's 255. */
      maxChoiceOptions: z.number().int().min(2).max(255).default(50),
    }).default({}),
    /** TypeSafe Jev through OpenRouter's alpha decisions endpoint.
     *  Verified live 2026-09-19 — resolves to typesafe/jev-1.13-20260917,
     *  provider "TypeSafe", ~0.5s round trip. The id is "jev-latest";
     *  the namespaced "typesafe/jev-latest" 400s, and neither appears in
     *  OpenRouter's public model list. Needs OPENROUTER_API_KEY. */
    jev: z.object({
      baseUrl: z.string().default("https://openrouter.ai/api/alpha"),
      path: z.string().default("/decisions"),
      model: z.string().default("jev-latest"),
      apiKeyEnv: z.string().default("OPENROUTER_API_KEY"),
      timeoutMs: z.number().int().min(100).default(30_000),
      maxStateChars: z.number().int().min(500).default(90_000),
      maxChoiceOptions: z.number().int().min(2).max(255).default(255),
    }).default({}),
    /** Jev direct from TypeSafe rather than through OpenRouter. Same
     *  contract, different billing and rate limits. Needs TYPESAFE_API_KEY. */
    typesafe: z.object({
      baseUrl: z.string().default("https://api.typesafe.ai/v1"),
      path: z.string().default("/systemone"),
      model: z.string().default("jev-latest"),
      apiKeyEnv: z.string().default("TYPESAFE_API_KEY"),
      timeoutMs: z.number().int().min(100).default(30_000),
      maxStateChars: z.number().int().min(500).default(90_000),
      maxChoiceOptions: z.number().int().min(2).max(255).default(255),
    }).default({}),
  }).default({}),
  seats: z.record(z.string(), decisionSeatSchema).default({}),
  /** Model routing driven by the task-tier seat. Models are scoped to their
   *  CLI engine; the legacy cheapModel applies only to Claude Code. */
  routing: z.object({
    cheapModel: z.string().optional(),
    cheapModels: z.object({
      "claude-code": z.string().optional(),
      "codex-cli": z.string().optional(),
    }).optional(),
    /** The most capable model per CLI engine. A job the task-edge seat is
     *  sure needs it runs on this model; the next job is back on the
     *  agent's own. Unset for an engine: no job moves up. */
    edgeModels: z.object({
      "claude-code": z.string().optional(),
      "codex-cli": z.string().optional(),
    }).optional(),
    /** How a message that describes a problem and asks for nothing is
     *  handled, when a person wrote it and the task-edge seat is on.
     *  "shadow" records the reading and logs what it would do. "active"
     *  adds one line asking the agent to state the job before doing it,
     *  and moves the job to the edge model when the problem needs a
     *  design change. */
    impliedWork: z.enum(["off", "shadow", "active"]).default("off"),
    /** Job type → model (#2012). A row moves every new session of one
     *  repeating job (a cron, a workflow, or `wake:<kind>`) to its model.
     *  A model named on the task wins over a row; a row wins over the
     *  triage rule and the downgrade seat. Read at each start: deleting a
     *  row applies to the next run, with no restart. See tableModelFor in
     *  src/agents/routing.ts. Empty: nothing changes. */
    jobModels: z.array(z.object({
      /** Unset: every agent. */
      agent: z.string().optional(),
      channel: z.string(),
      /** The cron id, the workflow id, or `wake:<kind>`. `*`: every run on
       *  the channel no other row names, chat runs included, except the
       *  owner's own words (#2891). */
      job: z.string(),
      model: z.string(),
      /** The day the row was added; the rollback check compares from it. */
      since: z.string().optional(),
      /** The job's numbers when the row was added (#1995). */
      before: z.object({
        runs: z.number().optional(),
        usd: z.number().optional(),
        tokensPerRun: z.number().optional(),
      }).optional(),
      /** Set (with the reason and date) to stop applying the row. */
      off: z.string().optional(),
    })).default([]),
    /** Codex trial, gated (#2891, the owner 2026-12-10). Off by default. A run of
     *  a listed agent may go to the codex-cli engine only when it is not UI
     *  work (src/agents/codex-gate.ts); everything else stays on Claude. */
    codexTrial: z.object({
      mode: z.enum(["off", "shadow", "active"]).default("off"),
      /** Agents in the trial. Only these may ever be picked. Empty: none. */
      agents: z.array(z.string()).default([]),
      /** A label or word in the message that keeps the run on Claude. */
      uiWords: z.array(z.string()).default(["ui", "styling", "css", "design"]),
      /** The Claude agent whose review turns `agentx/codex-gate` green.
       *  Empty: nobody reviews, so the gate never turns green by itself. */
      reviewer: z.string().default(""),
      /** Paths a Codex diff may not touch: the PR gets `codex-ui-blocked`. */
      uiPaths: z.array(z.string()).default([
        "**/*.css", "**/*.scss", "**/tokens/**", "**/*tokens*.*", "**/tailwind.config.*",
        "**/components/**/*.tsx", "**/app/**/page.tsx", "**/app/**/layout.tsx", "src/hub/**",
      ]),
    }).default({}),
  }).default({}),
}).default({})

/** A window of the night, in the owner's time. */
const quietHoursSchema = z.object({
  enabled: z.boolean().default(true),
  start: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "use HH:MM").default("23:00"),
  end: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "use HH:MM").default("07:00"),
  /** Whose night it is: an IANA time zone. Unset: this machine's. */
  timeZone: z.string().refine(isTimeZone, "unknown time zone").default(machineTimeZone),
})

/** Agents ringing the owner for a live voice call (src/calls). */
export const callsSchema = z.object({
  /** Agents allowed to call: ids, or "*" for every agent on this node.
   *  Empty: nobody can call until the owner allows it. */
  allow: z.array(z.string()).default([]),
  /** Most calls one agent may place in an hour. */
  maxPerHour: z.number().int().min(1).max(60).default(3),
  /** How long a call rings before it counts as missed. */
  ringSeconds: z.number().int().min(10).max(300).default(45),
  /** An answered call nobody hung up (widget quit or crashed, the Mac
   *  slept, `agentx call answer` without a conversation) ends after this,
   *  so the agent can call again. */
  maxCallMinutes: z.number().int().min(1).max(240).default(30),
  /** Ring sound: "Phone", the phone ring the desktop app ships (#2963), or a
   *  name from /System/Library/Sounds, without the extension. */
  ringSound: z.string().regex(/^[\w -]+$/).default("Phone"),
  /** After hang-up, ask the agent for a short summary and file it in the
   *  dashboard's conversation history. */
  summary: z.boolean().default(true),
  /** A call that arrives while AgentX Voice is busy (the owner is in
   *  another call, in a turn, or recording) waits for it. */
  busy: z.object({
    /** The owner is told again that a call waits, this often. */
    retryMinutes: z.number().int().min(1).max(60).default(5),
    /** The longest a call waits. Still busy then, it counts as missed. */
    maxWaitMinutes: z.number().int().min(1).max(240).default(10),
    /** Title of the call-waiting notice; {agent} is the caller's name. */
    title: z.string().min(1).max(120).default("Call waiting: {agent}"),
    /** Its second line, under the caller's reason. */
    notice: z.string().min(1).max(200).default("AgentX Voice is busy. The call rings when it is free."),
  }).default({}),
  /** Ringing the phone (#1605). A voice call also goes to the phone as a
   *  call push (ntfy at priority 5 when urgent, else 4, tagged as a call;
   *  Web Push that stays on screen), and the phone app answers it. */
  phone: z.object({
    /** "always": the phone rings with the widget, and the first to answer
     *  takes the call. "away": only when AgentX Voice is not running. */
    ring: z.enum(["always", "away"]).default("always"),
    /** The address the phone opens the app at, such as
     *  https://my-mac.example.ts.net (what `agentx app pair` showed). ntfy
     *  needs it so a tap opens the call; Web Push does not. */
    appUrl: z.string().regex(/^https?:\/\/[^/\s]+$/, "use an origin like https://my-mac.example.ts.net").optional(),
  }).default({}),
  /** Presence (#2854): where the owner is decides where an agent's voice
   *  call rings. Mac away and the phone app used lately: the phone rings.
   *  Mac away and the phone app not used lately: the call holds until he
   *  is back (calls.busy.maxWaitMinutes at most). */
  presence: z.object({
    /** No keyboard or mouse input for this long: the Mac reads idle (the
     *  call still rings there). */
    idleSeconds: z.number().int().min(10).max(3600).default(120),
    /** No input for this long, or the screen locked: the Mac reads away. */
    awaySeconds: z.number().int().min(30).max(86_400).default(600),
    /** The phone counts as reachable this long after the phone app was last used. */
    phoneMinutes: z.number().int().min(1).max(1440).default(15),
  }).default({}),
  /** Call-back (#2265): the agent calls the owner when a request he asked
   *  for himself waits on him or needs his attention (done only when he
   *  said "call me when it's done", #3079), and it ran
   *  longer than `afterMinutes` (or he said "call me when it's done"). Not
   *  bound by `allow`: he asked for the work. */
  callback: z.object({
    enabled: z.boolean().default(true),
    /** Shorter requests do not call back. */
    afterMinutes: z.number().int().min(0).max(1440).default(3),
    /** In Focus a call-back does not ring: it is kept as a missed call,
     *  and its notice waits until Focus ends. */
    quietWhenFocus: z.boolean().default(true),
    /** After the owner hangs up a call or ends a live talk, a call-back
     *  waits this long before it rings; later ones join it, and one whose
     *  request moved on meanwhile does not ring. A critical request skips
     *  it. 0 rings at once. 600 (#3079): 120 let one ring 135 s after a
     *  talk ended (2026-12-05). */
    pauseAfterHangupSeconds: z.number().int().min(0).max(3600).default(600),
    /** After a call-back of an agent rang and was not answered, its next
     *  call-back waits this long before it rings; later ones join it. A
     *  critical request skips it. 0 rings at once. 600 (#2854): lead-agent
     *  rang the phone 2 to 8 minutes after a missed one (2026-12-08). */
    pauseAfterMissedSeconds: z.number().int().min(0).max(3600).default(600),
  }).default({}),
  /** Quiet hours (#3256, the owner 2026-12-10): a call an agent places inside
   *  this window (call request, call-back) does not ring. It is held and
   *  rings at `end`. Only priority critical with a reason rings through,
   *  and that is logged. A call the owner places is not held. */
  quietHours: quietHoursSchema.default({}),
}).default({})

export type CallsConfig = z.infer<typeof callsSchema>

const notificationsSchema = z.object({
  /** Send notification when task takes longer than this (seconds). 0 = disabled. */
  longTaskThreshold: z.number().default(30),
  /** Where to send notifications */
  destination: z.object({
    channel: z.string(),
    chatId: z.string(),
    accountId: z.string().optional(),
  }).optional(),
  /** Channel `agentx notify` and Focus digests use when none is given.
   *  Unset: `push` (the phone app) when channels.push is enabled, else
   *  `ntfy`, so upgrading never points notify at a channel that is off. */
  channel: z.string().optional(),
  /** The address the phone opens the Hub at, such as
   *  https://my-mac.example.ts.net (#1652). A tap on an ntfy push opens
   *  its own link, else its request on the Hub, else the Hub. Unset: a
   *  push without a link of its own opens nothing. */
  publicUrl: z.string()
    .regex(/^https?:\/\/[^/\s]+$/, "use an origin like https://my-mac.example.ts.net")
    .refine(isPhoneLink, "use an address the phone can reach, not localhost or 127.0.0.1")
    .optional(),
  /** Notify on these events */
  on: z.object({
    taskComplete: z.boolean().default(true),
    taskError: z.boolean().default(true),
    taskQueued: z.boolean().default(false),
  }).default({}),
  /** What `agentx notify` does on this machine when it delivers: a desktop
   *  banner and a system sound. macOS only; see src/notify/local.ts. */
  local: z.object({
    banner: z.boolean().default(true),
    sound: z.boolean().default(true),
    /** A name from /System/Library/Sounds, without the extension. */
    soundName: z.string().regex(/^[\w -]+$/).default("Glass"),
    volume: z.number().min(0).max(1).default(0.4),
    /** Image for the AgentX Helper icon on banners (.png, .jpg, .icns).
     *  Unset: the AgentX logo. Applied by `agentx desktop install`. */
    icon: z.string().optional(),
    /** Seconds the sound waits while something else speaks on this
     *  machine (#1126); still speaking after that, the banner shows
     *  without it. 0: never wait. */
    quietWaitSeconds: z.number().int().min(0).max(120).default(15),
  }).default({}),
  /** The told-the-owner record (src/notify/told.ts, #1126): everything sent
   *  to the owner's own addresses is recorded once, an item already told
   *  on any of them is not told again, and system nags wait for the
   *  daily digest (approvals.digest) instead of a push each. */
  told: z.object({
    enabled: z.boolean().default(true),
    /** An item told within this many hours is not told again, on any channel. */
    repeatWindowHours: z.number().positive().max(24 * 30).default(24),
    /** Channels that only ever reach the owner: everything on them passes the gate. */
    channels: z.array(z.string().min(1)).default(["push", "ntfy"]),
    /** Other owner addresses, as "channel:chatId" (a private Telegram chat). */
    addresses: z.array(z.string().regex(/^[a-z0-9_-]+:\S+$/i, "use channel:chatId, for example telegram:123456789")).default([]),
    /** Nags wait for the daily digest. Off: each is sent like any notice. */
    digestNags: z.boolean().default(true),
    /** The owner's attention budget (#2467 item 6): at most this many
     *  messages reach him in any 24 hours. Past it, a message waits for
     *  the next digest instead, folded into its one line. Urgent messages
     *  and answers to his own messages always go and are not counted.
     *  0: no cap. */
    dailyCap: z.number().int().min(0).max(1000).default(15),
    /** The owner's chats with agents, as "channel:chatId" (#1936): each
     *  message that goes out there is recorded for the number, never
     *  gated, never on the urgent ladder, never checked for a repeat. An
     *  address also in `addresses` is gated as before instead. */
    record: z.array(z.string().regex(/^[a-z0-9_-]+:\S+$/i, "use channel:chatId, for example telegram:123456789")).default([]),
    /** Told by another agent (#3188): an agent's send to an address above
     *  (or in `record`) is refused when another agent sent the owner the
     *  same file or near-same words within repeatWindowHours. The agent is
     *  told who and when, and may send again marked new. shadow: only
     *  logged. off: no check. */
    otherAgents: z.enum(["on", "shadow", "off"]).default("on"),
  }).default({}),
  /** Reach (src/notify/reach.ts, #1138 step B): an urgent item goes to
   *  where the owner was last seen and, unseen after
   *  `escalateAfterMinutes`, once to the next address on the ladder.
   *  Seen/answered marks, presence and channel health are always on;
   *  this switches the ladder only. Off by default: it sends a second
   *  message, and seen relies on the phone app's read mark. */
  reach: z.object({
    enabled: z.boolean().default(false),
    escalateAfterMinutes: z.number().int().min(1).max(24 * 60).default(10),
    /** Owner addresses in order, as "channel:chatId". Empty: the told
     *  channels (chat "default") and then the told addresses. */
    ladder: z.array(z.string().regex(/^[a-z0-9_-]+:\S+$/i, "use channel:chatId, for example telegram:123456789")).default([]),
  }).default({}),
  /** The owner's Desk (src/desk/route.ts, #1138 step C): what of the one
   *  list of waiting items reaches each surface the moment it appears.
   *  "all", "urgent" (it expires within a day) or "off". When the digest
   *  comes is the third setting, `approvals.digest`. */
  desk: z.object({
    /** A push to the phone (the told/reach path). Off: the Desk and the
     *  digest only, as before this setting. */
    phone: z.enum(["all", "urgent", "off"]).default("off"),
    /** The Mac card when `approvals.popup` is on, else a banner on this
     *  computer. Unset: "all" with the popup on, "off" without, which is
     *  what this computer did before this setting. */
    computer: z.enum(["all", "urgent", "off"]).optional(),
  }).default({}),
}).default({})

const screenRectSchema = z.object({
  x: z.number(), y: z.number(), width: z.number().positive(), height: z.number().positive(),
})

/** Screen capture for agents: how captures are cropped and scaled, how
 *  long they wait for the right moment, named regions, and the opt-in
 *  in-memory buffer. See src/computer-use/capture.ts. */
const screenSchema = z.object({
  /** Pixel budget for a captured frame; larger captures are downscaled. */
  maxPixels: z.number().int().positive().default(1_200_000),
  /** Longest a capture waits for a change or for the screen to settle. */
  timeoutMs: z.number().int().positive().default(5_000),
  /** Time between samples while waiting. */
  intervalMs: z.number().int().positive().default(100),
  /** Mean difference (0–1) above which two samples count as different. */
  changeThreshold: z.number().min(0).max(1).default(0.015),
  /** How long a region must stay unchanged to count as stable. */
  stableMs: z.number().int().nonnegative().default(400),
  /** Named regions in screen points, e.g. { "chat": { x, y, width, height } }.
   *  A name here overrides the built-in region of the same name. */
  regions: z.record(z.string().regex(/^[a-z][\w-]*$/), screenRectSchema).default({}),
  /** The last few seconds of a region, kept in memory by the daemon. Off
   *  unless enabled; frames are written out only when asked for. */
  buffer: z.object({
    enabled: z.boolean().default(false),
    seconds: z.number().positive().max(120).default(10),
    fps: z.number().positive().max(10).default(2),
    region: z.string().default("screen"),
    maxPixels: z.number().int().positive().default(300_000),
  }).default({}),
}).default({})

/** Pre-merge review gate (src/quality/review-gate.ts, #990). The reviewer
 *  sees only the linked issue, the diff and the CI result. `mode` says
 *  whether the status is meant to block merges: "required" only takes
 *  effect once `agentx/review` is a required check in branch protection. */
export const reviewGateConfigSchema = z.object({
  enabled: z.boolean().default(false),
  mode: z.enum(["advisory", "required"]).default("advisory"),
  reviewer: z.object({
    /** The agent that reviews. Must not be the agent that wrote the PR. */
    agent: z.string().min(1).optional(),
    /** Model for the review. Unset: the reviewer agent's own model. Pick
     *  one that differs from the author agent's model when you can. */
    model: z.string().min(1).optional(),
  }).default({}),
  /** Only PRs that change a file matching one of these globs are
   *  reviewed (`*` within a folder, `**` across folders). Empty: all. */
  paths: z.array(z.string().min(1)).default([]),
  /** Review cost above this many US dollars ends as `error`. 0: no limit. */
  maxCostPerReview: z.number().min(0).default(2),
  /** Review time above this many minutes ends as `error`. */
  maxMinutes: z.number().positive().max(120).default(10),
  /** Most reviewer runs one PR gets in 24 hours. Each failure comment can
   *  bring a fix push and each push a review; past the limit the status
   *  is `error` and a person takes over. 0: no limit. */
  maxReviewsPerPrPerDay: z.number().int().min(0).max(100).default(6),
  /** How long to wait for other CI checks to finish before reviewing. */
  ciWaitMinutes: z.number().min(0).max(60).default(5),
  /** Diffs longer than this many kilobytes are cut, and the reviewer is
   *  told the diff is incomplete. */
  maxDiffKb: z.number().int().positive().max(2048).default(256),
  /** Where the gate reviews: GitHub pull requests, GitLab merge requests
   *  (#1292), or both. GitLab needs the GitLab channel and its token. */
  forges: z.array(z.enum(["github", "gitlab"])).min(1).default(["github"]),
  /** The project's own tests, run before the review (#1285), keyed by
   *  "owner/repo". The PR head is checked out in a throwaway worktree of
   *  `checkout`, `command` runs there, and pass/fail lands on the PR as
   *  the status `agentx/tests` and is handed to the reviewer. Only PRs
   *  opened by an account AgentX posts with are run: a signature in the
   *  description is not enough, since anyone can write one. */
  tests: z.record(z.string().min(1), z.object({
    /** A local clone of the repository whose `origin` is the PR's repo. */
    checkout: z.string().min(1),
    /** Shell command run in the worktree, e.g. "npm ci && npm test". */
    command: z.string().min(1),
    /** A longer run is stopped and counts as a failure. */
    timeoutMinutes: z.number().positive().max(120).default(15),
  })).default({}),
}).default({})

const trackerRouteSchema = z.object({
  /** The agent that gets the labelled issues. Must run on this node. */
  agent: z.string().min(1),
  /** A local clone of the repository the work lands in. With the agent's
   *  `worktrees` on, each issue gets a worktree of it. */
  checkout: z.string().min(1).optional(),
})

/** Linear and Jira as issue sources (src/trackers, #1292). Secrets are
 *  read from the environment variables named here. */
export const trackersConfigSchema = z.object({
  linear: z.object({
    enabled: z.boolean().default(false),
    apiKeyEnv: z.string().min(1).default("LINEAR_API_KEY"),
    webhookSecretEnv: z.string().min(1).default("LINEAR_WEBHOOK_SECRET"),
    /** Adding this label to an issue hands it to its team's agent. */
    label: z.string().min(1).default("agentx"),
    routes: z.array(trackerRouteSchema.extend({ team: z.string().min(1) })).default([]),
  }).default({}),
  jira: z.object({
    enabled: z.boolean().default(false),
    /** "https://example.atlassian.net", or your Jira Server address. */
    baseUrl: z.string().url().optional(),
    /** Jira Cloud: the account's email. Leave the variable unset for Jira
     *  Server, whose personal access token is sent on its own. */
    emailEnv: z.string().min(1).default("JIRA_EMAIL"),
    tokenEnv: z.string().min(1).default("JIRA_API_TOKEN"),
    webhookSecretEnv: z.string().min(1).default("JIRA_WEBHOOK_SECRET"),
    label: z.string().min(1).default("agentx"),
    routes: z.array(trackerRouteSchema.extend({ project: z.string().min(1) })).default([]),
  }).default({}),
}).default({})
/** Merge policy (#1047): pull requests that change a core path wait for a
 *  person's approval; edge-only ones merge on green CI. Both path lists
 *  start empty, so nothing is core until the repository's owner says so.
 *  The status `agentx/merge-policy` blocks a merge only once it is a
 *  required check on the protected branch. */
export const mergePolicyConfigSchema = z.object({
  enabled: z.boolean().default(false),
  /** Advisory posts success marked "[advisory]" on an unapproved core PR;
   *  required posts pending until a person approves. */
  mode: z.enum(["advisory", "required"]).default("advisory"),
  /** Core files, as globs (`*` within a folder, `**` across folders, a
   *  folder name covers everything under it). */
  corePaths: z.array(z.string().min(1)).default([]),
  /** Exceptions carved out of corePaths: a file matching one is edge. */
  edgePaths: z.array(z.string().min(1)).default([]),
  /** Label put on a PR that changes a core path, and taken off when it no
   *  longer does. */
  label: z.string().min(1).max(50).default("core-change"),
  /** GitHub logins whose reviews count. Empty: the repository's owners,
   *  members and collaborators, other than the PR's author and the
   *  accounts AgentX posts with. */
  approvers: z.array(z.string().min(1)).default([]),
  /** In required mode, raise an approvals card for the owner on each
   *  unapproved core commit; YES approves that commit. */
  ownerCard: z.boolean().default(true),
}).default({})
/** Merge-ready cue (#2467 item 9, src/quality/merge-ready.ts): one
 *  `pr.merge_ready` event when a GitHub PR is Ready and its review passed
 *  on its head commit. The merging agent subscribes to it with "wake". */
export const mergeReadyConfigSchema = z.object({
  enabled: z.boolean().default(true),
  /** Agent ids whose PASS comment counts as a review pass. Empty: only an
   *  "Approve" review on GitHub from a person counts. */
  reviewers: z.array(z.string().min(1)).default([]),
}).default({})
const publishProject = z.string().regex(/^[\w.-]+(?:\/[\w.-]+)+$/, "write a project as group/project")
const deployCommand = z.string().trim().min(1).refine((d) => !neverMatches(d), (d) => ({
  message: `"${d}" would never match a command. Write only the tool and its words, such as "npm run deploy": no "cd", "sudo" or NAME=value in front, no "&&", no quotes, no "--dry-run"`,
}))
/** Precedent cards (#2619, src/precedents). Inert until `repos` names a
 *  repository: request cards are written either way while enabled. */
export const precedentsConfigSchema = z.object({
  enabled: z.boolean().default(true),
  /** GitHub repositories (`owner/repo`) whose merged PRs, CLAUDE.md rules
   *  and open issues are kept. */
  repos: z.array(z.string().regex(/^[\w.-]+\/[\w.-]+$/)).default([]),
  /** How far back the first sweep (the seed) reads, in days. */
  seedDays: z.number().int().min(1).max(365).default(30),
  /** Give fresh runs the cards of the areas their brief touches. */
  briefs: z.boolean().default(true),
  /** Start a hand-off or issue work with where that work stands: what was
   *  shown, merged and left open (src/resume, #3727). */
  resume: z.boolean().default(true),
  /** Projects (`group/project`) where a merge or push to the live branch
   *  waits for the owner's yes to that version (src/publish-stop, #3727).
   *  As `{ project, deploy }`, the commands in `deploy` (such as
   *  `vercel --prod`) wait too (#3749). Empty: off. */
  publishStop: z.array(z.union([
    publishProject,
    z.object({ project: publishProject, deploy: z.array(deployCommand).default([]) }).strict(),
  ])).default([]),
}).default({})

/** The Approvals inbox (src/approvals). Decision cards agents raise, and
 *  when the operator hears about what is waiting. */
export const requestsConfigSchema = z.object({
  enabled: z.boolean().default(false),
  /** Channels to capture on. Empty: every channel a person writes on
   *  (telegram, whatsapp, slack, discord, gitlab, github, app, voice,
   *  dashboard, webrtc). */
  channels: z.array(z.string().min(1)).default([]),
  /** Who counts as the owner on channels other people can reach, as
   *  "channel:id": the login on GitLab and GitHub, the sender id elsewhere.
   *  Usernames beside an id and display names are not matched. Empty: only
   *  this node's own surfaces (voice, app, dashboard, webrtc) are captured. */
  from: z.array(z.string().regex(/^[a-z0-9_-]+:\S+$/i, "use channel:id, for example telegram:123456789")).default([]),
  /** An open request with no activity for this long comes back to the owner. */
  staleAfterHours: z.number().positive().max(24 * 365).default(24),
  /** A request in progress whose handed work all came back done, quiet
   *  for staleAfterHours, closes as done with its delegate's link instead
   *  of coming back to the owner (#1138). Without a link it stays open and
   *  its agent is woken once to bring one. */
  settleHandedBack: z.boolean().default(true),
  /** A request whose last reply asks the owner with tap answers, and no
   *  answer came, is not settled (retro 01M6VAK5). "warn" leaves it open
   *  and logs it; moving it to waiting_owner comes later. Requests in
   *  waiting_owner never settle. */
  settleOwnerWait: z.enum(["off", "warn"]).default("warn"),
  /** retro:01M8FPNNPQ9M0QZ7FPCKZR5TVY (#2544): a request whose active plan
   *  step waits until a later time is not woken before it. "warn" logs
   *  each wake it would hold and still wakes; "enforce" holds it and sets
   *  the request's due time to the step's wait. */
  stepWaitHold: z.enum(["warn", "enforce"]).default("warn"),
  /** An open request with no closeWhen whose home is a GitHub or GitLab
   *  issue, pull or merge request closes as done once that home is merged
   *  or closed as completed (#1522). Requests waiting on the owner are
   *  left. Read as often as requests.checkers.checkEveryMinutes. */
  homeCloses: z.boolean().default(true),
  /** The owner writing again in a chat sends that agent's requests waiting
   *  on the owner there back to work, caught question or not (#1520). */
  releaseOnOwnerTurn: z.boolean().default(true),
  /** One Promise (src/requests/promise.ts, #1138 D): what a closed promise
   *  leaves, and whether decision cards are promises too. */
  promises: z.object({
    /** An agent's done on a promise needs a proof: a link, a passing test
     *  run, an output, or a check that ran. Off: any evidence closes it. */
    requireProof: z.boolean().default(true),
    /** A promise closed with a proof (link, test, output, or a check that
     *  ran) writes a checked fact to the wiki fact ledger. */
    facts: z.boolean().default(true),
    /** Days that fact stays trusted before it shows as stale. */
    factTtlDays: z.number().positive().max(3650).default(7),
    /** A decision card raised outside a request's turn opens a promise
     *  owed by the owner, closed when the card is decided. Off: cards stay
     *  on the Desk only, as before. */
    cards: z.boolean().default(false),
    /** A promise that falls due and is not kept is pushed by the requests
     *  check (#1908): its agent is woken, whoever waits on it is told, and
     *  it needs attention, the same minute. Off: it comes back to the
     *  owner once quiet or overdue, as before 0.229.0. */
    duePush: z.boolean().default(true),
    /** A due time an agent accepts on a request arms a wake-up at that
     *  time, like a promise's (#1908). Off: the due time is stored and no
     *  wake-up is armed. */
    acceptWake: z.boolean().default(true),
    /** The agent woken when a promised PR fell due, its agent was woken,
     *  and 15 min later no PR is linked (#2279). Empty: nobody else. */
    prLead: z.string().default(""),
    /** Minutes before a promise's due time its agent is woken, once per
     *  due time (retro:01M7ZMDDWBC76VKP5NXF9CE9ZY). 0: no early wake. */
    leadMinutes: z.number().int().min(0).max(1440).default(15),
    /** Minutes past a promise's due time before it needs attention; its
     *  agent is still woken and its waiter told at the due time
     *  (retro:01M7ZMDDWBC76VKP5NXF9CE9ZY). 0: the same minute, as before. */
    graceMinutes: z.number().int().min(0).max(1440).default(30),
  }).default({}),
  /** Catch "I'll do X" (src/requests/catch.ts, #1138 E): at the end of an
   *  owner-facing turn whose reply could hold one, one small model call
   *  reads it. A firm promise (the agent will do a named thing later, no
   *  condition) becomes a promise owned by that agent, owed to whoever
   *  asked; a reply that asks the owner leaves its request waiting on
   *  them, with the question. On by default since #1806: without it a reply
   *  that asks the owner leaves its request in progress and the settle step
   *  closes it. One small model call per owner-facing reply, bounded by
   *  `dailyCap`. Needs `enabled` above (requests are off by default). */
  catchPromises: z.object({
    enabled: z.boolean().default(true),
    /** Model calls a day (UTC), across all agents. Past it, replies are
     *  not read until the next day. */
    dailyCap: z.number().int().min(1).max(10_000).default(300),
    /** A reply that asks the owner moves its request to waiting_owner.
     *  Off: only promises are caught. */
    waitingOwner: z.boolean().default(true),
    /** Provider for the call. "claude-code" uses the auth the operator set
     *  up (subscription or API key); no new paid path is opened. */
    provider: z.string().min(1).default("claude-code"),
    model: z.string().min(1).default("claude-haiku-4-5-20251001"),
    timeoutSeconds: z.number().int().min(5).max(120).default(30),
  }).default({}),
  /** The owner-words check (src/requests/owner-check.ts): a request closed
   *  by anyone but the owner (an agent, a plan, a check) is read against
   *  the owner's words with one small model call. A close that does not
   *  deliver what was asked opens again as needing attention, and the
   *  owner is told once. Uses the provider already set up; off by default. */
  ownerCheck: z.object({
    enabled: z.boolean().default(false),
    provider: z.string().min(1).default("claude-code"),
    model: z.string().min(1).default("claude-sonnet-5-5"),
    /** Closes read per requests check (once a minute). */
    perCheck: z.number().int().min(1).max(20).default(2),
    /** Closes older than this are not read. */
    maxAgeHours: z.number().positive().max(24 * 30).default(48),
    timeoutSeconds: z.number().int().min(5).max(300).default(60),
    /** A tracked plan's close judged a mismatch also wakes the agent that
     *  owns the request (#1908). Off: the request is reopened and the
     *  owner is told, and no agent is woken. */
    wakeOnPlanMismatch: z.boolean().default(true),
    /** Any other close judged a mismatch wakes the agent that closed it
     *  (or the request's agent, for a check or a settle) once, with what
     *  is missing. Off: reopened and the owner told only. */
    wakeOnMismatch: z.boolean().default(true),
    /** Reopens per request (#2056). Past it, a close judged a mismatch
     *  stays closed and the owner is told once with the reason. */
    maxReopens: z.number().int().min(0).max(20).default(2),
    /** retro:01M7VXKHCDJMX90PCDN6JT04WN (#2047): the same check runs
     *  inside an agent's or a plan's done, before the close is written.
     *  "warn" closes and tells the caller what the proof does not show;
     *  "block" refuses a mismatch. A model error never blocks. */
    beforeClose: z.enum(["off", "warn", "block"]).default("warn"),
    /** Most seconds the check takes inside a done (an agent's done also
     *  stays inside its 45 s call). */
    beforeCloseSeconds: z.number().int().min(5).max(40).default(20),
  }).default({}),
  /** Proof per deliverable before a close by check (src/requests/close-proof.ts),
   *  retro:01M70Z38BBZYRBBCZW2T1S3T3K. When the mode is not "off", the
   *  words of open requests that can close on their own (a checker or an
   *  issue home) go to the model of `ownerCheck` once, before any close,
   *  to list what they ask for. A close by check then needs one proof
   *  link per item: "warn" closes and records one signal, "block" keeps
   *  it open and tells the agent once. Off by default. */
  closeProof: z.object({
    mode: z.enum(["off", "warn", "block"]).default("off"),
    /** Requests whose words are read per requests check (once a minute). */
    perCheck: z.number().int().min(1).max(20).default(2),
    /** Agents told per requests check which items need a link. */
    askPerCheck: z.number().int().min(1).max(20).default(3),
  }).default({}),
  /** Proof links opened when a request or promise closes (#2122,
   *  src/requests/proof-check.ts): an agent's done with a link, its
   *  per-deliverable proofs, and a hand-back the settle pass closes.
   *  "warn" records what the links showed and tells the closing agent;
   *  "block" also refuses a close a link shows is false (a wrong forge
   *  state or sha, a 404 or 410 page). Never refused on a link that could
   *  not be read. Off by default. */
  proofCheck: z.object({
    mode: z.enum(["off", "warn", "block"]).default("off"),
    /** Links opened per close; the rest are named as not checked. */
    maxLinks: z.number().int().min(1).max(50).default(10),
    /** One time limit on all the links of a close, in ms. */
    totalTimeoutMs: z.number().int().min(1_000).max(60_000).default(20_000),
    /** Hand-backs the settle pass checks per requests check; the rest
     *  wait for the next one, so the minute check stays short. */
    perSweep: z.number().int().min(1).max(10).default(3),
  }).default({}),
  /** A run that ends "State: waiting … until <time>" on a plan step it
   *  owns and filed nothing on (src/requests/waiting-step.ts),
   *  retro:01M8AG6YTMQG790EQXF01DFG00. "warn" (the default) logs and
   *  records a waiting_step_unfiled signal; "on" files the step's progress
   *  with waitUntil, so it is not nudged before then; "off" does nothing. */
  waitingStep: z.object({
    mode: z.enum(["off", "warn", "on"]).default("warn"),
  }).default({}),
  /** Due times from the queue (src/requests/due-times.ts, #1909): a
   *  promise or an accept registers the work (estimateMinutes, priority)
   *  and the daemon gives the due time from the queue, the priorities, the
   *  node's capacity and the agent's correction factor. "shadow" changes
   *  nothing and records the time the daemon would give next to the one
   *  the agent wrote; "on" gives the time where the agent set none of its own,
   *  and answers a requester's time the queue cannot hold at once. */
  dueTimes: z.object({
    mode: z.enum(["off", "shadow", "on"]).default("off"),
    /** Runs the node holds at once. 0: admission.maxSessions when set, else 2. */
    capacity: z.number().int().min(0).max(100).default(0),
    /** Minutes counted for work with no estimate and no finished work like it. */
    defaultEstimateMinutes: z.number().positive().max(7 * 24 * 60).default(30),
    /** Days of closed work the correction factor is read from. */
    factorDays: z.number().int().min(1).max(365).default(30),
    /** Fewer closed rows with an estimate than this: the factor is 1. */
    factorMinRows: z.number().int().min(1).max(100).default(3),
    /** No open item without a due time: a promise or an accept
     *  with no due, on an item with none, gets the daemon's time even in
     *  shadow, or is refused with no estimate; the requests check asks each
     *  open item with no due time, once, for its own. */
    fillMissing: z.boolean().default(false),
    /** Open promises with a due time one agent may have (#3342). The next
     *  one is queued without a slot until one closes. 0: no cap. */
    maxOpenPromises: z.number().int().min(0).max(200).default(50),
    /** The part of an hour kept free for the owner's asks (#3342), more in
     *  the hours the agent is usually busy. 0: none. */
    ownerBuffer: z.number().min(0).max(0.8).default(0.2),
  }).default({}),
  /** Learning from finished work how long work takes (#3342). Off until an
   *  agent is named: it then gets one run a night, in quiet hours, and one
   *  on Monday morning for the report. */
  learning: z.object({
    agent: z.string().trim().min(1).optional(),
  }).default({}),
  /** Closed requests are deleted after this many days. Open ones never are. */
  retentionDays: z.number().positive().max(3650).default(90),
  /** The job ledger (src/jobs, #1861): one record for every run that is
   *  not the owner's turn too (hand-offs between agents, issue mentions,
   *  crons, workflow steps). */
  jobs: z.object({
    /** Unset: follows `enabled` above. True: the ledger is kept even
     *  while `enabled` is off (the owner's turns then leave no record).
     *  False: off. Read through `jobsOn` (src/jobs/doors.ts). */
    enabled: z.boolean().optional(),
    /** The daemon owns the wake-up (src/jobs/wake.ts): a job whose run
     *  said "continue" is started again at its time, and an open job with
     *  no live run, no wake and nobody it waits on is marked stalled. */
    wake: z.object({
      enabled: z.boolean().default(true),
      /** Wakes one job may get. Past it the job is stalled, not woken. */
      maxWakes: z.number().int().min(1).max(500).default(5),
      /** What one job's runs may cost (USD) before it is no longer woken. */
      maxCostUsd: z.number().positive().max(1000).default(10),
      /** Minutes an open job may sit with nobody on it before it is stalled. */
      graceMinutes: z.number().min(1).max(24 * 60).default(10),
      /** Minutes a job waits on background work its run left before it stalls. */
      maxBackgroundMinutes: z.number().min(1).max(24 * 60).default(180),
      /** Minutes between two wake runs of one agent (#2891): the jobs due
       *  together go in one run that lists them all. 0: one run per job. */
      batchMinutes: z.number().min(0).max(24 * 60).default(60),
    }).default({}),
  }).default({}),
  /** Resend once (src/requests/resend.ts, #1542): a request that needs
   *  attention because a usage limit or a restart stopped it is sent back
   *  to its agent one time, on its own. The owner is told only if that
   *  resend stops too, or the wait runs past holdMaxHours. */
  autoResend: z.object({
    enabled: z.boolean().default(true),
    /** Minutes after it stopped before it is resent. A limit also waits
     *  until no usage-limit hold is active. */
    afterMinutes: z.number().min(0).max(24 * 60).default(5),
    /** Hours the owner's notice waits for the resend. Past it, they are
     *  told as before. */
    holdMaxHours: z.number().positive().max(7 * 24).default(12),
  }).default({}),
  /** The daily flow rate (src/requests/flow.ts, #1542): requests closed
   *  (done, declined or dropped) out of those asked, per day. */
  flow: z.object({
    /** Whose day the count follows: an IANA time zone. Unset: this
     *  machine's. */
    timeZone: z.string().min(1).refine(isTimeZone, "an IANA time zone, for example Europe/Paris").default(machineTimeZone),
    /** Days shown by default. */
    days: z.number().int().min(1).max(90).default(7),
  }).default({}),
  /** Tracked plans (src/requests/plans.ts, #788): a request with two or
   *  more steps, each with an owner agent, followed until every step is
   *  done. Needs `enabled` above. */
  plans: z.object({
    enabled: z.boolean().default(true),
    /** A step with no progress for this long gets a nudge. */
    stallMinutes: z.number().positive().max(7 * 24 * 60).default(30),
    /** Nudges per step before it counts as blocked and the owner is told. */
    maxNudges: z.number().int().min(0).max(20).default(3),
    /** Step kinds the owner approves once, when the plan is made. A
     *  "message" step is then sent without asking again. */
    approveKinds: z.array(z.string().regex(/^[a-z][a-z0-9_-]{0,30}$/, "a step kind: a short lower-case word")).default(["message"]),
    /** Agents that may not open a plan. */
    disabledAgents: z.array(z.string().min(1)).default([]),
    /** The plan gate (#1048): kinds of work an agent must plan before it
     *  starts. An accept that names one of these as its `work` is refused
     *  without steps. Empty: no kind needs a plan. */
    requireForWork: z.array(z.string().regex(/^[a-z][a-z0-9_-]{0,30}$/, "a kind of work: a short lower-case word")).default(["code"]),
    /** An accept whose `estimateMinutes` is over this needs a plan too.
     *  0: no estimate needs one. */
    requireOverMinutes: z.number().min(0).max(7 * 24 * 60).default(30),
    /** Keep a step moving (#1568): when a turn on a plan step ends and the
     *  step moved (its count went down, or a new progress report), the
     *  daemon starts the next turn on it at once. The nudge stays as the
     *  safety net for a turn that never ends. Off by default. */
    continue: z.object({
      enabled: z.boolean().default(false),
      /** Only the plans of these request ids or goal ids. Empty: every plan. */
      only: z.array(z.string().min(1)).default([]),
      /** Turns started this way, per goal (or request) per day. When they
       *  run out, the owner is told once and the nudges take over. */
      maxTurnsPerDay: z.number().int().min(1).max(200).default(10),
      /** What those turns may cost, per goal per day, in USD. */
      maxCostUsdPerDay: z.number().positive().max(1000).default(5),
    }).default({}),
  }).default({}),
  /** Sprint lanes (src/requests/sprints.ts, #1241): a lead agent hands the
   *  daemon lanes of items (agentx_sprint), and the daemon gives each lane
   *  its next item when the lane's turn ends. Needs `enabled` above. */
  sprints: z.object({
    enabled: z.boolean().default(true),
    /** A lane idle with items left for this long is told to the owner. A
     *  sprint can set its own. */
    idleMinutes: z.number().positive().max(7 * 24 * 60).default(30),
  }).default({}),
  /** Checkers that close an open loop on evidence (src/requests/checkers,
   *  #1039). A loop with a `closeWhen` closes when its check is met; an
   *  agent's done on it is refused while the check says not met. */
  checkers: z.object({
    /** Kinds agents may use. A loop of a kind turned off is unverifiable. */
    enabled: z.array(z.enum(["url", "issue", "git-ancestor", "reply", "checks"])).default(["url", "issue", "git-ancestor", "reply", "checks"]),
    /** How often each open loop's check runs. */
    checkEveryMinutes: z.number().positive().max(24 * 60).default(10),
    /** Local clones the git-ancestor check may read, by name: { "app": "/srv/app" }. */
    repos: z.record(z.string(), z.string().min(1)).default({}),
    /** Private addresses the URL check may open anyway, by exact
     *  "host:port" (#2122). This daemon's own listen address and the mesh
     *  peers are always allowed; any other private address is refused. */
    urlAllow: z.array(z.string().min(1)).default([]),
    /** The issue check's GitHub connector. Unset: channels.github.token. */
    github: z.object({
      apiUrl: z.string().url().default("https://api.github.com"),
      token: z.string().optional(),
    }).optional(),
    /** The issue check's GitLab connector. Unset: channels.gitlab.host and token. */
    gitlab: z.object({
      url: z.string().url().optional(),
      token: z.string().optional(),
    }).optional(),
  }).default({}),
  /** Status follows the work (src/requests/drift, #1138 step F): merged
   *  merge requests are mapped to the issues they close, and an issue
   *  whose status label no longer says what happened (merged but still
   *  Doing, live but still Review, Done but not live) is reported to the
   *  owner once. Only the projects listed are read. Writing the label
   *  back is a second switch, off by default. */
  statusDrift: z.object({
    enabled: z.boolean().default(true),
    /** Minutes between two checks. Each one reads the forges. */
    checkEveryMinutes: z.number().int().min(5).max(24 * 60).default(30),
    /** How far back merged merge requests are read. */
    lookbackDays: z.number().int().min(1).max(60).default(7),
    projects: z.array(z.object({
      provider: z.enum(["gitlab", "github"]),
      /** "group/project" on GitLab, "owner/repo" on GitHub. */
      project: z.string().regex(/^[\w.-]+(\/[\w.-]+)+$/, "group/project or owner/repo")
        .refine((p) => p.split("/").every((s) => s !== "." && s !== ".."), "a project path has no . or .. part"),
      /** Where the running commit is read: "self" (this node's own build)
       *  or a health URL whose JSON has it under `liveField`. Every one
       *  must run a commit for it to count as live. Empty: live is not
       *  known, and only merged-but-not-in-Review is reported. */
      live: z.array(z.union([z.literal("self"), z.string().url()])).default([]),
      /** A clone named in requests.checkers.repos: the live check runs
       *  git there instead of asking the forge. */
      repo: z.string().min(1).optional(),
    })).default([]),
    /** The JSON field of a health URL that holds the running commit. */
    liveField: z.string().min(1).default("commit"),
    /** The status labels, any case. The first label of a status is the
     *  one written. */
    labels: z.object({
      todo: z.array(z.string().min(1)).default(["To Do", "Status::To Do"]),
      doing: z.array(z.string().min(1)).default(["Doing", "Status::Doing"]),
      review: z.array(z.string().min(1)).default(["Review", "Status::Review"]),
      done: z.array(z.string().min(1)).default(["Done", "Status::Done"]),
    }).default({}),
    /** Done but not live is told only once a merge has waited this many
     *  hours to go live: forges close the issue at merge, before a deploy. */
    doneNotLiveAfterHours: z.number().min(0).max(24 * 30).default(24),
    /** Write mode: an issue whose work is live gets its Done label (its
     *  other status labels removed) and a note quoting the proof. Never
     *  closes an issue. Needs the project in `writeProjects` too. */
    write: z.boolean().default(false),
    /** Projects write mode may change, as listed under `projects`. */
    writeProjects: z.array(z.string().min(1)).default([]),
  }).default({}),
  /** Headlines (src/requests/headline.ts, #1126): a request the agent did
   *  not describe gets a few words saying what it is, written once by one
   *  small model call, so its card, push and Desk line are not titled with
   *  the owner's raw transcript. Off: the start of the owner's words. */
  headlines: z.object({
    enabled: z.boolean().default(true),
    /** Provider for the call. "claude-code" uses the auth the operator set
     *  up (subscription or API key); no new paid path is opened. */
    provider: z.string().min(1).default("claude-code"),
    model: z.string().min(1).default("claude-haiku-4-5-20251001"),
    timeoutSeconds: z.number().int().min(5).max(120).default(30),
  }).default({}),
}).default({})

/** People (src/people, #384): the humans who talk to the agents, one entry
 *  per person whatever channel they use. Empty: this machine's owner is the
 *  only known person and nothing else changes. */
export const personSchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,39}$/, "lower-case letters, digits, - and _"),
  name: z.string().min(1).max(80),
  /** How this person's name is said aloud, e.g. "A-neess Ma-roo-shee"
   *  (#433). Written forms stay as they are; see voice.pronunciations. */
  say: z.string().trim().min(1).max(120).optional(),
  /** `client` (#453): someone the owner works for; /member shows them
   *  "Your project", not a teammate's "My work". */
  role: z.enum(["owner", "member", "client", "guest"]).default("member"),
  /** "channel:id": a GitLab or GitHub login, a Telegram id or username, a
   *  WhatsApp number. Display names are not matched. */
  identities: z.array(z.string().regex(/^[A-Za-z][\w-]*:\S.*$/, "write it as channel:id")).default([]),
  /** The agents this person may reach, by id. Empty: every agent (#379). */
  agents: z.array(z.string().min(1)).default([]),
  /** What this person's turns may not use (#379), enforced by a per-run
   *  guard hook. Names match without case; `*` is a wildcard. Empty: no
   *  limit. A further level is a new key here. */
  deny: z.object({
    /** Tool names: "Bash", "WebFetch", "mcp__mail__*". */
    tools: z.array(z.string().min(1)).default([]),
    /** Skill names, as the Skill tool and auto-injection name them. */
    skills: z.array(z.string().min(1)).default([]),
  }).strict().default({}),
})

export const peopleConfigSchema = z.array(personSchema).default([]).superRefine((people, ctx) => {
  const problem = peopleProblem(people)
  if (problem) ctx.addIssue({ code: z.ZodIssueCode.custom, message: problem })
})

/** Teammates' machines and their trail (src/members, #385, #379). */
export const membersConfigSchema = z.object({
  /** Days the per-person log (invites, pairings, sign-ins, refusals,
   *  removals) is kept. Older lines are dropped. */
  logRetentionDays: z.number().int().min(1).max(3650).default(90),
}).default({})

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "use YYYY-MM-DD")

/** The weekly quality report on the epic issue (src/quality, #994). */
export const qualityReportConfigSchema = z.object({
  /** Post the report every week. Off by default. */
  enabled: z.boolean().default(false),
  /** Where it goes: "owner/name" and the epic issue number. */
  repo: z.string().regex(/^[\w.-]+\/[\w.-]+$/, "use owner/name").optional(),
  issue: z.number().int().positive().optional(),
  /** Monday, local time, 24-hour HH:MM. */
  time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "use HH:MM, 24-hour").default("08:00"),
  /** IANA timezone for `time`. Unset: this machine's. */
  timezone: z.string().refine((tz) => {
    try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); return true } catch { return false }
  }, "unknown timezone").optional(),
  /** The command whose output is posted, as a code block. AgentX adds
   *  `--repo <repo>` (unless the command names one), `--since <Monday>
   *  --until <Sunday>` for the week and `--compare <baseline>`. It must print no cost amounts and no names. */
  command: z.array(z.string().min(1)).min(1).default(["agentx", "quality", "report", "--public"]),
  /** The baseline saved with `agentx quality report --save-baseline`:
   *  each week is compared with it, and the verdict quotes its fix share. */
  baseline: z.string().regex(/^[\w.-]{1,64}$/, "use letters, digits, dot, dash or underscore").default("baseline"),
  timeoutSeconds: z.number().int().min(10).max(3600).default(600),
  /** The gates and the dates they were turned on (and off), so each week's
   *  comment says which gates were on. */
  gates: z.array(z.object({
    id: z.string().min(1),
    label: z.string().min(1).optional(),
    since: isoDate,
    until: isoDate.optional(),
  })).default([]),
}).default({}).superRefine((q, ctx) => {
  if (q.enabled && (!q.repo || !q.issue)) ctx.addIssue({ code: z.ZodIssueCode.custom, message: "qualityReport.enabled needs repo and issue" })
})

/** Self-improvement (src/improve, #1783). Counting failure signals is
 *  always on and free; everything that calls a model is off until
 *  `enabled`, and then held to `dailyUsd` and `maxCardsPerDay` in code. */
export const improveConfigSchema = z.object({
  /** Let the nightly pass spend model calls: the merge of near-duplicate
   *  groups and the retro on the worst group. Off: ranking only. */
  enabled: z.boolean().default(false),
  /** Dollars the self-improvement passes may spend in any 24 hours. A call
   *  that would go past it is not started. */
  dailyUsd: z.number().min(0).max(50).default(3),
  /** Retro cards the self-improvement pass may raise in any 24 hours. The
   *  retro's own limit (3 a day, counting every retro card) holds too. */
  maxCardsPerDay: z.number().int().min(0).max(3).default(1),
  /** The small model that merges near-duplicate groups, once a day. Empty:
   *  no merge call. */
  mergeModel: z.string().default("haiku"),
  /** A group must come from at least this many separate requests,
   *  hand-offs or runs to be ranked. */
  minRefs: z.number().int().min(2).max(50).default(3),
  /** The nightly memory tidy (#2117): stage 5 of the same pass. It merges
   *  near-duplicate facts and notes and drops expired and long-unverified
   *  facts, then lists the changes for review; each can be undone. Before
   *  task notes expire it reads them once and writes one or two lasting
   *  facts per project (#3728). Off by default. Note merges and reading
   *  task notes are model calls: they also need `enabled` and count
   *  against `dailyUsd`. */
  tidy: z.object({
    enabled: z.boolean().default(false),
    /** A fact flagged unverified this many days ago is dropped. */
    staleDays: z.number().int().min(7).max(3650).default(90),
    /** At most this many changes per agent per night. */
    maxChangesPerAgent: z.number().int().min(1).max(200).default(20),
  }).default({}),
}).default({})

export const approvalsConfigSchema = z.object({
  /** A card without an `expires` gets this many days. */
  defaultExpiryDays: z.number().positive().max(365).default(3),
  /** No card waits longer than this, whatever the agent asked for. */
  maxExpiryDays: z.number().positive().max(365).default(30),
  /** How long "later" hides an item. */
  laterHours: z.number().positive().max(24 * 30).default(24),
  /** Tell the agent that raised a card when it is decided or expires. */
  notifyAgent: z.boolean().default(true),
  /** The mesh peer (`mesh.peers[].name`) whose inbox and popup take the
   *  cards agents on this node raise (#668). The result comes back here
   *  and reaches the agent. Unset: cards stay on this node. */
  forwardTo: z.string().min(1).optional(),
  /** At most one message a day: how many are waiting, and the most urgent. */
  digest: z.object({
    enabled: z.boolean().default(true),
    /** Local time, 24-hour HH:MM. */
    time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "use HH:MM, 24-hour").default("09:00"),
    /** A second list later the same day, local HH:MM, after `time`
     *  (#2467 item 6): what the daily cap kept back since the morning
     *  waits half a day, not a whole one. Unset: one digest a day. */
    secondTime: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "use HH:MM, 24-hour").optional(),
    /** IANA timezone for `time`. Unset: this machine's. */
    timezone: z.string().refine((tz) => {
      try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); return true } catch { return false }
    }, "unknown timezone").optional(),
    /** Where it goes. Unset: notifications.destination. */
    destination: z.object({
      channel: z.string(),
      chatId: z.string(),
      accountId: z.string().optional(),
    }).optional(),
  }).default({}),
  /** A popup on this Mac for new decision cards: sound, a spoken line,
   *  ready-made choices. Held during Focus. macOS only. */
  popup: z.object({
    enabled: z.boolean().default(false),
    /** "card": a small web window; "dialog": plain macOS dialogs. */
    style: z.enum(["card", "dialog"]).default("card"),
    /** The card's colours; "system" follows light or dark mode. */
    theme: z.enum(["system", "light", "dark"]).default("system"),
    /** Speak a short line when it opens. */
    speak: z.boolean().default(true),
    /** A macOS voice name for `say -v`. Unset: the system voice. */
    voice: z.string().regex(/^[\w .()-]+$/, "a voice name, as `say -v '?'` lists them").optional(),
    /** "chime" (a soft chime played by the card), a system sound from
     *  /System/Library/Sounds like Glass, or "" for none. */
    sound: z.string().regex(/^[\w -]*$/, "a sound name, like chime or Glass").default("chime"),
    volume: z.number().min(0).max(1).default(0.4),
    /** Seconds the popup waits for an answer; then the card stays in the inbox. */
    timeoutSeconds: z.number().int().min(10).max(3600).default(600),
  }).default({}),
  /** Check-ins (src/approvals/checkin.ts): a few times a day, waiting cards
   *  come back to the Mac card and the operator's open Apple Reminders get
   *  a card written by the agent that owns them. macOS only. */
  checkin: z.object({
    enabled: z.boolean().default(false),
    /** Local times of a normal pass: reminders due soon, and waiting cards. */
    times: z.array(z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "use HH:MM, 24-hour")).default(["11:00", "14:00", "17:00"]),
    /** Local time of the daily pass: every open reminder. */
    dailyAt: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "use HH:MM, 24-hour").default("09:00"),
    /** IANA timezone for the times. Unset: this machine's. */
    timezone: z.string().refine((tz) => {
      try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); return true } catch { return false }
    }, "unknown timezone").optional(),
    /** The operator's Reminders lists to look at. */
    lists: z.array(z.string().min(1)).default(["Reminders"]),
    /** Agent that writes cards for reminders without an agentx trailer. */
    agent: z.string().min(1).optional(),
    /** A normal pass takes reminders due within this many hours, or overdue. */
    dueWithinHours: z.number().positive().max(24 * 30).default(24),
    /** Most agents one pass asks to write a card, whatever they answer. */
    maxAsksPerPass: z.number().int().min(1).max(20).default(5),
    /** How long an agent may take to write one card, counted from the start
     *  of its turn. The turn is stopped at the limit. */
    composeTimeoutSeconds: z.number().int().min(30).max(3600).default(300),
    /** The decision helper (src/approvals/helper.ts, #2499), one step of
     *  each pass. Shadow only: it records what it would decide, park or
     *  discard, and changes nothing. */
    helper: z.object({
      enabled: z.boolean().default(false),
      /** A card waiting longer than this, or expiring within it, is looked at. */
      staleHours: z.number().positive().max(24 * 30).default(24),
      /** Earlier owner answers of the same kind, all the same, needed to decide. */
      minMatches: z.number().int().min(2).max(20).default(2),
      /** Least probability of the desk-triage seat for the card's class. */
      minConfidence: z.number().min(0.5).max(1).default(0.9),
      /** Most cards one pass looks at. */
      maxPerPass: z.number().int().min(1).max(200).default(20),
    }).default({}),
  }).default({}),
}).default({})

/** The Wall (#1180). `reportedIssues` (#1186): open issues a reporting job
 *  opened on a forge, found by their label and grouped by the reporter's
 *  dedupe signature on the Failures tab. Unset: not read, nothing shown. */
/** Numbers (src/numbers, #1826): tracked numbers with a history of
 *  readings. Agents make their own with the agentx_numbers tool; the
 *  owner sets numbers up here, and only here can a number read a shell
 *  command. Empty by default: nothing changes until a number exists. */
export const numbersConfigSchema = z.object({
  /** Numbers by id: name, owner, unit, target, direction (up or down),
   *  rhythm (daily, weekly, monthly), tags, source. */
  items: z.record(z.string(), z.record(z.string(), z.unknown())).default({}).superRefine((items, ctx) => {
    for (const [id, raw] of Object.entries(items)) {
      const parsed = parseNumberInput({ ...raw, id }, "config")
      if ("error" in parsed) ctx.addIssue({ code: z.ZodIssueCode.custom, path: [id], message: parsed.error })
      else if (!parsed.name) ctx.addIssue({ code: z.ZodIssueCode.custom, path: [id, "name"], message: "name is needed: what the number counts, in a few plain words" })
    }
  }),
  /** Minutes before a failed read is tried again. */
  retryMinutes: z.number().int().min(5).max(24 * 60).default(60),
  /** A number that misses its target twice in a row raises one decision
   *  card, raised for its owner agent (src/numbers/review.ts). Off: no card;
   *  the review list still shows it. */
  missedTwiceCard: z.boolean().default(true),
  /** An agent that reviews the owner's follow-up on a missed-twice card:
   *  told when the operator says yes. It gets the card itself when the
   *  number has no owner agent on this node. Unset: the owner alone. */
  reviewer: z.string().min(1).max(100).optional(),
  /** Funnels (#1826 N4) by id: a name and the steps in order, first to last.
   *  A step is a number's id, {number, name?} or {tag, name}: the sum of the
   *  numbers with that tag (src/numbers/funnel.ts). The Hub draws them.
   *  Unset by default: nothing changes until one is set up. */
  funnels: z.record(z.string().regex(/^[a-z0-9][\w.:-]*$/i, "a funnel id is letters, digits, dashes, dots or colons").max(80), z.unknown()).optional().superRefine((funnels, ctx) => {
    for (const [id, raw] of Object.entries(funnels ?? {})) {
      const parsed = parseFunnel(raw)
      if ("error" in parsed) ctx.addIssue({ code: z.ZodIssueCode.custom, path: [id], message: parsed.error })
    }
  }),
}).default({})

export const wallConfigSchema = z.object({
  reportedIssues: z.object({
    label: z.string().min(1).max(100),
    /** The signature is the first capture of this on the title. Unset, or
     *  no match: the title, normalized like the Failures tab's errors. */
    titleSignature: z.string().max(200).refine((s) => { try { new RegExp(s); return true } catch { return false } }, "not a valid regular expression").optional(),
    /** Where to look: one read of the labelled open issues per project. */
    sources: z.array(z.object({
      forge: z.enum(["github", "gitlab"]),
      project: z.string().regex(/^[\w.-]+(?:\/[\w.-]+)+$/, "owner/repo or group/project"),
    })).min(1).max(10),
  }).optional(),
  /** Signing in with a link sent by email (#1478). Needs `mail.sender` too. */
  signIn: z.object({
    /** The fixed address the mailed links start with, never the one a request
     *  came in on, e.g. https://studio.example-tailnet.ts.net */
    origin: z.string().regex(/^https:\/\/[^/\s]+$/, "an https origin, without a path"),
    /** A person's first sign-in raises a card for the owner. `auto` lets a
     *  member in without it; a client always gets the card. */
    firstSignIn: z.enum(["card", "auto"]).default("card"),
    /** Signing in with an OpenID Connect provider, such as Google (#1675).
     *  Its return address is `<origin>/member/signin/oidc/done`. */
    oidc: z.object({
      /** The button reads "Sign in with <name>". */
      name: z.string().min(1).max(40),
      /** e.g. https://accounts.google.com; its discovery document is read from there. */
      issuer: z.string().regex(/^https:\/\/[^\s]+[^/\s]$/, "an https address, without a trailing slash"),
      clientId: z.string().min(1),
      /** Only as "${VAR}", the value in .env (literalSecretProblems). */
      clientSecret: z.string().min(1),
      /** Only accounts of this hosted domain (Google Workspace). */
      hd: z.string().min(1).optional(),
    }).optional(),
  }).optional(),
}).default({})

export const daemonConfigSchema = z.object({
  gates: z.object({
    issueComplete: z.object({
      adapter: z.enum(["off", "shadow", "enforce"]).default("shadow"),
    }).default({}),
  }).default({}),
  node: z.object({
    id: z.string(),
    name: z.string(),
    /** The name people use for this machine, such as "Sam's MacBook,
     *  Paris". Alerts name the machine with it (#3171); unset, they give
     *  the node name and the computer's name. */
    label: z.string().optional(),
    bind: z.string().default("127.0.0.1:18800"),
    /** Default agent for voice/API calls that don't specify one (e.g. Siri) */
    defaultAgent: z.string().optional(),
    /** Time each address gets to connect before Node tries the next one,
     *  in ms. Node's own 250 ms fails every request on a slow link when the
     *  host also resolves IPv6 (#930). Applied at daemon start. */
    connectAttemptTimeoutMs: z.number().int().min(250).max(60_000).default(5000),
    /** Start each agent run with the small Rust helper, which passes its
     *  tool calls to this daemon, instead of a Node process of its own
     *  (#3811). The Node helper still runs where the small one is not
     *  installed or the daemon does not answer it. */
    lightHelper: z.boolean().default(false),
  }),
  providers: z.record(z.string(), providerConfigSchema).default({}),
  agents: z.record(z.string(), agentConfigSchema).default({}),
  /** Answers come with a visual when one helps to understand them (#3967,
   *  src/agents/visual-answers.ts): drawings on spoken answers where Lumen
   *  shows them, charts and tables in explanations in Hub chat. False turns
   *  it off for every agent that does not set its own. */
  visualAnswers: z.boolean().default(true),
  /** Monthly money budget for the whole fleet (#1162). Reaching it pauses
   *  every agent until the month ends or the cap is raised. */
  budget: monthlyBudgetSchema.optional(),
  /** Wiki-wide settings (#824). */
  wiki: z.object({
    /** The daily per-agent contribution and the merge that applies it.
     *  Both jobs are added to the schedule when at least one agent has
     *  `wiki.contribute.enabled`; a cron with the same id overrides them. */
    contributions: z.object({
      /** When each enabled agent reviews its day (cron, 5 fields). */
      schedule: z.string().default("40 22 * * *"),
      /** When the queued patches are applied. */
      mergeSchedule: z.string().default("20 23 * * *"),
      timezone: z.string().default("UTC"),
      /** Default per-agent, per-run model spend cap in USD. */
      maxCostUsd: z.number().min(0).max(20).default(0.5),
      /** Default model for the contribution call. */
      model: z.string().default("sonnet"),
    }).default({}),
    query: z.object({
      /** `wiki query` also searches other agents' readable pages and the
       *  root wiki's own pages. */
      shared: z.boolean().default(true),
      /** How pages are picked (#855). `summaries`: from the one-line page
       *  summaries `agentx wiki summarize` writes, then a live read.
       *  `catalog`: from titles, then a walk along the pages' links.
       *  `auto`: `summaries` once most of the agent's own pages have a
       *  summary (AUTO_SUMMARY_COVERAGE in src/wiki/query.ts), `catalog`
       *  until then. */
      method: z.enum(["auto", "summaries", "catalog"]).default("auto"),
      /** The agent's own pages shown to the model that picks. */
      candidates: z.number().int().min(1).max(50).default(12),
      /** Other agents' pages shown beside them. */
      sharedCandidates: z.number().int().min(0).max(50).default(4),
      /** The asking agent's own notes, searched beside its pages by the
       *  summaries method (#862). A note's `description` is its summary
       *  line. Only the agent's own notes: a note is private to the agent
       *  that wrote it. Off by default. */
      notes: z.object({
        enabled: z.boolean().default(false),
        /** Note types searched. `user` and `feedback` notes describe a
         *  person or the agent's own working rules and stay out. */
        types: z.array(z.string().min(1)).default(["project", "reference"]),
        /** Notes shown to the model that picks. */
        candidates: z.number().int().min(1).max(50).default(4),
      }).default({}),
      /** Most pages opened for one answer. */
      maxPages: z.number().int().min(1).max(10).default(3),
      /** Characters of each opened page given to the answer. */
      pageChars: z.number().int().min(200).max(40_000).default(4000),
      /** Pages linked from the picked ones also opened (#863), best
       *  summary line against the question first. 0: none. */
      linkedPages: z.number().int().min(0).max(10).default(0),
      /** Characters all linked pages together give to the answer. */
      linkedChars: z.number().int().min(200).max(40_000).default(6000),
      /** Model that picks pages from the summary lines. */
      navigatorModel: z.string().min(1).default("haiku"),
      /** Model that writes the answer. */
      answerModel: z.string().min(1).default("sonnet"),
      /** Before the answer, confirm at the source what may have changed
       *  since the pages were written. A model names the reads; code runs
       *  them, and each is one HTTP GET. Nothing runs until `sources`
       *  lists where to read. */
      live: z.object({
        enabled: z.boolean().default(true),
        /** Most reads for one question. */
        maxReads: z.number().int().min(0).max(20).default(6),
        /** Timeout of one read, in milliseconds. */
        timeoutMs: z.number().int().min(1000).max(120_000).default(15_000),
        /** Model that names the reads. */
        plannerModel: z.string().min(1).default("haiku"),
        sources: z.array(wikiLiveSourceSchema).default([]),
      }).default({}),
    }).default({}),
    /** One-line page summaries `wiki query` picks pages from (#855). */
    summaries: z.object({
      model: z.string().min(1).default("haiku"),
      /** Pages per model call. */
      batchSize: z.number().int().min(1).max(50).default(20),
      /** Longest summary, in words. */
      maxWords: z.number().int().min(5).max(120).default(35),
      /** When `agentx wiki summarize` runs on its own (cron, 5 fields).
       *  Unset: no job is added. */
      schedule: z.string().refine((v) => v.trim() === "" || isCronExpression(v), "expected a cron of 5 fields, such as \"30 23 * * *\"").optional(),
      timezone: z.string().refine(isTimeZone, "expected a time zone such as \"UTC\" or \"Europe/Paris\"").default("UTC"),
      /** Agent the job is filed under. Unset: `node.defaultAgent`, else
       *  the first agent. */
      agent: z.string().min(1).optional(),
    }).default({}),
    /** The chat bubble on every wiki page: the owner types an instruction and
     *  an agent researches it and edits the open page. */
    curator: z.object({
      enabled: z.boolean().default(true),
      /** Agent that answers. Unset: the page's owner agent. */
      agent: z.string().min(1).optional(),
    }).default({}),
    /** Owner approval of decision pages (#1778). When `required`, only
     *  decision pages the owner approved with `agentx wiki decisions approve`
     *  reach the owner-decisions block of a fresh session. Off: every recent
     *  decision page does, as #1776 specifies. */
    decisionApprovals: z.object({
      required: z.boolean().default(false),
    }).default({}),
    /** What the wiki block at a fresh start lists (#2002). "counts": one
     *  line per article type with its count, and the search command.
     *  "titles": every title, as before #2002. Set "titles" again if
     *  owner_check_mismatch or owner_reopened rise after the trim. */
    startCatalog: z.enum(["counts", "titles"]).default("counts"),
  }).default({}),
  channels: channelsConfigSchema.default({}),
  crons: z.record(z.string(), cronJobSchema).default({}),
  /** Built-in readers the daemon reads on a timer, no model (#863):
   *  `sensors.<id>` with levels that wake an agent or push to the owner.
   *  See src/sensors/config.ts. */
  sensors: sensorsConfigSchema,
  /** What may run outside AgentX on this machine (#863), by launchd label
   *  or crontab line: owner, why, and during the migration `until`. An
   *  entry past its until shows on the Wall for its owner. */
  allowedHostJobs: allowedHostJobsSchema,
  /** One message a day that lists only what is wrong: failed or missed
   *  schedules, stuck requests, paused agents (#1289). Nothing wrong,
   *  nothing sent. See src/crons/exceptions-digest.ts. */
  exceptionsDigest: z.object({
    enabled: z.boolean().default(false),
    /** Local time, 24-hour HH:MM. */
    time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "use HH:MM, 24-hour").default("09:00"),
    /** IANA timezone for `time`. Unset: this machine's. */
    timezone: z.string().refine((tz) => {
      try { new Intl.DateTimeFormat("en-US", { timeZone: tz }); return true } catch { return false }
    }, "unknown timezone").optional(),
    /** Where it goes. Unset: notifications.destination. */
    destination: z.object({
      channel: z.string(),
      chatId: z.string(),
      accountId: z.string().optional(),
    }).optional(),
  }).default({}),
  /** Notes agents leave for the wiki observe/sweep run (#825). */
  wikiNotes: wikiNotesSchema.default({}),
  services: z.record(z.string(), serviceSchema).default({}),
  notifications: notificationsSchema,
  /** The hours the owner sleeps, for work that is best done then: the
   *  nightly learning (#3342), and upgrades (#2968). Unset: the calls' own
   *  quiet hours. */
  quietHours: quietHoursSchema.optional(),
  calls: callsSchema,
  /** Watched WhatsApp chats triaged by an agent (src/whatsapp-triage). */
  whatsappTriage: whatsappTriageSchema,
  /** Linear and Jira issues as work for agents and as review criteria (#1292). */
  trackers: trackersConfigSchema,
  approvals: approvalsConfigSchema,
  /** Mail AgentX sends itself (#1478). Unset: it sends none. */
  mail: z.object({
    sender: mailSenderSchema.optional(),
  }).default({}),
  /** Quality gates for agent-written changes (#987). Each is off by default. */
  quality: z.object({
    /** Spec-first tests (#992): for an issue that names a pilot path and
     *  goes to a Claude cloud session, a separate test agent writes tests
     *  from the issue text only and pushes them to `spec-tests/issue-N` for
     *  the coding session to merge. See src/agents/spec-tests.ts. */
    specTests: z.object({
      enabled: z.boolean().default(false),
      /** Path prefixes; an issue that names one of them is in the pilot. */
      paths: z.array(z.string().min(1)).default(["src/daemon"]),
      /** The test agent's name: the spec-test commit's author. Must not be
       *  the coding agent's id. */
      agent: z.string().min(1).default("spec-tests"),
      /** Model for the test agent. Unset: the `claude` CLI default. */
      model: z.string().min(1).optional(),
      /** USD cap for one issue's test agent run; it stops when spent. */
      maxCostPerIssue: z.number().positive().max(100).default(2),
      /** Minutes cap for one issue's test agent run. */
      maxMinutes: z.number().int().min(1).max(120).default(20),
    }).default({}),
    /** Canary soak (#993): `agentx daemon deploy` only ships a commit that
     *  has run on this (local) daemon for soakMinutes without new trouble.
     *  Judged from the boot log and task history (src/daemon/canary-soak). */
    canary: z.object({
      /** Deploy reads only this key from the raw file (no .env, no
       *  validation), so only a literal `true` turns the gate on. */
      enabled: z.boolean().default(false),
      soakMinutes: z.number().int().min(1).max(10_080).default(120),
      thresholds: z.object({
        /** Clean restarts allowed during the soak (not counting the one
         *  that started it). */
        maxRestarts: z.number().int().min(0).default(1),
        /** Unclean stops (crash, kill) allowed during the soak. */
        maxCrashes: z.number().int().min(0).default(0),
        /** Failed or timed-out tasks allowed during the soak (stopped ones
         *  do not count). */
        maxFailedTasks: z.number().int().min(0).default(3),
        /** Largest rise in the share of failed tasks vs the previous
         *  release, as a fraction (0.1 = 10 percentage points). */
        maxErrorRateIncrease: z.number().min(0).max(1).default(0.1),
        /** Fewer tasks than this during the soak skips the rate check. */
        minTasksForRate: z.number().int().min(1).default(10),
      }).default({}),
    }).default({}),
    /** Pre-merge review gate (#990): a different agent, in a fresh
     *  session, checks an agent's pull request against its linked issue
     *  and posts the commit status `agentx/review` on the head commit. */
    reviewGate: reviewGateConfigSchema,
    /** Merge policy (#1047): core paths need a person's approval; the
     *  commit status `agentx/merge-policy` says which a PR is. */
    mergePolicy: mergePolicyConfigSchema,
    /** Merge-ready cue (#2467 item 9): `pr.merge_ready` when a PR is
     *  Ready and its review passed on its head. */
    mergeReady: mergeReadyConfigSchema,
  }).default({}),
  /** How a daemon stop treats runs still in flight. */
  shutdown: z.object({
    /** Wait this long for runs to finish before cutting them off (they are
     *  then resumed or reported after the restart). Unset: the
     *  AGENTX_DRAIN_TIMEOUT_MS env var, else 300 s. Keep the service
     *  manager's stop timeout above it, or it kills the daemon mid-wait. */
    drainTimeoutSeconds: z.number().int().min(0).max(86_400).optional(),
    /** Who may ask for "restart when idle", and what happens to the others.
     *  Unset: any caller may, and onTimeout "restart" is honoured. */
    restart: z.object({
      /** Regular expression matched against the request's `by`. Requests
       *  from anyone else are held until `window`, or refused when there
       *  is no window. */
      allowBy: z.string().optional(),
      /** Local time "HH:MM" at which held requests start an idle-only wait. */
      window: z.string().regex(/^\d{1,2}:\d{2}$/, "window must be HH:MM").optional(),
      /** How long that wait lasts before it gives up. */
      windowWaitMinutes: z.number().int().min(1).max(1440).default(180),
      /** Turn every request into an idle-only one: a wait that runs out
       *  gives up instead of restarting over running work. */
      forbidOnTimeoutRestart: z.boolean().default(false),
    }).default({}),
  }).default({}),
  /** What happens to runs a restart cuts off (agents/resume). Chat messages
   *  are resumed in their chat; scheduled jobs never are (the next run
   *  covers them); everything else is reported unless its channel is in
   *  directChannels. */
  resume: z.object({
    enabled: z.boolean().default(true),
    /** Older runs are reported, not resumed. */
    maxAgeMinutes: z.number().int().positive().default(30),
    /** A run cut off while resuming is not retried past this. */
    maxAttempts: z.number().int().min(0).default(1),
    /** Channels whose runs are only reported, even from a chat. */
    reportOnlyChannels: z.array(z.string()).default([]),
    /** Non-chat runs (voice, agent-to-agent, webhooks…) resumed on these
     *  channels. Their answer isn't delivered anywhere; opt in only for
     *  runs whose work is the point. */
    directChannels: z.array(z.string()).default([]),
    /** This many restarts within the window pauses resuming. */
    crashLoop: z.object({
      restarts: z.number().int().positive().default(3),
      windowMinutes: z.number().positive().default(10),
    }).default({}),
    /** A run stopped at its agent's time limit (maxExecutionMinutes) is
     *  continued by its job's wake, with a note, under the job's caps
     *  (#1257, #1861). Scheduled jobs and workflow steps never are. */
    timeLimit: z.object({
      enabled: z.boolean().default(true),
    }).default({}),
  }).default({}),
  /** A run of agent work ends by stating its job's state: done (proof),
   *  continue, waiting or blocked (#1861 phase 2, agents/run-state.ts).
   *  One that states nothing is asked once in the same session; still
   *  nothing, its answer says the job is stalled. Chat with a person is
   *  never checked. */
  jobState: z.object({
    enabled: z.boolean().default(true),
    channels: z.array(z.string()).default(["a2a", "cron", "reminder", "events"]),
  }).default({}),
  /** One run at a time per agent and named home (#2084): while a run of
   *  an agent works on an issue, pull request or merge request, another
   *  run of that agent on the same home waits for it to end. Awaited
   *  callers wait within their slot-wait budget and are refused
   *  (`home_busy`, never run) past it; a forge comment waits its turn.
   *  Off: as before (only the same-home note).
   *  The lease is a row in `coord_leases` (#2150 PR D): a local run's row
   *  has no expiry; a guest's claim lasts `guestTtlMinutes` and renews
   *  with each claim. */
  homeLease: z.object({
    enabled: z.boolean().default(true),
    guestTtlMinutes: z.number().int().min(1).max(120).default(10),
  }).default({}),
  /** Admission queue (src/admission, #1521): every new agent session waits
   *  in one priority queue until the node has room (memory, swap, disk,
   *  load), is under its session caps, and the start pace allows it.
   *  Read it with GET /api/queue or `agentx queue`. */
  admission: z.object({
    enabled: z.boolean().default(true),
    /** "observe" only logs what it would hold. */
    mode: z.enum(["enforce", "observe"]).default("enforce"),
    /** Agent tiers that go through the queue (those that start a local process). */
    tiers: z.array(z.string()).default(["claude-code", "codex-cli", "opencode", "antigravity-cli"]),
    /** Most live sessions on this node; 0 = one per GB above the first 2 GB (min 2). */
    maxSessions: z.number().int().min(0).default(0),
    /** Owner turns may go this many over maxSessions (never over resources). */
    ownerExtraSessions: z.number().int().min(0).default(1),
    /** Helper runs started by a running session may go this many over
     *  maxSessions, so parents waiting on helpers cannot fill the node. */
    delegationHeadroom: z.number().int().min(0).default(2),
    /** Hold below this available memory: the larger of MB and percent. */
    minAvailableMemoryMB: z.number().int().min(0).default(512),
    minAvailableMemoryPercent: z.number().min(0).max(90).default(10),
    /** Hold above this swap in use; 0 = half the swap size, or three
     *  quarters of the memory size where swap grows on demand (macOS). */
    maxSwapUsedMB: z.number().int().min(0).default(0),
    /** Hold below this free disk where the daemon runs; 0 = no check. */
    minDiskFreeMB: z.number().int().min(0).default(2048),
    /** Hold above this 1-minute load average per CPU; 0 = no check. */
    maxLoadPerCpu: z.number().min(0).default(2),
    /** Least seconds between two starts (owner turns excepted). */
    minStartGapSeconds: z.number().min(0).default(10),
    /** After the daemon starts: at most startsPerInterval starts every
     *  intervalSeconds, for windowSeconds (owner turns excepted). */
    boot: z.object({
      windowSeconds: z.number().int().min(0).default(300),
      startsPerInterval: z.number().int().min(0).default(2),
      intervalSeconds: z.number().int().min(1).default(30),
    }).default({}),
    /** With nothing of ours running, one run starts even when resources
     *  are short: the pressure is not ours. */
    allowOneWhenIdle: z.boolean().default(true),
    /** A run still waiting after this many minutes is refused in plain
     *  words; 0 = wait as long as it takes. */
    maxWaitMinutes: z.number().int().min(0).default(60),
    /** One written line, on the thread, to a person whose chat message has
     *  waited afterSeconds in this queue; 0 = off. Only these channels.
     *  The text has no numbers, host names or client detail. */
    waitNotice: z.object({
      afterSeconds: z.number().int().min(0).default(120),
      channels: z.array(z.string()).default(["gitlab"]),
    }).default({}),
    /** Seconds between resource re-reads while work waits. */
    sampleSeconds: z.number().int().min(1).max(60).default(5),
    /** Named caps, e.g. { "browser": { "max": 1, "agents": ["web-tester"] } }. */
    classes: z.record(z.string(), z.object({
      max: z.number().int().min(0),
      agents: z.array(z.string()).optional(),
      channels: z.array(z.string()).optional(),
    })).default({}),
    /** While runs wait on memory or swap, close idle sessions a few at a
     *  time, ahead of processPool.maxIdleSeconds. */
    closeIdle: z.object({
      enabled: z.boolean().default(true),
      /** Most sessions closed per round. */
      maxPerRound: z.number().int().min(1).default(3),
      /** Never close a session quiet for less than this. */
      minQuietSeconds: z.number().int().min(0).default(60),
      /** Seconds between rounds, so the next reading shows the last one. */
      settleSeconds: z.number().int().min(1).default(30),
    }).default({}),
    /** Queue order: owner > critical > normal > background, then age. */
    priority: z.object({
      ownerChannels: z.array(z.string()).default(["voice", "app"]),
      /** config.people ids whose turns run at owner priority. */
      ownerPeople: z.array(z.string()).default([]),
      criticalAgents: z.array(z.string()).default([]),
      backgroundChannels: z.array(z.string()).default(["cron", "heartbeat", "routine"]),
    }).default({}),
  }).default({}),
  /** The agents' own Chrome (scripts/agent-chrome.sh), closed after this many
   *  minutes without use and opened again on the next connection to its port
   *  (src/daemon/idle-chrome.ts, #3855). 0: never closed. */
  agentChrome: z.object({
    idleCloseMinutes: z.number().int().min(0).default(0),
  }).default({}),
  /** Self-care (src/daemon/self-care.ts, #2914): every few minutes the
   *  daemon reads its machine and does the safe fixes on its own (big logs,
   *  old scratch, leftover claude/codex; caches and old releases when disk
   *  is low). AGENTX_SELF_CARE=off turns it off without a config change (the
   *  daemon reads it at start, so it needs a restart). */
  selfCare: z.object({
    enabled: z.boolean().default(true),
    intervalMinutes: z.number().int().min(1).default(5),
    /** Under this much free disk the npm/pnpm caches and old releases go. */
    lowDiskMB: z.number().int().min(0).default(5120),
    /** Memory footprint limit in MB per AgentX program (program-memory.ts);
     *  over it for 3 readings, program.memory_high is sent. 0 turns one off. */
    programLimitsMB: z.record(z.enum(["daemon", "board", "speech", "agent session"]), z.number().int().min(0)).default({}),
    /** Old claude/codex conversations moved to a place you own
     *  (self-care-archive.ts). No destination: nothing is archived. */
    archive: z.object({
      /** card: suggest it, act on a tap; auto: do it when disk is low; off. */
      mode: z.enum(["card", "auto", "off"]).default("card"),
      olderThanDays: z.number().int().min(1).default(30),
      destination: z.discriminatedUnion("kind", [
        z.object({ kind: z.literal("ssh"), host: z.string().min(1), path: z.string().min(1) }),
        z.object({ kind: z.literal("folder"), path: z.string().min(1) }),
      ]).optional(),
    }).default({}),
  }).default({}),
  /** Sensors only emit (src/incidents, the owner 2026-12-09): each line, when
   *  crossed, sends its named event (machine.disk_low, machine.memory_low,
   *  machine.swap_high, session.limit, queue.held, channel.down) and `<name>_ok` once it
   *  is back. The agent that subscribes to the event acts; an event nobody
   *  takes stays in `agentx incidents` and the queue view as unhandled. */
  incidentSensors: z.object({
    enabled: z.boolean().default(true),
    everySeconds: z.number().int().min(20).default(60),
    diskLowMB: z.number().int().min(0).default(5120),
    memoryLowMB: z.number().int().min(0).default(1024),
    swapHighMB: z.number().int().min(0).default(8192),
    /** Share of the Claude 5-hour window, 0..1. */
    sessionLimitShare: z.number().min(0).max(1).default(0.9),
    queueHeldMinutes: z.number().int().min(1).default(15),
    repeatMinutes: z.number().int().min(1).default(60),
    margin: z.number().min(0).max(1).default(0.1),
  }).default({}),
  /** What the node reports about its own environment (src/node-env,
   *  #1531): GET /api/node, `agentx node` and the MCP tool `agentx_node`. */
  environment: z.object({
    /** The programs agents depend on; their versions are read at boot and
     *  every `toolsRefreshHours`. A name runs `<name> --version`; an object
     *  names the command and arguments to run instead. */
    tools: z.array(z.union([
      z.string().min(1),
      z.object({
        name: z.string().min(1),
        command: z.string().min(1).optional(),
        args: z.array(z.string()).default(["--version"]),
      }),
    ])).default(["claude", "codex", "git", "gh", "glab", "node", "pnpm", "npm", "python3", "docker"]),
    toolsRefreshHours: z.number().min(0.25).max(168).default(6),
  }).default({}),
  /** Workspace history (agents/workspace-history, #3072): each agent
   *  workspace is its own git repo, committed when one of its runs ends. */
  workspaceHistory: z.object({
    enabled: z.boolean().default(true),
  }).default({}),
  /** Stop and resume signals (agents/signals, #857): stop a running task
   *  cleanly, keep the agent's resume plan, resume it later. The owner may
   *  always signal; an agent may signal tasks it dispatched, or any task
   *  when listed in allowAgents; a mesh peer only when listed in allowPeers. */
  signals: z.object({
    enabled: z.boolean().default(true),
    /** How long the stopped agent gets to write its resume plan. Past it,
     *  the wind-down is stopped and a plan is built from the trace. */
    windDownSeconds: z.number().int().min(10).max(1800).default(120),
    /** Agents that may stop or resume any agent's task here ("*" for all). */
    allowAgents: z.array(z.string().min(1)).default([]),
    /** Mesh peers (node names) whose stop and resume signals are accepted. */
    allowPeers: z.array(z.string().min(1)).default([]),
    /** Loop brake: most signals one root id may carry in a day. */
    maxPerRoot: z.number().int().min(1).max(100).default(6),
    /** Save the uncommitted work of a stopped task's background builders
     *  as a local agentx/wip/<taskId> branch in each git folder they
     *  changed. Off: nothing is written, the folders are listed as not saved. */
    saveBuilderWork: z.boolean().default(true),
  }).default({}),
  /** Open requests (src/requests, #356): what a person asked an agent for
   *  is recorded and followed until it is done, declined or dropped. Off
   *  by default. */
  requests: requestsConfigSchema,
  /** Precedent cards (#2619): one line per merged PR, closed request and
   *  founding rule, shown to new briefs of the same area. */
  precedents: precedentsConfigSchema,
  numbers: numbersConfigSchema,
  people: peopleConfigSchema,
  members: membersConfigSchema,
  /** Weekly quality report posted on the epic issue (src/quality, #994).
   *  Off by default. */
  qualityReport: qualityReportConfigSchema,
  /** Self-improvement from failure signals (src/improve, #1783). Model
   *  calls off by default; daily dollar and card caps enforced in code. */
  improve: improveConfigSchema,
  /** Hand due Apple Reminders back to the agent that created them
   *  (src/reminders). macOS only; reads reminders whose notes end with the
   *  mac-pim skill's `agentx: agent=<id>` trailer. */
  reminders: z.object({
    enabled: z.boolean().default(false),
    /** Reminders lists to watch. */
    lists: z.array(z.string().min(1)).default(["AgentX"]),
    pollSeconds: z.number().int().min(15).default(60),
    /** Overdue by more than this (the daemon was down): reported, not run. */
    lookbackHours: z.number().positive().default(24),
    /** The remindctl binary, when it isn't on the daemon's PATH. */
    command: z.string().min(1).default("remindctl"),
  }).default({}),
  /** The OS layer (src/native, #1062): banners, sounds, Focus and the OS
   *  task app go through one adapter per OS. "none" turns it off here. */
  native: z.object({
    adapter: z.enum(["auto", "none"]).default("auto"),
    /** The Reminders mirror (src/approvals/mirror.ts, #1062): each waiting
     *  card and request becomes a task in the OS task app. Off by default. */
    mirror: z.object({
      enabled: z.boolean().default(false),
      /** Not "AgentX": that is reminders.lists' default, and a list both
       *  mirrored and watched would loop. */
      list: z.string().min(1).refine((l) => !l.startsWith("-"), "must not start with \"-\"").default("AgentX Desk"),
      dueAfterMinutes: z.number().int().min(0).max(1440).default(5),
      include: z.array(z.enum(["card", "request"])).min(1).default(["card", "request"]),
      /** Where the owner answers. Unset: Needs you on the local dashboard's Hub. */
      answerUrl: z.string().url().optional(),
    }).default({}),
    /** The mesh peer that has the owner's notes app, for a node without
     *  one. Unset: approvals.forwardTo. */
    forwardTo: z.string().min(1).optional(),
    /** Ideas to the owner's notes app (agentx_note, src/native/notes-api.ts).
     *  Off by default. */
    notes: z.object({
      enabled: z.boolean().default(false),
      folder: z.string().min(1).default("AgentX"),
      perAgentPerDay: z.number().int().min(1).max(50).default(10),
    }).default({}),
  }).default({}),
  /** The phone app (/app) beyond pairing and notifications (#676). */
  app: z.object({
    /** The AgentX Android app (apps/android). Chrome shows it full screen,
     *  without an address bar, only when this computer vouches for it at
     *  /.well-known/assetlinks.json; with no fingerprints there is nothing
     *  to vouch for and that address answers 404. */
    android: z.object({
      /** applicationId the Android app was built with. */
      packageName: z.string().regex(/^[a-zA-Z][\w]*(\.[a-zA-Z][\w]*)+$/, "must look like com.example.app").default("dev.agentx.phone"),
      /** SHA-256 fingerprints of the key(s) that signed it, as AB:CD:… */
      certFingerprints: z.array(z.string().regex(/^([0-9A-Fa-f]{2}:){31}[0-9A-Fa-f]{2}$/, "must be 32 hex pairs separated by colons")).default([]),
    }).default({}),
    /** Place reminders: places the Android app watches as geofences, and
     *  what to do when the phone arrives or leaves (src/places). */
    places: z.object({
      enabled: z.boolean().default(true),
      /** Where places and their reminders are kept. Relative paths resolve
       *  from the folder holding agentx.json. */
      file: z.string().min(1).default(".agentx/places.json"),
      defaultRadiusMeters: z.number().int().min(50).max(50_000).default(150),
      /** Android rarely notices a smaller circle reliably. */
      minRadiusMeters: z.number().int().min(50).max(50_000).default(100),
      maxRadiusMeters: z.number().int().min(50).max(50_000).default(5000),
      /** Android lets one app watch at most 100 places. */
      maxPlaces: z.number().int().min(1).max(100).default(50),
      maxRulesPerPlace: z.number().int().min(1).max(50).default(10),
      /** A repeating reminder fires at most once in this window, so a
       *  phone hovering at the edge of a place doesn't buzz again and again. */
      cooldownMinutes: z.number().int().min(0).max(1440).default(10),
      /** A crossing the phone could only report later (no signal) is
       *  dropped once it is older than this. */
      maxEventAgeMinutes: z.number().int().min(1).max(1440).default(30),
      /** How often the Android app checks for changed places, in minutes.
       *  Android runs background checks at most every 15 minutes. */
      syncMinutes: z.number().int().min(15).max(1440).default(60),
    }).default({}),
    /** Pinned pages: https pages the owner opens from a button in the
     *  phone app (#1120). Added, renamed and removed from the app or with
     *  `agentx app pin`. */
    pins: z.object({
      /** Where the list is kept. Relative paths resolve from the folder
       *  the daemon runs in (the one holding agentx.json). */
      file: z.string().min(1).default(".agentx/app-pins.json"),
      max: z.number().int().min(1).max(50).default(12),
      /** Buttons for every paired phone, set here rather than in the app
       *  (#1121). Read only from the phone and `agentx app`; they count
       *  toward `max`. https only, with no user name or password. */
      pages: z.array(z.object({
        label: z.string().trim().min(1).max(40),
        url: z.string().max(2000).refine((u) => {
          try { const x = new URL(u); return x.protocol === "https:" && !!x.hostname && !x.username && !x.password } catch { return false }
        }, "must be an https:// address with no user name or password"),
      }).strict()).max(50).default([]),
    }).refine((p) => p.pages.length <= p.max, {
      path: ["pages"],
      message: "has more pages than app.pins.max allows; raise app.pins.max or remove some pages",
    }).default({}),
  }).default({}),
  /** `agentx demo`, read from the agentx.json in the folder it runs from. */
  demo: z.object({
    /** Seconds each startup step (node /health, dashboard /live, mesh
     *  discovery) may take. Unset: AGENTX_DEMO_STARTUP_TIMEOUT, else 60 s
     *  scaled up by the load average (src/commands/demo-startup.ts). */
    startupTimeoutSeconds: z.number().int().positive().max(3600).optional(),
  }).default({}),
  /** The in-process event bus (src/events). `ringSize` bounds how many
   *  recent events GET /events/recent can return. */
  events: z.object({
    ringSize: z.number().int().min(1).max(100_000).default(1000),
    /** A waiting job is woken by the event it waits on: its hand-off's
     *  answer, its child job's end, a person on its home issue (#3194 PR 3,
     *  events/job-listeners.ts). Off: only its check time wakes it. */
    jobListeners: z.boolean().default(true),
    /** A job whose run ends `continue` with no time is resumed by that
     *  move's own job.state event (#3194 PR 4, events/job-resume.ts). Off:
     *  it waits an hour, as before. A time it names is kept either way. */
    jobResume: z.boolean().default(true),
  }).default({}),
  screen: screenSchema,
  mesh: meshConfigSchema.default({}),
  /** The situation check and its tuning call (#2490, src/tuning): what
   *  changed since a scheduled or woken run's last run, at the top of it. */
  tuning: z.object({
    /** Off: runs start without a situation check, and peers get no answer. */
    enabled: z.boolean().default(true),
    /** Ask agents that worked on the same issue since the last run. Off:
     *  only what the daemons know. */
    askAgents: z.boolean().default(true),
    /** How long a run may wait for those agents before it starts. */
    replyWindowSeconds: z.number().int().min(30).max(600).default(120),
    /** Agents asked per call, on each node. */
    maxAgents: z.number().int().min(1).max(5).default(2),
  }).default({}),
  /** SSH servers an issue can run on, chosen from the Hub as `ssh:<name>`
   *  (#2104 PR 2, src/agents/ssh-run.ts). This daemon runs the agent there
   *  over SSH; the box needs its own git access and a signed-in `claude`. */
  sshServers: z.array(sshServerSchema).default([]).superRefine((list, ctx) => {
    const seen = new Set<string>()
    for (const s of list) {
      if (seen.has(s.name)) ctx.addIssue({ code: z.ZodIssueCode.custom, message: `sshServers: "${s.name}" is listed twice` })
      seen.add(s.name)
    }
  }),
  /** Voices for agents on mesh peers, keyed by remote agent id, or by
   *  "<peer>/<id>" for one peer's agent (it wins over the id). The Mac
   *  speaks for them, so their nodes need no ElevenLabs key. Unset fields
   *  are derived from the agent card; see src/voice/mesh-voice.ts. */
  meshVoices: z.record(z.string(), voiceSchema.omit({ rate: true, priority: true, hotkey: true }).extend({
    /** What to call the agent aloud, e.g. "Atlas" for "Main Agent". */
    name: z.string().optional(),
  })).default({}),
  /** How agents speak. The free system voices by default; ElevenLabs is an
   *  opt-in upgrade. Each agent's `voice` block can override the provider
   *  and pick its voice; see src/voice/agent-voice.ts. */
  voice: z.object({
    /** Apps no agent reads for a lesson, clicks, types or presses keys in.
     *  Replaces the default list (password managers). */
    excludedApps: z.array(z.string()).optional(),
    provider: voiceProviderSchema.default("system"),
    /** When ElevenLabs cannot speak (no key, an error): the system voice,
     *  or silence. */
    fallback: z.enum(["system", "none"]).default("system"),
    /** The system voice for agents without one of their own (see
     *  systemVoiceSchema). Unset: each agent gets its own. */
    system: systemVoiceSchema.optional(),
    /** Language for assigned system voices, e.g. "en", "fr-FR". */
    locale: z.string().default("en"),
    /** What agents call the person they talk with, e.g. a first name.
     *  Unset: "the user". */
    listener: z.string().optional(),
    /** How a word is said aloud without changing how it is written
     *  (#433): each pair's `written` form, matched as a whole word
     *  without case, is spoken as `spoken`. `languages` ("en", "fr",
     *  "ar") limits a pair to lines in those languages. Only speech
     *  changes; cards, transcripts and messages keep the written form.
     *  See src/voice/pronounce.ts. */
    pronunciations: z.array(z.object({
      written: z.string().trim().min(1).max(80),
      spoken: z.string().trim().min(1).max(120),
      languages: z.array(z.enum(["en", "fr", "ar"])).optional(),
      /** What speech to text hears instead (#2996): put back as `written`
       *  in live talks and recordings. With `languages`, only in text in
       *  those languages, for a form that is also a real word (#3939). */
      heard: z.array(z.union([
        z.string().trim().min(1).max(80),
        z.object({ text: z.string().trim().min(1).max(80), languages: z.array(z.enum(["en", "fr", "ar"])).min(1) }).strict(),
      ])).max(10).optional(),
    }).strict()).max(200).default([]),
    /** The agent's drawn pointer and name tag during a lesson. false: it
     *  is never drawn, and a lesson is spoken only. */
    pointer: z.boolean().default(true),
    /** AgentX Voice speech to text: "auto" uses ElevenLabs when a key is
     *  set and the local Whisper otherwise; "elevenlabs", "openai", "gemini",
     *  "google" or "local" pick one (a cloud engine with no key, or one that
     *  fails, falls back to the rest of the order; only "local" and "auto"
     *  never send audio to OpenAI or Google). */
    stt: z.enum(["auto", "elevenlabs", "openai", "gemini", "google", "local"]).default("auto"),
    /** A language's own speech-to-text engine (#3908), for recordings (the
     *  phone app, voice notes, the Mac orb's last step). A language left out
     *  uses `stt`; so does a recording whose language is not clear. */
    sttByLanguage: z.object({
      ar: z.enum(LANGUAGE_ENGINES).optional(),
      fr: z.enum(LANGUAGE_ENGINES).optional(),
      en: z.enum(LANGUAGE_ENGINES).optional(),
    }).strict().optional(),
    /** Phone voice input where the daemon has no ffmpeg to measure a
     *  recording's length: refused by default, since the 2 MB cap alone
     *  lets through ~40 minutes of low-bitrate audio. true accepts it. */
    allowUnmeasured: z.boolean().default(false),
    /** Longest answer said aloud, in characters. A longer one stops at
     *  its last whole sentence inside this and says the rest is on
     *  screen; the written answer is always shown whole. The minimum
     *  keeps a cut answer over the 280 characters the Mac pill opens
     *  at (AnswerView.isWorthShowing), so "on screen" stays true. */
    spokenMaxChars: z.number().int().min(300).max(1500).default(SPOKEN_MAX_CHARS),
    /** A voice turn that runs tools says its first sentence (the answer,
     *  or what the agent is about to do) as soon as the agent writes it,
     *  before the work is done (src/voice/first-line.ts). The AgentX Voice
     *  app hears it when the answer would play at once (a call, or
     *  `answers: "play"`); the desktop orb shows it on its pill. false:
     *  the whole answer at the end only, as before. */
    firstLine: z.boolean().default(true),
    /** A transcript with no words (empty, or only bracketed markers such
     *  as "[background noise]") gets a fixed reply from /ask and wakes no
     *  agent. `markers` is what counts as a marker, without the brackets. */
    noiseFilter: z.object({
      enabled: z.boolean().default(true),
      markers: z.array(z.string()).default(NOISE_MARKERS),
    }).default({}),
    /** The on-device engine behind "local" and every fallback:
     *  whisper.cpp (all languages) or Parakeet (Core ML, 25
     *  European languages, no Arabic; 483 MB downloaded on first use into
     *  ~/.agentx/models). whisper.cpp answers until Parakeet is ready.
     *  A saved "mlx-whisper" (the Python Whisper, removed) is read as "whisper-cpp". */
    localStt: z.preprocess((v) => (v === "mlx-whisper" ? "whisper-cpp" : v), z.enum(["whisper-cpp", "parakeet"])).default("whisper-cpp"),
    /** How AgentX Voice hears the end of a hands-free turn: "vad" (Silero
     *  voice detection, 0.9 MB downloaded on first use; the volume
     *  threshold until then) or "volume" (the old fixed threshold). */
    endOfTurn: z.enum(["vad", "volume"]).default("vad"),
    /** AgentX Voice shortcuts: hold `talk` to speak, `stop` silences every
     *  voice, `paste` is smart paste. */
    hotkeys: z.object({
      talk: hotkeySchema.default(DEFAULT_HOTKEYS.talk),
      stop: hotkeySchema.default(DEFAULT_HOTKEYS.stop),
      paste: hotkeySchema.default(DEFAULT_HOTKEYS.paste),
    }).default({}),
    /** What shows the assistant's state in AgentX Voice: the "orb" at
     *  the pill's head, or the "character", the orb grown into a small
     *  creature that hovers above the bottom edge of the screen. */
    look: z.enum(VOICE_LOOKS).default("orb"),
    /** AgentX Voice starts with its pill reduced to the orb alone: a
     *  small circle the person can drag, so it does not sit over the
     *  page being worked on. Off: the full pill. */
    startReduced: z.boolean().default(true),
    /** AgentX Voice, reduced to its orb (#3573): the words (what it hears,
     *  says or shows) open over the orb only while the pointer is on it.
     *  On: they open by themselves, as before. */
    orbTextAlways: z.boolean().default(false),
    /** AgentX Voice, when an answer is ready (#1455): "wait" keeps it as
     *  "not heard" in the open-requests list, with one soft sound, until
     *  the person picks it; "play" plays it at once, as before. */
    answers: z.enum(["wait", "play"]).default("wait"),
    /** The Mac alert sound played once when an answer is ready and waits. */
    readySound: z.enum(VOICE_READY_SOUNDS).default("Pop"),
    /** AgentX Voice opens the open-requests list after half a second's
     *  hover on the pill. Off: only a click or the list shortcut opens it. */
    listOnHover: z.boolean().default(true),
    /** The character takes a slow stroll beside where it rests when it
     *  has nothing to do. Off: it moves only out of the pointer's way. */
    stroll: z.boolean().default(false),
    /** How often the character plays a small animation by itself when
     *  it has nothing to do: a look around, a hop, a sway, and a yawn
     *  before it dozes. "off": none. */
    animations: z.enum(VOICE_ANIMATIONS).default("sometimes"),
    /** The orb and character palette of an agent that set neither
     *  presence.palette nor presence.color. */
    palette: z.enum(ORB_PALETTE_IDS).default(DEFAULT_PALETTE),
    /** The floor (#924): something that speaks or draws by itself, such
     *  as a demo script or a screen recording, takes it for a while and
     *  everything else waits: agents' spoken answers, notices, the
     *  character. See src/voice/floor.ts. Off: nobody can take it. */
    floor: z.object({
      enabled: z.boolean().default(true),
      /** Seconds a holder keeps the floor when it names no time. */
      defaultSeconds: z.number().int().min(5).max(3600).default(FLOOR_DEFAULTS.defaultSeconds),
      /** The longest one take or one renewal may ask for, in seconds.
       *  A holder that needs longer renews. */
      maxSeconds: z.number().int().min(5).max(14400).default(FLOOR_DEFAULTS.maxSeconds),
    }).default({}),
    /** The orb's talk engine (#2796). "classic" is the turn-by-turn loop:
     *  speech to text, the agent, then `provider` (system or ElevenLabs)
     *  speaks. "qwen" is Qwen Live, full duplex: it listens while it
     *  speaks and hands work to the agent in the background; `provider`
     *  still speaks everything said outside the orb (narration, calls). */
    live: z.preprocess(markTurnPauseSet, z.object({
      engine: z.enum(LIVE_ENGINES).default("classic"),
      /** Claude voice: the quiet, in ms, that ends the owner's turn (#3312). */
      turnPauseMs: z.number().int().min(TURN_PAUSE_MIN_MS).max(TURN_PAUSE_MAX_MS).default(DEFAULT_END_MS),
      /** Not a setting: true when agentx.json itself has turnPauseMs, so
       *  caption mode waits for it instead of acting sooner (#3668). */
      turnPauseSet: z.boolean().optional(),
      /** A short command is written down after this much quiet and done at
       *  once, before the normal pause (#3615). On Gemini and Qwen Live short
       *  speech then also goes to the speech-to-text job's provider. 0 = off. */
      quickPauseMs: z.number().int().min(0).max(400).default(0),
      /** Gemini and Qwen Live: a short command the fixed rules do not read
       *  goes to Apple's on-device model for a second try (#3802). Mac
       *  only, nothing leaves the computer. Off until it passes its test. */
      appleModel: z.boolean().default(false),
      /** Agent voice, agents on Claude: an answer is prepared at the first
       *  short pause and used only if the words are still the same at the
       *  end of the turn (#3894). Dropped ones cost tokens, so off. */
      earlyAnswer: z.boolean().default(false),
      /** Agent voice on a Mac with the AgentX Voice app and Parakeet: a scroll
       *  or a named app is done while the person is still speaking (#3894).
       *  It can be wrong when they change the sentence, so off. */
      actWhileSpeaking: z.boolean().default(false),
      /** Gemini Live sees the front window (#3624): about once a second,
       *  only when it changed, a picture of it goes into the talk. Notes,
       *  Messages, Mail and excludedApps are never sent. Off by default:
       *  the pictures use more paid tokens (#3693). */
      screen: z.boolean().default(false),
      /** How hard the agent thinks when it does the work of a live talk.
       *  Left out: low while it answers in the talk, its own default for
       *  handed-over work. A lighter talk model always stays at low. */
      workEffort: z.enum(["low", "medium", "high", "xhigh", "max"]).optional(),
      qwen: z.object({
        /** Only as "${VAR}", the value in .env (literalSecretProblems). */
        apiKey: z.string().optional(),
        /** The Model Studio workspace: the host's first label. */
        workspace: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/, "the workspace id: letters, digits and dashes").optional(),
        region: z.enum(QWEN_LIVE_REGIONS).default("ap-southeast-1"),
        model: z.string().min(1).max(80).default(QWEN_LIVE_DEFAULT_MODEL),
      }).default({}),
    })).default({}),
    /** The talk model (#3833): Captions only, lessons, spoken lines and
     *  narration. `model` is opus, sonnet or haiku, the latest of each; left
     *  out, TALK_MODEL runs. Outside `live`, whose changes end an open talk. */
    talk: z.object({
      model: z.string().regex(/^[a-z0-9][a-z0-9.-]{0,79}$/, "a model name such as opus, sonnet or haiku").optional(),
      effort: z.enum(TALK_EFFORTS).optional(),
    }).default({}),
    /** The phone app's Chat (#3269): "conversation" is a live talk, "hold"
     *  is hold-to-talk. Outside `live`, whose changes end an open talk. */
    phone: z.object({
      mode: z.enum(PHONE_VOICE_MODES).default("hold"),
    }).default({}),
    /** Which provider, model and voice each voice job uses (#2859; see
     *  src/voice/providers/jobs.ts). A job left out keeps the settings
     *  above, so a node that never set these runs as before. */
    jobs: z.object({
      live: voiceJobSchema.optional(),
      stt: voiceJobSchema.optional(),
      tts: voiceJobSchema.optional(),
    }).strict().default({}),
    /** Each voice provider's key, only as "${VAR}" with the value in .env
     *  (literalSecretProblems). Qwen's stays at live.qwen.apiKey. */
    providers: z.record(
      z.enum(VOICE_PROVIDER_IDS),
      z.object({ apiKey: z.string().optional() }).strict(),
    ).default({}),
    /** The answer text AgentX Voice shows inside its pill. */
    card: z.object({
      /** Seconds the answer stays open once it has been spoken; 0 keeps
       *  it open until closed. */
      timeout: z.number().min(0).max(600).default(30),
      /** Tallest the answer grows, in points, before it scrolls. */
      maxHeight: z.number().min(120).max(800).default(320),
    }).default({}),
  }).default({}),
  business: businessConfigSchema.optional(),
  boards: boardsConfigSchema,
  dashboard: dashboardConfigSchema,
  wall: wallConfigSchema,
  /** The Rules Registry per run. When enabled, each run gets
   *  the rows of the registry page whose Scope and "Applies to" fit it, as
   *  one context block (agents/rules-registry.ts), and the page leaves the
   *  owner-decisions block. Off by default. */
  rules: z.object({
    enabled: z.boolean().default(false),
    /** The agent whose wiki holds the page. Empty: runs get no rules, and
     *  the log and /health say so. */
    registryAgent: z.string().default(""),
    /** The page, relative to that agent's wiki. */
    registryPage: z.string().min(1).default("decisions/rules-registry.md"),
    /** Most tokens the block may take; the builder fits it under this. */
    maxTokens: z.number().int().min(200).max(4000).default(1200),
    /** A node that does not run `registryAgent` pulls the page from the
     *  peer that does, this often (agents/rules-page-sync.ts). */
    syncMinutes: z.number().int().min(1).max(1440).default(10),
    /** Peer unreachable this long: the warning on the kept copy becomes an
     *  error in the log and in /health.rules. */
    maxStaleHours: z.number().int().min(1).max(720).default(24),
  }).default({}),
  graph: graphConfigSchema,
  decisions: decisionsConfigSchema,
  /** Football bench (#2567). `seatRoute` lets a mesh peer have this node
   *  make seat calls (POST /mesh/bench/seat); off by default. A team that
   *  spent `teamBudgetUsd` in a match is refused. `billing` "api" bills
   *  ANTHROPIC_API_KEY instead of the subscription login. */
  bench: z.object({
    seatRoute: z.boolean().default(false),
    teamBudgetUsd: z.number().positive().max(10).default(10),
    billing: z.enum(["subscription", "api"]).default("subscription"),
  }).default({}),
  /** The courtesy-close gate (#1892): stops two agents, or an agent and a
   *  bot, thanking each other forever after a talk ended. Shadow by
   *  default: it logs what it would drop and changes nothing. */
  situations: situationsConfigSchema,
  /** Workflow engine — declarative state machines that bind channel events
   *  to agents. Off by default; existing installs see no change until
   *  flipped. Definitions live under `dir` (default .agentx/workflows/). */
  workflows: z.object({
    enabled: z.boolean().default(false),
    dir: z.string().default(".agentx/workflows"),
    /** n8n keeps its several hundred connectors; we keep the agents. Point
     *  this at your n8n and the workflow builder lists YOUR n8n workflows as
     *  steps, so nobody has to copy a webhook URL by hand. */
    n8n: z.object({
      baseUrl: z.string().default(""),
      apiKey: z.string().default(""),
    }).default({ baseUrl: "", apiKey: "" }),
    matching: z.object({
      enabled: z.boolean().default(false),
      mode: z.enum(["suggest", "auto"]).default("suggest"),
      autoRunThreshold: z.number().min(0).max(1).default(0.85),
      suggestThreshold: z.number().min(0).max(1).default(0.65),
    }).default({}),
    /** Follow-up workflows (#788): agents start a saved workflow for a
     *  request, or build one from the owner's words, and the engine
     *  follows each step to the end. */
    followUp: z.object({
      /** Agents get agentx_workflow and the hint naming a saved workflow
       *  that fits the request. */
      enabled: z.boolean().default(true),
      /** Per agent, by id: false turns it off for that agent. */
      agents: z.record(z.boolean()).default({}),
      /** An agent step with no progress for this long gets a reminder. */
      stallMinutes: z.number().positive().max(7 * 24 * 60).default(30),
      /** Reminders before the step counts as blocked and you are told. */
      maxNudges: z.number().int().min(0).max(20).default(2),
      /** When you approve messages to people: all at once when a run
       *  starts ("start"), or each before it is sent ("step"). A workflow
       *  can set its own `approval`. */
      approval: z.enum(["start", "step"]).default("step"),
    }).default({}),
    /** Run every task through a workflow (#858): a saved workflow that
     *  fits, else a plan the agent writes first, else the one-step
     *  `linear` template. Needs `enabled`. Off by default. */
    required: z.object({
      enabled: z.boolean().default(false),
      /** Per agent, by id: true or false wins over `enabled`. */
      agents: z.record(z.boolean()).default({}),
      /** A plain question answered in one turn, with no plan and only tools
       *  that change nothing, leaves no run. On by default: such a turn has
       *  nothing to follow up. */
      exemptQuestions: z.boolean().default(true),
      /** Task runs that ended are removed after this many days (#883),
       *  at boot and every few hours. 0 keeps them all. */
      retentionDays: z.number().int().min(0).max(3650).default(30),
    }).default({}),
    /** Workflow runs that ended move to _archive/ after this many days
     *  (#2648), at boot and every hour; running and paused runs stay. The
     *  Hub's run lists then skip them. 0 keeps them all in _runs. */
    archiveAfterDays: z.number().int().min(0).max(3650).default(7),
    /** Controls whether the dashboard exposes the visual editor. "readonly"
     *  serves the list + run timelines but strips write controls from the
     *  page. "disabled" hides the tab entirely. */
    editor: z.enum(["disabled", "readonly", "edit"]).default("edit"),
  }).default({}),
  /** Procedures — user-perspective SOPs mined from recurring activity.
   *  The extraction cadence itself lives in `crons.procedure-extract`
   *  (written by `agentx procedure watch`); this block holds the miner's
   *  thresholds and the injection gates the daemon reads. */
  procedures: z.object({
    enabled: z.boolean().default(true),
    dir: z.string().default(".agentx/procedures"),
    extraction: z.object({
      enabled: z.boolean().default(false),
      /** Count patterns live after each completed task (no LLM cost). */
      onTaskCompletion: z.boolean().default(false),
      minOccurrences: z.number().int().min(2).default(3),
      sinceDays: z.number().int().min(1).default(7),
      maxClusters: z.number().int().min(1).default(5),
      /** Agent whose session distills drafts (LLM path). */
      via: z.string().optional(),
    }).default({}),
    /** Inject matching procedures into fresh agent sessions as guidance. */
    injection: z.object({
      enabled: z.boolean().default(true),
      maxProcedures: z.number().int().min(1).default(2),
      minScore: z.number().min(0).max(1).default(0.5),
    }).default({}),
  }).default({}),
  /** Registered inbound webhooks — an inventory the dashboard manages. Each
   *  entry binds an (agent, source) pair to an optional signing secret. The
   *  actual inbound URL is always POST /webhook/<agentId>/<source>. */
  webhooks: z.array(z.object({
    id: z.string().regex(/^[a-z0-9][a-z0-9_-]*$/, "webhook id must be lowercase slug"),
    // Open-string source — runtime + admin-panel + CLI all share a
    // canonical list (kept in sync via WEBHOOK_SOURCES). Loosened from a
    // strict enum so adding a new first-class service (the 5-step recipe)
    // doesn't require a schema bump in three places. Doctor + admin
    // validator still gate writes on the canonical list.
    source: z.string().min(1),
    agentId: z.string(),
    secretEnv: z.string().optional(),
    description: z.string().optional(),
    enabled: z.boolean().default(true),
    /** Route to a mesh peer instead of local execution. */
    node: z.string().optional(),
    /** Per-event-type workflow routing. Keys are platform event-type
     *  strings — the format the platform's HTTP header uses, optionally
     *  joined with the action. Examples:
     *    GitHub: "issues.opened", "pull_request.synchronize",
     *            "push" (action-less events use the bare type)
     *    GitLab: "Note Hook", "Merge Request Hook"
     *  Values are workflow ids registered via `agentx workflow create`.
     *  When the inbound event-type matches a key, the named workflow is
     *  dispatched; if no key matches, the webhook falls through to
     *  `defaultWorkflow` (or the agent itself). Closes the recurring
     *  GitHub problem of multiple event types collapsing to a single
     *  workflow. */
    triggers: z.record(z.string(), z.string()).optional(),
    /** Workflow id used when no `triggers` entry matches the event-type.
     *  Backward-compatible: pre-existing webhooks without `triggers`
     *  always hit this path. */
    defaultWorkflow: z.string().optional(),
  })).default([]),
  /** Session cache-reuse policy. Controls when we drop a Claude `--resume`
   *  session and rebuild the prompt from scratch. Every rotation captures a
   *  continuity memo that's injected into the chat's next fresh session.
   *  - `staleMinutes`: idle timeout before rotation. 12 h default — chat
   *    conversations must survive a workday's pauses; overnight silence
   *    starts fresh.
   *  - `maxTurnsPerSession`: backstop cap on turns per Claude session.
   *    Size-based rotation measures real context now, so this rarely fires
   *    first.
   *  - `tierTwoThresholdTokens`: rotate when the prior turn's END-OF-TURN
   *    per-request context (last API call's input + cacheRead + cacheCreate)
   *    reaches this. Claude bills the 1.5× long-context rate above 200K
   *    per REQUEST — 180K leaves headroom. NOT the cumulative turn total:
   *    that sums cache reads across every call and reads 10-20× too high. */
  session: z.object({
    /** A message that arrives for an agent while it works in the same chat
     *  is read by that run after its next tool call, as in interactive
     *  Claude Code (src/agents/mid-turn.ts). claude-code agents only. */
    midTurnMessages: z.boolean().default(true),
    staleMinutes: z.number().int().min(1).max(1440).default(720),
    maxTurnsPerSession: z.number().int().min(2).max(200).default(40),
    tierTwoThresholdTokens: z.number().int().min(50_000).max(200_000).default(180_000),
    /** Per-channel context rotation limits; omitted channels use the global
     *  limit, except `voice`, which is 80k unless set here (#2902: a spoken
     *  turn re-reads the session before its first word). Down to 20k. */
    tierTwoThresholdTokensByChannel: z.record(z.number().int().min(20_000).max(200_000)).default({}),
    /** Context assembly strategy:
     *  - "layered" (default): the classic stacked layers — session history,
     *    memory, cross-chat, wiki hint all appended every turn.
     *  - "planner": a Haiku pre-call decides what to retrieve before the
     *    main agent runs. Always-on core is kept (channel/scope/landscape/
     *    identity/intent + last 3 turns verbatim); history blob, wiki hint,
     *    and cross-chat are replaced by planner-selected bundles. Per-task
     *    overrides via AgentTask.contextStrategy for A/B benchmarking. */
    contextStrategy: z.enum(["layered", "planner"]).default("layered"),
    /** Optional hard ceilings on new claude-code runs across the fleet (all
     *  claude-code agents share one Claude subscription, so one counter).
     *  The plan's own limit is read from Claude Code's rate_limit_event and
     *  gates cold dispatches on its own; these caps sit on top for operators
     *  who want a local ceiling. Unset or 0 = off. Warm sessions always go
     *  through. Changing them applies on save, no restart. */
    maxClaudeCodeDispatchesPerHour: z.number().int().min(0).max(10_000).optional(),
    maxClaudeCodeDispatchesPer5h: z.number().int().min(0).max(50_000).optional(),
    /** Default per-agent sliding-window task rate limit (override per agent
     *  via `agents.<id>.rateLimit`). Defaults to 30/min and 300/hour. */
    rateLimit: z.object({
      maxPerMinute: z.number().int().min(1).max(600).default(30),
      maxPerHour: z.number().int().min(1).max(10_000).default(300),
    }).default({}),
    /** Which cold claude-code runs go first when the plan fills up (#2161).
     *  Each class is held past its percent of the plan's 5-hour or weekly
     *  window; a person writing and open conversations are never held by
     *  it. Applies on save. See agents/plan-priority.ts. */
    planPriority: z.object({
      enabled: z.boolean().default(true),
      work: planThresholdsSchema.optional(),
      agent: planThresholdsSchema.optional(),
      background: planThresholdsSchema.optional(),
    }).optional(),
    /** Tell the owner once per plan-hold window when the plan hold keeps
     *  open requests from running (#2712, agents/plan-hold-alert.ts).
     *  retro:01M8K2QRYHGX0V5MD4QKZTPAM7: remove with that file. */
    planHoldAlert: z.boolean().default(true),
    /** Read the plan's 5-hour and weekly use from Claude with the login
     *  Claude Code already stores on this node (#2161). AgentX never renews
     *  that login. Applies on save. */
    planUsage: z.object({
      enabled: z.boolean().default(true),
      intervalMinutes: z.number().int().min(2).max(60).default(5),
    }).optional(),
    /** How many requests BEFORE the immediate predecessor to show the
     *  session-continuity seat. 0 keeps today's two-message state exactly.
     *
     *  Off by default on purpose. A probe over 27 hand-written turns found
     *  that at 3, the seat's safety question (`needsHistory`) becomes
     *  cleanly separable where two messages leave it straddling zero — but
     *  that rests on 7 positive examples from synthetic scenarios, and this
     *  seat's failure mode is the agent silently losing conversation
     *  context. The promotion gate for that wants labelled production rows,
     *  not a good afternoon on a fixture. Raise it to collect them. */
    continuityStateTurns: z.number().int().min(0).max(5).default(0),
    /** How much a session is given when it starts, per channel (#615).
     *  `full` is the classic start. `lean` starts Claude Code with only
     *  the `agentx` MCP server (no user-level connectors), only the
     *  project's settings (no global CLAUDE.md, user skills or plugins),
     *  and asks for the landscape, chat history and cross-chat context
     *  through MCP tools instead of pushing them into the prompt. A
     *  channel missing here keeps the built-in default: github, a2a,
     *  workflow and cron are lean; every other channel is full. Only
     *  claude-code and codex-cli agents have a lean start; other tiers
     *  are always full. See src/agents/session-profile.ts. */
    profileByChannel: z.record(z.enum(["full", "lean"])).default({}),
    /** What a lean start keeps. */
    lean: z.object({
      /** MCP servers from the workspace's .mcp.json kept in a lean
       *  session, by name. `agentx` is always added. */
      mcpServers: z.array(z.string().min(1)).default(["agentx"]),
      /** Claude Code setting sources a lean session reads. Without `user`,
       *  the global CLAUDE.md, user skills, plugins and user-level MCP
       *  connectors are not loaded. `project` is the workspace. */
      settingSources: z.array(z.enum(["user", "project", "local"])).default(["project", "local"]),
      /** Replace the pushed landscape, chat history and cross-chat
       *  context with one line naming the tools that fetch them. */
      contextOnDemand: z.boolean().default(true),
      /** Moved to `session.tools` (#2009 part 2); read for one release
       *  when that is empty, with a warning at load.
       *  Built-in Claude Code tools a lean session gets, passed as
       *  `--tools` next to `--strict-mcp-config` (#615). Empty, the
       *  default, keeps every built-in tool. The tool schemas are about
       *  14k tokens of a first turn, so a short list is what brings a lean
       *  start under 20k; an agent that lacks a tool it needs fails
       *  mid-task, so this stays opt-in. The agentx MCP tools are not
       *  affected: ToolSearch is always added to the list, so they stay
       *  deferred. claude-code agents only. */
      tools: z.array(z.string().min(1)).default([]),
      /** The same per channel; a channel's non-empty list wins over
       *  `tools`. */
      toolsByChannel: z.record(z.array(z.string().min(1))).default({}),
      /** The `agentx_` MCP tools a lean session lists (#699). Empty, the
       *  default, lists every agentx tool. Claude Code already defers
       *  them while ToolSearch is available, so a list saves only their
       *  names (about 300 tokens) unless tool search is off. A tool left
       *  off cannot be found even through ToolSearch. `agentx_approval`,
       *  `agentx_request`, `agentx_events`, `agentx_attach_next`,
       *  `agentx_workflow`, `agentx_waiting` and `agentx_sprint` are always kept, and so are `agentx_agents`, `agentx_recent` and
       *  `agentx_wiki_query` while `contextOnDemand` is on. A name that is
       *  not an agentx tool is rejected, so a typo cannot silently drop a
       *  reply tool. Only an agentx server started as a command (stdio)
       *  can be told; an http entry lists every tool. claude-code agents
       *  only. */
      agentxTools: agentxToolListSchema.default([]),
      /** The same per channel; a channel's non-empty list wins over
       *  `agentxTools`. */
      agentxToolsByChannel: z.record(agentxToolListSchema).default({}),
    }).default({}),
    /** A cheaper model for runs started only by triage events (#615): a
     *  GitHub label added or removed, an issue or PR closed. A run that
     *  collapsed any other action ("opened, labeled") keeps the agent's
     *  model, and so does a follow-up whose session ran within the last
     *  hour (swapping models drops the prompt cache). A model set on the
     *  task itself, such as a cron job's, wins. Off until a model is set
     *  for the agent's engine. See triageModelFor in src/agents/routing.ts. */
    triage: z.object({
      /** The model per CLI engine: a Claude model for claude-code agents,
       *  an OpenAI model for codex-cli agents. Unset: no triage model. */
      models: z.object({
        "claude-code": z.string().min(1).optional(),
        "codex-cli": z.string().min(1).optional(),
      }).default({}),
      /** Event actions that count as triage. An action only reaches an
       *  agent when `channels.github.issueActions` /
       *  `pullRequestActions` (or a project rule) let it through. */
      actions: z.array(z.string().min(1)).default(["labeled", "unlabeled", "closed"]),
    }).default({}),
    /** Longest the agent-memory index block may be in a fresh start's
     *  task text (#615, #2009). Default 4000 characters; 0 shows it whole.
     *  Cut whole lines only; a closing line counts the entries left out
     *  and names `.agentx-memory.md` in the workspace, which holds them
     *  all. Only the rendered block is cut; the file stays whole. Claude
     *  Code's auto-memory MEMORY.md is not cut (its newest notes come
     *  last). Read on every start. */
    memoryIndexMaxChars: z.number().int().min(0).max(200_000).default(4000),
    /** Cap of Claude Code's auto-memory MEMORY.md as rendered in a fresh
     *  start's task text (#2891), in characters. Whole lines are kept from
     *  the end, where the newest notes are; the first line counts the
     *  earlier ones and names the file to Read for them. The file stays
     *  whole. 0 renders it uncut (Claude Code's own 200-line rule only). */
    autoMemoryMaxChars: z.number().int().min(0).max(200_000).default(6000),
    /** Full claude-code starts fetch the agent landscape on demand
     *  (#2009): a fresh start gets the [Context on demand] note instead of
     *  the landscape; history and other chats stay pushed. Separate from
     *  `lean.contextOnDemand`, which keeps its meaning for lean starts.
     *  On by default since #2009 part 2; `false` pushes the landscape
     *  again. Takes a daemon restart. */
    fullContextOnDemand: z.boolean().default(true),
    /** Built-in Claude Code tools a claude-code session gets, passed as
     *  `--tools` (#2009 part 2, Q2). Read by full and lean starts alike.
     *  Empty, the default, gives DEFAULT_START_TOOLS (session-profile.ts,
     *  #2891): the tools this node's sessions really call, about 5.4k tokens
     *  fewer per start. `["*"]` keeps every built-in tool (no `--tools`).
     *  ToolSearch is always added, so the MCP tools stay deferred.
     *  Replaces `lean.tools`, which is still read for one release when
     *  this is empty. */
    tools: z.array(z.string().min(1)).default([]),
    /** The same per channel; a channel's non-empty list wins over
     *  `tools`. Replaces `lean.toolsByChannel` (still read for one
     *  release; an entry here wins). */
    toolsByChannel: z.record(z.array(z.string().min(1))).default({}),
    /** agentx tools a claude-code session has from its first turn, full and
     *  lean starts alike (#3881). Claude Code defers MCP tools: the agent
     *  sees a name and needs a ToolSearch step to read the description
     *  before its first call. A tool listed here skips that step and puts
     *  its description in every first turn instead, so list only the ones
     *  most sessions call. Empty, the default, defers them all. Only an
     *  agentx server started as a command (stdio) can be told. */
    agentxToolsAtStart: agentxToolListSchema.default([]),
    /** Resume or start fresh (#621, step 3). Before a claude-code session
     *  is resumed, compare what the coming turn costs when it replays the
     *  transcript with what a fresh lean start costs, and start fresh when
     *  that is cheaper by `margin`. Runs after the stale, tier-2 and
     *  max-turns rules and can only rotate earlier than they would.
     *  `shadow` only logs what it would do. Off by default. Applies on
     *  save. See src/agents/resume-gate.ts. */
    resumeGate: z.object({
      mode: z.enum(["off", "shadow", "active"]).default("off"),
      /** Tokens a fresh lean session starts with (~27k measured in #615). */
      freshTokens: z.number().int().min(1000).max(200_000).default(30_000),
      /** How long the cached transcript is assumed to survive. Longer is the
       *  safe side: it treats more sessions as warm, and keeps them. Defaults
       *  to the one prompt-cache lifetime (src/agents/prompt-cache.ts, #2031);
       *  set it only to try another lifetime for the gate alone. */
      cacheTtlMinutes: z.number().int().min(1).max(1440).default(CACHE_TTL_MINUTES),
      /** Cache-write price as a multiple of the input price (2 for the
       *  one-hour cache, 1.25 for the five-minute one). */
      cacheWriteFactor: z.number().min(1).max(4).default(2),
      /** A fresh start must be at least this many times cheaper. */
      margin: z.number().min(1).max(10).default(1.5),
    }).default({}),
    /** ObservationPack (#621). A large tool result stays in the context
     *  and is re-read on every later request. With this on, a Claude Code
     *  PostToolUse hook saves a text result over `limitBytes` to
     *  `.agentx/observations/<agent id>/` and shows the model its first and last
     *  bytes plus the path of the saved original, which it can Read or
     *  grep. Off by default. claude-code agents only. Turning it on, or
     *  changing `tools`, takes a daemon restart (the hook is written into
     *  each workspace's .claude/settings.json at start); turning it off
     *  applies on save. See src/agents/observation-pack.ts. */
    observationPack: z.object({
      enabled: z.boolean().default(false),
      /** A text result larger than this many bytes is packed. */
      limitBytes: z.number().int().min(1024).max(1_048_576).default(10_240),
      /** Bytes of the start and of the end of the original the model sees. */
      headBytes: z.number().int().min(0).max(65_536).default(1024),
      tailBytes: z.number().int().min(0).max(65_536).default(1024),
      /** Tools the pack applies to. Each entry must match the whole tool
       *  name and may be a regular expression. `Read` is in by default
       *  (owner decision on #621, 2026-10-05): a file read over the limit
       *  is cut to its first and last lines, with the file's own path and
       *  line numbers, and the agent reads the lines it needs again with
       *  offset and limit. No copy of the file is saved. Take `Read` out
       *  of the list for an agent that edits large files all day. */
      tools: z.array(z.string().min(1)).default(["Bash", "Grep", "Read", "WebFetch", "mcp__.*"]),
      /** Days a saved original is kept. 0 keeps every original. */
      retentionDays: z.number().int().min(0).max(3650).default(0),
    }).default({}),
  }).default({}),
  /** Move B — JS/TS plugins. Each entry is an installed npm package name
   *  (e.g. `agentx-plugin-mattermost` or `@acme/plugin-mattermost`); the
   *  loader does a dynamic `import(name)` at boot, validates the manifest,
   *  and calls plugin.setup(ctx). Plugins can register channel adapters
   *  via ctx.addChannel() and subscribe to bus events via ctx.on(). Empty
   *  default — installs that don't list plugins are unaffected. Plugin
   *  authoring guide: docs/architecture/plugins.md. */
  plugins: z.array(z.string()).default([]),
  /** Persistent-process pool eviction knobs (handoff #8). The pool keeps
   *  one warm Claude subprocess per (agent, channel, chatId) so latency
   *  stays low; without bounds, an idle process can serve traffic days
   *  later with stale context. These knobs cap that risk. All values are
   *  in seconds for operator-friendliness; the registry uses ms internally.
   *
   *  - `maxIdleSeconds`: a handle becomes eligible for cap-pressured
   *    eviction this many seconds after its last turn. Default 30s
   *    (matches the registry's pre-config behavior). Counted from the
   *    process's last output; a process with background tasks open or a
   *    turn of its own running is never idle (#1560).
   *  - `maxAgeSeconds`: a handle is killed unconditionally on the next
   *    sweep once its total wall-clock idleness exceeds this. Default
   *    2700s (45min) — matches the registry's pre-config staleTimeoutMs.
   *  - `maxBackgroundSeconds`: how long a process may stay up after its
   *    last turn while it still has background work open (a build, a
   *    script, a sub-agent). Used in place of `maxAgeSeconds` for such a
   *    process, so the work is not cut at 45 minutes. Default 10800s
   *    (3 hours) (#1861).
   *  - `sweepIntervalSeconds`: how often the sweeper checks. Default 5s.
   *
   *  See `agents.<id>.persistentProcess` to opt an agent into the pool. */
  processPool: z.object({
    maxIdleSeconds: z.number().int().min(5).max(86_400).default(30),
    maxAgeSeconds: z.number().int().min(60).max(86_400).default(2700),
    maxBackgroundSeconds: z.number().int().min(60).max(86_400).default(10_800),
    sweepIntervalSeconds: z.number().int().min(1).max(300).default(5),
  }).default({}),
})

export type DaemonConfig = z.infer<typeof daemonConfigSchema>
export type AgentDef = z.infer<typeof agentConfigSchema>
export type EventSubscription = z.infer<typeof eventSubscriptionSchema>
export type CronJobDef = z.infer<typeof cronJobSchema>
export type MeshPeer = z.infer<typeof meshPeerSchema>

/**
 * Expand environment variables in strings: ${VAR_NAME} -> process.env.VAR_NAME
 */
export function expandEnvVars(obj: unknown): unknown {
  if (typeof obj === "string") {
    return obj.replace(/\$\{(\w+)\}/g, (_match, name) => process.env[name] || "")
  }
  if (Array.isArray(obj)) {
    return obj.map(expandEnvVars)
  }
  if (obj !== null && typeof obj === "object") {
    const result: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(obj as Record<string, unknown>)) {
      result[key] = expandEnvVars(value)
    }
    return result
  }
  return obj
}

/**
 * Translate raw Zod issues into actionable, copy-pasteable fixes for the
 * patterns we see in real first-run failures (missing tokens, missing
 * required env vars, etc.). Falls through silently for unknown patterns —
 * the raw `issues` block is always shown above this hint block.
 */
function friendlyConfigHints(issues: ReadonlyArray<z.ZodIssue>, configPath: string): string[] {
  const hints: string[] = []
  const seen = new Set<string>()
  for (const issue of issues) {
    const path = issue.path.join(".")
    // Telegram account block exists but token is empty/missing — by far the
    // most common first-run trip. Tell the operator exactly which two
    // recoveries are valid, with the literal config path to edit.
    const tgTokenMatch = /^channels\.telegram\.accounts\.([^.]+)\.token$/.exec(path)
    if (tgTokenMatch && issue.message.toLowerCase().includes("required")) {
      const account = tgTokenMatch[1]
      const key = `tg:${account}`
      if (seen.has(key)) continue
      seen.add(key)
      hints.push(
        `Hint: Telegram account "${account}" is enabled but has no bot token.\n` +
        `  Either:\n` +
        `    A) Open ${configPath} and set channels.telegram.accounts.${account}.token to your bot token (or "\${TG_${account.toUpperCase()}_BOT_TOKEN}" + the matching .env entry).\n` +
        `    B) If you don't need Telegram on this instance, remove the entire "telegram" block under "channels" (or set channels.telegram.enabled to false AND drop accounts.${account}).`
      )
    }
  }
  return hints
}

/**
 * Load daemon config from agentx.json, with env var expansion and validation.
 */
export function loadDaemonConfig(configPath?: string): DaemonConfig {
  const paths = configPath
    ? [configPath]
    : [
        resolve(process.cwd(), "agentx.json"),
        resolve(process.cwd(), ".agentx/config.json"),
      ]

  // Load .env from same directory as config search
  loadDotEnv(process.cwd())

  let raw: string | undefined
  let foundPath: string | undefined

  for (const p of paths) {
    if (existsSync(p)) {
      raw = readFileSync(p, "utf-8")
      foundPath = p
      break
    }
  }

  if (!raw || !foundPath) {
    throw new Error(
      `No config found. Create agentx.json or .agentx/config.json\n` +
        `Searched: ${paths.join(", ")}`
    )
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (e: any) {
    throw new Error(`Invalid JSON in ${foundPath}: ${e.message}`)
  }

  for (const line of removedSettingNotes(parsed)) {
    if (warnedRemoved.has(line)) continue
    warnedRemoved.add(line)
    console.warn(`⚠ ${foundPath}: ${line}`)
  }

  const literal = literalSecretProblems(parsed)
  if (literal.length) throw new Error(`Config validation failed (${foundPath}):\n${literal.map((p) => `  ${p}`).join("\n")}`)

  // Expand environment variables
  const expanded = expandEnvVars(parsed)

  // Validate
  const result = daemonConfigSchema.safeParse(expanded)
  if (!result.success) {
    const issues = result.error.issues
      .map((i) => `  ${i.path.join(".")}: ${i.message}`)
      .join("\n")
    const hints = friendlyConfigHints(result.error.issues, foundPath)
    const hintBlock = hints.length ? `\n\n${hints.join("\n\n")}` : ""
    throw new Error(`Config validation failed (${foundPath}):\n${issues}${hintBlock}`)
  }

  const crossed = crossFieldProblems(result.data)
  if (crossed.length) throw new Error(`Config validation failed (${foundPath}):\n${crossed.map((p) => `  ${p}`).join("\n")}`)

  return withLearningJobs(withSummariesJob(withContributionJobs(result.data)))
}

/** Settings that were removed but must not stop an agentx.json that still
 *  has them from loading: the schema drops them, and the loader says so in
 *  one line, once per process. */
const REMOVED_SETTINGS: Record<string, string> = {
  requestStatus: "requestStatus is ignored: request status was removed (#1950). The Jobs page (Hub › Jobs) replaces it; delete the setting.",
}
const warnedRemoved = new Set<string>()

/** Settings under `session.lean` that moved up to `session` (#2009 part
 *  2, Q2). Still read for one release; the loader says where they went. */
const MOVED_LEAN_SETTINGS: Record<string, string> = {
  tools: "session.lean.tools moved to session.tools (#2009); it is read for one more release only. Move the list.",
  toolsByChannel: "session.lean.toolsByChannel moved to session.toolsByChannel (#2009); it is read for one more release only. Move the lists.",
}

/** One line for each removed or moved setting this raw agentx.json still has. */
export function removedSettingNotes(raw: unknown): string[] {
  if (!raw || typeof raw !== "object") return []
  const removed = Object.keys(REMOVED_SETTINGS).filter((k) => k in (raw as Record<string, unknown>)).map((k) => REMOVED_SETTINGS[k])
  const lean = (raw as { session?: { lean?: unknown } }).session?.lean
  const moved = lean && typeof lean === "object"
    ? Object.keys(MOVED_LEAN_SETTINGS).filter((k) => k in (lean as Record<string, unknown>)).map((k) => MOVED_LEAN_SETTINGS[k])
    : []
  return [...removed, ...moved]
}

/** Secrets that must stay in .env, checked on agentx.json before `${VAR}`
 *  expansion (#1478): a literal value would sit in a file that gets copied. */
export function literalSecretProblems(raw: any): string[] {
  const isRef = (v: unknown) => /^\$\{\w+\}$/.test(String(v))
  const problems: string[] = []
  const sender = raw?.mail?.sender
  if (sender && typeof sender === "object") {
    problems.push(...(["user", "password"] as const)
      .filter((k) => sender[k] !== undefined && !isRef(sender[k]))
      .map((k) => `mail.sender.${k}: put the value in .env and write "\${AGENTX_MAIL_${k.toUpperCase()}}" here`))
  }
  const qwen = raw?.voice?.live?.qwen
  if (qwen && typeof qwen === "object" && qwen.apiKey !== undefined && !isRef(qwen.apiKey)) {
    problems.push(`voice.live.qwen.apiKey: put the value in .env and write "\${${QWEN_LIVE_KEY_ENV}}" here`)
  }
  const voiceProviders = raw?.voice?.providers
  if (voiceProviders && typeof voiceProviders === "object") {
    for (const [id, p] of Object.entries(voiceProviders as Record<string, any>)) {
      if (p && typeof p === "object" && p.apiKey !== undefined && !isRef(p.apiKey)) {
        const env = VOICE_KEY_ENVS[id as VoiceProviderId] ?? `${id.toUpperCase()}_API_KEY`
        problems.push(`voice.providers.${id}.apiKey: put the value in .env and write "\${${env}}" here`)
      }
    }
  }
  const slack = raw?.channels?.slack
  if (slack && typeof slack === "object") {
    for (const [k, env] of [["botToken", "SLACK_BOT_TOKEN"], ["appToken", "SLACK_APP_TOKEN"]] as const) {
      if (slack[k] !== undefined && !isRef(slack[k])) {
        problems.push(`channels.slack.${k}: put the value in .env and write "\${${env}}" here`)
      }
    }
  }
  const oidc = raw?.wall?.signIn?.oidc
  if (oidc && typeof oidc === "object" && oidc.clientSecret !== undefined && !isRef(oidc.clientSecret)) {
    problems.push(`wall.signIn.oidc.clientSecret: put the value in .env and write "\${AGENTX_OIDC_CLIENT_SECRET}" here`)
  }
  return problems
}

/** Rules that span two sections, checked after the schema. */
export function crossFieldProblems(
  cfg: Pick<DaemonConfig, "native" | "reminders" | "approvals"> & Partial<Pick<DaemonConfig, "sensors" | "agents">>,
  platform: NodeJS.Platform = process.platform,
): string[] {
  // A battery sensor on a node without pmset, a level aimed at no agent (#863).
  const problems: string[] = sensorProblems(cfg, platform)
  const m = cfg.native?.mirror
  if (m?.enabled) {
    if (cfg.reminders?.lists?.includes(m.list)) problems.push(`native.mirror.list: "${m.list}" is also in reminders.lists; a mirrored task would be handed back to an agent. Use another list.`)
    if (cfg.approvals?.checkin?.lists?.includes(m.list)) problems.push(`native.mirror.list: "${m.list}" is also in approvals.checkin.lists; a mirrored task would come back as a card. Use another list.`)
  }
  return problems
}

/**
 * Validate agent workspace directories exist and have .claude/ setup.
 */
export function validateWorkspaces(config: DaemonConfig): string[] {
  const warnings: string[] = []

  for (const [id, agent] of Object.entries(config.agents)) {
    if (!existsSync(agent.workspace)) {
      warnings.push(`Agent "${id}": workspace not found at ${agent.workspace}`)
      continue
    }

    if (agent.tier === "claude-code") {
      const claudeDir = resolve(agent.workspace, ".claude")
      if (!existsSync(claudeDir)) {
        warnings.push(
          `Agent "${id}": no .claude/ directory in workspace ${agent.workspace}. ` +
            `Claude Code native features (hooks, MCP, skills) won't be available.`
        )
      }
    }

    if (agent.tier === "antigravity-cli") {
      const problem = agyModelProblem(agent.model)
      if (problem) warnings.push(`Agent "${id}": ${problem}. Its runs are refused until it has one (#3071).`)
    }

    // Check provider availability
    const providerName = agent.provider || "claude"
    const providerConfig = config.providers[providerName]
    if (!["claude-code", "codex-cli", "opencode", "antigravity-cli"].includes(agent.tier) && (!providerConfig || !providerConfig.apiKey)) {
      warnings.push(
        `Agent "${id}": provider "${providerName}" has no API key configured. ` +
          `Set providers.${providerName}.apiKey in config or use a CLI-backed tier ("claude-code", "codex-cli", or "opencode").`
      )
    }
  }

  // Validate cron agent bindings
  for (const [id, cron] of Object.entries(config.crons)) {
    if (!config.agents[cron.agent]) {
      warnings.push(`Cron "${id}": references unknown agent "${cron.agent}"`)
    }
  }

  // Validate channel agent bindings
  if (config.channels.telegram.enabled) {
    for (const [name, account] of Object.entries(config.channels.telegram.accounts)) {
      if (!config.agents[account.agentBinding]) {
        warnings.push(
          `Telegram account "${name}": references unknown agent "${account.agentBinding}"`
        )
      }
    }
  }
  if (config.channels.email.enabled) {
    for (const [name, account] of Object.entries(config.channels.email.accounts)) {
      if (!config.agents[account.agent]) warnings.push(`Email account "${name}": references unknown agent "${account.agent}"`)
    }
  }

  return warnings
}

/** Cron ids of the daily wiki contribution jobs. */
export const WIKI_CONTRIBUTE_JOB = "wiki-contribute"
export const WIKI_CONTRIBUTE_MERGE_JOB = "wiki-contribute-merge"

/**
 * Add the daily wiki contribution and merge jobs when an agent has
 * `wiki.contribute.enabled` (#824), so they show and run with the other
 * schedules. A cron the operator defined under the same id wins. The
 * commands call the CLI of the running release, so an upgrade needs no
 * edit.
 */
export function withContributionJobs(config: DaemonConfig, cli: string = agentxCli()): DaemonConfig {
  const enabled = Object.entries(config.agents).filter(([, a]) => a.wiki?.contribute?.enabled).map(([id]) => id).sort()
  if (enabled.length === 0) return config
  const c = config.wiki.contributions
  const job = (schedule: string, command: string) => cronJobSchema.parse({
    schedule, timezone: c.timezone, agent: enabled[0], command, timeout: 3600, onError: "log",
  })
  const generated: Record<string, z.infer<typeof cronJobSchema>> = {
    [WIKI_CONTRIBUTE_JOB]: job(c.schedule, `${cli} wiki contribute --all`),
    [WIKI_CONTRIBUTE_MERGE_JOB]: job(c.mergeSchedule, `${cli} wiki contributions merge`),
  }
  return { ...config, crons: { ...generated, ...config.crons } }
}

/** Cron id of the job that keeps the wiki page summaries current. */
export const WIKI_SUMMARIZE_JOB = "wiki-summarize"

/**
 * Add the job that keeps the page summaries current when
 * `wiki.summaries.schedule` is set (#855). It only spends on pages that
 * are new or changed. A cron the operator defined under the same id wins.
 */
export function withSummariesJob(config: DaemonConfig, cli: string = agentxCli()): DaemonConfig {
  const s = config.wiki.summaries
  const agent = s.agent ?? config.node.defaultAgent ?? Object.keys(config.agents).sort()[0]
  if (!s.schedule?.trim() || !agent) return config
  const job = cronJobSchema.safeParse({
    schedule: s.schedule, timezone: s.timezone, agent, command: `${cli} wiki summarize --all`, timeout: 3600, onError: "log",
  })
  if (!job.success) {
    throw new Error(`wiki.summaries: the ${WIKI_SUMMARIZE_JOB} job can't be built: ${job.error.issues.map((i) => i.message).join("; ")}`)
  }
  return { ...config, crons: { [WIKI_SUMMARIZE_JOB]: job.data, ...config.crons } }
}

/** Cron ids of the learning from finished work (#3342). */
export const ESTIMATE_LEARNING_JOB = "estimate-learning"
export const ESTIMATE_REPORT_JOB = "estimate-report"

const LEARNING_NUMBER = "share of new work with an estimate narrower than its agent alone"

/**
 * Add the nightly learning and the weekly report when
 * `requests.learning.agent` names who runs them (#3342). One run a night
 * for all agents, in the middle of the quiet hours. A cron the operator
 * defined under the same id wins.
 */
export function withLearningJobs(config: DaemonConfig, cli: string = agentxCli()): DaemonConfig {
  const agent = config.requests.learning.agent
  if (!agent) return config
  const quiet = config.quietHours ?? config.calls.quietHours
  const [start, end] = [quiet.start, quiet.end].map((t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3)))
  const middle = (start + Math.floor(((end - start + 1440) % 1440) / 2)) % 1440
  const job = (schedule: string, metric: string, why: string, prompt: string) => cronJobSchema.parse({
    schedule, timezone: quiet.timeZone, agent, prompt, timeout: 1800, onError: "log", value: { why, metric }, taskType: "estimates",
  })
  const generated: Record<string, z.infer<typeof cronJobSchema>> = {
    [ESTIMATE_LEARNING_JOB]: job(`${middle % 60} ${Math.floor(middle / 60)} * * *`, LEARNING_NUMBER,
      "Estimates get better as work is finished (goal: anis-marrouchi/agentx#3342)", [
        "Goal: anis-marrouchi/agentx#3342, better estimates of how long work takes. Its number: the " + LEARNING_NUMBER + ".",
        "",
        `1. Run \`${cli} requests learn\`. It labels work, measures which labels tell the time best, and proposes labels to merge or split, for every agent.`,
        "2. Read the proposals. Accept one only when the two values really mean the same kind of work (merge), or when the word really marks another kind of work (split). Close times alone are no reason. When in doubt, leave it: it is proposed again.",
        `3. Apply the ones you accept in one call: \`${cli} requests learn --accept <key,...>\`.`,
        "4. Answer with the number, and each merge or split you applied with its reason. Do not change anything else, and do not message anyone.",
      ].join("\n")),
    [ESTIMATE_REPORT_JOB]: job("0 8 * * 1", "on-time rate per agent and how far off its estimates were",
      "The owner sees if estimates can be trusted (goal: anis-marrouchi/agentx#3342)", [
        "Goal: anis-marrouchi/agentx#3342, better estimates of how long work takes. Its number: the " + LEARNING_NUMBER + ".",
        "",
        `Run \`${cli} requests estimates --days 7\` and write the weekly report from it, per agent: the label combinations used and how many jobs each, typical and slow times, the on-time rate, and whether the estimate error went up or down since the week before. Name the labels learned. To take back an agent's last ones: \`${cli} requests learn --undo <agent>\`.`,
        "Use only figures the command printed. Say first what got better or worse.",
      ].join("\n")),
  }
  return { ...config, crons: { ...generated, ...config.crons } }
}

/** How to call this release's CLI from a shell. */
function agentxCli(): string {
  const entry = process.argv[1] ?? ""
  if (/[\\/]cli\.(?:c|m)?js$/.test(entry)) return `"${process.execPath}" "${entry}"`
  return "agentx"
}
