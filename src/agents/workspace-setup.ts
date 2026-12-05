import { existsSync, mkdirSync, writeFileSync, readFileSync } from "fs"
import { resolve } from "path"
import { createHash } from "crypto"
import type { AgentDef } from "@/daemon/config"
import { generateAgentsMd } from "./bootstrap"
import { CODEGRAPH_TOOLS, codegraphClaudeMdSection } from "./codegraph-bootstrap"
import { OBSERVATION_PACK_ROUTE, agentObservationDir, canReadOriginals } from "./observation-pack"
import { allowListHookMatcher, type McpPolicyFields } from "@/agent/mcp-policy"
import { gitlabCreateMatcher, gitlabServers, workspaceMcpServers } from "@/gates/gitlab-mcp"
import { MCP_CONFIRM_WAIT_S } from "@/agent/mcp-confirm"
import { buildGuardHookCommand, GUARD_HOOK_TIMEOUT_S, READ_GUARD_BUDGET } from "@/guard/hook-command"

// Marker stamped into auto-generated CLAUDE.md so we can tell agentx-managed
// files apart from user-edited ones. On daemon start, files with the marker
// are silently regenerated when the systemPrompt hash changes; files without
// the marker are treated as user-owned and never touched.
const MANAGED_MARKER_PREFIX = "<!-- agentx-managed: hash="
const MANAGED_MARKER_SUFFIX = " -->"

/** Hash inputs that drive the managed-CLAUDE.md content. Anything that
 *  affects what `generateClaudeMd` emits should feed into this so flipping
 *  the input also refreshes the file on next boot. Currently:
 *  systemPrompt + codegraph flag (the codegraph instruction block is
 *  conditional on it). */
function managedHashInputs(def: Pick<AgentDef, "systemPrompt" | "codegraph">): string {
  return createHash("sha256")
    .update(def.systemPrompt ?? "")
    .update("\0")
    .update(def.codegraph ? "cg:1" : "cg:0")
    .digest("hex")
    .slice(0, 16)
}

function buildManagedMarker(def: Pick<AgentDef, "systemPrompt" | "codegraph">): string {
  return `${MANAGED_MARKER_PREFIX}${managedHashInputs(def)}${MANAGED_MARKER_SUFFIX}`
}

/**
 * Read the managed marker from an existing file's first line, if present.
 * Returns the hash (truncated sha256 hex) when found, null otherwise.
 * Files without the marker are user-managed and untouchable.
 */
export function readManagedHash(content: string): string | null {
  const firstLine = content.split("\n", 1)[0] ?? ""
  if (!firstLine.startsWith(MANAGED_MARKER_PREFIX)) return null
  if (!firstLine.endsWith(MANAGED_MARKER_SUFFIX)) return null
  return firstLine.slice(MANAGED_MARKER_PREFIX.length, firstLine.length - MANAGED_MARKER_SUFFIX.length)
}

// --- Workspace Setup: align agent workspaces with Claude Code best practices ---
//
// Generates on daemon start (if missing):
//   CLAUDE.md          — project conventions, under 200 lines, @AGENTS.md import
//   AGENTS.md          — agents.md spec for cross-tool compatibility
//   .claude/settings.json — hooks, permissions, auto memory
//   .claude/rules/     — path-specific rules based on agent role

/** Detect agent role from systemPrompt or agent ID */
function detectRole(agentId: string, def: AgentDef): "coding" | "pm" | "devops" | "qa" | "general" {
  const text = `${agentId} ${def.systemPrompt || ""} ${def.name}`.toLowerCase()
  if (/cod(e|ing|er)|develop|engineer|program/.test(text)) return "coding"
  if (/pm|project.?manag|product|scrum/.test(text)) return "pm"
  if (/devops|deploy|infra|ops|sre|ci.?cd/.test(text)) return "devops"
  if (/qa|test|quality|forensic/.test(text)) return "qa"
  return "general"
}

/** Generate CLAUDE.md for an agent workspace */
export function generateClaudeMd(agentId: string, def: AgentDef, daemonPort: string): string {
  const role = detectRole(agentId, def)
  const lines: string[] = []

  // Managed-marker on line 1 — used by setupWorkspace to detect stale
  // auto-generated files and regenerate them when systemPrompt changes.
  // User-edited files (no marker) are left alone forever.
  lines.push(buildManagedMarker(def))
  lines.push(`# ${def.name}`)
  lines.push("")
  lines.push("@AGENTS.md")
  lines.push("")

  // Agent identity from systemPrompt — emitted verbatim. Truncating here would
  // silently drop instructions (e.g. multi-paragraph protocols), so we trade
  // a few extra tokens in CLAUDE.md for fidelity. The runtime path already
  // forwards the full systemPrompt via --append-system-prompt; this section
  // mirrors it for tools that read CLAUDE.md as workspace context.
  if (def.systemPrompt && def.systemPrompt.trim().length > 0) {
    lines.push("## Role")
    lines.push("")
    lines.push(def.systemPrompt.trimEnd())
    lines.push("")
  }

  // Build/test commands
  lines.push("## Commands")
  lines.push("")
  if (existsSync(resolve(def.workspace, "package.json"))) {
    lines.push("```bash")
    lines.push("npm install    # install dependencies")
    lines.push("npm test       # run tests")
    lines.push("npm run build  # build project")
    lines.push("```")
  } else if (existsSync(resolve(def.workspace, "requirements.txt"))) {
    lines.push("```bash")
    lines.push("pip install -r requirements.txt")
    lines.push("pytest")
    lines.push("```")
  }
  lines.push("")

  // Role-specific conventions
  lines.push("## Conventions")
  lines.push("")
  switch (role) {
    case "coding":
      lines.push("- Write tests for new code before committing")
      lines.push("- Keep functions small and focused")
      lines.push("- Follow existing patterns in the codebase")
      lines.push("- Run tests before pushing")
      break
    case "pm":
      lines.push("- Keep responses concise (3-5 lines main message)")
      lines.push("- Reference issues with #IID and MRs with !IID")
      lines.push("- Update issue labels and milestones when relevant")
      lines.push("- Summarize decisions, don't narrate process")
      break
    case "devops":
      lines.push("- Always check service status before making changes")
      lines.push("- Never run destructive commands without confirmation")
      lines.push("- Log all deployment actions")
      lines.push("- Verify changes in staging before production")
      break
    case "qa":
      lines.push("- Document reproduction steps for every bug")
      lines.push("- Include expected vs actual behavior")
      lines.push("- Check both happy path and edge cases")
      lines.push("- Attach screenshots when reporting UI issues")
      break
    default:
      lines.push("- Be concise — lead with the answer, skip preamble")
      lines.push("- Follow existing patterns in the codebase")
  }
  lines.push("")

  // Workspace history (#3072): dated folders + one commit per run.
  lines.push("## Workspace history")
  lines.push("")
  lines.push("- Put new work in a dated folder: `YYYY-MM-DD-<short-name>/` (the day the work started).")
  lines.push("- This workspace is a git repo. AgentX commits it after each run (agent, run and request id in the message). Read the past with `git log`; do not push or rewrite it.")
  lines.push("")

  // Cross-channel messaging capability
  lines.push("## Cross-Channel Messaging")
  lines.push("")
  lines.push("You can send messages to any channel proactively:")
  lines.push("```bash")
  lines.push(`curl -X POST http://localhost:${daemonPort}/send \\`)
  lines.push(`  -H "Content-Type: application/json" \\`)
  lines.push(`  -d '{"channel":"telegram","chatId":"<id>","text":"<message>","agentId":"${agentId}"}'`)
  lines.push("```")
  lines.push('Channels: telegram, whatsapp, gitlab, discord')
  lines.push("")

  // Typed actions catalog — prefer these over free-form Bash/Read/Write/curl
  // when applicable. Each action's call lands in /traces as a structured
  // step (action: <name>, input: …, output: …) which is how observability
  // works in this codebase. Free-form Bash gets recorded as opaque shell
  // text, which is harder to debug and harder to compose into workflows.
  lines.push("## Typed actions — prefer these over free-form Bash")
  lines.push("")
  lines.push("Daemon-shipped typed actions cover the common needs. Each call appears in `/traces` as a structured step (input + output schema), unlike opaque `Bash`/`curl`/`Read` calls.")
  lines.push("")
  lines.push("```bash")
  lines.push("# List available actions + their schemas")
  lines.push(`agentx actions builtin                 # → catalog`)
  lines.push(`agentx actions builtin <name> --schema # → input/output schema`)
  lines.push("")
  lines.push("# Invoke an action with typed JSON input")
  lines.push(`agentx actions builtin http.fetch        --input '{"url":"https://example.com/data"}'`)
  lines.push(`agentx actions builtin http.post         --input '{"url":"https://x.tld/hook","body":{"k":"v"}}'`)
  lines.push(`agentx actions builtin file.read_lines   --input '{"path":"data/prices.json"}'`)
  lines.push(`agentx actions builtin file.write_jsonl  --input '{"path":"leads.jsonl","record":{"name":"…","email":"…"}}'`)
  lines.push(`agentx actions builtin extract.structured --input '{"prompt":"<text>","schema":{"type":"object",…}}'`)
  lines.push(`agentx actions builtin rag.lexical       --input '{"agentId":"${agentId}","query":"…","limit":5}'`)
  lines.push(`agentx actions builtin agent.call        --input '{"agentId":"<local-agent>","message":"…"}'`)
  lines.push(`agentx actions builtin mesh.delegate     --input '{"peer":"<peer-name>","agent":"<peer-agent>","message":"…"}'`)
  lines.push("```")
  lines.push("")
  lines.push("Rule of thumb:")
  lines.push("- HTTP fetch/POST → `http.fetch` / `http.post` (not `Bash curl`)")
  lines.push("- Reading a file you'll parse → `file.read_lines` (not `Bash cat`)")
  lines.push("- Appending a structured record → `file.write_jsonl` (not `Bash echo >>` or `Write` with model-formatted JSON)")
  lines.push("- Extracting fields from text into a typed object → `extract.structured` (not asking the model to format JSON in its reply)")
  lines.push("- Searching a doc corpus → `rag.lexical` (not `Read` over every file)")
  lines.push("- Calling another agent on this daemon → `agent.call` (fresh session by default; not composing `Bash curl` to /task)")
  lines.push("- Calling an agent on a peer mesh node → `mesh.delegate` (cross-machine; same fresh-session default)")
  lines.push("")

  // CodeGraph instruction block — only when the agent opted in. See
  // src/agents/codegraph-bootstrap.ts for the section content; sourcing it
  // from one place keeps the wording consistent if upstream changes.
  if (def.codegraph) {
    lines.push(codegraphClaudeMdSection())
  }

  return lines.join("\n")
}

// Phase 0 stop-gap deny list for the destructive-action guardrails. Claude
// Code deny globs are coarse (single trailing wildcard), so this is a blunt
// backstop for the clearly-always-destructive prisma/dropdb classes that
// caused the 2026-07-21 prod-wipe incident. The env-var-resolved, nuanced
// matching (diff --shadow-database-url pointed at prod, pg_restore --clean,
// migrate deploy) is done by the `agentx guard` PreToolUse hook, which runs
// even under bypassPermissions (where deny rules may be skipped).
const GUARDRAIL_DENY = [
  "Bash(npx prisma migrate reset*)",
  "Bash(prisma migrate reset*)",
  "Bash(npx prisma db push*)",
  "Bash(prisma db push*)",
  "Bash(dropdb*)",
]

/**
 * The command the PreToolUse hook runs. This fires on EVERY Bash/Write/Edit
 * call, so the usual path is cheap: POST the payload to the running daemon
 * over loopback (~1ms; `/guard/check` is loopback-only). The daemon can be
 * unreachable while an agent still runs (a restart under a warm process or
 * a detached cloud session) or while a person works in this folder. Then the
 * hook checks the rules locally, and if that fails too, refuses the call in
 * sessions the daemon started, except the commands that start the daemon
 * (#1710). See guard/hook-command.ts. `root` is the install root, which is
 * the daemon's working directory.
 */
function guardHookCommand(agentId: string, daemonPort: string, root: string = process.cwd()): string {
  return buildGuardHookCommand({ port: daemonPort, root, agentId, required: true })
}

/** The guard on Read and Grep: see READ_GUARD_BUDGET in guard/hook-command.ts. */
export { READ_GUARD_BUDGET }
export const READ_GUARD_HOOK_TIMEOUT_S = 15

function readGuardHookCommand(agentId: string, daemonPort: string, root: string = process.cwd()): string {
  return buildGuardHookCommand({ port: daemonPort, root, agentId, required: false, budget: READ_GUARD_BUDGET })
}

/** How long curl waits for /guard/check on an MCP tool: the write card's
 *  wait (#1736) plus room for the daemon to answer after it. */
export const MCP_GUARD_CURL_S = MCP_CONFIRM_WAIT_S + 15
/** Claude Code's limit for the whole hook, above curl's: a hook Claude
 *  Code times out does not block the call, so curl must give up first. */
export const MCP_GUARD_HOOK_TIMEOUT_S = MCP_GUARD_CURL_S + 15

/** The guard command for MCP tools with an `allowTools` list (#1698). Unlike
 *  [guardHookCommand] it fails CLOSED: when the daemon cannot answer (down,
 *  restarting, HTTP error, slower than [MCP_GUARD_CURL_S]) it prints a
 *  deny, so a listed server's tools never run unchecked. The daemon may
 *  hold the answer while a write tool's Approvals card waits (#1736). */
export function mcpGuardHookCommand(agentId: string, daemonPort: string, reason?: string): string {
  const url = `http://127.0.0.1:${daemonPort}/guard/check?agent=${encodeURIComponent(agentId)}`
  const deny = JSON.stringify({
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: reason ?? "AgentX guard did not answer; tools of an MCP server with an allow list are refused until it does.",
    },
  })
  return `out=$(curl -sf --max-time ${MCP_GUARD_CURL_S} -H 'Content-Type: application/json' --data-binary @- '${url}' 2>/dev/null) && printf '%s' "$out" || printf '%s' '${deny}'`
}

/** PreToolUse hook entries wiring the guard onto Bash + Write/Edit, and
 *  onto the tools of every MCP server with an `allowTools` list (#1698):
 *  the daemon refuses a call to a tool left off that list. */
function guardPreToolUseHooks(
  agentId: string,
  daemonPort: string,
  mcp?: Record<string, McpPolicyFields>,
  workspace?: string,
): unknown[] {
  const command = guardHookCommand(agentId, daemonPort)
  const entries: unknown[] = [
    { matcher: "Bash", hooks: [{ type: "command", command, timeout: GUARD_HOOK_TIMEOUT_S }] },
    { matcher: "Write|Edit", hooks: [{ type: "command", command, timeout: GUARD_HOOK_TIMEOUT_S }] },
    { matcher: "Read|Grep", hooks: [{ type: "command", command: readGuardHookCommand(agentId, daemonPort), timeout: READ_GUARD_HOOK_TIMEOUT_S }] },
  ]
  const mcpMatcher = allowListHookMatcher(mcp)
  if (mcpMatcher) {
    entries.push({ matcher: mcpMatcher, hooks: [{ type: "command", command: mcpGuardHookCommand(agentId, daemonPort), timeout: MCP_GUARD_HOOK_TIMEOUT_S }] })
  }
  // GitLab issue creates through MCP (#2085 G1): any server whose key names
  // GitLab, wherever it is set up (user settings included), plus the GitLab
  // servers the agent's own list and the workspace .mcp.json name by
  // package or URL, under each name its package gives the create tool. A
  // server with an allow list is already hooked above.
  const servers: Record<string, McpPolicyFields> = { ...(workspace ? workspaceMcpServers(workspace) : {}), ...(mcp ?? {}) }
  const listed = Object.keys(servers).filter((name) => servers[name]?.allowTools?.length)
  entries.push({
    matcher: gitlabCreateMatcher(gitlabServers(servers), listed),
    hooks: [{
      type: "command",
      command: mcpGuardHookCommand(agentId, daemonPort, "AgentX guard did not answer; GitLab issue creation through MCP is refused until it does."),
      timeout: MCP_GUARD_HOOK_TIMEOUT_S,
    }],
  })
  return entries
}

/** The PostToolUse hook that reads, after each tool call, messages that
 *  arrived for this run in its chat (agents/mid-turn.ts). One loopback
 *  call (~ms); silent and exit 0 when the daemon is away, outside an agent
 *  run, or when there is nothing.
 *
 *  PostToolUse also fires inside Task subagents, which inherit the run's
 *  AGENTX_* env. Their hook input carries `agent_id`; the main thread's
 *  does not. A subagent must not take the message: its additionalContext
 *  would reach the subagent, not the main model, while the daemon marks it
 *  delivered. So the hook drains stdin and skips the daemon call when the
 *  payload names an `agent_id` key. Escaped quotes (`\"`) are stripped
 *  first, so a tool input that merely mentions "agent_id" in a string does
 *  not count; the message then waits for the next main-thread tool call. */
export function midTurnHookCommand(daemonPort: string): string {
  const url = `http://127.0.0.1:${daemonPort}/runs/inbox`
  return `[ -n "$AGENTX_AGENT_ID" ] && [ -n "$AGENTX_QUEUE_CHAT" ] && in=$(cat) && ! printf '%s' "$in" | sed 's/\\\\"//g' | grep -q '"agent_id"' && curl -sf --max-time 2 -G --data-urlencode "agent=$AGENTX_AGENT_ID" --data-urlencode "channel=$AGENTX_QUEUE_CHANNEL" --data-urlencode "chat=$AGENTX_QUEUE_CHAT" '${url}' 2>/dev/null; true`
}

const MID_TURN_HOOK_TIMEOUT_S = 5

function midTurnPostToolUseEntry(daemonPort: string): Record<string, unknown> {
  return { matcher: "", hooks: [{ type: "command", command: midTurnHookCommand(daemonPort), timeout: MID_TURN_HOOK_TIMEOUT_S }] }
}

function isMidTurnEntry(entry: any): boolean {
  return Array.isArray(entry?.hooks) && entry.hooks.some((h: any) => typeof h?.command === "string" && h.command.includes("/runs/inbox"))
}

/** Is this hook entry one of ours? Matches both the current curl form and
 *  the earlier `guard check` CLI form, so stale entries get replaced rather
 *  than duplicated. */
function isGuardEntry(entry: any): boolean {
  return (
    Array.isArray(entry?.hooks) &&
    entry.hooks.some(
      (h: any) =>
        typeof h?.command === "string" && (h.command.includes("/guard/check") || h.command.includes("guard check")),
    )
  )
}

/** Generate .claude/settings.json with hooks and permissions */
function generateSettings(agentId: string, def: AgentDef, daemonPort: string = "19900"): Record<string, unknown> {
  const settings: Record<string, unknown> = {
    autoMemoryEnabled: true,
    env: {
      CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS: "1",
    },
  }

  // Permission mode. The guardrail deny list is injected in ALL modes —
  // including bypassPermissions, which previously had none — as a stop-gap
  // backstop beneath the PreToolUse guard hook.
  if (def.permissionMode === "bypassPermissions") {
    settings["permissions"] = { deny: [...GUARDRAIL_DENY] }
  } else if (def.permissionMode === "plan") {
    settings["permissions"] = {
      deny: [...GUARDRAIL_DENY, "Bash(rm -rf *)", "Bash(drop *)", "Bash(DELETE *)"],
    }
  } else {
    // Default: deny destructive operations
    settings["permissions"] = {
      deny: [
        ...GUARDRAIL_DENY,
        "Bash(rm -rf /)",
        "Bash(> /dev/sda*)",
        "Bash(mkfs*)",
      ],
    }
  }

  // Pre-authorize codegraph MCP tools so claude doesn't prompt for each
  // call. Even under bypassPermissions there's no harm — an explicit allow
  // list survives if the agent later switches to a stricter mode.
  if (def.codegraph) {
    const perms = (settings["permissions"] as Record<string, unknown>) || {}
    const existing = Array.isArray(perms["allow"]) ? (perms["allow"] as string[]) : []
    perms["allow"] = [...new Set([...existing, ...CODEGRAPH_TOOLS])]
    settings["permissions"] = perms
  }

  // Hooks
  const hooks: Record<string, unknown[]> = {}

  // PreToolUse — destructive-action guardrails. Runs the guard on every Bash
  // and Write/Edit call; in warn mode it audits without blocking. This is the
  // primary enforcement chokepoint (works even under bypassPermissions).
  hooks["PreToolUse"] = guardPreToolUseHooks(agentId, daemonPort, (def as any).mcp, def.workspace)

  // Notification hook — log when agent needs input
  hooks["Notification"] = [{
    matcher: "",
    hooks: [{
      type: "command",
      command: `echo "[${agentId}] notification: $(jq -r '.type // \"unknown\"')" >> /tmp/agentx-${agentId}.log`,
    }],
  }]

  // PostToolUse — log tool activity, and read messages that arrived for
  // this run in its chat (mid-turn).
  hooks["PostToolUse"] = [{
    matcher: "Bash",
    hooks: [{
      type: "command",
      command: `jq -r '.tool_input.command // empty' >> /tmp/agentx-${agentId}-commands.log`,
    }],
  }, midTurnPostToolUseEntry(daemonPort)]

  // SessionStart after compaction — re-inject key context
  hooks["SessionStart"] = [{
    matcher: "compact",
    hooks: [{
      type: "command",
      command: `echo "Reminder: You are ${def.name} (${agentId}). Follow the conventions in CLAUDE.md."`,
    }],
  }]

  settings["hooks"] = hooks
  return settings
}

/** The code-quality rule as written before #455. Its "Keep files under 300
 *  lines" made a coding agent open a task by counting lines (`wc -l`)
 *  instead of reading the files, one extra model call: in a 10-run test on
 *  a six-file bug hunt, 10 of 10 first calls counted lines with it and 2 of
 *  10 without it, and median tokens fell from 160k to 124k. */
const CODE_QUALITY_RULE_BEFORE_455 = `# Code Quality

- No console.log in production code (use a logger)
- Handle errors explicitly — no empty catch blocks
- Keep files under 300 lines
- Extract repeated logic into shared utilities
`

interface RuleFile {
  name: string
  content: string
  /** Earlier generated versions. A workspace file still identical to one
   *  of them was never edited by hand, so it is brought up to date. */
  replaces?: string[]
}

/** Generate .claude/rules/ files based on agent role */
function generateRules(agentId: string, def: AgentDef): RuleFile[] {
  const role = detectRole(agentId, def)
  const rules: RuleFile[] = []

  switch (role) {
    case "coding":
      rules.push({
        name: "testing.md",
        content: `---
paths:
  - "**/*.test.{ts,tsx,js,jsx}"
  - "**/*.spec.{ts,tsx,js,jsx}"
  - "test/**/*"
---

# Testing Rules

- Every new function should have a corresponding test
- Test both happy path and error cases
- Use descriptive test names that explain what's being tested
- Mock external dependencies, not internal modules
`,
      })
      rules.push({
        name: "code-quality.md",
        content: `# Code Quality

- No console.log in production code (use a logger)
- Handle errors explicitly — no empty catch blocks
- Extract repeated logic into shared utilities
`,
        replaces: [CODE_QUALITY_RULE_BEFORE_455],
      })
      break

    case "devops":
      rules.push({
        name: "deployment-safety.md",
        content: `# Deployment Safety

- Always verify staging before production
- Check disk space and memory before deploying
- Never expose secrets in logs or commits
- Use rollback-safe deployment strategies
`,
      })
      break

    case "pm":
      rules.push({
        name: "communication.md",
        content: `# Communication Rules

- Keep GitLab comments under 5 lines for the main message
- Use <details> for verbose output (logs, commands, steps)
- Reference issues with #IID, merge requests with !IID
- Never mention Telegram handles on GitLab
`,
      })
      break

    case "qa":
      rules.push({
        name: "bug-reports.md",
        content: `# Bug Report Format

Always include:
1. Steps to reproduce
2. Expected behavior
3. Actual behavior
4. Environment (browser, OS, version)
5. Screenshots if applicable
`,
      })
      break
  }

  return rules
}

/**
 * Set up an agent workspace with CLI-agent best practices.
 * Only creates files that don't already exist (non-destructive).
 */
export function setupWorkspace(
  agentId: string,
  def: AgentDef,
  daemonPort: string = "19900",
  log: (...args: unknown[]) => void = console.error,
): { created: string[]; skipped: string[] } {
  const created: string[] = []
  const skipped: string[] = []
  const workspace = def.workspace

  if (!existsSync(workspace)) {
    log(`Workspace not found: ${workspace}`)
    return { created, skipped }
  }

  // Only set up CLI-backed tier agents.
  if (def.tier !== "claude-code" && def.tier !== "codex-cli") {
    return { created, skipped }
  }

  const writeIfMissing = (path: string, content: string) => {
    if (existsSync(path)) {
      skipped.push(path)
    } else {
      mkdirSync(resolve(path, ".."), { recursive: true })
      writeFileSync(path, content)
      created.push(path)
    }
  }

  /**
   * Write a managed file with the agentx-managed marker. If the file already
   * exists and starts with our marker, regenerate when the embedded hash
   * doesn't match the current expected hash. Files without the marker are
   * treated as user-owned and left alone.
   */
  const writeManaged = (path: string, content: string, expectedHash: string) => {
    if (!existsSync(path)) {
      mkdirSync(resolve(path, ".."), { recursive: true })
      writeFileSync(path, content)
      created.push(path)
      return
    }
    let existing: string
    try {
      existing = readFileSync(path, "utf8")
    } catch {
      skipped.push(path)
      return
    }
    const existingHash = readManagedHash(existing)
    if (existingHash === null) {
      // User-edited (no marker) — never overwrite.
      skipped.push(path)
      return
    }
    if (existingHash === expectedHash) {
      skipped.push(path)
      return
    }
    writeFileSync(path, content)
    created.push(`${path} (refreshed)`)
  }

  // AGENTS.md (agents.md spec) — first-line of systemPrompt only, currently
  // not managed-marker'd. Left as writeIfMissing for now.
  writeIfMissing(
    resolve(workspace, "AGENTS.md"),
    generateAgentsMd({ name: def.name, id: agentId, role: def.systemPrompt?.split("\n")[0], workspace, tier: def.tier }),
  )

  if (def.tier === "codex-cli") {
    if (created.length > 0) {
      log(`[${agentId}] workspace setup: created ${created.length} file(s)`)
    }
    return { created, skipped }
  }

  // CLAUDE.md — managed: silently refreshed when systemPrompt OR codegraph
  // flag changes (both feed into the marker hash via managedHashInputs).
  writeManaged(
    resolve(workspace, "CLAUDE.md"),
    generateClaudeMd(agentId, def, daemonPort),
    managedHashInputs(def),
  )

  // .claude/settings.json
  const settingsPath = resolve(workspace, ".claude/settings.json")
  writeIfMissing(settingsPath, JSON.stringify(generateSettings(agentId, def, daemonPort), null, 2))

  // .claude/rules/
  const rules = generateRules(agentId, def)
  for (const rule of rules) {
    const path = resolve(workspace, ".claude/rules", rule.name)
    if (rule.replaces && existsSync(path) && rule.replaces.includes(readFileSync(path, "utf8"))) {
      writeFileSync(path, rule.content)
      created.push(path)
    } else {
      writeIfMissing(path, rule.content)
    }
  }

  if (created.length > 0) {
    log(`[${agentId}] workspace setup: created ${created.length} file(s)`)
  }

  return { created, skipped }
}

/**
 * Patch existing .claude/settings.json to add missing keys (non-destructive).
 * Used to enable new features (like agent teams) on workspaces that already have settings.
 */
function patchSettings(workspace: string, patches: Record<string, unknown>): boolean {
  const settingsPath = resolve(workspace, ".claude/settings.json")
  if (!existsSync(settingsPath)) return false

  try {
    const existing = JSON.parse(readFileSync(settingsPath, "utf-8"))
    let changed = false

    for (const [key, value] of Object.entries(patches)) {
      if (typeof value === "object" && value !== null && !Array.isArray(value)) {
        // Merge objects (e.g. env: { KEY: "value" })
        if (!existing[key]) existing[key] = {}
        for (const [subKey, subValue] of Object.entries(value as Record<string, unknown>)) {
          if (existing[key][subKey] === undefined) {
            existing[key][subKey] = subValue
            changed = true
          }
        }
      } else if (existing[key] === undefined) {
        existing[key] = value
        changed = true
      }
    }

    if (changed) {
      writeFileSync(settingsPath, JSON.stringify(existing, null, 2))
    }
    return changed
  } catch {
    return false
  }
}

/**
 * Backfill the destructive-action guardrails into an EXISTING settings.json:
 * merge the stop-gap deny list into permissions.deny (dedup, no clobber) and
 * add the PreToolUse guard hook if absent. writeIfMissing never touches
 * existing files, so live workspaces need this explicit patch. Idempotent —
 * re-running is a no-op once both are present. Returns true if it changed.
 */
export function patchGuardrails(
  workspace: string,
  agentId: string,
  daemonPort: string = "19900",
  mcp?: Record<string, McpPolicyFields>,
): boolean {
  const settingsPath = resolve(workspace, ".claude/settings.json")
  if (!existsSync(settingsPath)) return false

  try {
    const existing = JSON.parse(readFileSync(settingsPath, "utf-8"))
    let changed = false

    // 1. deny list
    const perms = (existing.permissions ??= {})
    const deny: string[] = Array.isArray(perms.deny) ? perms.deny : (perms.deny = [])
    for (const rule of GUARDRAIL_DENY) {
      if (!deny.includes(rule)) {
        deny.push(rule)
        changed = true
      }
    }

    // 2. PreToolUse guard hook. Drop any previous guard entries (including
    //    the older node-CLI form) and re-add the current one, so a changed
    //    port or invocation style self-heals instead of duplicating.
    const hooks = (existing.hooks ??= {})
    const others = Array.isArray(hooks.PreToolUse) ? hooks.PreToolUse.filter((e: any) => !isGuardEntry(e)) : []
    const desired = [...others, ...guardPreToolUseHooks(agentId, daemonPort, mcp, workspace)]
    if (JSON.stringify(hooks.PreToolUse ?? null) !== JSON.stringify(desired)) {
      hooks.PreToolUse = desired
      changed = true
    }

    // 3. PostToolUse mid-turn hook: messages that arrive for a run in its
    //    chat are read after its next tool call. Replaced, never duplicated.
    const post = Array.isArray(hooks.PostToolUse) ? hooks.PostToolUse.filter((e: any) => !isMidTurnEntry(e)) : []
    const wantPost = [...post, midTurnPostToolUseEntry(daemonPort)]
    if (JSON.stringify(hooks.PostToolUse ?? null) !== JSON.stringify(wantPost)) {
      hooks.PostToolUse = wantPost
      changed = true
    }

    if (changed) writeFileSync(settingsPath, JSON.stringify(existing, null, 2))
    return changed
  } catch {
    return false
  }
}

/** What `patchObservationPack` needs from `session.observationPack`. */
export interface ObservationPackHook {
  enabled: boolean
  tools: string[]
  /** The store of saved originals; the agent is allowed to read its own
   *  folder in it and no other agent's. */
  dir: string
}

function isObservationPackEntry(entry: any): boolean {
  return (
    Array.isArray(entry?.hooks) &&
    entry.hooks.some((h: any) => typeof h?.command === "string" && h.command.includes(OBSERVATION_PACK_ROUTE))
  )
}

/**
 * Add the ObservationPack PostToolUse hook (#621) to an existing
 * settings.json when the pack is on, and take it out when it is off. The
 * hook pipes the tool result to the daemon's loopback route and hands the
 * answer back to Claude Code; with the daemon down it prints nothing and the
 * result is left as it was. Also lets the agent Read its own saved originals.
 * Idempotent. Returns true if it changed the file.
 */
export function patchObservationPack(
  workspace: string,
  agentId: string,
  daemonPort: string,
  pack: ObservationPackHook,
): boolean {
  const settingsPath = resolve(workspace, ".claude/settings.json")
  if (!existsSync(settingsPath)) return false

  try {
    const existing = JSON.parse(readFileSync(settingsPath, "utf-8"))
    const before = JSON.stringify(existing)

    const on = pack.enabled && pack.tools.length > 0
    const readRule = `Read(/${agentObservationDir(pack.dir, agentId)}/**)`
    const posted: unknown[] = Array.isArray(existing.hooks?.PostToolUse) ? existing.hooks.PostToolUse : []
    const others = posted.filter((e) => !isObservationPackEntry(e))
    const allowed: string[] = Array.isArray(existing.permissions?.allow) ? existing.permissions.allow : []
    const allow = allowed.filter((r) => r !== readRule)

    if (on) {
      const url = `http://127.0.0.1:${daemonPort}${OBSERVATION_PACK_ROUTE}?agent=${encodeURIComponent(agentId)}`
      const command = `curl -s --max-time 5 -H 'Content-Type: application/json' --data-binary @- '${url}' 2>/dev/null || true`
      others.push({ matcher: pack.tools.join("|"), hooks: [{ type: "command", command, timeout: 10 }] })
      allow.push(readRule)
    }

    // Only touch the keys the pack owns, and only when it has something there.
    if (on || posted.length > 0) (existing.hooks ??= {}).PostToolUse = others
    if (on || allowed.length > 0) (existing.permissions ??= {}).allow = allow

    if (JSON.stringify(existing) === before) return false
    writeFileSync(settingsPath, JSON.stringify(existing, null, 2))
    return true
  } catch {
    return false
  }
}

/**
 * Set up all agent workspaces on daemon start.
 */
export function setupAllWorkspaces(
  agents: Record<string, AgentDef>,
  daemonPort: string = "19900",
  log: (...args: unknown[]) => void = console.error,
  observationPack?: ObservationPackHook,
): void {
  let totalCreated = 0
  let totalPatched = 0
  let totalGuarded = 0
  let packWritten = 0
  let packRemoved = 0
  let packSkipped = 0
  for (const [id, def] of Object.entries(agents)) {
    if (def.tier !== "claude-code" && def.tier !== "codex-cli") continue
    const result = setupWorkspace(id, def, daemonPort, log)
    totalCreated += result.created.length

    // Patch existing settings with new features (agent teams, etc.)
    if (def.tier === "claude-code" && patchSettings(def.workspace, {
      env: { CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS: "1" },
    })) {
      totalPatched++
    }

    // Backfill destructive-action guardrails (deny list + PreToolUse hook)
    // onto existing workspaces.
    if (def.tier === "claude-code" && patchGuardrails(def.workspace, id, daemonPort, (def as any).mcp)) {
      totalGuarded++
    }

    if (def.tier === "claude-code" && observationPack) {
      // An agent that cannot read an original back is not packed, and loses
      // the hook if an earlier start wrote it.
      const readable = canReadOriginals(def.permissionMode)
      if (observationPack.enabled && !readable) packSkipped++
      const on = observationPack.enabled && readable
      if (patchObservationPack(def.workspace, id, daemonPort, { ...observationPack, enabled: on })) {
        if (on) packWritten++
        else packRemoved++
      }
    }
  }
  if (totalCreated > 0) {
    log(`Workspace setup: ${totalCreated} file(s) created across agent workspaces`)
  }
  if (totalPatched > 0) {
    log(`Workspace patch: ${totalPatched} workspace(s) updated with agent teams support`)
  }
  if (totalGuarded > 0) {
    log(`Guardrails: ${totalGuarded} workspace(s) backfilled with deny list + PreToolUse guard hook`)
  }
  if (packWritten > 0) {
    log(`ObservationPack: PostToolUse hook written to ${packWritten} workspace(s)`)
  }
  if (packRemoved > 0) {
    log(`ObservationPack: PostToolUse hook removed from ${packRemoved} workspace(s)`)
  }
  if (packSkipped > 0) {
    log(`ObservationPack: ${packSkipped} agent(s) not packed: permissionMode is not "bypassPermissions", so they could not read a saved original back`)
  }
}
