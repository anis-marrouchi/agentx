import type { ChannelAdapter, IncomingMessage, OutgoingMessage, ChannelMeta, SeededMessage } from "./types"
import { signedBy } from "@/channels/note-author"
import { noteIssueLabels } from "./issue-labels"
import { noWakeLabelIn } from "./no-wake"
import { createServer, type IncomingMessage as HttpRequest, type ServerResponse } from "http"
import { debug } from "@/observability/debug"
import type { HookRegistry } from "@/hooks"
import { markBody, detectAgentxMarker, stripAgentxMarkers, forgeBody, forgeSender, forgeAuthorLabel, mappedForgeUsernames } from "./outbound-marker"
import { getLedgerMode } from "@/intent/mode"
import { isStatusComment } from "@/channels/status-tag"
import { WAKE_SELF_MARK, type WorkActivity } from "@/workflows/wake"
import { getDefaultLedger } from "@/intent/instance"
import { recordGitLabTargetDispatch, recordGitLabNoteDispatch, recordGitLabIssueLevelDecision } from "@/intent/sources/gitlab"
import { computeIssueTargets, describeIssueChange } from "./gitlab-issue-targets"
import { checkIssueCreate } from "@/gates/issue-gate"
import type { GateMode } from "@/gates/issue-complete"
import { checkAgentMentions, type MentionCheck } from "./mention-check"
import { CI_FIX_ATTEMPTS_DEFAULT, CI_HOLD_SECONDS_DEFAULT, CiFixLoop, ciFixKey, ciNoOwnerNote, ciOwner, ciStillRedNote } from "./ci-fix"

// --- GitLab webhook channel adapter ---
//
// Receives GitLab webhook events (note/comment, issue, MR, push, pipeline)
// and routes @mention comments to agents. Agents reply as GitLab API comments.
//
// Config:
//   channels.gitlab:
//     enabled: true
//     webhookPort: 18810          # separate port for GitLab webhooks
//     webhookSecret: "secret"     # validates X-Gitlab-Token header
//     host: "https://gitlab.example.com"
//     token: "${GITLAB_TOKEN}"    # for posting comments back
//     routes:
//       - project: "org/my-project"
//         agent: "lead-agent"
//       - project: "*"
//         agent: "default-agent"   # default for unmatched projects

export interface GitLabRoute {
  project: string  // "group/project" or "*" for default
  agent: string
}

export interface GitLabAgentMapping {
  agentId: string
  gitlabUsernames: string[]  // GitLab @usernames that map to this agent
  keywords: string[]         // keywords in comments that trigger this agent (e.g. "coder", "devops")
  token?: string             // per-agent GitLab PAT — posts comments as this agent's user
  node?: string              // if set, forward to this mesh peer instead of handling locally
}

export interface GitLabChannelConfig {
  webhookPort: number
  webhookSecret?: string
  host: string
  token: string
  routes: GitLabRoute[]
  agentMappings?: GitLabAgentMapping[]  // @mention -> agent mappings
  /** All known agent ids in this daemon — passed from the outer config by
   *  the daemon at construction time. Used to auto-derive default GitLab
   *  username mappings so operators don't have to hand-register every agent
   *  for @mentions to work. Explicit entries in `agentMappings` always take
   *  precedence (they carry per-agent tokens, non-standard usernames, etc.)
   *  The auto-derived defaults are `@<agentId>` plus `@<prefix><agentId>`
   *  for each of `agentUsernamePrefixes`.
   *
   *  Removal: when an agent is deleted from agents.<id>, its default mapping
   *  disappears on next daemon restart. */
  knownAgentIds?: string[]
  /** An agent a mesh peer hosts also owns its marked MRs for the CI fix
   *  wake, which the router forwards to its node (#2227). */
  ciKnownAgent?: (agentId: string) => boolean
  /** Prefixes for extra derived usernames (e.g. "team-" → @team-<agentId>).
   *  An organisation's naming convention, so it lives in config, not code. */
  agentUsernamePrefixes?: string[]
  /** @mention aliases in agent-written notes (#3122 AC4): alias -> agent
   *  id or GitLab username. "@devops" with { devops: "ops-agent" }
   *  becomes the devops agent's real bot username. Read live. */
  mentionAliases?: () => Record<string, string> | undefined
  /** An agent's token from its `integrations[]` (kind gitlab-user,
   *  tokenEnv). Wired by the daemon; used when `agentMappings` has no token
   *  for the agent (#1745). */
  integrationToken?: (agentId: string) => string | undefined
  /** An issue or MR carrying this label starts no run (no hook, no
   *  dispatch), on any event or note, with or without a project rule.
   * Default "agent:no-wake"; "" turns it off. */
  noWakeLabel?: string
  /** The CI fix loop (#2102). fixAttempts: how many wakes one MR gets
   *  for red pipelines, across commits, before a person is asked instead
   *  (default 3; 0 never wakes). holdSeconds: the red pipelines of one
   *  commit within this window make one wake (default 30). */
  ci?: { fixAttempts?: number; holdSeconds?: number }
  /** Who really wrote a note from an account AgentX posts with (#3340).
   *  Unset: the signature in the text is taken as it is. */
  noteAuthor?: import("./note-author").NoteAuthorOf
  /** Where the CI fix counts persist. Unset: in memory only. */
  ciStateFile?: string
  /** The agent of the open request homed on issue `n` of `project`, for an
   *  MR from branch `agentx/issue-<n>` (#2102). */
  ciAgentForIssue?: (project: string, n: number) => string | undefined
  /** Called once when the still-red note is posted (#2212): the daemon
   *  writes the run step. Needs you reads the state file itself. */
  onCiStillRed?: (r: import("./ci-fix").CiStillRed) => void
  /** Rules Registry gates on this adapter (#2085). issueComplete.adapter:
   *  off | shadow | enforce, default shadow: the rollback is this one line. */
  gates?: { issueComplete?: { adapter?: GateMode } }
  issueCompleteMode?: () => GateMode
}

/** Statuses that mean "this token may not write here". A per-agent token
 *  from integrations[] that gets one of these is retried with the global
 *  token once (#1745). */
const REFUSED_STATUSES = new Set([401, 403, 404])

/** Where a GitLab write goes out: a local token (and where it came from), or
 *  the mesh peer that holds the agent's token. Neither → the global token. */
interface PostTarget {
  token?: string
  source?: "agentMappings" | "integrations"
  node?: string
}

interface GitLabNoteEvent {
  object_kind: "note"
  event_type: string
  user: { name: string; username: string }
  project: { path_with_namespace: string; web_url: string }
  object_attributes: {
    id: number
    note: string
    noteable_type: string  // "Issue", "MergeRequest", "Commit"
    url: string
    /** "create" or "update" on current GitLab; absent on older ones. */
    action?: string
    /** "2027-01-31 08:00:00 UTC" */
    created_at?: string
  }
  issue?: { iid: number; title: string; state: string; labels?: Array<{ title: string }> }
  merge_request?: { iid: number; title: string; state: string; source_branch: string; target_branch: string; labels?: Array<{ title: string }> }
}

interface GitLabIssueEvent {
  object_kind: "issue"
  user: { id?: number; name: string; username: string }
  project: { path_with_namespace: string }
  object_attributes: {
    iid: number
    author_id?: number
    title: string
    description: string
    state: string
    action: string
    url: string
    assignee_ids?: number[]
  }
  /** Top-level current assignees (GitLab webhook payload). Each carries
   *  username + name + id. Present on create, update, and reopen. Optional
   *  in the type because some older payloads only carry assignee_ids. */
  assignees?: Array<{ id: number; name?: string; username: string }>
  /** Diff payload — present on `update` actions. We use changes.assignees
   *  to detect assignment-add events (a username appears in current but
   *  not previous). */
  changes?: {
    assignees?: { previous?: Array<{ id: number; username: string }>; current?: Array<{ id: number; username: string }> }
    labels?: { previous?: unknown[]; current?: unknown[] }
  }
}

export interface GitLabMREvent {
  object_kind: "merge_request"
  user: { id?: number; name: string; username: string }
  project: { path_with_namespace: string }
  object_attributes: {
    iid: number
    author_id?: number
    title: string
    description: string
    state: string
    action: string
    source_branch: string
    target_branch: string
    url: string
    assignee_ids?: number[]
    reviewer_ids?: number[]
    /** Set on an `update` that pushed commits: the previous head. */
    oldrev?: string
    last_commit?: { id: string; timestamp?: string }
    draft?: boolean
    work_in_progress?: boolean
  }
  assignees?: Array<{ id: number; name?: string; username: string }>
  reviewers?: Array<{ id: number; name?: string; username: string }>
  changes?: {
    assignees?: { previous?: Array<{ id: number; username: string }>; current?: Array<{ id: number; username: string }> }
    reviewers?: { previous?: Array<{ id: number; username: string }>; current?: Array<{ id: number; username: string }> }
    labels?: { previous?: unknown[]; current?: unknown[] }
    draft?: { previous?: boolean; current?: boolean }
    work_in_progress?: { previous?: boolean; current?: boolean }
    title?: { previous?: string; current?: string }
  }
}

interface GitLabPipelineEvent {
  object_kind: "pipeline"
  user: { name: string; username: string }
  project: { path_with_namespace: string; web_url?: string }
  object_attributes: {
    id: number
    ref: string
    sha?: string
    status: string
    duration: number
  }
  /** Set when the pipeline ran for a merge request. */
  merge_request?: { iid: number; title?: string; url?: string; source_project_id?: number; target_project_id?: number } | null
  builds?: Array<{ id: number; name: string; stage: string; status: string }>
}

/** An MR whose source project is not its target project comes from a fork:
 *  no agent owns it, whatever its description or branch says (#2102). */
function mrFromFork(mr: { source_project_id?: number; target_project_id?: number } | null | undefined): boolean {
  return typeof mr?.source_project_id === "number" && typeof mr.target_project_id === "number" &&
    mr.source_project_id !== mr.target_project_id
}

/** One failed pipeline, held for the CI fix wake of its commit. */
interface CiFailedPipeline { id: number; jobs: Array<{ id: number; name: string; stage: string }> }

/** A pipeline that ended, or stopped at a manual job. */
export interface PipelineFinished { project: string; sha: string; mr?: number }
const PIPELINE_ENDED = new Set(["success", "failed", "canceled", "skipped", "manual"])

/** An MR a pipeline belongs to. */
interface PipelineMR { iid: number; title?: string; url?: string }

type GitLabEvent = GitLabNoteEvent | GitLabIssueEvent | GitLabMREvent | GitLabPipelineEvent | Record<string, unknown>

/** A GitLab write (note, time-log, issue, labels, assignees) that did not
 *  land. Thrown rather than logged so the agent that asked for it hears
 *  why, with GitLab's status and message (#984). */
export class GitLabWriteError extends Error {
  constructor(
    readonly action: string,
    readonly status: number | undefined,
    readonly detail: string,
    /** The write went out with the shared global token, not the agent's. */
    readonly globalToken: boolean,
  ) {
    super(
      `GitLab ${action} failed: ${status ? `${status} ` : ""}${detail}` +
      (globalToken ? " (sent with the shared global GitLab token; this agent has no token of its own)" : ""),
    )
    this.name = "GitLabWriteError"
  }
}

/** The useful part of a GitLab error body: OAuth's error_description,
 *  else the API's message, else the raw text, kept short. */
export function gitlabErrorDetail(text: string): string {
  try {
    const j = JSON.parse(text) as { error_description?: unknown; message?: unknown; error?: unknown }
    const picked = j.error_description ?? j.message ?? j.error
    if (picked !== undefined) return (typeof picked === "string" ? picked : JSON.stringify(picked)).slice(0, 300)
  } catch { /* not JSON */ }
  return text.trim().slice(0, 300) || "no response body"
}

/** What this node last learned about one GitLab token: from the `/user`
 *  check at start, then from every write made with it. */
export interface GitLabTokenStatus {
  ok: boolean
  username?: string
  status?: number
  error?: string
  checkedAt: string
}

/** A merge request event in the review gate's terms (#1292): the actions
 *  GitHub names opened, reopened, synchronize (a push), edited, closed. */
export interface MergeRequestEventInfo {
  action: string
  repo: string
  number: number
  headSha: string
  pushedAt: number
  draft: boolean
  /** Who did it: on an open or a push, the MR's author or pusher. */
  authorLogin: string
  title: string
  body: string
  /** The MR just became ready for review (#3122 AC3): it left draft, or
   *  was opened as ready. */
  readyNow?: boolean
  /** A "closed" that is a merge. */
  merged?: boolean
  url?: string
  /** The source branch (#3260: its worktree goes when the MR ends). */
  headRef?: string
}

/** A new note on a merge request (#3122 AC3). `agentId`: the agent that
 *  wrote it, set only for a note from an account AgentX posts as. */
export interface MergeRequestNote {
  repo: string
  number: number
  text: string
  author: string
  agentId?: string
  url?: string
}

/** Did this MR webhook take it out of draft (or open it ready)? GitLab
 *  sends `changes.draft` (newer) or `changes.title` losing its "Draft:" /
 *  "WIP:" prefix (older). */
export function mrBecameReady(event: GitLabMREvent): boolean {
  const a = event.object_attributes
  if (a.draft ?? a.work_in_progress) return false
  if (a.action === "open" || a.action === "reopen") return true
  if (a.action !== "update") return false
  const c = event.changes ?? {}
  if (c.draft?.previous === true && c.draft.current === false) return true
  if (c.work_in_progress?.previous === true && c.work_in_progress.current === false) return true
  const draftTitle = /^\s*(\[draft\]|\(draft\)|draft:|wip:)/i
  return !!c.title?.previous && draftTitle.test(c.title.previous) && !draftTitle.test(c.title.current ?? "")
}

/** The gate's view of a GitLab merge request webhook, or null when it has
 *  no head commit or is an action the gate ignores (approve, unapprove). */
export function mergeRequestEventInfo(event: GitLabMREvent): MergeRequestEventInfo | null {
  const a = event.object_attributes
  const sha = a.last_commit?.id
  if (!sha) return null
  const action = a.action === "open" ? "opened"
    : a.action === "reopen" ? "reopened"
    : a.action === "close" || a.action === "merge" ? "closed"
    : a.action === "update" ? (a.oldrev ? "synchronize" : "edited")
    : null
  if (!action) return null
  const at = Date.parse(a.last_commit?.timestamp ?? "")
  return {
    action,
    repo: event.project.path_with_namespace,
    number: a.iid,
    headSha: sha,
    pushedAt: action === "synchronize" || action === "opened" ? Date.now() : (Number.isFinite(at) ? at : Date.now()),
    draft: !!(a.draft ?? a.work_in_progress),
    authorLogin: event.user?.username ?? "",
    title: a.title ?? "",
    body: a.description ?? "",
    ...(mrBecameReady(event) ? { readyNow: true } : {}),
    ...(a.action === "merge" ? { merged: true } : {}),
    ...(a.url ? { url: a.url } : {}),
    ...(a.source_branch ? { headRef: a.source_branch } : {}),
  }
}

export class GitLabAdapter implements ChannelAdapter {
  readonly name = "gitlab"
  private config: GitLabChannelConfig
  private handler?: (msg: IncomingMessage) => Promise<void>
  private mergeRequestListeners: Array<(event: MergeRequestEventInfo) => void> = []
  private activityListeners: Array<(a: WorkActivity) => void> = []
  private mrNoteListeners: Array<(n: MergeRequestNote) => void> = []
  private server?: ReturnType<typeof createServer>
  private botUsername?: string  // resolved on first API call
  private botUsernames: Set<string> = new Set()  // all known bot users (to prevent cascading)
  /** Users AgentX posts notes as, resolved from its own tokens. Only their
   *  notes may carry an agent's signature (#282). Configured
   *  gitlabUsernames are read live from the config, see postsAs. Unlike
   *  botUsernames, names merely derived from agent ids do not count. */
  private postingUsernames: Set<string> = new Set()
  private sentNoteIds: Set<string> = new Set()  // track our own comments
  /** Token health keyed "global" or the agent id (#984). */
  private tokenStatus: Map<string, GitLabTokenStatus> = new Map()
  /** Maps actual GitLab username -> agentId (resolved from tokens at startup) */
  private usernameToAgent: Map<string, string> = new Map()
  /** Maps agentId -> actual GitLab username (resolved from tokens at startup) */
  private agentToUsername: Map<string, string> = new Map()
  /** Per-event dedup window for handleIssue/handleMR. Key:
   *  `{project}:{kind}:{iid}:{agentId}:{action}:{trigger}`. Value:
   *  expiresAtMs. Pruned lazily on each access. 5-min TTL covers GitLab's
   *  webhook-retry window without keeping stale entries forever. */
  private dispatchedTargets: Map<string, number> = new Map()
  /** The CI fix loop's wakes, holds and cap, per MR (#2102). */
  private ciFix: CiFixLoop<CiFailedPipeline>
  private pipelineListener?: (event: PipelineFinished) => void
  private readonly DISPATCH_TTL_MS = 5 * 60 * 1000
  private log: (...args: unknown[]) => void
  private hooks?: HookRegistry
  /** Per-project rules — when set, gates webhook dispatch by action/labels/
   *  state/author and resolves a runbook path for the agent. Optional;
   *  unset = legacy behaviour (no filtering, no runbook injection). */
  private rules?: import("@/projects/rules").ProjectRulesStore
  private reactForwarder?: (node: string, project: string, noteableType: string, noteableIid: string, noteId: number, agentId: string, name: string) => Promise<void>
  private sendNoteForwarder?: (node: string, project: string, noteableType: string, noteableIid: string, agentId: string, text: string) => Promise<string>
  private editCommentForwarder?: (node: string, chatId: string, noteId: string, agentId: string, text: string) => Promise<boolean>
  private logTimeForwarder?: (node: string, project: string, noteableType: string, noteableIid: string, agentId: string, durationMs: number) => Promise<void>
  private createIssueForwarder?: (node: string, project: string, title: string, description: string, labels: string[], assignees: string[], agentId: string, milestone?: string) => Promise<{ iid: number; url: string } | null>
  private setLabelsForwarder?: (node: string, project: string, kind: "issue" | "merge_request", iid: string, add: string[], remove: string[], agentId: string) => Promise<string[] | null>
  /** Optional mesh reference — when set, mention resolution falls back to
   *  remote peers' agent-card skills/tags so @-mentions for agents that live
   *  on another node route automatically without an explicit `agentMappings`
   *  entry on this node. */
  private mesh?: import("@/a2a/mesh").A2AMesh

  constructor(config: GitLabChannelConfig, log: (...args: unknown[]) => void = console.error.bind(console, "[gitlab]"), hooks?: HookRegistry) {
    this.config = config
    this.log = log
    this.hooks = hooks
    this.ciFix = new CiFixLoop<CiFailedPipeline>({
      file: config.ciStateFile,
      cap: () => this.config.ci?.fixAttempts ?? CI_FIX_ATTEMPTS_DEFAULT,
      holdSeconds: () => this.config.ci?.holdSeconds ?? CI_HOLD_SECONDS_DEFAULT,
      log: (m) => this.log(m),
    })
  }

  setMesh(mesh: import("@/a2a/mesh").A2AMesh): void {
    this.mesh = mesh
  }

  setReactForwarder(fn: (node: string, project: string, noteableType: string, noteableIid: string, noteId: number, agentId: string, name: string) => Promise<void>): void {
    this.reactForwarder = fn
  }

  setSendNoteForwarder(fn: (node: string, project: string, noteableType: string, noteableIid: string, agentId: string, text: string) => Promise<string>): void {
    this.sendNoteForwarder = fn
  }

  /** How an edit reaches the peer that holds the agent's token (#383). */
  setEditCommentForwarder(fn: (node: string, chatId: string, noteId: string, agentId: string, text: string) => Promise<boolean>): void {
    this.editCommentForwarder = fn
  }

  setLogTimeForwarder(fn: (node: string, project: string, noteableType: string, noteableIid: string, agentId: string, durationMs: number) => Promise<void>): void {
    this.logTimeForwarder = fn
  }

  setCreateIssueForwarder(fn: (node: string, project: string, title: string, description: string, labels: string[], assignees: string[], agentId: string, milestone?: string) => Promise<{ iid: number; url: string } | null>): void {
    this.createIssueForwarder = fn
  }

  setSetLabelsForwarder(fn: (node: string, project: string, kind: "issue" | "merge_request", iid: string, add: string[], remove: string[], agentId: string) => Promise<string[] | null>): void {
    this.setLabelsForwarder = fn
  }

  /** Inject the project rules store. Called once at daemon boot. */
  setProjectRules(rules: import("@/projects/rules").ProjectRulesStore): void {
    this.rules = rules
  }

  onMessage(handler: (msg: IncomingMessage) => Promise<void>): void {
    this.handler = handler
  }

  /** Every merge request webhook, agent MRs included (the review gate,
   *  #1292). Called before the bot and project-rule filters below. */
  onMergeRequestEvent(listener: (event: MergeRequestEventInfo) => void): void {
    this.mergeRequestListeners.push(listener)
  }

  /** Every new note on a merge request, with its text and the agent that
   *  signed it (from an account AgentX posts as), for the MR ready flow
   *  (#3122 AC3). Called before the cascade filters. */
  onMergeRequestNote(listener: (n: MergeRequestNote) => void): void {
    this.mrNoteListeners.push(listener)
  }

  /** Check the @mentions of a note an agent is about to post (#3122 AC4):
   *  aliases and agent ids become the real bot username; agent-shaped
   *  names no account has lose their "@". Logged when anything changed. */
  checkMentions(text: string, agentId?: string): MentionCheck {
    const known = (id: string) => this.agentToUsername.has(id) || (this.config.knownAgentIds ?? []).includes(id)
      || (this.config.agentMappings ?? []).some((m) => m.agentId === id)
    const r = checkAgentMentions(text, {
      aliases: this.config.mentionAliases?.() ?? {},
      isAgent: known,
      usernameOf: (id) => this.agentToUsername.get(id),
      isKnownUsername: (u) => this.postsAs(u) || [...this.botUsernames].some((b) => b.toLowerCase() === u.toLowerCase())
        || [...this.agentToUsername.values()].includes(u.toLowerCase()),
    })
    if (r.resolved.length || r.rejected.length) {
      this.log(`[gitlab/mentions] note from "${agentId || "unknown"}": ${[
        ...r.resolved.map((x) => `@${x.from} -> @${x.to}`),
        ...r.rejected.map((x) => `@${x} rejected (no such account; posted without @)`),
      ].join(", ")}`)
    }
    return r
  }

  /** Every new note and every label change on an issue or merge request,
   *  for workflow timer wakes (src/workflows/wake.ts). Called before the
   *  cascade filters, agent notes and bot events included. */
  onWorkActivity(listener: (a: WorkActivity) => void): void {
    this.activityListeners.push(listener)
  }

  private emitActivity(a: WorkActivity): void {
    for (const l of this.activityListeners) {
      try { l(a) } catch (e: any) { this.log(`work activity listener failed: ${e?.message || e}`) }
    }
  }

  /** The agent routed to a project, for the review gate's author check. */
  agentFor(project: string): string | undefined {
    return this.resolveAgent(project)
  }

  /** True for a username AgentX posts with: its MRs are agent MRs. */
  isAgentLogin(username: string): boolean {
    return this.postsAs(username) || this.isBotUser(username)
  }

  /** The API base and the shared token, for the review gate's REST calls. */
  apiAccess(): { host: string; token: string | undefined } {
    return { host: this.config.host, token: this.config.token }
  }

  /** Give every agent without an explicit agentMappings row its default
   *  @-mention usernames. Returns the agents that got one. */
  private deriveDefaultMappings(): string[] {
    // Auto-derived defaults: every agent in the daemon that doesn't have an
    // explicit `agentMappings` row gets a default entry so @-mentions route
    // without operators hand-maintaining a parallel list.
    //
    // Convention: `@<agentId>` routes to the agent, and so does
    // `@<prefix><agentId>` for each configured agentUsernamePrefixes entry
    // (an organisation's bot-naming scheme). Author explicit entries in
    // agentMappings when an agent needs a per-agent token or a non-standard
    // username.
    const explicitAgentIds = new Set((this.config.agentMappings ?? []).map((m) => m.agentId))
    const autoMapped: string[] = []
    for (const agentId of this.config.knownAgentIds ?? []) {
      if (explicitAgentIds.has(agentId)) continue
      // Skip internal/utility ids that aren't actual agents in the GitLab
      // sense (e.g. "graph-agent" only ever talks on the a2a mesh).
      const defaultUsernames = [agentId, ...(this.config.agentUsernamePrefixes ?? []).map((p) => `${p}${agentId}`)]
      for (const username of defaultUsernames) {
        this.botUsernames.add(username)
        if (!this.usernameToAgent.has(username.toLowerCase())) {
          this.usernameToAgent.set(username.toLowerCase(), agentId)
        }
      }
      if (!this.agentToUsername.has(agentId)) {
        this.agentToUsername.set(agentId, agentId.toLowerCase())
      }
      autoMapped.push(agentId)
    }
    return autoMapped
  }

  async start(): Promise<void> {
    // Resolve bot usernames from ALL tokens (global + per-agent)
    // This is critical for cascade prevention — we must know every username
    // that posts on behalf of an agent.
    const tokensToResolve: Array<{ label: string; token: string }> = []

    if (this.config.token) {
      tokensToResolve.push({ label: "global", token: this.config.token })
    }
    for (const mapping of this.config.agentMappings || []) {
      if (mapping.token) {
        tokensToResolve.push({ label: mapping.agentId, token: mapping.token })
      }
    }

    // Resolve usernames from all tokens in parallel
    const resolutions = await Promise.allSettled(
      tokensToResolve.map(async ({ label, token }) => {
        const res = await fetch(`${this.config.host}/api/v4/user`, {
          headers: { "PRIVATE-TOKEN": token },
        })
        if (!res.ok) {
          const detail = gitlabErrorDetail(await res.text().catch(() => ""))
          this.markToken(label, res.status, detail)
          throw new Error(`${res.status} ${detail}`)
        }
        const data = await res.json() as any
        return { label, username: data.username as string }
      })
    )

    for (const [i, result] of resolutions.entries()) {
      if (result.status === "rejected") {
        const { label } = tokensToResolve[i]
        // A network failure says nothing about the token; leave it unknown.
        this.log(`GitLab token check failed for ${label === "global" ? "the global token" : `agent "${label}"`}: ${result.reason?.message ?? result.reason}`)
      }
      if (result.status === "fulfilled") {
        const { label, username } = result.value
        this.markToken(label, undefined, undefined, username)
        this.botUsernames.add(username)
        this.postingUsernames.add(username.toLowerCase())
        if (label === "global") {
          this.botUsername = username
          this.log(`Global bot user: ${username}`)
        } else {
          // Map actual username <-> agentId (authoritative — from API, not config)
          this.usernameToAgent.set(username.toLowerCase(), label)
          this.agentToUsername.set(label, username.toLowerCase())
          this.log(`Agent "${label}" -> GitLab user @${username}`)
        }
      }
    }

    // Also register configured gitlabUsernames for cascade prevention
    // AND as fallback mention matching (if token resolution failed)
    for (const mapping of this.config.agentMappings || []) {
      for (const username of mapping.gitlabUsernames) {
        this.botUsernames.add(username)
        // Remote-routed mappings (node property) take explicit priority over token resolution.
        // Token resolution is authoritative only for local agents.
        const alreadySet = this.usernameToAgent.has(username.toLowerCase())
        if (!alreadySet || mapping.node) {
          this.usernameToAgent.set(username.toLowerCase(), mapping.agentId)
        }
      }
      // Fallback: if token resolution didn't set agentToUsername, use first configured username
      if (!this.agentToUsername.has(mapping.agentId) && mapping.gitlabUsernames.length > 0) {
        this.agentToUsername.set(mapping.agentId, mapping.gitlabUsernames[0].toLowerCase())
      }
    }

    const autoMapped = this.deriveDefaultMappings()

    this.log(`Bot users (${this.botUsernames.size}): ${[...this.botUsernames].join(", ")}`)
    this.log(`Username->Agent map: ${[...this.usernameToAgent.entries()].map(([u, a]) => `@${u}->${a}`).join(", ")}`)
    if (autoMapped.length > 0) {
      this.log(`GitLab auto-derived defaults for ${autoMapped.length} agent(s): ${autoMapped.join(", ")} (override by adding an agentMappings entry)`)
    }

    this.server = createServer(async (req, res) => {
      if (req.method === "POST") {
        await this.handleWebhook(req, res)
      } else {
        res.writeHead(200, { "Content-Type": "text/plain" })
        res.end("GitLab webhook endpoint. POST events here.")
      }
    })

    this.server.on("error", (err: any) => {
      if (err.code === "EADDRINUSE") {
        this.log(`GitLab webhook port ${this.config.webhookPort} in use, retrying in 5s...`)
        setTimeout(() => {
          this.server?.close()
          this.server?.listen(this.config.webhookPort)
        }, 5000)
      } else {
        this.log(`GitLab webhook server error: ${err.message}`)
      }
    })

    this.server.listen(this.config.webhookPort, () => {
      this.log(`GitLab webhook listening on :${this.config.webhookPort}`)
    })
  }

  async stop(): Promise<void> {
    if (this.server) this.server.close()
    this.ciFix.stop()
  }

  /**
   * Send a reply — posts a comment back to GitLab via API.
   * chatId format: "project:noteable_type:iid" (e.g. "org/project:issue:123")
   */
  async send(msg: OutgoingMessage): Promise<string> {
    // chatId format: "group/project:type:iid" — split from the end
    const parts = msg.chatId.split(":")
    if (parts.length < 3) {
      throw new Error(`Invalid GitLab chatId "${msg.chatId}" (expected group/project:issue:<iid> or group/project:merge_request:<iid>)`)
    }
    const iid = parts.pop()!
    const noteableType = parts.pop()!
    const project = parts.join(":") // rejoin in case project path had colons
    // An agent's @mentions reach its real bot accounts (#3122 AC4).
    if (msg.agentId) msg = { ...msg, text: this.checkMentions(msg.text, msg.agentId).text }

    const encodedProject = encodeURIComponent(project)
    let endpoint: string

    switch (noteableType) {
      case "issue":
        endpoint = `${this.config.host}/api/v4/projects/${encodedProject}/issues/${iid}/notes`
        break
      case "merge_request":
        endpoint = `${this.config.host}/api/v4/projects/${encodedProject}/merge_requests/${iid}/notes`
        break
      default:
        throw new Error(`Unsupported GitLab chat type "${noteableType}" in "${msg.chatId}" (expected issue or merge_request)`)
    }

    // Identity rules — posts must go out under the agent's own GitLab user,
    // never under the shared group-access-token user (e.g. @group_<id>_bot_*):
    //
    //   1. If the agent has a per-agent token configured locally → use it.
    //   2. Else if the agent lives on a remote peer (explicit mapping.node,
    //      or discovered via the mesh directory — same fallback that routed
    //      the @mention here in the first place) and a sendNoteForwarder is
    //      wired → forward the post there. The peer uses its own local token
    //      (owned by that agent's GitLab user) to POST.
    //   3. Else fall back to the global token (signed content from a generic
    //      shared identity — legacy path, only reached for local agents with
    //      no token mapping).
    const target = this.resolvePostTarget(msg.agentId)
    const agentToken = target.token
    if (!agentToken && target.node && this.sendNoteForwarder) {
      try {
        const body = markBody(msg.text, msg.agentId || "unknown")
        const noteId = await this.sendNoteForwarder(target.node, project, noteableType, iid, msg.agentId || "", body)
        if (!noteId) throw new Error("the peer returned no note ID")
        this.sentNoteIds.add(noteId)
        return noteId
      } catch (e: any) {
        // Not retried with the global token: that would post as the group bot.
        this.log(`GitLab send forward to "${target.node}" failed: ${e.message}`)
        throw new Error(`GitLab note via peer "${target.node}" failed: ${e.message}`)
      }
    }

    debug.webhook("gitlab", "send", `agentId="${msg.agentId}" token=${agentToken ? "per-agent" : "GLOBAL(" + this.botUsername + ")"}`)

    let usedToken = agentToken
    try {
      const sent = await this.writeWithFallback("note", target, msg.agentId, project, (token) => fetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "PRIVATE-TOKEN": token,
        },
        // Append hidden signature so we can detect our own comments on webhook
        body: JSON.stringify({ body: markBody(msg.text, msg.agentId || "unknown") }),
      }))
      const res = sent.res
      usedToken = sent.agentToken

      if (!res.ok) throw await this.writeFailure("note", res, usedToken, msg.agentId)

      this.markTokenOk(usedToken, msg.agentId)
      const data = await res.json() as any
      const noteId = String(data.id || "")
      if (noteId) this.sentNoteIds.add(noteId)
      if (!agentToken) {
        // Global-token fallback. The note will appear in GitLab as authored
        // by the global bot user (devops-acme), not the requesting agent.
        // Mark in journalctl (not just debug.webhook) so operators can count
        // misattribution without an API scan: agent, project and note.
        this.log(`[gitlab/identity] note from "${msg.agentId || "unknown"}" using GLOBAL token (${this.botUsername || "shared bot"}) on ${project} ${noteableType}/${iid} note ${noteId || "?"} — ${msg.agentId ? "agent has no per-agent token" : "no agent id on the request"}`)
      }
      return noteId
    } catch (e: any) {
      throw this.networkFailure("note", e, usedToken, msg.agentId)
    }
  }

  /**
   * Replace the text of a note an agent posted earlier (request status,
   * #383). Same identity rules as send: GitLab lets only the author edit a
   * note, so the edit goes out with the token that wrote it, through the
   * peer that holds it when this node does not. `localOnly` is set on that
   * peer, so a forward is never forwarded again.
   */
  async editComment(chatId: string, noteId: string, text: string, agentId?: string, localOnly = false): Promise<boolean> {
    const parts = chatId.split(":")
    if (parts.length < 3 || !/^\d+$/.test(noteId)) return false
    const iid = parts.pop()!
    const kind = ({ issue: "issues", merge_request: "merge_requests" } as Record<string, string>)[parts.pop()!]
    if (!kind) return false
    const project = parts.join(":")

    const target = this.resolvePostTarget(agentId)
    if (!target.token && target.node && !localOnly) {
      if (!this.editCommentForwarder) return false
      try {
        return await this.editCommentForwarder(target.node, chatId, noteId, agentId || "", text)
      } catch (e: any) {
        this.log(`GitLab edit forward to "${target.node}" failed: ${e.message}`)
        return false
      }
    }
    const token = target.token || this.config.token
    if (!token) return false
    if (!target.token) {
      this.log(`[gitlab/identity] edit from "${agentId || "unknown"}" using GLOBAL token (${this.botUsername || "shared bot"}) on ${project} ${kind}/${iid} note ${noteId} — ${agentId ? "agent has no per-agent token" : "no agent id on the request"}`)
    }
    try {
      const { res } = await this.writeWithFallback("edit", target, agentId, project, (t) => fetch(`${this.config.host}/api/v4/projects/${encodeURIComponent(project)}/${kind}/${iid}/notes/${noteId}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", "PRIVATE-TOKEN": t },
        // Signed like a new note: GitLab sends the edit back as a note
        // event, and the signature is what tells it apart from a person's.
        body: JSON.stringify({ body: markBody(text, agentId || "unknown") }),
      }))
      if (!res.ok) this.log(`GitLab edit error: ${res.status} ${(await res.text()).slice(0, 200)}`)
      return res.ok
    } catch (e: any) {
      this.log(`GitLab edit error: ${e.message}`)
      return false
    }
  }

  // --- Webhook handling ---

  private async handleWebhook(req: HttpRequest, res: ServerResponse): Promise<void> {
    // Validate secret
    if (this.config.webhookSecret) {
      const token = req.headers["x-gitlab-token"]
      if (token !== this.config.webhookSecret) {
        res.writeHead(401, { "Content-Type": "application/json" })
        res.end(JSON.stringify({ error: "Invalid token" }))
        return
      }
    }

    const body = await this.readBody(req)
    const event = body as GitLabEvent
    const objectKind = ((event as any).object_kind || (event as any).event_type || "unknown") as string

    this.log(`Event: ${objectKind} from ${(event as any).project?.path_with_namespace || "unknown"}`)

    this.noteLabels(objectKind, event as any)

    // Route based on event type
    switch (objectKind) {
      case "note":
        await this.handleNote(event as GitLabNoteEvent, res)
        break
      case "issue":
        await this.handleIssue(event as GitLabIssueEvent, res)
        break
      case "merge_request":
        await this.handleMR(event as GitLabMREvent, res)
        break
      case "pipeline":
        await this.handlePipeline(event as GitLabPipelineEvent, res)
        break
      default:
        this.log(`Unhandled event: ${objectKind}`)
        res.writeHead(200)
        res.end("ok")
    }
  }

  /** Keeps the labels the event carries (#3342): an issue's and a merge
   *  request's own are on the event, a comment's are on its thread. */
  private noteLabels(kind: string, event: any): void {
    const project = event.project?.path_with_namespace
    const mr = event.merge_request ?? (kind === "merge_request" ? event.object_attributes : undefined)
    const thread = event.issue ?? mr ?? (kind === "issue" ? event.object_attributes : undefined)
    if (!project || !thread?.iid || !["issue", "merge_request", "note"].includes(kind)) return
    noteIssueLabels(`${project}${mr ? "!" : "#"}${thread.iid}`, kind === "note" ? thread.labels : event.labels ?? thread.labels)
  }

  /**
   * Handle note/comment events — the primary use case.
   * Routes @mention comments to the right agent.
   */
  private async handleNote(event: GitLabNoteEvent, res: ServerResponse): Promise<void> {
    await this.signByAuthor(event)
    const note = event.object_attributes.note
    const project = event.project.path_with_namespace
    const user = event.user
    const noteId = String(event.object_attributes.id)
    this.noteActivity(event)
    this.mergeRequestNote(event)

    if (!this.handler) { res.writeHead(200); res.end("ok"); return }

    // PRIMARY CASCADE PREVENTION: Check for AgentX signature.
    // Every comment posted by AgentX has <!-- agentx:AGENT_ID --> appended.
    // This is the most reliable check — immune to race conditions and
    // username misconfiguration. Only from an account an agent posts with
    // (a token owner, a configured or known bot username): anyone can type
    // the signature, and it must not hide their note or relabel it (#287).
    const trusted = this.postsAs(user.username) || this.isBotUser(user.username)
    const sourceAgent = trusted ? detectAgentxMarker(note) : null
    // A status note (the drift check's proof, an old request status
    // comment) is never a hand-off, whichever agent signed it or mentioned
    // (#383, #1719, as in the GitHub channel).
    if (trusted && isStatusComment(note)) {
      this.log(`AgentX status note, skipping (note ${noteId})`)
      res.writeHead(200); res.end("ok"); return
    }
    if (sourceAgent) {
      // Allow bot-to-bot handoff: if an agent's comment @mentions a DIFFERENT agent
      const mentions = note.match(/@(\w[\w.-]*)/g)?.map(m => m.slice(1).replace(/[.]+$/, "")) || []
      const mentionsDifferentAgent = mentions.some(m => {
        const targetAgent = this.usernameToAgent.get(m.toLowerCase())
        return targetAgent && targetAgent !== sourceAgent
      })
      if (!mentionsDifferentAgent) {
        this.log(`AgentX comment from ${sourceAgent}, no cross-agent mention, skipping (note ${noteId})`)
        res.writeHead(200); res.end("ok"); return
      }
      this.log(`Bot-to-bot handoff: ${sourceAgent} → ${mentions.join(", ")} (note ${noteId})`)
    }

    // SECONDARY: Also check sentNoteIds (catches race with signature)
    if (this.sentNoteIds.has(noteId)) {
      this.sentNoteIds.delete(noteId)
      res.writeHead(200); res.end("ok"); return
    }

    // TERTIARY: Skip comments from known bot users that have no @mentions
    // (catches comments posted via CLI tools without the signature)
    const mentions = note.match(/@(\w[\w.-]*)/g)?.map(m => m.slice(1).replace(/[.]+$/, "")) || []
    if (mentions.length === 0) {
      this.log(`No @mention in note ${noteId}, skipping`)
      res.writeHead(200); res.end("ok"); return
    }

    if (this.isBotUser(user.username) && !sourceAgent) {
      this.log(`Bot comment from ${user.username} without signature, skipping (note ${noteId})`)
      res.writeHead(200); res.end("ok"); return
    }

    // Determine the noteable context
    let noteableType = ""
    let noteableIid = ""
    let noteableTitle = ""
    if (event.issue) {
      noteableType = "issue"
      noteableIid = String(event.issue.iid)
      noteableTitle = stripAgentxMarkers(event.issue.title)
    } else if (event.merge_request) {
      noteableType = "merge_request"
      noteableIid = String(event.merge_request.iid)
      noteableTitle = stripAgentxMarkers(event.merge_request.title)
    }

    const noWake = noWakeLabelIn((event.issue ?? event.merge_request)?.labels, this.config.noWakeLabel)
    if (noWake) {
      this.log(`Note ${noteId} on ${project} ${noteableType}#${noteableIid} skipped: labelled "${noWake}" (channels.gitlab.noWakeLabel)`)
      res.writeHead(200); res.end("ok"); return
    }

    // Project-rule note filter — runs AFTER cascade-prevention so we don't
    // log "rule dropped" for our own bot replies, but BEFORE expensive
    // resolveAgent + downstream dispatch. Drops comments whose noteable
    // type isn't in `onlyOn`, comments from excluded authors, and comments
    // missing every required `triggers` (mention/keyword) match.
    // Build the @-handle list once for the `triggers: [auto]` sentinel.
    // usernameToAgent is populated at startup from each agent's GitLab
    // token (the actual `/user.username` API value), so this stays
    // authoritative even if config drifts from reality. Adding "@"
    // prefix mirrors how mentions appear in raw comment text.
    const knownAgentMentions = Array.from(this.usernameToAgent.keys()).map((u) => `@${u}`)
    const noteRuleDecision = this.rules?.shouldFireGitlabNote(project, {
      noteableType,
      text: note,
      authorUsername: user.username,
    }, { knownAgentMentions })
    if (noteRuleDecision && !noteRuleDecision.allow) {
      this.log(`Note ${noteId} on ${project} ${noteableType}#${noteableIid} dropped by rule: ${noteRuleDecision.reason}`)
      res.writeHead(200); res.end("ok"); return
    }

    // Fire `on:gitlab-note` hook so workflow subscribers (mr-fix-loop) can
    // route off note transitions in a structured way. Same fail-soft shape
    // as on:gitlab-mr — hook errors don't block the legacy default-target
    // dispatch below. Hook fires AFTER the project rule's note clause has
    // approved the event so workflows see a pre-filtered event stream.
    let workflowClaimedNote = false
    if (this.hooks?.has("on:gitlab-note" as any)) {
      try {
        const result = await this.hooks.execute("on:gitlab-note" as any, {
          event: "on:gitlab-note" as any,
          noteEvent: event,
          project,
          noteId,
          noteableType,
          noteableIid,
          noteableTitle,
          text: note,
          authorUsername: user.username,
          author: user.username,
          // The agentx signature is authoritative for who wrote the note —
          // agents on the shared global token all post as one GitLab user.
          authorAgent: sourceAgent ?? this.usernameToAgent.get(user.username.toLowerCase()) ?? null,
          mentions,
        })
        const claimed = (result?.modified as { __workflowClaimed?: unknown } | undefined)?.__workflowClaimed
        if (Array.isArray(claimed) && claimed.length > 0) {
          workflowClaimedNote = true
          this.log(`[handleNote] note ${noteId} claimed by workflow(s) ${(claimed as string[]).join(", ")} — skipping legacy @-mention dispatch`)
        }
      } catch (e: any) {
        this.log(`on:gitlab-note hook error: ${e.message}`)
      }
    }
    if (workflowClaimedNote) {
      res.writeHead(200); res.end("ok"); return
    }

    // Resolve agent deterministically from GitLab @mention -> usernameToAgent map.
    debug.webhook("gitlab", "handleNote", `noteId=${noteId} mentions=[${mentions.join(",")}] user=${user.username}`)

    const resolved = this.resolveAgentFromMention(note)
    const resolvedAgentId = resolved?.agentId
    const resolvedFromMesh = resolved?.node
    debug.webhook("gitlab", "resolve", `agentId=${resolvedAgentId ?? "NONE"}${resolvedFromMesh ? ` peer=${resolvedFromMesh}` : ""}`)

    if (!resolvedAgentId) {
      this.log(`[handleNote] @mentions in note ${noteId} are not agents (${mentions.join(", ")}), skipping`)
      // Phase 1 commit 6.a-extended (note path): record the halt — this
      // is a real dispatch decision (@mention names that don't resolve),
      // distinct from the cascade-prevention early returns above.
      if (getLedgerMode("gitlab") !== "off") {
        try {
          recordGitLabNoteDispatch(
            getDefaultLedger(),
            {
              noteId, project,
              noteableType, noteableIid,
              mentions: mentions.map((m) => m.toLowerCase()),
            },
            JSON.stringify(event),
            { agentId: null, outcome: "halted", reason: `unresolved-mentions: ${mentions.join(",")}` },
          )
        } catch (e: any) {
          this.log(`[ledger] gitlab note ${noteId} (no-resolve) record failed: ${e?.message ?? e}`)
        }
      }
      res.writeHead(200); res.end("ok"); return
    }

    const targetAgentId = resolvedAgentId

    // React with 👀 using the RESOLVED agent's own token (deterministic identity).
    // Three resolution paths:
    //   1. Explicit `agentMappings[]` entry on this node (legacy) — may have
    //      its own `token` (post here) or `node` (forward to peer).
    //   2. Mesh fallback (resolvedFromMesh set) — no local mapping, peer owns
    //      both the agent and the GitLab token. Forward react to peer.
    //   3. Local agent with no mapping — agentNode/agentToken both undefined;
    //      reactToNote skips silently.
    const agentMapping = this.config.agentMappings?.find(m => m.agentId === targetAgentId)
    const agentToken = agentMapping?.token
    const agentNode = (agentMapping as any)?.node as string | undefined ?? resolvedFromMesh
    debug.webhook("gitlab", "token", `agent="${targetAgentId}" mapping=${agentMapping ? "found" : "MISSING"} hasToken=${!!agentToken} node=${agentNode ?? "local"}${resolvedFromMesh ? " (via mesh)" : ""}`)
    this.reactToNote(project, noteableType, noteableIid, event.object_attributes.id, agentToken, agentNode, targetAgentId).catch(() => {})

    const chatId = `${project}:${noteableType}:${noteableIid}`

    const channelMeta = await this.getChannelMeta(chatId)

    // Download any images attached in the comment
    const noteClean = stripAgentxMarkers(note)
    const imageAttachment = await this.downloadNoteImages(noteClean, project, agentToken || this.config.token)

    // Phase 1 / 6 — record the note dispatch first so we can tag the
    // IncomingMessage with intentRef for resolution writes.
    let intentRef: { eventId: string; decidedBy: string } | undefined
    if (getLedgerMode("gitlab") !== "off") {
      try {
        const decision = recordGitLabNoteDispatch(
          getDefaultLedger(),
          {
            noteId, project,
            noteableType, noteableIid,
            mentions: mentions.map((m) => m.toLowerCase()),
          },
          JSON.stringify(event),
          { agentId: targetAgentId, outcome: "dispatched", reason: `mention:${mentions[0]}` },
        )
        if (decision.outcome === "dispatched") {
          intentRef = { eventId: decision.eventId, decidedBy: decision.decidedBy }
        }
      } catch (e: any) {
        this.log(`[ledger] gitlab note ${noteId} record failed: ${e?.message ?? e}`)
      }
    }

    const incoming: IncomingMessage = {
      id: String(event.object_attributes.id),
      channel: "gitlab",
      accountId: "default",
      // A signed note is an agent's handoff even when it was posted with a
      // person's token (#282) — the signature, read before stripping, says so.
      sender: forgeSender(note, { id: chatId, name: user.name, username: user.username }, this.postsAs(user.username)),
      text: `[GitLab ${project} ${noteableType} #${noteableIid}: ${noteableTitle}]\n${forgeAuthorLabel(note, user.name, this.postsAs(user.username))} commented:\n${noteClean}`,
      timestamp: new Date(),
      raw: event,
      resolvedAgent: targetAgentId,
      preferNode: agentMapping?.node ?? resolvedFromMesh,
      channelMeta: channelMeta ? { ...channelMeta, issue: { type: noteableType, iid: noteableIid, title: noteableTitle } } : undefined,
      media: imageAttachment,
      intentRef,
      runbookPath: this.rules?.find(project)?.runbook,
      runbookFiles: this.rules?.find(project)?.runbookFiles,
    }

    this.handler(incoming).catch((e) => {
      this.log(`Error handling note: ${e.message}`)
    })

    res.writeHead(200)
    res.end("ok")
  }

  /**
   * Handle issue events (opened, updated, closed).
   * Only routes events from human users, not bot-triggered updates.
   */
  private async handleIssue(event: GitLabIssueEvent, res: ServerResponse): Promise<void> {
    this.labelActivity(event.project.path_with_namespace, "#", event.object_attributes.iid, event.changes?.labels, event.user.username)
    if (!this.handler) { res.writeHead(200); res.end("ok"); return }

    const attrs = event.object_attributes
    const project = event.project.path_with_namespace
    const defaultAgentId = this.resolveAgent(project)

    // Project rules — earliest filter. If a rule exists for this project and
    // its issue clause rejects (action/labels/state/author), drop the event
    // entirely: no hook fires, no default dispatch, no agent task runs.
    // This is what stops triage feedback loops (re-fire on every label
    // change) and prevents agents from intervening on closed issues, etc.
    // GitLab payloads carry labels at object_attributes.labels (array of
    // {title} or strings) or top-level event.labels — typed schema doesn't
    // declare either field; the runtime payload does.
    const attrsLabelsRaw = (attrs as any).labels
    const eventLabelsRaw = (event as any).labels
    const ruleLabels = Array.isArray(attrsLabelsRaw)
      ? attrsLabelsRaw.map((l: any) => typeof l === "string" ? l : l?.title).filter(Boolean)
      : (Array.isArray(eventLabelsRaw) ? eventLabelsRaw.map((l: any) => l?.title).filter(Boolean) : [])
    const noWake = noWakeLabelIn(ruleLabels, this.config.noWakeLabel)
    if (noWake) {
      this.log(`Issue #${attrs.iid} on ${project} skipped: "${attrs.action ?? "event"}" on an issue labelled "${noWake}" (channels.gitlab.noWakeLabel)`)
      res.writeHead(200); res.end("ok"); return
    }
    const ruleDecision = this.rules?.shouldFireGitlabIssue(project, {
      action: attrs.action,
      state: attrs.state,
      labels: ruleLabels,
      authorUsername: event.user.username,
    })
    if (ruleDecision && !ruleDecision.allow) {
      this.log(`Issue #${attrs.iid} dropped by rule: ${ruleDecision.reason}`)
      res.writeHead(200); res.end("ok"); return
    }

    // Bot-authored issue events (label changes, assignments by agents) skip
    // the DEFAULT agent dispatch path to prevent cascade loops — but still
    // fire the `on:gitlab-issue` hook below so workflow subscribers and
    // custom hook handlers can opt in to them. This matters for BPM-style
    // workflows (gitlab-sdlc-loop, etc.) that want to react to every label
    // transition, including bot-driven ones.
    const authoredByBot = this.isBotUser(event.user.username)
    if (authoredByBot) {
      this.log(`Issue #${attrs.iid} authored by bot "${event.user.username}" — default dispatch suppressed (hooks still fire)`)
    }

    // Resolve the per-project runbook hint once — stamped onto every
    // IncomingMessage emitted from this handler so the registry can read
    // CLAUDE.md / AGENTS.md / DEPLOY.md from the project root rather than
    // the agent's generic workspace.
    const projectRule = this.rules?.find(project)
    const runbookPath = projectRule?.runbook
    const runbookFiles = projectRule?.runbookFiles

    // Fire `on:gitlab-issue` hook so projects can customize routing — e.g.
    // trigger a specific agent on assignment rather than the project default.
    // The hook may:
    //   - return `blocked: true` to suppress the default dispatch
    //   - return `modified.dispatch: Array<{ agentId, preferNode?, prompt? }>`
    //     to dispatch to one or more specific agents (skips default)
    //   - return nothing, letting the default project-agent behavior run
    // The event body stays inside the context so hook scripts have full detail
    // (changes.assignees, attrs.assignees, labels, etc.) without us re-parsing.
    // Compute change-diffs once so hook subscribers + workflow filters can
    // gate on "this update added a new assignee / label" rather than just
    // the coarse `action=update` signal. Empty arrays when not an update
    // event or no diff present.
    const issuePrevAssignees = new Set((event.changes?.assignees?.previous ?? []).map((a) => a.username.toLowerCase()))
    const issueAssigneesAdded = (event.changes?.assignees?.current ?? [])
      .map((a) => a.username.toLowerCase())
      .filter((u) => !issuePrevAssignees.has(u))
    const issueLabelsAdded = extractLabelDiff((event as any).changes?.labels)

    let dispatch: Array<{ agentId: string; preferNode?: string; prompt?: string; assignee?: string }> | undefined
    let hookBlocked = false
    if (this.hooks?.has("on:gitlab-issue" as any)) {
      try {
        const result = await this.hooks.execute("on:gitlab-issue" as any, {
          event: "on:gitlab-issue" as any,
          issueEvent: event,
          project,
          iid: attrs.iid,
          title: attrs.title,
          description: attrs.description || "",
          url: attrs.url,
          action: attrs.action,
          author: event.user.username,
          authorAgent: this.usernameToAgent.get(event.user.username.toLowerCase()) ?? null,
          assigneesAdded: issueAssigneesAdded,
          labelsAdded: issueLabelsAdded,
          usernameToAgent: Object.fromEntries(this.usernameToAgent.entries()),
          // Without tokens: a workflow on this hook stores its context in run
          // files, and the run API returns it.
          agentMappings: (this.config.agentMappings || []).map(({ token: _token, ...mapping }) => mapping),
          defaultAgentId: defaultAgentId || null,
        })
        if (result.blocked) {
          hookBlocked = true
        }
        // trigger.hook subscribers signal claim via modified.__workflowClaimed
        // so the legacy default-route dispatch is suppressed when a workflow
        // owns the event. Without this, the same agent gets spawned twice
        // for one issue event (once via the workflow run, once via the
        // project's default-agent route below).
        const claimed = (result?.modified as { __workflowClaimed?: unknown } | undefined)?.__workflowClaimed
        if (Array.isArray(claimed) && claimed.length > 0) {
          hookBlocked = true
          this.log(`Issue #${attrs.iid} claimed by workflow(s) ${(claimed as string[]).join(", ")} — default dispatch suppressed`)
        }
        const modDispatch = (result.modified as any)?.dispatch
        if (Array.isArray(modDispatch) && modDispatch.length > 0) {
          dispatch = modDispatch.filter((d: any) => d && typeof d.agentId === "string")
        }
      } catch (e: any) {
        this.log(`on:gitlab-issue hook error: ${e.message}`)
      }
    }

    // Hook-driven dispatch: route one IncomingMessage per dispatch entry.
    if (dispatch && dispatch.length > 0) {
      const ledgerEnabled = getLedgerMode("gitlab") !== "off"
      const issueProjectionForHook = ledgerEnabled
        ? {
            entityKind: "issue" as const,
            project,
            iid: attrs.iid,
            action: attrs.action,
            title: attrs.title,
            description: attrs.description,
            url: attrs.url,
          }
        : null
      const eventJsonForHook = ledgerEnabled ? JSON.stringify(event) : ""

      for (const d of dispatch) {
        const mapping = this.config.agentMappings?.find((m) => m.agentId === d.agentId)
        const chatId = `${project}:issue:${attrs.iid}`
        const channelMeta = await this.getChannelMeta(chatId)
        const id = `issue-hook-${attrs.iid}-${d.agentId}${d.assignee ? `-${d.assignee}` : ""}-${attrs.action}`

        // Phase 1 / 6 — record per-target hook dispatch first so we can
        // tag the IncomingMessage with intentRef for resolution writes
        // when the agent task completes.
        let intentRef: { eventId: string; decidedBy: string } | undefined
        if (issueProjectionForHook) {
          try {
            const decision = recordGitLabTargetDispatch(
              getDefaultLedger(),
              issueProjectionForHook,
              { agentId: d.agentId, trigger: "hook-dispatch" },
              eventJsonForHook,
              { agentId: d.agentId, outcome: "dispatched", reason: d.preferNode ? `hook (node:${d.preferNode})` : "hook" },
            )
            if (decision.outcome === "dispatched") {
              intentRef = { eventId: decision.eventId, decidedBy: decision.decidedBy }
            }
          } catch (e: any) {
            this.log(`[ledger] gitlab issue #${attrs.iid} hook-dispatch ${d.agentId} record failed: ${e?.message ?? e}`)
          }
        }

        const incoming: IncomingMessage = {
          id,
          channel: "gitlab",
          accountId: "default",
          sender: {
            id: chatId,
            name: event.user.name,
            username: event.user.username,
          },
          text: d.prompt || `[GitLab ${project} Issue #${attrs.iid} ${attrs.action}]: ${stripAgentxMarkers(attrs.title)}\n${describeIssueChange(event)}\n${forgeBody(attrs.description, this.bodyTrusted(event))?.slice(0, 500) || ""}\nURL: ${attrs.url}`,
          timestamp: new Date(),
          raw: event,
          resolvedAgent: d.agentId,
          preferNode: d.preferNode || mapping?.node,
          channelMeta: channelMeta ? {
            ...channelMeta,
            issue: { type: "issue", iid: String(attrs.iid), title: attrs.title },
          } : undefined,
          intentRef,
          runbookPath,
          runbookFiles,
        }
        this.log(`Issue #${attrs.iid} hook dispatch -> agent "${d.agentId}"${d.preferNode || mapping?.node ? ` (remote: ${d.preferNode || mapping?.node})` : ""}`)
        this.handler(incoming).catch((e) => this.log(`Error handling hook dispatch: ${e.message}`))
      }
      res.writeHead(200); res.end("ok"); return
    }

    if (hookBlocked) {
      this.log(`Issue #${attrs.iid}: on:gitlab-issue hook suppressed default dispatch`)
      // Phase 1 commit 6.a-extended (hook path): record the hook-blocked
      // halt as an issue-level decision (no specific target). Distinct
      // from per-target halts because no agent was even considered.
      if (getLedgerMode("gitlab") !== "off") {
        try {
          recordGitLabIssueLevelDecision(
            getDefaultLedger(),
            {
              entityKind: "issue",
              project,
              iid: attrs.iid,
              action: attrs.action,
              title: attrs.title,
              description: attrs.description,
              url: attrs.url,
            },
            "hook-blocked",
            "gitlab:issue:hook",
            JSON.stringify(event),
            { agentId: null, outcome: "halted", reason: "on:gitlab-issue hook returned blocked:true" },
          )
        } catch (e: any) {
          this.log(`[ledger] gitlab issue #${attrs.iid} hook-blocked record failed: ${e?.message ?? e}`)
        }
      }
      res.writeHead(200); res.end("ok"); return
    }

    // Bot-authored events: hook(s) above already ran; we stop before default
    // agent dispatch to prevent cascade loops.
    if (authoredByBot) { res.writeHead(200); res.end("ok"); return }

    // Build a deterministic target set: mentions in description ∪ current
    // assignees mapped to agents ∪ project default route. Each unique agent
    // gets exactly one IncomingMessage. Replaces the prior "default route only"
    // behavior so an issue assigned to an agent always gets that agent
    // engaged — matching how comments resolve via @mention. The
    // `on:gitlab-issue` hook above can still fully override or block.
    const targets = computeIssueTargets(event, this.usernameToAgent, defaultAgentId)
    if (targets.length === 0) {
      this.log(`Issue #${attrs.iid} ${attrs.action}: no agent target (no new mention, no new agent assignee, not opened)`)
      res.writeHead(200); res.end("ok"); return
    }

    // Phase 1 commit 6.a: shadow-mode ledger observes the loop. We
    // compute `wasDuplicate` up front (rather than `continue`-ing on
    // legacy dedup hits) so the ledger sees BOTH branches — fresh
    // dispatches AND legacy-deduped ones — and the divergence reporter
    // surfaces gaps between the legacy TTL dedup and the ledger's
    // active-task model. Both views live side-by-side until the 1c→1d
    // promotions retire legacy dedup.
    const ledgerEnabled = getLedgerMode("gitlab") !== "off"
    const issueProjection = ledgerEnabled
      ? {
          entityKind: "issue" as const,
          project,
          iid: attrs.iid,
          action: attrs.action,
          title: attrs.title,
          description: attrs.description,
          url: attrs.url,
        }
      : null
    const eventJson = ledgerEnabled ? JSON.stringify(event) : ""

    for (const t of targets) {
      const dedupKey = `${project}:issue:${attrs.iid}:${t.agentId}:${attrs.action}:${t.trigger}`
      const wasDuplicate = this.isDispatchedRecently(dedupKey)

      // Phase 1 / 6 — record ledger first so we have the decision row
      // for the IncomingMessage's intentRef. Wrapped in try/catch because
      // a ledger failure must never break dispatch — legacy stays
      // authoritative until 1c.
      let intentRef: { eventId: string; decidedBy: string } | undefined
      if (issueProjection) {
        try {
          const decision = recordGitLabTargetDispatch(
            getDefaultLedger(),
            issueProjection,
            t,
            eventJson,
            wasDuplicate
              ? { agentId: null, outcome: "deduped", reason: "isDispatchedRecently" }
              : { agentId: t.agentId, outcome: "dispatched" },
          )
          // Tag the IncomingMessage only when ledger ALSO decided
          // "dispatched" (active-task safety could still force "deduped").
          // Resolution writes only make sense for dispatched decisions.
          if (decision.outcome === "dispatched") {
            intentRef = { eventId: decision.eventId, decidedBy: decision.decidedBy }
          }
        } catch (e: any) {
          this.log(`[ledger] gitlab issue #${attrs.iid} target ${t.agentId} record failed: ${e?.message ?? e}`)
        }
      }

      if (wasDuplicate) {
        this.log(`Issue #${attrs.iid}: skip duplicate dispatch ${dedupKey}`)
      } else {
        this.markDispatched(dedupKey)

        const mapping = this.config.agentMappings?.find((m) => m.agentId === t.agentId)
        const chatId = `${project}:issue:${attrs.iid}`
        const channelMeta = await this.getChannelMeta(chatId)

        // Assignment-trigger gets a "start working" prompt; mention/default
        // get the standard issue summary. Both end with the issue URL so the
        // agent can navigate to it.
        const change = describeIssueChange(event)
        const text = t.trigger === "assignee-added"
          ? `[GitLab ${project} Issue #${attrs.iid} assigned to you: ${stripAgentxMarkers(attrs.title)}]\n${change}\n${forgeBody(attrs.description, this.bodyTrusted(event))?.slice(0, 1500) || ""}\nURL: ${attrs.url}\n\nPlease acknowledge this assignment in a comment, then start working on the issue.`
          : `[GitLab ${project} Issue #${attrs.iid} ${attrs.action}]: ${stripAgentxMarkers(attrs.title)}\n${change}\n${forgeBody(attrs.description, this.bodyTrusted(event))?.slice(0, 500) || ""}\nURL: ${attrs.url}`

        const incoming: IncomingMessage = {
          id: `issue-${attrs.iid}-${attrs.action}-${t.agentId}-${t.trigger}`,
          channel: "gitlab",
          accountId: "default",
          sender: {
            id: chatId,
            name: event.user.name,
            username: event.user.username,
          },
          text,
          timestamp: new Date(),
          raw: event,
          resolvedAgent: t.agentId,
          preferNode: mapping?.node,
          channelMeta: channelMeta ? {
            ...channelMeta,
            issue: { type: "issue", iid: String(attrs.iid), title: attrs.title },
          } : undefined,
          intentRef,
          runbookPath,
          runbookFiles,
        }

        this.log(`Issue #${attrs.iid} -> agent "${t.agentId}" (trigger: ${t.trigger})`)
        this.handler(incoming).catch((e) => this.log(`Error handling issue: ${e.message}`))
      }
    }

    res.writeHead(200)
    res.end("ok")
  }

  /** Was this dispatch key fired within the dedup TTL window? */
  private isDispatchedRecently(key: string): boolean {
    const expires = this.dispatchedTargets.get(key)
    if (!expires) return false
    if (expires < Date.now()) {
      this.dispatchedTargets.delete(key)
      return false
    }
    return true
  }

  /** Record that we dispatched `key` and prune stale entries. */
  private markDispatched(key: string): void {
    const now = Date.now()
    this.dispatchedTargets.set(key, now + this.DISPATCH_TTL_MS)
    // Lazy prune: drop expired entries while we're touching the map.
    if (this.dispatchedTargets.size > 200) {
      for (const [k, exp] of this.dispatchedTargets) {
        if (exp < now) this.dispatchedTargets.delete(k)
      }
    }
  }

  /** Before anyone reads a note: its signature is the one of its real
   *  author (#3340), whatever the text said. */
  private async signByAuthor(event: GitLabNoteEvent): Promise<void> {
    const attrs = event.object_attributes
    const number = event.issue?.iid ?? event.merge_request?.iid
    if (!this.config.noteAuthor || !number || isStatusComment(attrs.note) || this.sentNoteIds.has(String(attrs.id))) return
    if (!this.postsAs(event.user.username) && !this.isBotUser(event.user.username)) return
    try {
      const author = await this.config.noteAuthor({
        channel: "gitlab", repo: event.project.path_with_namespace, number, id: String(attrs.id), body: attrs.note, at: attrs.created_at,
      })
      attrs.note = signedBy(attrs.note, author)
    } catch (e: any) {
      this.log(`author of note ${attrs.id} not read: ${e?.message || e}`)
    }
  }

  /** A new note on an issue or merge request, as work activity. Note edits
   *  and AgentX status notes are left out; the no-wake mark counts only
   *  from an account AgentX posts with. */
  private mergeRequestNote(event: GitLabNoteEvent): void {
    if (!this.mrNoteListeners.length) return
    const attrs = event.object_attributes
    if (attrs.noteable_type !== "MergeRequest" || !event.merge_request?.iid) return
    if (attrs.action && attrs.action !== "create") return
    const trusted = this.postsAs(event.user.username) || this.isBotUser(event.user.username)
    const n: MergeRequestNote = {
      repo: event.project.path_with_namespace,
      number: event.merge_request.iid,
      text: attrs.note,
      author: event.user.username,
      ...(trusted ? { agentId: detectAgentxMarker(attrs.note) ?? this.usernameToAgent.get(event.user.username.toLowerCase()) } : {}),
      ...(attrs.url ? { url: attrs.url } : {}),
    }
    for (const l of this.mrNoteListeners) {
      try { l(n) } catch (e: any) { this.log(`merge request note listener failed: ${e?.message || e}`) }
    }
  }

  private noteActivity(event: GitLabNoteEvent): void {
    if (!this.activityListeners.length) return
    const attrs = event.object_attributes
    if (attrs.action && attrs.action !== "create") return
    const [sep, iid] = attrs.noteable_type === "Issue" ? ["#", event.issue?.iid]
      : attrs.noteable_type === "MergeRequest" ? ["!", event.merge_request?.iid]
      : [null, undefined]
    if (!sep || !iid) return
    const trusted = this.postsAs(event.user.username) || this.isBotUser(event.user.username)
    if (trusted && isStatusComment(attrs.note)) return
    this.emitActivity({
      ref: `${event.project.path_with_namespace}${sep}${iid}`.toLowerCase(),
      on: "note",
      selfMarked: trusted && attrs.note.includes(WAKE_SELF_MARK),
    })
  }

  /** A label change on an issue or merge request, as work activity, with
   *  what changed and whether an account AgentX posts with made it, so a
   *  run can tell its own recorded write from another agent's. */
  private labelActivity(project: string, sep: "#" | "!", iid: number, labels: { previous?: unknown[]; current?: unknown[] } | undefined, username: string): void {
    if (!this.activityListeners.length || !labels) return
    const titles = (l: unknown[] | undefined) => new Set((l ?? []).map((x) => (x as { title?: unknown })?.title).filter((t): t is string => typeof t === "string"))
    const before = titles(labels.previous), after = titles(labels.current)
    const changes = [...[...after].filter((t) => !before.has(t)).map((t) => `+${t}`), ...[...before].filter((t) => !after.has(t)).map((t) => `-${t}`)]
    this.emitActivity({
      ref: `${project}${sep}${iid}`.toLowerCase(), on: "label", selfMarked: false,
      labels: changes, byAgentx: this.postsAs(username) || this.isBotUser(username),
    })
  }

  /**
   * Handle merge request events.
   */
  private async handleMR(event: GitLabMREvent, res: ServerResponse): Promise<void> {
    // A closed or merged MR leaves the CI fix loop and Needs you (#2212),
    // whoever closed it, before the bot and handler checks below.
    const mrAction = event.object_attributes?.action
    if ((mrAction === "close" || mrAction === "merge") && this.ciFix.closed(ciFixKey("gitlab", event.project.path_with_namespace, event.object_attributes.iid))) {
      this.log(`MR !${event.object_attributes.iid} on ${event.project.path_with_namespace} ${mrAction}d: CI fix count dropped`)
    }
    this.labelActivity(event.project.path_with_namespace, "!", event.object_attributes.iid, event.changes?.labels, event.user.username)
    const info = this.mergeRequestListeners.length ? mergeRequestEventInfo(event) : null
    if (info) {
      for (const l of this.mergeRequestListeners) {
        try { l(info) } catch (e: any) { this.log(`merge request listener failed: ${e?.message || e}`) }
      }
    }
    if (!this.handler) { res.writeHead(200); res.end("ok"); return }

    // Skip bot-triggered MR updates (cascade prevention). Say so in the log:
    // a silent drop looks like "the webhook never arrived" (#2070).
    if (this.isBotUser(event.user.username)) {
      this.log(`MR !${event.object_attributes.iid} on ${event.project.path_with_namespace} "${event.object_attributes.action ?? "event"}" by bot "${event.user.username}" — skipped (cascade prevention; no hooks, no dispatch)`)
      res.writeHead(200); res.end("ok"); return
    }

    const attrs = event.object_attributes
    const project = event.project.path_with_namespace
    const defaultAgentId = this.resolveAgent(project)

    // Project-rule gate — same shape as handleIssue. When a rule exists
    // and rejects the MR action/labels/state/author, drop the event before
    // both the on:gitlab-mr hook and the default target dispatch fire.
    // This is what stops "every MR update re-fires the review workflow"
    // in the same way the issue rule stopped triage cascades.
    const mrLabelsRaw = (attrs as any).labels
    const mrEventLabels = (event as any).labels
    const mrLabels = Array.isArray(mrLabelsRaw)
      ? mrLabelsRaw.map((l: any) => typeof l === "string" ? l : l?.title).filter(Boolean)
      : (Array.isArray(mrEventLabels) ? mrEventLabels.map((l: any) => l?.title).filter(Boolean) : [])
    const mrNoWake = noWakeLabelIn(mrLabels, this.config.noWakeLabel)
    if (mrNoWake) {
      this.log(`MR !${attrs.iid} on ${project} skipped: "${attrs.action ?? "event"}" on an MR labelled "${mrNoWake}" (channels.gitlab.noWakeLabel)`)
      res.writeHead(200); res.end("ok"); return
    }
    const mrRuleDecision = this.rules?.shouldFireGitlabMR(project, {
      action: attrs.action,
      state: attrs.state,
      labels: mrLabels,
      authorUsername: event.user.username,
    })
    if (mrRuleDecision && !mrRuleDecision.allow) {
      this.log(`MR !${attrs.iid} on ${project} dropped by rule: ${mrRuleDecision.reason}`)
      res.writeHead(200); res.end("ok"); return
    }

    // Fire `on:gitlab-mr` hook so workflow subscribers (mr-review-fire,
    // merge-deploy, etc.) can route off MR transitions. Mirror of the
    // on:gitlab-issue contract — fail-soft: hook errors don't block the
    // legacy default-target dispatch below.
    // Compute change-diffs (mirror of handleIssue). Workflows can filter on
    // assigneesAdded / reviewersAdded so e.g. a "review-on-assignment"
    // workflow only fires when a NEW reviewer was added, not on every
    // unrelated MR update.
    const mrPrevAssignees = new Set((event.changes?.assignees?.previous ?? []).map((a) => a.username.toLowerCase()))
    const mrAssigneesAdded = (event.changes?.assignees?.current ?? [])
      .map((a) => a.username.toLowerCase())
      .filter((u) => !mrPrevAssignees.has(u))
    const mrPrevReviewers = new Set((event.changes?.reviewers?.previous ?? []).map((r) => r.username.toLowerCase()))
    const mrReviewersAdded = (event.changes?.reviewers?.current ?? [])
      .map((r) => r.username.toLowerCase())
      .filter((u) => !mrPrevReviewers.has(u))
    const mrLabelsAdded = extractLabelDiff((event as any).changes?.labels)

    let workflowClaimedMR = false
    if (this.hooks?.has("on:gitlab-mr" as any)) {
      try {
        const result = await this.hooks.execute("on:gitlab-mr" as any, {
          event: "on:gitlab-mr" as any,
          mrEvent: event,
          project,
          iid: attrs.iid,
          title: attrs.title,
          description: attrs.description || "",
          url: attrs.url,
          action: attrs.action,
          state: attrs.state,
          source_branch: attrs.source_branch,
          target_branch: attrs.target_branch,
          labels: mrLabels,
          author: event.user.username,
          authorAgent: this.usernameToAgent.get(event.user.username.toLowerCase()) ?? null,
          assigneesAdded: mrAssigneesAdded,
          reviewersAdded: mrReviewersAdded,
          labelsAdded: mrLabelsAdded,
          defaultAgentId: defaultAgentId || null,
        })
        // Suppress legacy default-target dispatch when a workflow has
        // claimed this MR transition (set via modified.__workflowClaimed
        // by the per-workflow trigger.hook handler in triggers.ts).
        // Without this, the same agent gets spawned twice — once via the
        // workflow run, once via the project's default-route dispatch.
        const claimed = (result?.modified as { __workflowClaimed?: unknown } | undefined)?.__workflowClaimed
        if (Array.isArray(claimed) && claimed.length > 0) {
          workflowClaimedMR = true
          this.log(`MR !${attrs.iid} claimed by workflow(s) ${(claimed as string[]).join(", ")} — default dispatch suppressed`)
        }
      } catch (e: any) {
        this.log(`on:gitlab-mr hook error: ${e.message}`)
      }
    }
    if (workflowClaimedMR) {
      res.writeHead(200); res.end("ok"); return
    }

    // Same target-resolution model as handleIssue: mentions ∪ assignees ∪
    // reviewers ∪ default route, deduped per-agent.
    const targets = this.computeMRTargets(event, defaultAgentId)
    if (targets.length === 0) {
      res.writeHead(200); res.end("ok"); return
    }

    // Same shadow-mode wiring as handleIssue (Phase 1 commit 6.a). Computed
    // once outside the loop; per-target ledger record happens after the
    // legacy dispatch path so the ledger sees both fresh and deduped branches.
    const ledgerEnabled = getLedgerMode("gitlab") !== "off"
    const mrProjection = ledgerEnabled
      ? {
          entityKind: "merge_request" as const,
          project,
          iid: attrs.iid,
          action: attrs.action,
          title: attrs.title,
          description: attrs.description,
          url: attrs.url,
        }
      : null
    const eventJson = ledgerEnabled ? JSON.stringify(event) : ""

    for (const t of targets) {
      const dedupKey = `${project}:merge_request:${attrs.iid}:${t.agentId}:${attrs.action}:${t.trigger}`
      const wasDuplicate = this.isDispatchedRecently(dedupKey)

      let intentRef: { eventId: string; decidedBy: string } | undefined
      if (mrProjection) {
        try {
          const decision = recordGitLabTargetDispatch(
            getDefaultLedger(),
            mrProjection,
            t,
            eventJson,
            wasDuplicate
              ? { agentId: null, outcome: "deduped", reason: "isDispatchedRecently" }
              : { agentId: t.agentId, outcome: "dispatched" },
          )
          if (decision.outcome === "dispatched") {
            intentRef = { eventId: decision.eventId, decidedBy: decision.decidedBy }
          }
        } catch (e: any) {
          this.log(`[ledger] gitlab MR !${attrs.iid} target ${t.agentId} record failed: ${e?.message ?? e}`)
        }
      }

      if (!wasDuplicate) {
        this.markDispatched(dedupKey)

        const mapping = this.config.agentMappings?.find((m) => m.agentId === t.agentId)
        const chatId = `${project}:merge_request:${attrs.iid}`
        const channelMeta = await this.getChannelMeta(chatId)

        const isAssignmentTrigger = t.trigger === "assignee-added" || t.trigger === "reviewer-added"
        const text = isAssignmentTrigger
          ? `[GitLab ${project} MR !${attrs.iid} ${t.trigger === "reviewer-added" ? "review requested" : "assigned to you"}: ${stripAgentxMarkers(attrs.title)}]\nBranch: ${attrs.source_branch} -> ${attrs.target_branch}\n${forgeBody(attrs.description, this.bodyTrusted(event))?.slice(0, 1500) || ""}\nURL: ${attrs.url}\n\nPlease acknowledge in a comment, then ${t.trigger === "reviewer-added" ? "review this MR" : "start working on it"}.`
          : `[GitLab ${project} MR !${attrs.iid} ${attrs.action}]: ${stripAgentxMarkers(attrs.title)}\nBranch: ${attrs.source_branch} -> ${attrs.target_branch}\n${forgeBody(attrs.description, this.bodyTrusted(event))?.slice(0, 500) || ""}\nURL: ${attrs.url}`

        const incoming: IncomingMessage = {
          id: `mr-${attrs.iid}-${attrs.action}-${t.agentId}-${t.trigger}`,
          channel: "gitlab",
          accountId: "default",
          sender: {
            id: chatId,
            name: event.user.name,
            username: event.user.username,
          },
          text,
          timestamp: new Date(),
          raw: event,
          resolvedAgent: t.agentId,
          preferNode: mapping?.node,
          channelMeta: channelMeta ? {
            ...channelMeta,
            issue: { type: "merge_request", iid: String(attrs.iid), title: attrs.title },
          } : undefined,
          intentRef,
          runbookPath: this.rules?.find(project)?.runbook,
          runbookFiles: this.rules?.find(project)?.runbookFiles,
        }

        this.log(`MR !${attrs.iid} -> agent "${t.agentId}" (trigger: ${t.trigger})`)
        this.handler(incoming).catch((e) => this.log(`Error handling MR: ${e.message}`))
      }
    }

    res.writeHead(200)
    res.end("ok")
  }

  /** Compute MR targets — mirrors computeIssueTargets, with reviewer
   *  changes added as a separate trigger so an agent added as reviewer
   *  gets the "review this MR" prompt instead of "start working on it". */
  private computeMRTargets(
    event: GitLabMREvent,
    defaultAgentId: string | undefined,
  ): Array<{ agentId: string; trigger: "mention" | "assignee-added" | "assignee-current" | "reviewer-added" | "reviewer-current" | "default-route" }> {
    const out: Array<{ agentId: string; trigger: "mention" | "assignee-added" | "assignee-current" | "reviewer-added" | "reviewer-current" | "default-route" }> = []
    const seen = new Set<string>()
    const add = (
      agentId: string | undefined,
      trigger: "mention" | "assignee-added" | "assignee-current" | "reviewer-added" | "reviewer-current" | "default-route",
    ) => {
      if (!agentId || seen.has(agentId)) return
      seen.add(agentId)
      out.push({ agentId, trigger })
    }

    const desc = event.object_attributes.description || ""
    const mentions = desc.match(/@(\w[\w.-]*)/g)?.map(m => m.slice(1).replace(/[.]+$/, "").toLowerCase()) || []
    for (const u of mentions) add(this.usernameToAgent.get(u), "mention")

    const prevA = new Set((event.changes?.assignees?.previous ?? []).map(a => a.username.toLowerCase()))
    for (const a of event.changes?.assignees?.current ?? []) {
      const u = a.username.toLowerCase()
      if (prevA.has(u)) continue
      add(this.usernameToAgent.get(u), "assignee-added")
    }
    const prevR = new Set((event.changes?.reviewers?.previous ?? []).map(a => a.username.toLowerCase()))
    for (const r of event.changes?.reviewers?.current ?? []) {
      const u = r.username.toLowerCase()
      if (prevR.has(u)) continue
      add(this.usernameToAgent.get(u), "reviewer-added")
    }

    if (out.length === 0) {
      for (const a of event.assignees ?? []) add(this.usernameToAgent.get(a.username.toLowerCase()), "assignee-current")
      for (const r of event.reviewers ?? []) add(this.usernameToAgent.get(r.username.toLowerCase()), "reviewer-current")
    }

    if (out.length === 0) add(defaultAgentId, "default-route")
    return out
  }

  /** Every pipeline that ended, whatever its status and the project's
   *  rules, after the red-CI wake has heard of it (#3881). */
  onPipelineFinished(listener: (event: PipelineFinished) => void): void {
    this.pipelineListener = listener
  }

  /** What the red-CI wake did for one commit of a merge request (#3881). */
  redWake(project: string, iid: number, sha: string): "pending" | { agentId: string } | null {
    return this.ciFix.redWake(ciFixKey("gitlab", project, iid), sha)
  }

  private async handlePipeline(event: GitLabPipelineEvent, res: ServerResponse): Promise<void> {
    try {
      await this.pipelineEvent(event, res)
    } finally {
      const { status, sha } = event.object_attributes
      if (sha && PIPELINE_ENDED.has(status)) {
        try {
          const mr = event.merge_request?.iid
          this.pipelineListener?.({ project: event.project.path_with_namespace, sha, ...(mr ? { mr } : {}) })
        } catch (e: any) {
          this.log(`Pipeline listener failed: ${e?.message ?? e}`)
        }
      }
    }
  }

  /**
   * Handle pipeline events (success, failed).
   */
  private async pipelineEvent(event: GitLabPipelineEvent, res: ServerResponse): Promise<void> {
    const attrs = event.object_attributes
    const project = event.project.path_with_namespace
    const terminalStatuses = ["success", "failed", "canceled"]

    // Project rule — drop the entire pipeline event when the project's
    // pipeline.actions whitelist excludes this status. Skips both the hook
    // fire and the failure-routing default below.
    const pipeRuleDecision = this.rules?.shouldFireGitlabPipeline(project, { status: attrs.status })
    if (pipeRuleDecision && !pipeRuleDecision.allow) {
      this.log(`Pipeline ${attrs.id} on ${project} dropped by rule: ${pipeRuleDecision.reason}`)
      res.writeHead(200); res.end("ok"); return
    }

    // Fire on:gitlab-pipeline hook for all terminal pipelines (side-effect hooks, e.g. time logging)
    if (terminalStatuses.includes(attrs.status) && this.hooks?.has("on:gitlab-pipeline" as any)) {
      this.hooks.execute("on:gitlab-pipeline" as any, {
        event: "on:gitlab-pipeline" as any,
        pipelineId: attrs.id,
        status: attrs.status,
        ref: attrs.ref,
        duration: attrs.duration,
        project,
        projectId: (event as any).project?.id,
        author: (event as any).user?.username,
        raw: event,
      }).catch((e: Error) => this.log(`on:gitlab-pipeline hook error: ${e.message}`))
    }

    // The CI fix loop (#2102) reads a failed pipeline, and a green one on
    // a merge request it tracks. Everything else ends here, as before.
    const inlineMr: PipelineMR | undefined = event.merge_request?.iid ? event.merge_request : undefined
    const wanted = attrs.status === "failed" ? !!this.handler
      : attrs.status === "success" && (inlineMr ? true : this.ciFix.tracks(`gitlab:${project}:`))
    if (!wanted) {
      res.writeHead(200)
      res.end("ok")
      return
    }

    // Answer GitLab first: the MR reads must not hold its webhook call.
    res.writeHead(200)
    res.end("ok")
    if (this.ciFix.repeat(`gitlab:${project}:pipeline:${attrs.id}:${attrs.status}`)) {
      this.log(`Pipeline ${attrs.id} (${attrs.status}) on ${project} delivered again, dropped`)
      return
    }
    // A branch pipeline names no MR: the open MR from that branch is its MR.
    const mr = inlineMr ?? await this.openMergeRequestForRef(project, attrs.ref)
    if (mr === "error") {
      // Unknown whether an MR exists: waking the route agent could wake the
      // wrong agent, and the MR's owner cannot be found. Nobody, logged.
      this.log(`Pipeline ${attrs.id} (${attrs.status}) on ${project}: open MR lookup failed for ref ${attrs.ref}, no wake`)
      return
    }
    if (!mr) {
      if (attrs.status === "failed") this.wakeRouteForPipeline(event)
      return
    }
    const key = ciFixKey("gitlab", project, mr.iid)
    const sha = attrs.sha ?? ""
    if (attrs.status === "success") {
      if (!this.ciFix.has(key)) return
      // Only a green of the MR's head commit, with no red on it, resets.
      const head = (await this.mergeRequestInfo(project, mr.iid))?.sha
      if (!head) { this.log(`Pipeline ${attrs.id} passed on MR !${mr.iid}, MR head unreadable, count kept`); return }
      const reset = this.ciFix.green(key, sha, head)
      this.log(`Pipeline ${attrs.id} passed on MR !${mr.iid} (${sha}, head ${head}): ${reset ? "count reset" : "count kept"}`)
      return
    }
    const jobs = (event.builds ?? []).filter((b) => b.status === "failed").map(({ id, name, stage }) => ({ id, name, stage }))
    const status = this.ciFix.red(key, sha, { id: attrs.id, jobs },
      (heldSha, failures) => this.ciWake(event, mr, heldSha, failures))
    this.log(`Pipeline ${attrs.id} failed on MR !${mr.iid} (${sha}): ${status}`)
  }

  /** A failed pipeline that belongs to no MR: the project's route agent, as
   *  before the CI fix loop. */
  private wakeRouteForPipeline(event: GitLabPipelineEvent): void {
    const attrs = event.object_attributes
    const project = event.project.path_with_namespace
    const agentId = this.resolveAgent(project)

    const incoming: IncomingMessage = {
      id: `pipeline-${attrs.id}`,
      channel: "gitlab",
      accountId: "default",
      sender: {
        id: `${project}:pipeline:${attrs.id}`,
        name: event.user.name,
        username: event.user.username,
      },
      // No group — sender.id has project:type:iid for reply routing
      text: `[GitLab Pipeline FAILED] Project: ${project}\nRef: ${attrs.ref}\nDuration: ${attrs.duration}s\nPlease investigate the failure.`,
      timestamp: new Date(),
      raw: event,
      resolvedAgent: agentId,
      runbookPath: this.rules?.find(project)?.runbook,
      runbookFiles: this.rules?.find(project)?.runbookFiles,
    }

    this.handler?.(incoming).catch((e) => this.log(`Error handling pipeline: ${e.message}`))
  }

  /** The CI fix wake of one MR commit (#2102): the agent from the MR
   *  description's AgentX marker, else from the open request of its
   *  `agentx/issue-<n>` branch, else nobody and one note. Never the route
   *  agent, never the author's username mapping. */
  private async ciWake(event: GitLabPipelineEvent, mr: PipelineMR, sha: string, failures: CiFailedPipeline[]): Promise<void> {
    const project = event.project.path_with_namespace
    const key = ciFixKey("gitlab", project, mr.iid)
    const chatId = `${project}:merge_request:${mr.iid}`
    const info = await this.mergeRequestInfo(project, mr.iid)
    const noWake = noWakeLabelIn(info?.labels, this.config.noWakeLabel)
    if (noWake) {
      this.log(`MR !${mr.iid}: CI failed on ${sha}, no wake: the MR is labelled "${noWake}" (channels.gitlab.noWakeLabel)`)
      return
    }
    const branch = info?.sourceBranch ?? event.object_attributes.ref
    // A fork MR's description and branch are the fork author's to write.
    const fromFork = info ? !!info.fromFork : mrFromFork(event.merge_request)
    const owner = fromFork ? undefined : ciOwner({
      body: info?.description,
      branch,
      agentForIssue: (n) => this.config.ciAgentForIssue?.(project, n),
      knownAgentIds: this.config.knownAgentIds,
      isKnownAgent: this.config.ciKnownAgent,
    })
    if (!owner) {
      if (!info) { this.log(`MR !${mr.iid}: CI failed on ${sha}, MR unreadable and no owner from its branch, no wake`); return }
      this.log(fromFork
        ? `MR !${mr.iid}: CI failed on ${sha}, the MR comes from a fork, no agent owns it, no wake`
        : `MR !${mr.iid}: CI failed on ${sha}, no agent owns the MR (no marker, no agentx/issue-<n> request), no wake`)
      if (this.ciFix.noOwnerNoteOnce(key)) {
        await this.send({ channel: "gitlab", chatId, text: ciNoOwnerNote(sha) })
          .catch((e: Error) => this.log(`CI no-owner note on MR !${mr.iid} failed: ${e.message}`))
      }
      return
    }
    const agentId = owner.agentId
    const cap = this.config.ci?.fixAttempts ?? CI_FIX_ATTEMPTS_DEFAULT
    const mrTitle = info?.title ?? mr.title
    const decision = this.ciFix.claim(key, {
      provider: "gitlab", repo: project, number: mr.iid, sha, agentId,
      ...(info?.webUrl ?? mr.url ? { url: info?.webUrl ?? mr.url } : {}),
      ...(mrTitle ? { title: stripAgentxMarkers(mrTitle) } : {}),
    })
    if (decision.action === "note") {
      this.log(`MR !${mr.iid}: CI still red after ${decision.count} tries, asking a person`)
      await this.send({ channel: "gitlab", chatId, text: ciStillRedNote(decision.count, sha), agentId })
        .catch((e: Error) => this.log(`CI still-red note on MR !${mr.iid} failed: ${e.message}`))
      const red = this.ciFix.stillRed(key)
      if (red && this.config.onCiStillRed) {
        try { this.config.onCiStillRed(red) } catch (e: any) { this.log(`CI still-red step on MR !${mr.iid} failed: ${e?.message ?? e}`) }
      }
      return
    }
    if (decision.action === "silent") {
      this.log(`MR !${mr.iid}: CI failed on ${sha}, no wake (ci.fixAttempts ${cap}, ${decision.count} tries)`)
      return
    }

    const webUrl = event.project.web_url
    const title = info?.title ?? mr.title ?? ""
    const url = info?.webUrl ?? mr.url
    const pipelines = failures.map((f) => {
      const jobs = f.jobs.map((b) => `    - ${b.name} (stage ${b.stage})${webUrl ? `: ${webUrl}/-/jobs/${b.id}` : ""}`).join("\n")
      return `  - Pipeline ${f.id}${webUrl ? `: ${webUrl}/-/pipelines/${f.id}` : ""}${jobs ? `\n${jobs}` : ""}`
    }).join("\n")
    const text = `[GitLab ${project} MR !${mr.iid} pipeline FAILED]: ${stripAgentxMarkers(title)}\n` +
      (url ? `URL: ${url}\n` : "") +
      `Ref: ${branch}\nCommit: ${sha}\n` +
      `Failed pipelines and jobs:\n${pipelines}\n` +
      `\nPlease fix CI on this MR's branch (${branch}) and push. (CI fix attempt ${decision.count} of ${cap} on this MR.)`

    const channelMeta = await this.getChannelMeta(chatId)
    const incoming: IncomingMessage = {
      id: `pipeline-${failures[0].id}`,
      channel: "gitlab",
      accountId: "default",
      sender: {
        id: chatId,
        name: event.user.name,
        username: event.user.username,
      },
      text,
      timestamp: new Date(),
      raw: event,
      resolvedAgent: agentId,
      preferNode: this.config.agentMappings?.find((m) => m.agentId === agentId)?.node,
      channelMeta: channelMeta ? {
        ...channelMeta,
        issue: { type: "merge_request", iid: String(mr.iid), title },
      } : undefined,
      runbookPath: this.rules?.find(project)?.runbook,
      runbookFiles: this.rules?.find(project)?.runbookFiles,
    }

    this.log(`Pipeline(s) ${failures.map((f) => f.id).join(", ")} failed on MR !${mr.iid} -> agent "${agentId}" (${owner.via})`)
    void Promise.resolve().then(() => this.handler?.(incoming))
      .catch((e: Error) => this.log(`Error handling pipeline: ${e?.message ?? e}`))
  }

  /** An MR's description, source branch, title, link, labels and head
   *  commit, read with the global token. */
  private async mergeRequestInfo(project: string, iid: number): Promise<{ description?: string; sourceBranch?: string; title?: string; webUrl?: string; labels?: string[]; sha?: string; fromFork?: boolean } | undefined> {
    const data = await this.ciRead<{ description?: string | null; source_branch?: string; title?: string; web_url?: string; labels?: string[]; sha?: string; source_project_id?: number; target_project_id?: number }>(project, `merge_requests/${iid}`)
    return data ? {
      description: data.description ?? undefined,
      sourceBranch: data.source_branch,
      title: data.title,
      webUrl: data.web_url,
      labels: data.labels,
      sha: data.sha,
      fromFork: mrFromFork(data),
    } : undefined
  }

  /** The open MR whose source branch is `ref`, for a branch pipeline:
   *  undefined when the read worked and there is none, "error" when it
   *  could not be read (API error). With no token there is nothing to read
   *  with, so it is "no MR" and a failed branch pipeline wakes the route
   *  agent, as before the CI fix loop (#2130). A fork MR with the same
   *  branch name is not this branch's MR. */
  private async openMergeRequestForRef(project: string, ref: string): Promise<PipelineMR | undefined | "error"> {
    if (!ref || !this.config.token) return undefined
    const list = await this.ciRead<Array<{ iid?: number; title?: string; web_url?: string; source_project_id?: number; target_project_id?: number }>>(project,
      `merge_requests?state=opened&source_branch=${encodeURIComponent(ref)}`)
    if (!Array.isArray(list)) return "error"
    const first = list.find((m) => typeof m.iid === "number" && !mrFromFork(m))
    return first ? { iid: first.iid!, title: first.title, url: first.web_url } : undefined
  }

  private async ciRead<T>(project: string, path: string): Promise<T | undefined> {
    if (!this.config.token) return undefined
    try {
      const res = await fetch(`${this.config.host}/api/v4/projects/${encodeURIComponent(project)}/${path}`, {
        headers: { "PRIVATE-TOKEN": this.config.token },
      })
      if (!res.ok) { this.log(`${project} ${path} read failed (${res.status})`); return undefined }
      return await res.json() as T
    } catch (e: any) {
      this.log(`${project} ${path} read error: ${e.message}`)
      return undefined
    }
  }

  /**
   * Resolve agent from @mentions in a comment.
   * Uses the authoritative usernameToAgent map (built from API token resolution
   * at startup) — not the manually configured gitlabUsernames which may be wrong.
   */
  private resolveAgentFromMention(text: string): { agentId: string; node?: string } | undefined {
    // Extract @mentions from the comment, strip trailing dots/punctuation
    const mentions = text.match(/@(\w[\w.-]*)/g)?.map(m => m.slice(1).replace(/[.]+$/, "").toLowerCase()) || []
    if (mentions.length === 0) return undefined

    // Check against the authoritative username->agent map (resolved from tokens
    // + agentMappings). This is the local + explicit-remote (`node:` set on the
    // mapping) path, identical to the legacy behavior.
    for (const mention of mentions) {
      const agentId = this.usernameToAgent.get(mention)
      if (agentId) {
        this.log(`Mention @${mention} -> agent "${agentId}" (resolved from local map)`)
        return { agentId }
      }
    }

    // Mesh fallback — check each healthy peer's agent-card skills. A skill's
    // `tags` array carries up to 4 of the agent's `mentions` (set by the
    // daemon's /.well-known/agent-card.json builder). This lets a remote
    // agent receive @-mentions without operators having to hand-maintain a
    // mirror `agentMappings` entry on every node where the mention might
    // arrive — generic cross-mesh channel routing.
    if (this.mesh) {
      const directory = this.mesh.directory()
      for (const peer of directory) {
        if (!peer.healthy) continue
        // Only consider peers that actually host the GitLab channel — posting
        // a reply requires the peer to have the GitLab token wiring (peer
        // endpoints /gitlab/send-note etc.). Skip peers without GitLab.
        const hasGitlab = peer.channels?.includes("gitlab")
        if (!hasGitlab) continue
        for (const skill of peer.skills) {
          // The skill id itself is a candidate (covers `@<agentId>`).
          const skillCandidates = new Set<string>([skill.id.toLowerCase()])
          for (const tag of skill.tags ?? []) {
            const cleaned = String(tag).replace(/^@/, "").toLowerCase()
            if (cleaned) skillCandidates.add(cleaned)
          }
          for (const mention of mentions) {
            if (skillCandidates.has(mention)) {
              this.log(`Mention @${mention} -> agent "${skill.id}" on mesh peer "${peer.peer}"`)
              return { agentId: skill.id, node: peer.peer }
            }
          }
        }
      }
    }

    return undefined
  }

  /**
   * Resolve which agent handles a project based on routes.
   */
  private resolveAgent(project: string): string | undefined {
    for (const route of this.config.routes) {
      if (route.project === project || route.project === "*") {
        return route.agent
      }
    }
    return undefined
  }

  /**
   * Get verified context for a GitLab project chat.
   * chatId format: "project/path:issue:123" or "project/path:merge_request:456"
   */
  async getChannelMeta(chatId: string): Promise<ChannelMeta | undefined> {
    const parts = chatId.split(":")
    const project = parts[0]
    const noteableType = parts[1]
    const noteableIid = parts[2]

    // Find all agents mapped to this project
    const agents: ChannelMeta["agents"] = []
    for (const route of this.config.routes) {
      if (route.project === project || route.project === "*") {
        agents.push({ id: route.agent, name: route.agent })
      }
    }
    for (const mapping of this.config.agentMappings || []) {
      if (!agents.some(a => a.id === mapping.agentId)) {
        agents.push({ id: mapping.agentId, name: mapping.agentId })
      }
    }

    const facts: string[] = [
      "This is a GitLab webhook event — respond as a GitLab comment",
      "Do NOT use Telegram handles or delegate to other agents",
      "Do NOT mention other agents by name — you are the only agent responding to this event",
      "Stay in your role — do not act as or speak for other agents",
    ]

    return {
      channel: "gitlab",
      agents,
      project,
      issue: noteableType && noteableIid ? { type: noteableType, iid: noteableIid, title: "" } : undefined,
      facts,
    }
  }

  /** Is an issue/MR description ours to trust? The event's `user` is
   *  whoever triggered it (an assign, an edit), not the author, so the
   *  description keeps its marker only when an account AgentX posts with
   *  both wrote it and triggered this event. */
  private bodyTrusted(event: GitLabIssueEvent | GitLabMREvent): boolean {
    const authorId = event.object_attributes.author_id
    return event.user.id != null && authorId != null && event.user.id === authorId && this.postsAs(event.user.username)
  }

  /** True for a GitLab user AgentX posts as: the owner of one of its
   *  tokens, or a configured gitlabUsernames entry (the loop guard's list). */
  postsAs(username: string): boolean {
    const lc = username.toLowerCase()
    if (this.postingUsernames.has(lc)) return true
    return mappedForgeUsernames(this.config.agentMappings, "gitlabUsernames").some((u) => u.toLowerCase() === lc)
  }

  /**
   * Check if a username belongs to a known bot/agent user — local tokens,
   * configured usernames, auto-derived ids, OR an agent hosted on a mesh
   * peer (its GitLab usernames travel as agent-card skill tags, the same
   * source resolveAgentFromMention uses). Without the mesh check, a peer
   * agent's own API actions (replies, time logs → issue:update webhooks)
   * look like human activity on the webhook node and re-dispatch agents
   * in a feedback loop.
   */
  private isBotUser(username: string): boolean {
    if (this.botUsernames.has(username)) return true
    if (!this.mesh) return false
    const lc = username.toLowerCase()
    for (const peer of this.mesh.directory()) {
      if (!peer.healthy) continue
      for (const skill of peer.skills) {
        if (skill.id.toLowerCase() === lc) return true
        for (const tag of skill.tags ?? []) {
          if (String(tag).replace(/^@/, "").toLowerCase() === lc) return true
        }
      }
    }
    return false
  }

  /** ChannelAdapter.seedHistory: fetch the issue/MR's existing notes from
   *  the GitLab API and return them oldest-first so a fresh agent session
   *  starts mirroring the live thread. chatId is the canonical
   *  "project:type:iid" the rest of the adapter already uses (see send()).
   *  Filters out agentx-signed notes from the calling agent (those are this
   *  agent's own past replies — already represented in the model's prior
   *  turns). Best-effort: API errors return [] rather than throwing. */
  async seedHistory(
    chatId: string,
    opts: { sinceISO?: string; maxMessages: number; maxChars: number },
  ): Promise<SeededMessage[]> {
    const parts = chatId.split(":")
    if (parts.length < 3) return []
    const iid = parts.pop()!
    const noteableType = parts.pop()!
    const project = parts.join(":")

    const encodedProject = encodeURIComponent(project)
    let endpoint: string
    if (noteableType === "issue") {
      endpoint = `${this.config.host}/api/v4/projects/${encodedProject}/issues/${iid}/notes?sort=asc&per_page=${Math.max(20, Math.min(100, opts.maxMessages))}`
    } else if (noteableType === "merge_request") {
      endpoint = `${this.config.host}/api/v4/projects/${encodedProject}/merge_requests/${iid}/notes?sort=asc&per_page=${Math.max(20, Math.min(100, opts.maxMessages))}`
    } else {
      return []
    }

    // Use global token for the read — seedHistory is a context-rebuild
    // operation, not an identity-bound action, and the global token is
    // guaranteed to have read access across the configured projects.
    const token = this.config.token
    if (!token) return []

    let notes: Array<{
      id: number
      body: string
      author?: { username?: string; name?: string }
      created_at: string
      system?: boolean
    }>
    try {
      const res = await fetch(endpoint, {
        headers: { "PRIVATE-TOKEN": token },
      })
      if (!res.ok) return []
      notes = (await res.json()) as typeof notes
    } catch {
      return []
    }

    const out: SeededMessage[] = []
    let chars = 0
    const sinceMs = opts.sinceISO ? new Date(opts.sinceISO).getTime() : 0
    for (const n of notes) {
      if (n.system) continue // skip GitLab-generated "assigned to / closed" lines
      if (sinceMs && new Date(n.created_at).getTime() < sinceMs) continue
      // Only a note posted by an account AgentX posts with can be an
      // agent's; anyone can type the marker (see postsAs).
      const sourceAgent = !this.postsAs(n.author?.username ?? "") ? null
        : this.config.noteAuthor ? await this.config.noteAuthor({ channel: "gitlab", repo: project, number: Number(iid), id: String(n.id), body: n.body, old: true })
        : detectAgentxMarker(n.body)
      const cleanBody = stripAgentxMarkers(n.body)
      out.push({
        role: sourceAgent ? "agent" : "user",
        name: n.author?.name || n.author?.username || (sourceAgent ?? "user"),
        content: cleanBody,
        timestamp: n.created_at,
        externalId: String(n.id),
      })
      chars += cleanBody.length
      if (out.length >= opts.maxMessages) break
      if (chars >= opts.maxChars) break
    }
    return out
  }

  /**
   * Get the per-agent GitLab token from agentMappings.
   * Falls back to undefined if no per-agent token is configured.
   */
  getAgentToken(agentId?: string): string | undefined {
    if (!agentId || !this.config.agentMappings?.length) return undefined
    const mapping = this.config.agentMappings.find(m => m.agentId === agentId)
    return mapping?.token
  }

  /**
   * Resolve where a GitLab write (note / time-log / issue / labels) for
   * `agentId` should execute. Single source of truth for every writer,
   * mirroring `resolveAgentFromMention`'s precedence — an agent that can
   * RECEIVE a mention via the mesh directory must also be able to POST
   * under its own identity, or replies die silently on the webhook node:
   *   1. Per-agent token on this node → post locally as the agent's user.
   *   2. Explicit `agentMappings[].node` → forward to the pinned peer.
   *   3. The agent's own `integrations[]` gitlab-user token on this node
   *      (#1745). A refusal falls back to the global token once — see
   *      writeWithFallback.
   *   4. Mesh directory — the healthy peer that hosts both the agent and
   *      the GitLab channel wiring (its /gitlab/* endpoints resolve the
   *      token from the agent's own integrations[]).
   *   5. Neither → caller falls back to the global token.
   */
  private resolvePostTarget(agentId?: string): PostTarget {
    if (!agentId) return {}
    const mapping = this.config.agentMappings?.find((m) => m.agentId === agentId)
    if (mapping?.token) return { token: mapping.token, source: "agentMappings" }
    if (mapping?.node) return { node: mapping.node }
    const integrationToken = this.config.integrationToken?.(agentId)
    if (integrationToken) return { token: integrationToken, source: "integrations" }
    if (this.mesh) {
      for (const peer of this.mesh.directory()) {
        if (!peer.healthy || !peer.channels?.includes("gitlab")) continue
        if (peer.skills.some((s) => s.id === agentId)) return { node: peer.peer }
      }
    }
    return {}
  }

  /** How a write for `agentId` goes out: its own token, through the peer
   *  that holds it, or the shared global token (#984). */
  postingIdentity(agentId?: string): "agent" | "peer" | "global" {
    const target = this.resolvePostTarget(agentId)
    if (target.token) return "agent"
    if (target.node) return "peer"
    return "global"
  }

  /** Record what a token check or a write said about a token. Only a 401
   *  marks a token bad: a 403 or 404 is about the project, not the token. */
  private markToken(label: string, status?: number, error?: string, username?: string): void {
    const prev = this.tokenStatus.get(label)
    if (status !== undefined && status !== 401) return
    const ok = status === undefined
    if (!ok && prev?.ok !== false) {
      this.log(`[gitlab/token] ${label === "global" ? "global token" : `token of agent "${label}"`} rejected by GitLab: ${status} ${error}`)
    }
    this.tokenStatus.set(label, {
      ok,
      username: username ?? prev?.username,
      ...(ok ? {} : { status, error }),
      checkedAt: new Date().toISOString(),
    })
  }

  /** Token health for /health and the dashboard: the global token and each
   *  agent token this node has checked or written with. */
  tokenHealth(): { global?: GitLabTokenStatus; agents: Record<string, GitLabTokenStatus> } {
    const agents: Record<string, GitLabTokenStatus> = {}
    for (const [label, s] of this.tokenStatus) if (label !== "global") agents[label] = s
    return { global: this.tokenStatus.get("global"), agents }
  }

  /** Turn a failed GitLab write into the error the caller sees, logging it
   *  and recording a rejected token on the way. */
  private async writeFailure(action: string, res: Response, agentToken: string | undefined, agentId?: string): Promise<GitLabWriteError> {
    const detail = gitlabErrorDetail(await res.text().catch(() => ""))
    this.log(`GitLab API error (${action}): ${res.status} ${detail}`)
    this.markToken(agentToken ? agentId || "global" : "global", res.status, detail)
    return new GitLabWriteError(action, res.status, detail, !agentToken && !!agentId)
  }

  /** A write that never reached GitLab (DNS, refused connection, timeout). */
  private networkFailure(action: string, e: any, agentToken: string | undefined, agentId?: string): GitLabWriteError {
    if (e instanceof GitLabWriteError) return e
    this.log(`GitLab ${action} error: ${e?.message ?? e}`)
    return new GitLabWriteError(action, undefined, e?.message ?? String(e), !agentToken && !!agentId)
  }

  /** A write that succeeded proves its token works (again). */
  private markTokenOk(agentToken: string | undefined, agentId?: string): void {
    this.markToken(agentToken ? agentId || "global" : "global")
  }

  /** Send one write with the token `target` picked (or the global token).
   *  A per-agent token from integrations[] can lack access to a project the
   *  global token reaches: when GitLab answers 401/403/404 to it, retry once
   *  with the global token and say so (#1745). Other errors, and tokens from
   *  agentMappings, are not retried. Returns the response and the agent
   *  token that produced it (undefined when the global token did). */
  private async writeWithFallback(
    action: string,
    target: PostTarget,
    agentId: string | undefined,
    project: string,
    write: (token: string) => Promise<Response>,
  ): Promise<{ res: Response; agentToken?: string }> {
    const res = await write(target.token || this.config.token)
    if (
      res.ok ||
      target.source !== "integrations" ||
      !REFUSED_STATUSES.has(res.status) ||
      !this.config.token ||
      target.token === this.config.token
    ) {
      return { res, agentToken: target.token }
    }
    const detail = gitlabErrorDetail(await res.text().catch(() => ""))
    this.markToken(agentId || "global", res.status, detail)
    this.log(`[gitlab/identity] ${action} from "${agentId}" on ${project}: GitLab refused the agent's integrations token (${res.status} ${detail}) — retrying once with GLOBAL token (${this.botUsername || "shared bot"})`)
    return { res: await write(this.config.token), agentToken: undefined }
  }

  /**
   * Find the per-agent token for the first @mentioned agent in note text.
   */
  private getTokenForMentionedAgent(text: string): string | undefined {
    if (!this.config.agentMappings?.length) return undefined
    const mentionedUsers = text.match(/@(\w[\w.-]*)/g)?.map(m => m.slice(1).replace(/[.]+$/, "").toLowerCase()) || []
    for (const mapping of this.config.agentMappings) {
      if (mapping.token && mapping.gitlabUsernames.some(u => mentionedUsers.includes(u.toLowerCase()))) {
        return mapping.token
      }
    }
    return undefined
  }

  /**
   * React to a GitLab note with an emoji to acknowledge receipt (👀) or
   * report an outcome (❌ / ✅ / ⚠️). ONLY uses the agent's own token —
   * never the global token (which may belong to a different agent user,
   * causing the wrong identity to react). `name` is a gemoji shortcode.
   */
  private async reactToNote(project: string, noteableType: string, noteableIid: string, noteId: number, agentToken?: string, node?: string, agentId?: string, name: string = "eyes", source?: PostTarget["source"]): Promise<void> {
    // Agent lives on a remote mesh peer — forward the reaction request there
    if (!agentToken && node && agentId && this.reactForwarder) {
      this.log(`Forwarding "${name}" reaction for "${agentId}" to mesh peer "${node}"`)
      await this.reactForwarder(node, project, noteableType, noteableIid, noteId, agentId, name)
      return
    }

    if (!agentToken) {
      this.log(`No token for reaction on note ${noteId} (agent "${agentId}") — skipping`)
      return
    }

    const endpoint = this.buildAwardEndpoint(project, noteableType, noteableIid, noteId)
    if (!endpoint) return

    try {
      // An integrations token GitLab refuses is retried once with the
      // global token, like every other write (#1774).
      const { res } = await this.writeWithFallback(`react "${name}"`, { token: agentToken, source }, agentId, project, (t) => fetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "PRIVATE-TOKEN": t,
        },
        body: JSON.stringify({ name }),
      }))
      if (!res.ok) {
        this.log(`Reaction "${name}" failed on note ${noteId}: ${res.status}`)
      }
    } catch (e: any) {
      this.log(`Failed to react to note ${noteId}: ${e.message}`)
    }
  }

  /** Map the few unicode emoji the router sends to GitLab gemoji shortcodes.
   *  Unknown input passes through (GitLab rejects it; the caller logs). */
  private awardName(emoji: string): string {
    return emoji === "👀" ? "eyes" :
      emoji === "❌" ? "x" :
      emoji === "✅" ? "white_check_mark" :
      emoji === "⚠️" ? "warning" :
      emoji
  }

  private buildAwardEndpoint(project: string, noteableType: string, noteableIid: string, noteId: number): string | undefined {
    const encodedProject = encodeURIComponent(project)
    if (noteableType === "issue") {
      return `${this.config.host}/api/v4/projects/${encodedProject}/issues/${noteableIid}/notes/${noteId}/award_emoji`
    }
    if (noteableType === "merge_request") {
      return `${this.config.host}/api/v4/projects/${encodedProject}/merge_requests/${noteableIid}/notes/${noteId}/award_emoji`
    }
    return undefined
  }

  /**
   * Public ChannelAdapter.react — emoji acknowledgement of a note. Used by
   * the router on transient mesh failures (❌) so the operator sees the
   * outcome on the thread without a noisy bot comment.
   *
   * Identity: when the caller knows which agent the note was routed to, the
   * reaction posts as THAT agent (its `agentMappings` token, or forwarded to
   * the mesh peer that holds it). Only when no agent is known do we fall back
   * to the global token. Previously every outcome emoji used the global token,
   * so a failure on a thread that @-mentioned one bot showed up as a ❌ from
   * whichever user owns `channels.gitlab.token` — a different bot entirely.
   * Reporters read that as "the wrong bot is ignoring me".
   */
  async react(chatId: string, messageId: string, emoji: string = "👀", agentId?: string): Promise<void> {
    // 👀 acks are posted by handleNote with the resolved agent's own token
    // (deterministic identity). The router ALSO fires a generic 👀 through
    // this method when it routes the task — posting that one would double-react,
    // so drop it here.
    if (emoji === "👀") return
    const parts = chatId.split(":")
    if (parts.length < 3) return
    const iid = parts.pop()!
    const noteableType = parts.pop()!
    const project = parts.join(":")
    const noteId = Number(messageId)
    if (!noteId) return
    // GitLab uses gemoji shortcodes for award_emoji; map the few unicodes the
    // router actually sends. Unknown emoji → the literal unicode (GitLab will
    // reject; logged).
    const name = this.awardName(emoji)

    // Preferred path — react as the agent that actually handled the note.
    const target = this.resolvePostTarget(agentId)
    if (target.token || target.node) {
      try {
        await this.reactToNote(project, noteableType, iid, noteId, target.token, target.node, agentId, name, target.source)
        return
      } catch (e: any) {
        this.log(`React "${emoji}" as "${agentId}" failed (${e.message}) — falling back to global token`)
      }
    }

    if (!this.config.token) return
    const endpoint = this.buildAwardEndpoint(project, noteableType, iid, noteId)
    if (!endpoint) return
    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json", "PRIVATE-TOKEN": this.config.token },
        body: JSON.stringify({ name }),
      })
      if (!res.ok && res.status !== 404) {
        this.log(`React "${emoji}" on note ${noteId} failed: ${res.status}`)
      }
    } catch (e: any) {
      this.log(`React "${emoji}" on note ${noteId} error: ${e.message}`)
    }
  }

  /**
   * Log time spent on a GitLab issue/MR after agent completes work.
   * Uses the /add_spent_time API endpoint.
   * chatId format: "project:type:iid" (e.g. "globex/globex-system-v2:issue:646")
   */
  async logTimeSpent(chatId: string, durationMs: number, agentId?: string): Promise<void> {
    const parts = chatId.split(":")
    if (parts.length < 3) return

    const iid = parts.pop()!
    const noteableType = parts.pop()!
    const project = parts.join(":")

    // Convert ms to GitLab duration string (minimum 1m)
    const totalSeconds = Math.max(60, Math.round(durationMs / 1000))
    const hours = Math.floor(totalSeconds / 3600)
    const minutes = Math.ceil((totalSeconds % 3600) / 60)
    const duration = hours > 0 ? `${hours}h${minutes > 0 ? ` ${minutes}m` : ""}` : `${minutes}m`

    const encodedProject = encodeURIComponent(project)
    const typeSegment = noteableType === "merge_request" ? "merge_requests" : "issues"
    const endpoint = `${this.config.host}/api/v4/projects/${encodedProject}/${typeSegment}/${iid}/add_spent_time`

    // Same identity rules as send(): for remote-hosted agents with no local
    // per-agent token, forward the time-log to the peer so it posts as the
    // agent's real GitLab user rather than the shared group bot.
    const target = this.resolvePostTarget(agentId)
    const agentToken = target.token
    if (!agentToken && target.node && this.logTimeForwarder) {
      try {
        await this.logTimeForwarder(target.node, project, noteableType, iid, agentId || "", durationMs)
        this.log(`Time logged (via peer "${target.node}"): ${duration} on ${project} ${typeSegment}/${iid} (${agentId})`)
      } catch (e: any) {
        // Not retried with the global token: that would log as the group bot.
        this.log(`Time log forward to "${target.node}" failed: ${e.message}`)
        throw new Error(`GitLab time-log via peer "${target.node}" failed: ${e.message}`)
      }
      return
    }

    const token = agentToken || this.config.token
    if (!agentToken && agentId) {
      this.log(`[gitlab/identity] time-log on ${project} ${noteableType}/${iid} from "${agentId}" using GLOBAL token (${this.botUsername || "shared bot"}) — time will be attributed to the global bot, not the agent`)
    }

    let usedToken = agentToken
    try {
      const sent = await this.writeWithFallback("time-log", target, agentId, project, (t) => fetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "PRIVATE-TOKEN": t,
        },
        body: JSON.stringify({ duration }),
      }))
      const res = sent.res
      usedToken = sent.agentToken

      if (!res.ok) throw await this.writeFailure("time-log", res, usedToken, agentId)
      this.markTokenOk(usedToken, agentId)
      this.log(`Time logged: ${duration} on ${project} ${noteableType} #${iid} (${agentId || "global"})`)
    } catch (e: any) {
      throw this.networkFailure("time-log", e, usedToken, agentId)
    }
  }

  /** Create a new GitLab issue. Mirrors `logTimeSpent`'s identity resolution:
   *  prefers the per-agent token; if the agent is hosted on a remote peer
   *  and no local token exists, forwards via mesh so the issue appears under
   *  the agent's real GitLab user. Returns `{ iid, url }` or null on failure. */
  async createIssue(args: {
    project: string
    title: string
    description?: string
    labels?: string[]
    assignees?: string[]
    agentId?: string
    /** "current" (the month's milestone), "none", or a GitLab milestone id.
     *  Left out: the issue-complete gate fills "current" (#2085). */
    milestone?: string
  }): Promise<{ iid: number; url: string } | null> {
    const { project, title, description = "", labels = [], assignees = [], agentId } = args
    const target = this.resolvePostTarget(agentId)
    const agentToken = target.token
    const forwarding = !agentToken && !!target.node && !!this.createIssueForwarder

    // G1 (#2085): the issue-complete gate runs before the peer forward and
    // before the create, so every caller of this adapter passes it.
    const gate = await checkIssueCreate({
      mode: this.config.issueCompleteMode?.() ?? this.config.gates?.issueComplete?.adapter ?? "shadow",
      project,
      description,
      milestone: args.milestone,
      agentId,
      host: this.config.host,
      token: forwarding ? undefined : (agentToken || this.config.token || undefined),
    })
    if (gate.refuse) {
      this.log(`Issue-create refused on ${project} for "${agentId || "global"}": ${gate.refuse}`)
      throw new Error(gate.refuse)
    }

    // Remote-hosted agent with no local token — forward to peer.
    if (forwarding && this.createIssueForwarder && target.node) {
      try {
        const result = await this.createIssueForwarder(target.node, project, title, description, labels, assignees, agentId || "", gate.milestone)
        if (result) this.log(`Issue created (via peer "${target.node}") #${result.iid} on ${project}`)
        return result
      } catch (e: any) {
        this.log(`Issue-create forward to "${target.node}" failed: ${e.message}`)
        throw new Error(`GitLab issue-create via peer "${target.node}" failed: ${e.message}`)
      }
    }

    const token = agentToken || this.config.token
    if (!token) {
      this.log(`Issue-create failed: no token available for agent "${agentId || "global"}"`)
      return null
    }
    if (!agentToken && agentId) {
      this.log(`[gitlab/identity] issue-create on ${project} from "${agentId}" using GLOBAL token (${this.botUsername || "shared bot"}) — issue will be authored by the global bot, not the agent`)
    }

    // Stamp the originating agent into the description so the audit
    // trail survives even when the API actor is the shared bot. Same
    // <!-- agentx:<agentId> --> marker convention used on notes.
    const stampedDescription = agentId ? markBody(description, agentId) : description

    const encodedProject = encodeURIComponent(project)

    // Pre-check: dedupe on title within the last 5 minutes. The user's
    // 2026-05-10 trace had two near-identical issues (#446 + #447) created
    // within 15 minutes by support-agent → ops-agent delegation cycles.
    // Searching for an open issue with this title and returning it instead
    // makes the create idempotent under retry/handoff loops.
    try {
      const searchUrl = `${this.config.host}/api/v4/projects/${encodedProject}/issues?state=opened&search=${encodeURIComponent(title)}&in=title&order_by=created_at&sort=desc&per_page=5`
      const search = await fetch(searchUrl, { headers: { "PRIVATE-TOKEN": token } })
      if (search.ok) {
        const existing = await search.json() as Array<{ iid: number; title: string; web_url: string; created_at: string }>
        const cutoff = Date.now() - 5 * 60 * 1000
        const recent = existing.find(
          (i) => i.title === title && Date.parse(i.created_at) > cutoff,
        )
        if (recent) {
          this.log(`Issue-create deduped: "${title}" on ${project} already exists at #${recent.iid} (created ${recent.created_at}) — returning existing`)
          return { iid: recent.iid, url: recent.web_url }
        }
      }
    } catch (e: any) {
      // Pre-check failure is non-fatal; fall through to create.
      this.log(`Issue-create dedupe check failed (non-fatal): ${e.message}`)
    }

    const endpoint = `${this.config.host}/api/v4/projects/${encodedProject}/issues`
    const body = new URLSearchParams()
    body.set("title", title)
    if (stampedDescription) body.set("description", stampedDescription)
    if (labels.length > 0) body.set("labels", labels.join(","))
    if (gate.milestone && /^\d+$/.test(gate.milestone)) body.set("milestone_id", gate.milestone)
    // GitLab takes `assignee_ids[]`; users pass usernames for ergonomics,
    // so resolve them to numeric ids first. Failure to resolve any one
    // assignee is logged but doesn't block the create.
    for (const username of assignees) {
      try {
        const r = await fetch(`${this.config.host}/api/v4/users?username=${encodeURIComponent(username)}`, {
          headers: { "PRIVATE-TOKEN": token },
        })
        if (r.ok) {
          const users = await r.json() as Array<{ id: number }>
          if (users[0]?.id) body.append("assignee_ids[]", String(users[0].id))
        }
      } catch (e: any) {
        this.log(`Issue-create: failed to resolve assignee "${username}": ${e.message}`)
      }
    }

    let usedToken = agentToken
    try {
      const sent = await this.writeWithFallback("issue-create", target, agentId, project, (t) => fetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          "PRIVATE-TOKEN": t,
        },
        body: body.toString(),
      }))
      const res = sent.res
      usedToken = sent.agentToken
      if (!res.ok) throw await this.writeFailure("issue-create", res, usedToken, agentId)
      this.markTokenOk(usedToken, agentId)
      const issue = await res.json() as { iid: number; web_url: string }
      this.log(`Issue created #${issue.iid} on ${project} (${agentId || "global"})`)
      return { iid: issue.iid, url: issue.web_url }
    } catch (e: any) {
      throw this.networkFailure("issue-create", e, usedToken, agentId)
    }
  }

  /** Add / remove labels on an existing issue or MR. Same identity
   *  resolution as createIssue: per-agent token > mesh-forward to home > global.
   *  Returns the updated label set on success, or null. */
  async setLabels(args: {
    project: string
    kind?: "issue" | "merge_request"
    iid: string
    add?: string[]
    remove?: string[]
    agentId?: string
  }): Promise<string[] | null> {
    const { project, kind = "issue", iid, add = [], remove = [], agentId } = args
    const target = this.resolvePostTarget(agentId)
    const agentToken = target.token

    if (!agentToken && target.node && this.setLabelsForwarder) {
      try {
        const labels = await this.setLabelsForwarder(target.node, project, kind, iid, add, remove, agentId || "")
        if (labels) this.log(`Labels updated (via peer "${target.node}") on ${project} ${kind}/${iid}`)
        return labels
      } catch (e: any) {
        this.log(`setLabels forward to "${target.node}" failed: ${e.message}`)
        throw new Error(`GitLab label change via peer "${target.node}" failed: ${e.message}`)
      }
    }
    const token = agentToken || this.config.token
    if (!token) { this.log(`setLabels failed: no token for "${agentId || "global"}"`); return null }
    if (!agentToken && agentId) {
      this.log(`[gitlab/identity] setLabels on ${project} ${kind}/${iid} from "${agentId}" using GLOBAL token (${this.botUsername || "shared bot"}) — label change will appear under the global bot`)
    } else if (!agentToken) {
      this.log(`[gitlab/identity] setLabels on ${project} ${kind}/${iid} using GLOBAL token (${this.botUsername || "shared bot"}) — no agent id on the request`)
    }

    const segment = kind === "merge_request" ? "merge_requests" : "issues"
    const endpoint = `${this.config.host}/api/v4/projects/${encodeURIComponent(project)}/${segment}/${iid}`
    const body = new URLSearchParams()
    if (add.length) body.set("add_labels", add.join(","))
    if (remove.length) body.set("remove_labels", remove.join(","))

    let usedToken = agentToken
    try {
      const sent = await this.writeWithFallback("setLabels", target, agentId, project, (t) => fetch(endpoint, {
        method: "PUT",
        headers: { "Content-Type": "application/x-www-form-urlencoded", "PRIVATE-TOKEN": t },
        body: body.toString(),
      }))
      const res = sent.res
      usedToken = sent.agentToken
      if (!res.ok) throw await this.writeFailure("label change", res, usedToken, agentId)
      this.markTokenOk(usedToken, agentId)
      const data = await res.json() as { labels?: string[] }
      return data.labels ?? []
    } catch (e: any) {
      throw this.networkFailure("label change", e, usedToken, agentId)
    }
  }

  /** Set assignees on an issue or MR. Same identity-resolution shape as
   *  setLabels / createIssue: per-agent token → mesh-forward to home →
   *  global fallback. Usernames are resolved to numeric user_ids before
   *  the PUT call (GitLab's API requires assignee_ids[] integers).
   *  Returns the resolved numeric ids on success, or null. */
  async setAssignees(args: {
    project: string
    kind?: "issue" | "merge_request"
    iid: string
    assignees: string[]   // GitLab usernames; resolved to user_ids here
    agentId?: string
  }): Promise<number[] | null> {
    const { project, kind = "issue", iid, assignees, agentId } = args
    const mapping = this.config.agentMappings?.find((m) => m.agentId === agentId)
    // Same order as every other writer (#1774): agentMappings token, node,
    // the agent's integrations token, mesh, then global.
    const target = this.resolvePostTarget(agentId)
    const agentToken = target.token

    // Mesh-forward when the agent lives on a peer. We piggyback on the
    // setLabelsForwarder shape via a separate slot below to keep the same
    // home-as-poster discipline. For now: if no local token + remote agent,
    // fall back to global so the call works rather than fails silently.
    // (Adding a setAssigneesForwarder is a separate increment when the
    // first cross-host PM-driven assignment lands.)
    const token = agentToken || this.config.token
    if (!token) {
      this.log(`setAssignees failed: no token for agent "${agentId || "global"}"`)
      return null
    }
    if (!agentToken && agentId) {
      this.log(`[gitlab/identity] setAssignees on ${project} ${kind}/${iid} from "${agentId}" using GLOBAL token (${this.botUsername || "shared bot"}) — assignment will appear under the global bot`)
    }

    // Resolve usernames → numeric ids (GitLab's API quirk). A lookup is a
    // read: with an integrations token it uses the global token when there
    // is one, so a token scoped to a few projects still finds the users.
    const lookupToken = target.source === "integrations" ? (this.config.token || token) : token
    const ids: number[] = []
    for (const username of assignees) {
      try {
        const r = await fetch(`${this.config.host}/api/v4/users?username=${encodeURIComponent(username)}`, {
          headers: { "PRIVATE-TOKEN": lookupToken },
        })
        // A rejected token fails every lookup; say so rather than
        // reporting "no such user" for each name.
        if (r.status === 401) throw await this.writeFailure("assignee change", r, lookupToken === token ? agentToken : undefined, agentId)
        if (!r.ok) {
          this.log(`setAssignees: lookup "${username}" returned ${r.status}`)
          continue
        }
        const users = await r.json() as Array<{ id: number; username: string }>
        const match = users.find((u) => u.username.toLowerCase() === username.toLowerCase())
        if (match?.id) ids.push(match.id)
        else this.log(`setAssignees: no user found for "${username}"`)
      } catch (e: any) {
        if (e instanceof GitLabWriteError) throw e
        this.log(`setAssignees: lookup error for "${username}": ${e.message}`)
      }
    }

    // Empty array is the canonical "unassign" call — do not bail when
    // the caller intentionally wants to clear assignees. Only short-circuit
    // when the caller passed names that ALL failed to resolve.
    if (ids.length === 0 && assignees.length > 0) {
      this.log(`setAssignees: none of [${assignees.join(", ")}] resolved on ${project}`)
      return null
    }

    const segment = kind === "merge_request" ? "merge_requests" : "issues"
    const endpoint = `${this.config.host}/api/v4/projects/${encodeURIComponent(project)}/${segment}/${iid}`
    const body = new URLSearchParams()
    for (const id of ids) body.append("assignee_ids[]", String(id))
    if (ids.length === 0) body.append("assignee_ids[]", "0")  // GitLab convention to clear

    let usedToken = agentToken
    try {
      const sent = await this.writeWithFallback("setAssignees", target, agentId, project, (t) => fetch(endpoint, {
        method: "PUT",
        headers: { "Content-Type": "application/x-www-form-urlencoded", "PRIVATE-TOKEN": t },
        body: body.toString(),
      }))
      const res = sent.res
      usedToken = sent.agentToken
      if (!res.ok) throw await this.writeFailure("assignee change", res, usedToken, agentId)
      this.markTokenOk(usedToken, agentId)
      const node = mapping?.node ? `via ${mapping.node}` : (agentId || "global")
      this.log(`Assignees updated on ${project} ${kind}/${iid} (${node}): [${assignees.join(", ")}] → ids [${ids.join(", ")}]`)
      return ids
    } catch (e: any) {
      throw this.networkFailure("assignee change", e, usedToken, agentId)
    }
  }

  /** Cross-link two issues via GitLab's `/relate` API. Used by the PM
   *  test-case-create flow: after creating the test issue, link it to the
   *  parent dev issue so cost-per-feature accumulates correctly per the
   *  wiki convention. Same project only — cross-project links use a
   *  different API shape and aren't part of this fast path. */
  async relateIssue(args: { project: string; sourceIid: string; targetIid: string; agentId?: string }): Promise<boolean> {
    const { project, sourceIid, targetIid, agentId } = args
    const target = this.resolvePostTarget(agentId)
    const token = target.token || this.config.token
    if (!token) {
      this.log(`relateIssue failed: no token for "${agentId || "global"}"`)
      return false
    }
    const encoded = encodeURIComponent(project)
    const endpoint = `${this.config.host}/api/v4/projects/${encoded}/issues/${sourceIid}/links?target_project_id=${encoded}&target_issue_iid=${targetIid}`
    try {
      const { res } = await this.writeWithFallback("relateIssue", target, agentId, project, (t) => fetch(endpoint, {
        method: "POST",
        headers: { "PRIVATE-TOKEN": t },
      }))
      if (!res.ok) {
        const text = await res.text()
        this.log(`relateIssue ${project}#${sourceIid}↔${targetIid} failed (${res.status}): ${text.slice(0, 200)}`)
        return false
      }
      this.log(`Issues related on ${project}: #${sourceIid} ↔ #${targetIid} (${agentId || "global"})`)
      return true
    } catch (e: any) {
      this.log(`relateIssue error: ${e.message}`)
      return false
    }
  }

  /** Read current labels on an issue or MR. Read-only, so doesn't need
   *  per-agent identity. Uses the global token. */
  async getLabels(args: { project: string; kind?: "issue" | "merge_request"; iid: string }): Promise<string[] | null> {
    const { project, kind = "issue", iid } = args
    if (!this.config.token) return null
    const segment = kind === "merge_request" ? "merge_requests" : "issues"
    const endpoint = `${this.config.host}/api/v4/projects/${encodeURIComponent(project)}/${segment}/${iid}`
    try {
      const res = await fetch(endpoint, { headers: { "PRIVATE-TOKEN": this.config.token } })
      if (!res.ok) { this.log(`getLabels failed (${res.status})`); return null }
      const data = await res.json() as { labels?: string[] }
      return data.labels ?? []
    } catch (e: any) {
      this.log(`getLabels error: ${e.message}`)
      return null
    }
  }

  /**
   * Extract and download images from a GitLab comment.
   * GitLab markdown images: ![alt](/uploads/hash/filename.png)
   * Returns the first image found as media attachment, or undefined.
   */
  private async downloadNoteImages(
    note: string,
    project: string,
    token: string,
  ): Promise<IncomingMessage["media"] | undefined> {
    // Match GitLab upload paths: ![...](/uploads/...) or full URLs
    const imagePattern = /!\[[^\]]*\]\(([^)]+\.(?:png|jpg|jpeg|gif|webp|svg))\)/gi
    const matches = [...note.matchAll(imagePattern)]
    if (matches.length === 0) return undefined

    const imagePath = matches[0][1] // First image
    let imageUrl: string

    if (imagePath.startsWith("http")) {
      imageUrl = imagePath
    } else {
      // Relative path — resolve against GitLab project
      const encodedProject = encodeURIComponent(project)
      imageUrl = `${this.config.host}/${project}${imagePath}`
    }

    try {
      const res = await fetch(imageUrl, {
        headers: { "PRIVATE-TOKEN": token },
      })
      if (!res.ok) {
        this.log(`Failed to download image: ${res.status} ${imageUrl}`)
        return undefined
      }

      const buffer = Buffer.from(await res.arrayBuffer())
      const contentType = res.headers.get("content-type") || "image/png"
      const ext = contentType.split("/")[1]?.split(";")[0] || "png"

      // Save to disk
      const { mkdirSync, writeFileSync } = await import("fs")
      const { resolve } = await import("path")
      const { randomUUID } = await import("crypto")
      const mediaDir = resolve(process.cwd(), ".agentx/media/gitlab")
      mkdirSync(mediaDir, { recursive: true })
      const fileName = `${randomUUID().slice(0, 8)}.${ext}`
      const filePath = resolve(mediaDir, fileName)
      writeFileSync(filePath, buffer)

      this.log(`Downloaded GitLab image: ${filePath} (${buffer.length} bytes)`)

      return {
        path: filePath,
        type: contentType,
        fileName: imagePath.split("/").pop() || fileName,
      }
    } catch (e: any) {
      this.log(`Image download error: ${e.message}`)
      return undefined
    }
  }

  private async readBody(req: HttpRequest): Promise<Record<string, unknown>> {
    return new Promise((resolve) => {
      let body = ""
      req.on("data", (chunk: Buffer) => (body += chunk.toString()))
      req.on("end", () => {
        try { resolve(body ? JSON.parse(body) : {}) }
        catch { resolve({ raw: body }) }
      })
      req.on("error", () => resolve({}))
    })
  }
}

/** Extract the list of labels newly added on an `update` event. GitLab's
 *  webhook diff is `changes.labels.{previous, current}`, each an array of
 *  `{title, ...}` objects. We return just the lower-cased titles that
 *  appear in current but not in previous so workflow filters can match
 *  on `labelsAdded` regardless of GitLab's casing. */
function extractLabelDiff(diff: unknown): string[] {
  if (!diff || typeof diff !== "object") return []
  const d = diff as { previous?: unknown; current?: unknown }
  const prev = Array.isArray(d.previous)
    ? new Set(
        d.previous
          .map((l: any) => (typeof l === "string" ? l : l?.title))
          .filter((s: any): s is string => typeof s === "string")
          .map((s: string) => s.toLowerCase()),
      )
    : new Set<string>()
  const cur = Array.isArray(d.current)
    ? d.current
        .map((l: any) => (typeof l === "string" ? l : l?.title))
        .filter((s: any): s is string => typeof s === "string")
        .map((s: string) => s.toLowerCase())
    : []
  return cur.filter((s) => !prev.has(s))
}
