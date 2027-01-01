import type { ChannelAdapter, IncomingMessage, OutgoingMessage, ChannelMeta } from "./types"
import { createHmac, createSign, timingSafeEqual } from "crypto"
import { readFileSync } from "fs"
import { debug } from "@/observability/debug"
import { isStatusComment } from "@/channels/status-tag"
import { signedBy } from "@/channels/note-author"
import { noteIssueLabels } from "./issue-labels"
import { noWakeLabelIn } from "./no-wake"
import { CI_FIX_ATTEMPTS_DEFAULT, CI_HOLD_SECONDS_DEFAULT, CiFixLoop, ciFixKey, ciNoOwnerNote, ciOwner, ciStillRedNote } from "./ci-fix"
import {
  REVIEW_OWNER_MINUTES_DEFAULT, REVIEW_WAKE_MINUTES_DEFAULT, ReviewWait, isReleasePr, reviewOwnerText, reviewWakeText, type ReviewWaitDue,
} from "./review-wait"
import { UNKNOWN_AGENT, agentAuthorOf, agentHeader, forgeAuthorLabel, forgeBody, forgeSender, detectAgentxMarker, isUnattributedEcho, mappedForgeUsernames, markBody, ownEchoOf, stripAgentxMarkers } from "./outbound-marker"

// --- GitHub webhook channel adapter ---
//
// Receives GitHub webhook events (issue_comment, pull_request, push, etc.)
// and routes them to agents. Agents reply as GitHub API comments.
//
// Config (channels.github):
//   enabled: true
//   token: "${GITHUB_TOKEN}"         # PAT for posting comments
//   tokenFile: "/path/to/token"      # alternative: read token from file
//   webhookSecret: "secret"          # validates X-Hub-Signature-256
//   routes:
//     - repo: "owner/repo"
//       agent: "coder"
//     - repo: "*"
//       agent: "helper"
//   agentMappings:
//     - agentId: "coder"
//       githubUsernames: ["my-bot"]
//       node: "hq-local"        # forward to mesh peer
//   issueActions: [opened, reopened, assigned]          # see GITHUB_EVENT_DEFAULTS
//   pullRequestActions: [opened, reopened, ready_for_review]
//   ignoreOwnChanges: true     # AgentX's own labels/assignments start nothing
//   debounceSeconds: 30        # events on one issue in this window = one run
//   noWakeLabel: "agent:no-wake"  # an issue/PR carrying it starts nothing

export interface GitHubRoute {
  repo: string   // "owner/repo" or "*" for default
  agent: string
}

export interface GitHubAgentMapping {
  agentId: string
  githubUsernames: string[]
  token?: string
  tokenFile?: string
  node?: string   // mesh peer for remote agents
}

export interface GitHubChannelConfig {
  /** PAT-based auth (legacy — comments appear as the token owner) */
  token?: string
  tokenFile?: string
  /** GitHub App auth (comments appear as the app bot) */
  appId?: number
  /** Client ID (preferred JWT issuer per GitHub's updated docs). */
  clientId?: string
  privateKeyFile?: string
  /** Webhook secret for validating X-Hub-Signature-256. */
  webhookSecret?: string
  routes: GitHubRoute[]
  agentMappings?: GitHubAgentMapping[]
  /** Issue actions that start a run when the repo's project rule lists no
   *  `actions` of its own (#612). Default: GITHUB_EVENT_DEFAULTS. */
  issueActions?: string[]
  /** Pull request actions that start a run, same precedence. */
  pullRequestActions?: string[]
  /** A change made by an account AgentX posts with (a label, an
   *  assignment, a close, an edit) starts no run. Opened and reopened
   *  always count: a person may open issues with the account AgentX
   *  posts with. */
  ignoreOwnChanges?: boolean
  /** Events on one issue or PR within this many seconds become one run
   *  with the latest state; the window restarts with each event. 0 runs
   *  each event as it arrives. */
  debounceSeconds?: number
  /** Adding this label to an issue or PR starts a run, whoever adds it and
   *  whatever the action lists say (#1719). */
  triggerLabel?: string
  /** An issue or PR carrying this label starts no run at all, with or
   *  without a project rule. Default "agent:no-wake";
   *  "" turns it off. */
  noWakeLabel?: string
  /** The CI fix loop (#2102). fixAttempts: how many wakes one PR gets
   *  for failed workflow runs, across commits, before a person is asked
   *  instead (default 3; 0 never wakes). holdSeconds: the red runs of one
   *  commit within this window make one wake (default 30). */
  ci?: {
    fixAttempts?: number; holdSeconds?: number
    /** The green-PR review wait (#2227): the agent woken when an agent-owned
     *  PR is all green with no review for `reviewWakeMinutes` (default 15);
     *  at `reviewOwnerMinutes` (default 30) the PR's owner agent is told.
     *  Unset: off. */
    reviewer?: string; reviewWakeMinutes?: number; reviewOwnerMinutes?: number
  }
  /** Where the CI fix counts persist. Unset: in memory only. */
  ciStateFile?: string
  /** Where the green-PR review waits persist. Unset: in memory only. */
  reviewWaitFile?: string
  /** Who really wrote a note from an account AgentX posts with (#3340).
   *  Unset: the signature in the text is taken as it is. */
  noteAuthor?: import("./note-author").NoteAuthorOf
  /** The agent of the open request homed on issue `n` of `repo`, for a PR
   *  on branch `agentx/issue-<n>` (#2102). */
  ciAgentForIssue?: (repo: string, n: number) => string | undefined
  /** Called once when the still-red note is posted (#2212): the daemon
   *  writes the run step. Needs you reads the state file itself. */
  onCiStillRed?: (r: import("./ci-fix").CiStillRed) => void
  /** The registered agent ids: a PR body marker naming another id wakes
   *  nobody (#2102). Unset: any marker id. */
  knownAgentIds?: string[]
  /** An agent a mesh peer hosts also owns its marked PRs: the CI wake is
   *  forwarded to its node (#2227). */
  ciKnownAgent?: (agentId: string) => boolean
}

/** Defaults for the event gate (#612). `channels.github` in agentx.json
 *  overrides each one; a project rule's `actions` list overrides the
 *  action lists for its repository. */
export const GITHUB_EVENT_DEFAULTS = {
  issueActions: ["opened", "reopened", "assigned"],
  pullRequestActions: ["opened", "reopened", "ready_for_review"],
  ignoreOwnChanges: true,
  debounceSeconds: 30,
  triggerLabel: "agentx",
} as const

/** True when `text` @-mentions one of `handles` ("@coder"), as a whole
 *  word: "@build-agent" does not mention "@coder". Case-insensitive. A
 *  comment starts a run only when it mentions the agent (#1719). */
export function mentionsAgent(text: string | undefined, handles: string[]): boolean {
  if (!text) return false
  const lower = text.toLowerCase()
  return handles.some((h) => {
    const handle = h.toLowerCase()
    for (let i = lower.indexOf(handle); i >= 0; i = lower.indexOf(handle, i + 1)) {
      const before = lower[i - 1]
      const after = lower[i + handle.length]
      if ((!before || !/[\w@]/.test(before)) && (!after || !/[\w-]/.test(after))) return true
    }
    return false
  })
}

/** Actions that count even when AgentX's own account caused them: the
 *  token owner is often a person who opens issues by hand. */
const ALWAYS_COUNTED_ACTIONS = new Set(["opened", "reopened"])

/** A pull_request_review webhook, for the merge policy (#1047). */
export interface PullRequestReviewEventInfo {
  action: string
  repo: string
  number: number
  /** approved | changes_requested | commented | dismissed (lower case). */
  state: string
  login: string
  /** The review's id and words (precedent cards' rule counts, #2619). */
  id: number
  body: string
}

/** An issue opened, edited or closed (precedent cards, #2619). */
export interface IssueEventInfo { action: string; repo: string; number: number; title: string; body: string; url: string }

/** A comment written on an issue or PR (precedent cards, #2619). */
export interface IssueCommentEventInfo {
  action: string; repo: string; number: number; id: number; body: string
  /** The comment is on a pull request (the merge-ready cue, #2467). */
  isPullRequest: boolean
  /** GitHub login that wrote the comment. The `<!-- agentx:id -->` mark is
   *  plain text anyone can type, so the merge-ready cue checks this too. */
  login: string
}

/** Comments remembered so a second delivery is not a second event. */
const NOTED_COMMENTS_MAX = 1_000
/** How long an inline comment waits for its review's own event. */
const REVIEW_EVENT_WAIT_MS = 15_000

/** A comment or review just written, for the event log (#3881). */
export interface ForgeComment {
  type: "issue.commented" | "pr.commented" | "pr.reviewed"
  /** `owner/repo#12`, lower case. */
  ref: string
  /** GitHub login that wrote it. */
  login: string
  /** The agent its hidden mark names, when AgentX posts with that account;
   *  UNKNOWN_AGENT when the account is one of those and nothing names the
   *  author; absent for anyone else's account. */
  agentId?: string
  /** Certainly written by AgentX, not by a person. */
  byAgentx: boolean
  /** A review's verdict: approved, changes_requested or commented. */
  state?: string
  /** When it was written (ISO), as GitHub says. */
  writtenAt: string
}

/** A pull_request event as the review gate sees it (#990). */
export interface PullRequestEventInfo {
  action: string
  repo: string
  number: number
  headSha: string
  pushedAt: number
  draft: boolean
  authorLogin: string
  title: string
  body: string
  /** Set on a `closed` event when the PR was merged. */
  merged: boolean
  /** The source branch (#3260: its worktree goes when the PR ends). */
  headRef?: string
}

// --- GitHub event type definitions ---

interface GitHubUser {
  login: string
  id: number
}

interface GitHubRepo {
  full_name: string
  html_url: string
}

interface GitHubIssueCommentEvent {
  action: string  // "created", "edited", "deleted"
  comment: {
    id: number
    created_at?: string
    body: string
    html_url: string
    user: GitHubUser
  }
  issue: {
    number: number
    title: string
    state: string
    html_url: string
    pull_request?: unknown  // present if this is a PR
    labels?: Array<{ name: string }>
  }
  repository: GitHubRepo
}

interface GitHubPREvent {
  action: string
  pull_request: {
    number: number
    title: string
    state: string
    body: string
    html_url: string
    head: { ref: string; sha?: string }
    base: { ref: string }
    user: GitHubUser
    draft?: boolean
    updated_at?: string
    merged?: boolean
  }
  /** Who caused the event: the person or app that labeled, assigned,
   *  closed or edited. Differs from `pull_request.user`, the author. */
  sender?: GitHubUser
  /** The label added or removed, on `labeled` and `unlabeled`. */
  label?: { name: string }
  repository: GitHubRepo
}

interface GitHubPRReviewEvent {
  action: string
  review: {
    id: number
    submitted_at?: string
    body: string
    state: string  // "approved", "changes_requested", "commented"
    html_url: string
    user: GitHubUser
    /** The commit the review was made on. */
    commit_id?: string
  }
  pull_request: {
    number: number
    title: string
    html_url: string
    labels?: Array<{ name: string }>
    head?: { sha?: string }
  }
  repository: GitHubRepo
}

interface GitHubPRReviewCommentEvent {
  action: string
  comment: {
    id: number
    created_at?: string
    /** The review it belongs to: a single inline comment has one too. */
    pull_request_review_id?: number
    body: string
    html_url: string
    path: string
    line: number
    user: GitHubUser
  }
  pull_request: {
    number: number
    title: string
    html_url: string
    labels?: Array<{ name: string }>
  }
  repository: GitHubRepo
}

interface GitHubPushEvent {
  ref: string
  commits: Array<{
    id: string
    message: string
    author: { name: string; username: string }
  }>
  repository: GitHubRepo
  pusher: { name: string }
}

interface GitHubWorkflowRunEvent {
  action: string
  workflow_run: {
    id: number
    run_attempt?: number
    name: string
    html_url: string
    head_sha: string
    head_branch: string
    status: string
    conclusion: string | null
    pull_requests: Array<{ number: number; head?: { sha?: string } }>
    head_repository?: { full_name?: string } | null
  }
  repository: GitHubRepo
}

interface GitHubIssueEvent {
  action: string
  issue: {
    number: number
    title: string
    body: string
    state: string
    html_url: string
    user: GitHubUser
    assignees: GitHubUser[]
  }
  /** Who caused the event (see GitHubPREvent.sender). */
  sender?: GitHubUser
  label?: { name: string }
  repository: GitHubRepo
}

/** One issue or PR event after the gate, waiting for its window to end. */
interface PendingDispatch {
  timer: ReturnType<typeof setTimeout>
  /** Every action collapsed into this run, oldest first. */
  actions: string[]
  /** Builds the message from the latest event, naming every action. */
  build: (actions: string[]) => Promise<IncomingMessage>
}

/** One failed workflow run, held for the CI fix wake of its commit. */
interface CiFailedRun { id: number; name: string; url: string }

type GitHubEvent = GitHubIssueCommentEvent | GitHubPREvent | GitHubPRReviewEvent
  | GitHubPRReviewCommentEvent | GitHubPushEvent | GitHubIssueEvent | Record<string, unknown>

/** A webhook body as GitHub sends it: JSON, or `payload=<json>` form-encoded.
 *  Form encoding turns spaces into "+", which decodeURIComponent keeps, so
 *  every comment arrived with "+" for spaces and the `<!-- agentx:… -->`
 *  marker never matched: the agent answered its own comments in a loop.
 *  URLSearchParams decodes it properly. {} when the body is unreadable. */
export function parseWebhookBody(body: string, contentType: string): Record<string, unknown> {
  try {
    if (contentType.includes("form-urlencoded")) {
      const payload = new URLSearchParams(body).get("payload")
      return payload ? JSON.parse(payload) : {}
    }
    return body ? JSON.parse(body) : {}
  } catch {
    return {}
  }
}

export class GitHubAdapter implements ChannelAdapter {
  readonly name = "github"
  private config: GitHubChannelConfig
  private handler?: (msg: IncomingMessage) => Promise<void>
  private prListener?: (event: PullRequestEventInfo) => void
  private reviewListener?: (event: PullRequestReviewEventInfo) => void
  private issueListener?: (event: IssueEventInfo) => void
  private commentListener?: (event: IssueCommentEventInfo) => void
  private workflowRunListener?: (event: { repo: string; sha: string }) => void
  private globalToken?: string
  private botUsernames: Set<string> = new Set()
  /** Logins AgentX posts with: the App bot and the owners of its PATs.
   *  Only their comments may carry an agent's signature (#282). Configured
   *  githubUsernames are read live from the config, see postsAs. */
  private postingLogins: Set<string> = new Set()
  /** Logins the mesh peers post with (#522): a comment a peer posted with
   *  its own token reaches the node that has the webhook. */
  private peerPostingLogins?: () => string[]
  /** An agent's configured `mentions` (#1719). */
  private agentMentions?: (agentId: string) => string[]
  private sentCommentIds: Set<string> = new Set()
  private forgeCommentListener?: (c: ForgeComment) => void
  /** Comments and reviews already noted, by kind and id. */
  private notedComments: Set<string> = new Set()
  private log: (...args: unknown[]) => void
  private sendCommentForwarder?: (node: string, repo: string, issueNumber: number, agentId: string, text: string) => Promise<string>
  private editCommentForwarder?: (node: string, chatId: string, commentId: string, agentId: string, text: string) => Promise<boolean>
  /** Per-project rules — when set, gates webhook dispatch by action/labels/
   *  state/author and resolves a runbook path for the agent. Optional;
   *  unset = legacy hardcoded actionable arrays. */
  private rules?: import("@/projects/rules").ProjectRulesStore
  /** Issue and PR runs held for their debounce window, by chatId (#612). */
  private pending: Map<string, PendingDispatch> = new Map()
  // GitHub App auth state
  private appPrivateKey?: string
  private installationTokens: Map<string, { token: string; expiresAt: number }> = new Map()
  /** The CI fix loop's wakes, holds and cap, per PR (#2102). */
  private ciFix: CiFixLoop<CiFailedRun>
  /** Green PRs waiting for a review (#2227). */
  private reviewWait: ReviewWait
  private reviewTimer?: ReturnType<typeof setInterval>

  constructor(config: GitHubChannelConfig, log: (...args: unknown[]) => void = console.error.bind(console, "[github]")) {
    this.config = config
    this.log = log
    this.ciFix = new CiFixLoop<CiFailedRun>({
      file: config.ciStateFile,
      cap: () => this.config.ci?.fixAttempts ?? CI_FIX_ATTEMPTS_DEFAULT,
      holdSeconds: () => this.config.ci?.holdSeconds ?? CI_HOLD_SECONDS_DEFAULT,
      log: (m) => this.log(`[github] ${m}`),
    })
    this.reviewWait = new ReviewWait({
      file: config.reviewWaitFile,
      wakeMinutes: () => this.config.ci?.reviewWakeMinutes ?? REVIEW_WAKE_MINUTES_DEFAULT,
      ownerMinutes: () => this.config.ci?.reviewOwnerMinutes ?? REVIEW_OWNER_MINUTES_DEFAULT,
    })
  }

  setSendCommentForwarder(fn: (node: string, repo: string, issueNumber: number, agentId: string, text: string) => Promise<string>): void {
    this.sendCommentForwarder = fn
  }

  /** How an edit reaches the peer that holds a token for the repo (#383). */
  setEditCommentForwarder(fn: (node: string, chatId: string, commentId: string, agentId: string, text: string) => Promise<boolean>): void {
    this.editCommentForwarder = fn
  }

  /** How this node learns the logins its mesh peers post with (#522). */
  setPeerPostingLogins(fn: () => string[]): void {
    this.peerPostingLogins = fn
  }

  /** How this node reads an agent's `mentions`, the handles a comment
   *  must name to reach it (#1719). */
  setAgentMentions(fn: (agentId: string) => string[]): void {
    this.agentMentions = fn
  }

  /** The logins this node posts with, for its agent card: peers read them. */
  postingAccounts(): string[] {
    return [...this.postingLogins]
  }

  /** Inject the project rules store. Called once at daemon boot. */
  setProjectRules(rules: import("@/projects/rules").ProjectRulesStore): void {
    this.rules = rules
  }

  onMessage(handler: (msg: IncomingMessage) => Promise<void>): void {
    this.handler = handler
  }

  /** Every pull_request event, whoever opened the PR and whatever the
   *  event gate says (the review gate, #990). A listener error never
   *  stops the event from reaching agents. */
  onPullRequestEvent(listener: (event: PullRequestEventInfo) => void): void {
    this.prListener = listener
  }

  /** Every pull_request_review event, whoever wrote the review (the merge
   *  policy, #1047). A listener error never stops the event. */
  onPullRequestReviewEvent(listener: (event: PullRequestReviewEventInfo) => void): void {
    this.reviewListener = listener
  }

  /** Every issues event, before any routing check. A listener error never
   *  stops the event. */
  onIssueEvent(listener: (event: IssueEventInfo) => void): void {
    this.issueListener = listener
  }

  /** Every issue_comment event, before any routing check. */
  onIssueCommentEvent(listener: (event: IssueCommentEventInfo) => void): void {
    this.commentListener = listener
  }

  /** Every completed workflow run, whatever its conclusion, once per
   *  delivery and after the red-CI wake has heard of it (#3873). */
  onWorkflowRunCompleted(listener: (event: { repo: string; sha: string }) => void): void {
    this.workflowRunListener = listener
  }

  /** What the red-CI wake did for one commit of a pull request (#3873). */
  redWake(repo: string, number: number, sha: string): "pending" | { agentId: string } | null {
    return this.ciFix.redWake(ciFixKey("github", repo, number), sha)
  }

  /** Every new comment and review, whoever wrote it, once each, before any
   *  routing check (#3881). Our own status comments are left out. */
  onForgeComment(listener: (c: ForgeComment) => void): void {
    this.forgeCommentListener = listener
  }

  private noteForgeComment(key: string, repo: string, number: number, type: ForgeComment["type"], by: { login: string; body?: string | null; at?: string; state?: string }): void {
    if (!this.forgeCommentListener || !number || this.notedComments.has(key)) return
    // GitHub can deliver one comment twice (an App and a repository webhook).
    this.notedComments.add(key)
    if (this.notedComments.size > NOTED_COMMENTS_MAX) this.notedComments.delete(this.notedComments.values().next().value as string)
    const shared = this.isAgentLogin(by.login)
    if (shared && by.body && isStatusComment(by.body)) return
    const author = agentAuthorOf(by.body, shared)
    const agentId = author ?? (shared ? UNKNOWN_AGENT : undefined)
    try {
      this.forgeCommentListener({
        type, ref: `${repo}#${number}`.toLowerCase(), login: by.login,
        ...(agentId ? { agentId } : {}),
        byAgentx: !!author || this.isBotUser(by.login) || isUnattributedEcho(by.body, shared),
        ...(by.state ? { state: by.state.toLowerCase() } : {}),
        writtenAt: by.at ?? new Date().toISOString(),
      })
    } catch (e: any) {
      this.log(`comment listener failed: ${e?.message || e}`)
    }
  }

  private noteIssueComment(event: GitHubIssueCommentEvent): void {
    const c = event.comment
    if (event.action !== "created" || !c?.id) return
    this.noteForgeComment(`comment:${c.id}`, event.repository.full_name, event.issue?.number, event.issue?.pull_request ? "pr.commented" : "issue.commented",
      { login: c.user?.login ?? "", body: c.body, at: c.created_at })
  }

  private noteReview(event: GitHubPRReviewEvent): void {
    const r = event.review
    if (event.action !== "submitted" || !r?.id) return
    this.noteForgeComment(`review:${r.id}`, event.repository.full_name, event.pull_request?.number, "pr.reviewed",
      { login: r.user?.login ?? "", body: r.body, at: r.submitted_at, state: r.state })
  }

  /** An inline comment belongs to a review, and the review's own event says
   *  its verdict: a review with ten inline comments is one event. The
   *  comment speaks only when no review event came shortly after it. */
  private noteReviewComment(event: GitHubPRReviewCommentEvent): void {
    const c = event.comment
    if (event.action !== "created" || !c?.id || !this.forgeCommentListener) return
    const key = c.pull_request_review_id ? `review:${c.pull_request_review_id}` : `review-comment:${c.id}`
    setTimeout(() => this.noteForgeComment(key, event.repository.full_name, event.pull_request?.number, "pr.reviewed",
      { login: c.user?.login ?? "", body: c.body, at: c.created_at }), REVIEW_EVENT_WAIT_MS).unref?.()
  }

  private notifyIssue(event: GitHubIssueEvent): void {
    const i = event.issue
    if (!this.issueListener || !i?.number) return
    try {
      this.issueListener({ action: event.action, repo: event.repository.full_name, number: i.number, title: i.title ?? "", body: i.body ?? "", url: i.html_url })
    } catch (e: any) {
      this.log(`issues listener failed: ${e?.message || e}`)
    }
  }

  private notifyIssueComment(event: GitHubIssueCommentEvent): void {
    if (!this.commentListener || !event.comment?.id || !event.issue?.number) return
    try {
      this.commentListener({ action: event.action, repo: event.repository.full_name, number: event.issue.number, id: event.comment.id, body: event.comment.body ?? "", isPullRequest: !!event.issue.pull_request, login: event.comment.user?.login ?? "" })
    } catch (e: any) {
      this.log(`issue_comment listener failed: ${e?.message || e}`)
    }
  }

  async start(): Promise<void> {
    // GitHub App auth (preferred — posts as the app bot identity)
    const hasAppAuth = (this.config.clientId || this.config.appId) && this.config.privateKeyFile
    if (hasAppAuth) {
      try {
        this.appPrivateKey = readFileSync(this.config.privateKeyFile!, "utf-8").trim()
        this.log(`GitHub App mode: issuer=${this.config.clientId || this.config.appId}`)

        // Verify the app works by fetching app info
        const jwt = this.generateAppJWT()
        const res = await fetch("https://api.github.com/app", {
          headers: { Authorization: `Bearer ${jwt}`, Accept: "application/vnd.github+json", "User-Agent": "AgentX" },
        })
        if (res.ok) {
          const data = await res.json() as any
          this.log(`GitHub App: "${data.name}" (slug: ${data.slug})`)
          // Add the app's bot username to cascade prevention
          if (data.slug) {
            this.botUsernames.add(`${data.slug}[bot]`.toLowerCase())
            this.postingLogins.add(`${data.slug}[bot]`.toLowerCase())
          }
        } else {
          this.log(`GitHub App auth failed: ${res.status} ${await res.text().catch(() => "")}`)
        }
      } catch (e: any) {
        this.log(`Failed to load GitHub App key: ${e.message}`)
      }
    }

    // PAT fallback (legacy — posts as token owner)
    if (!this.appPrivateKey) {
      this.globalToken = this.resolveToken(this.config.token, this.config.tokenFile)
      if (this.globalToken) {
        try {
          const res = await fetch("https://api.github.com/user", {
            headers: { Authorization: `Bearer ${this.globalToken}`, "User-Agent": "AgentX" },
          })
          if (res.ok) {
            const data = await res.json() as any
            this.log(`GitHub PAT fallback: ${data.login}`)
            if (data.login) this.postingLogins.add(String(data.login).toLowerCase())
          }
        } catch (e: any) {
          this.log(`Failed to resolve GitHub user: ${e.message}`)
        }
      }
    }

    // Per-agent PATs post as their owners: those logins sign agent comments too.
    for (const mapping of this.config.agentMappings || []) {
      const token = this.resolveToken(mapping.token, mapping.tokenFile)
      if (!token) continue
      try {
        const res = await fetch("https://api.github.com/user", {
          headers: { Authorization: `Bearer ${token}`, "User-Agent": "AgentX" },
        })
        if (res.ok) {
          const data = await res.json() as any
          if (data.login) this.postingLogins.add(String(data.login).toLowerCase())
        }
      } catch { /* the configured githubUsernames still apply */ }
    }

    // Register agent mapping usernames for cascade prevention
    for (const mapping of this.config.agentMappings || []) {
      for (const username of mapping.githubUsernames) {
        this.botUsernames.add(username.toLowerCase())
      }
    }

    this.log(`GitHub channel started (${this.config.routes.length} routes, ${this.botUsernames.size} bot users)`)
    // The green-PR review wait checks its waits once a minute (#2227).
    if (!this.reviewTimer) {
      this.reviewTimer = setInterval(() => { void this.reviewTick() }, 60_000)
      this.reviewTimer.unref?.()
    }
  }

  async stop(): Promise<void> {
    // No persistent server — webhooks come through the main daemon HTTP
    // server. A run still held for its window is dropped: starting an
    // agent while the daemon goes down helps nobody.
    for (const held of this.pending.values()) clearTimeout(held.timer)
    this.pending.clear()
    this.ciFix.stop()
    if (this.reviewTimer) clearInterval(this.reviewTimer)
    this.reviewTimer = undefined
  }

  /**
   * Handle an incoming webhook request from the daemon's HTTP server.
   * Called by the daemon when it detects a GitHub webhook (X-GitHub-Event header).
   * @param rawBody - raw request body string, needed for signature verification
   */
  async handleWebhook(headers: Record<string, string | string[] | undefined>, body: Record<string, unknown>, rawBody?: string): Promise<void> {
    // Validate signature
    if (this.config.webhookSecret) {
      const signature = headers["x-hub-signature-256"] as string
      const payload = rawBody || JSON.stringify(body)
      if (!this.verifySignature(payload, signature)) {
        this.log("GitHub webhook signature verification failed")
        return
      }
    }

    const event = headers["x-github-event"] as string || "unknown"
    const repo = (body.repository as any)?.full_name || "unknown"
    this.log(`GitHub event: ${event} from ${repo}`)

    const thread = (body.issue ?? body.pull_request) as { number?: number; labels?: unknown } | undefined
    if (thread?.number) noteIssueLabels(`${repo}#${thread.number}`, thread.labels)

    await this.signByAuthor(event, body)
    switch (event) {
      case "issue_comment":
        this.noteIssueComment(body as unknown as GitHubIssueCommentEvent)
        this.notifyIssueComment(body as unknown as GitHubIssueCommentEvent)
        await this.reviewCommentSeen(body as unknown as GitHubIssueCommentEvent)
        await this.handleIssueComment(body as unknown as GitHubIssueCommentEvent)
        break
      case "pull_request":
        this.notifyPullRequest(body as unknown as GitHubPREvent)
        await this.handlePR(body as unknown as GitHubPREvent)
        break
      case "pull_request_review":
        this.noteReview(body as unknown as GitHubPRReviewEvent)
        this.notifyPullRequestReview(body as unknown as GitHubPRReviewEvent)
        this.reviewSeen(body as unknown as GitHubPRReviewEvent)
        await this.handlePRReview(body as unknown as GitHubPRReviewEvent)
        break
      case "pull_request_review_comment":
        this.noteReviewComment(body as unknown as GitHubPRReviewCommentEvent)
        await this.handlePRReviewComment(body as unknown as GitHubPRReviewCommentEvent)
        break
      case "issues":
        this.notifyIssue(body as unknown as GitHubIssueEvent)
        await this.handleIssue(body as unknown as GitHubIssueEvent)
        break
      case "push":
        await this.handlePush(body as unknown as GitHubPushEvent)
        break
      case "workflow_run":
        await this.handleWorkflowRun(body as unknown as GitHubWorkflowRunEvent)
        break
      case "ping":
        this.log("GitHub webhook ping received")
        break
      default:
        this.log(`Unhandled GitHub event: ${event}`)
    }
  }

  /** Before anyone reads a note: its signature is the one of its real
   *  author (#3340), whatever the text said. */
  private async signByAuthor(event: string, payload: Record<string, unknown>): Promise<void> {
    const kind = ({ issue_comment: "comment", pull_request_review: "review", pull_request_review_comment: "review-comment" } as const)[event]
    if (!kind || !this.config.noteAuthor) return
    const p = payload as any
    const note = kind === "review" ? p.review : p.comment
    const number = (p.issue ?? p.pull_request)?.number
    if (!note?.id || !number || !this.isAgentLogin(note.user?.login ?? "") || isStatusComment(note.body)) return
    // This channel posted it and signed it itself.
    if (this.sentCommentIds.has(String(note.id))) return
    try {
      const author = await this.config.noteAuthor({
        channel: "github", repo: p.repository.full_name, number, id: String(note.id), kind, body: note.body, at: note.created_at ?? note.submitted_at,
      })
      note.body = signedBy(note.body ?? "", author)
    } catch (e: any) {
      this.log(`author of ${kind} ${note.id} not read: ${e?.message || e}`)
    }
  }

  /**
   * Replace the text of a comment an agent posted earlier (request status,
   * #383). Same token order as send; forwarded to the agent's peer only
   * when this node has no token for the repo. `localOnly` is set on that
   * peer, so a forward is never forwarded again. GitHub's "edited" event
   * for the comment starts nothing: only "created" is handled.
   */
  async editComment(chatId: string, commentId: string, text: string, agentId?: string, localOnly = false): Promise<boolean> {
    const parts = chatId.split(":")
    if (parts.length < 3 || !/^\d+$/.test(commentId)) return false
    const repo = parts.slice(0, -2).join(":")
    const agentLabel = agentId || "unknown"
    const token = this.getAgentToken(agentId) || await this.getTokenForRepo(repo)
    if (!token) {
      const node = this.config.agentMappings?.find(m => m.agentId === agentId)?.node
      if (localOnly || !node || !this.editCommentForwarder) return false
      try {
        return await this.editCommentForwarder(node, chatId, commentId, agentLabel, text)
      } catch (e: any) {
        this.log(`GitHub edit forward to "${node}" failed: ${e.message}`)
        return false
      }
    }
    try {
      const res = await fetch(`https://api.github.com/repos/${repo}/issues/comments/${commentId}`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
          Accept: "application/vnd.github+json",
          "User-Agent": "AgentX",
        },
        body: JSON.stringify({ body: markBody(`${this.appPrivateKey ? "" : agentHeader(agentLabel)}${text}`, agentLabel) }),
      })
      if (!res.ok) this.log(`GitHub edit error: ${res.status} ${(await res.text()).slice(0, 200)}`)
      return res.ok
    } catch (e: any) {
      this.log(`GitHub edit error: ${e.message}`)
      return false
    }
  }

  /**
   * Send a reply — posts a comment on a GitHub issue or PR.
   * chatId format: "owner/repo:issue:123" or "owner/repo:pull:456"
   */
  async send(msg: OutgoingMessage): Promise<string> {
    const parts = msg.chatId.split(":")
    if (parts.length < 3) {
      this.log(`Invalid chatId for GitHub reply: ${msg.chatId}`)
      return ""
    }
    const issueNumber = parseInt(parts.pop()!, 10)
    const type = parts.pop()! // "issue" or "pull"
    const repo = parts.join(":")

    // Identity: use per-agent token, forward via mesh, or fall back to global
    const mapping = this.config.agentMappings?.find(m => m.agentId === msg.agentId)
    const agentToken = this.getAgentToken(msg.agentId)

    // Build comment body — when using App auth the bot identity is implicit,
    // so we only add the agent header for PAT mode.
    const agentLabel = msg.agentId || "unknown"
    const usingApp = !!this.appPrivateKey
    const header = usingApp ? "" : agentHeader(agentLabel)
    const commentBody = markBody(`${header}${msg.text}`, agentLabel)

    // Resolve token: per-agent PAT > App installation token > global PAT.
    // Prefer the App token over forwarding to a peer — the App posts as the
    // bot identity (e.g. "acme-agentx[bot]"), whereas a peer's PAT posts as
    // its owner. Forwarding is only useful when this node has no way to post
    // for the target repo (no App, no PAT).
    const token = agentToken || await this.getTokenForRepo(repo)

    // Fall back to forwarding to a peer (e.g. macbook's PAT) only when this
    // node cannot post for the repo at all.
    if (!token && mapping?.node && this.sendCommentForwarder) {
      try {
        const commentId = await this.sendCommentForwarder(mapping.node, repo, issueNumber, agentLabel, commentBody)
        if (commentId) {
          this.sentCommentIds.add(commentId)
          return commentId
        }
        this.log(`GitHub send forward to "${mapping.node}" returned empty — no local token available either`)
      } catch (e: any) {
        this.log(`GitHub send forward to "${mapping.node}" failed: ${e.message}`)
      }
    }

    if (!token) {
      this.log(`No GitHub token available for posting comment (agent: ${msg.agentId})`)
      return ""
    }

    const endpoint = `https://api.github.com/repos/${repo}/issues/${issueNumber}/comments`
    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
          Accept: "application/vnd.github+json",
          "User-Agent": "AgentX",
        },
        body: JSON.stringify({ body: commentBody }),
      })
      if (!res.ok) {
        const text = await res.text()
        this.log(`GitHub API error: ${res.status} ${text.slice(0, 200)}`)
        return ""
      }
      const data = await res.json() as any
      const commentId = String(data.id || "")
      if (commentId) this.sentCommentIds.add(commentId)
      return commentId
    } catch (e: any) {
      this.log(`GitHub send error: ${e.message}`)
      return ""
    }
  }

  async react(chatId: string, messageId: string, emoji?: string): Promise<void> {
    // GitHub reactions on comments: POST /repos/{owner}/{repo}/issues/comments/{comment_id}/reactions
    const parts = chatId.split(":")
    if (parts.length < 3) return
    parts.pop() // issue number
    parts.pop() // type
    const repo = parts.join(":")
    const token = await this.getTokenForRepo(repo)
    if (!token || !messageId) return

    try {
      await fetch(`https://api.github.com/repos/${repo}/issues/comments/${messageId}/reactions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
          Accept: "application/vnd.github+json",
          "User-Agent": "AgentX",
        },
        body: JSON.stringify({ content: "eyes" }),
      })
    } catch { /* best effort */ }
  }

  async getChannelMeta(chatId: string): Promise<ChannelMeta | undefined> {
    const parts = chatId.split(":")
    const repo = parts[0] + (parts.length > 1 ? "" : "")
    const type = parts.length >= 2 ? parts[parts.length - 2] : undefined
    const number = parts.length >= 3 ? parts[parts.length - 1] : undefined

    // Rebuild repo from all parts except last two
    const repoParts = parts.slice(0, -2)
    const repoName = repoParts.length > 0 ? repoParts.join(":") : parts[0]

    const agents: ChannelMeta["agents"] = []
    for (const route of this.config.routes) {
      if (route.repo === repoName || route.repo === "*") {
        agents.push({ id: route.agent, name: route.agent })
      }
    }

    return {
      channel: "github",
      agents,
      project: repoName,
      issue: type && number ? { type, iid: number, title: "" } : undefined,
      facts: [
        "This is a GitHub webhook event — respond as a GitHub comment",
        "Use `gh` CLI or the GitHub API to interact with the repository",
        "Do NOT use Telegram handles or delegate to other agents",
      ],
    }
  }

  // --- Event handlers ---

  private async handleIssueComment(event: GitHubIssueCommentEvent): Promise<void> {
    if (!this.handler) {
      this.log(`[github] issue_comment dropped: no handler attached`)
      return
    }
    if (event.action !== "created") {
      this.log(`[github] issue_comment skipped: action="${event.action}" (only "created" routes)`)
      return
    }

    const comment = event.comment
    const repo = event.repository.full_name
    const user = comment.user

    // Cascade prevention: skip an agent's own signed comment. A comment
    // signed by another agent (a review verdict) still reaches this repo's
    // agent, which is how review-then-fix handoffs work. Only from an
    // account we post with: anyone can type the signature (#287).
    const trusted = this.postsAs(user.login)
    const sourceAgent = trusted ? ownEchoOf(comment.body, this.resolveAgent(repo)) : null
    if (sourceAgent) {
      this.log(`AgentX comment from ${sourceAgent}, skipping its own echo (comment ${comment.id})`)
      return
    }
    // A status comment (the drift check's proof, an old request status
    // comment) is never a hand-off, whichever agent signed it (#383, #1719).
    if (trusted && isStatusComment(comment.body)) {
      this.log(`AgentX status comment, skipping (comment ${comment.id})`)
      return
    }

    // Skip comments from known bot users (e.g. acme-agentx[bot] when using App auth)
    if (this.isBotUser(user.login)) {
      this.log(`Bot user ${user.login}, skipping (comment ${comment.id})`)
      return
    }

    // Our own post that named no agent.
    if (isUnattributedEcho(comment.body, trusted)) {
      this.log(`AgentX comment with no agent from ${user.login}, skipping its own echo (comment ${comment.id})`)
      return
    }

    const commentId = String(comment.id)
    if (this.sentCommentIds.has(commentId)) {
      this.log(`[github] echo skip: comment ${commentId} matched our own post`)
      this.sentCommentIds.delete(commentId)
      return
    }

    const isPR = !!event.issue.pull_request
    const type = isPR ? "pull" : "issue"
    const chatId = `${repo}:${type}:${event.issue.number}`
    if (this.noWakeSkip(event.issue.labels, `comment ${commentId} on ${chatId}`)) return
    const agentId = this.resolveAgent(repo)
    if (!this.mentionGate(agentId, comment.body, `comment ${commentId} on ${chatId}`)) return
    const mapping = agentId ? this.config.agentMappings?.find(m => m.agentId === agentId) : undefined

    const channelMeta = await this.getChannelMeta(chatId)

    const projectRuleForComment = this.rules?.find(repo)
    const incoming: IncomingMessage = {
      id: commentId,
      channel: "github",
      accountId: "default",
      // Another agent's comment posted with the owner's token is the agent
      // speaking, not the owner (#282).
      sender: forgeSender(comment.body, { id: chatId, name: user.login, username: user.login }, trusted),
      text: `[GitHub ${isPR ? "PR" : "Issue"} #${event.issue.number}: ${stripAgentxMarkers(event.issue.title)}]\n${forgeAuthorLabel(comment.body, user.login, trusted)} commented:\n${forgeBody(comment.body, trusted)}`,
      timestamp: new Date(),
      raw: event,
      resolvedAgent: agentId,
      preferNode: mapping?.node,
      channelMeta,
      runbookPath: projectRuleForComment?.runbook,
      runbookFiles: projectRuleForComment?.runbookFiles,
    }

    // React with 👀
    this.reactToComment(repo, comment.id).catch(() => {})

    this.handler(incoming).catch(e => this.log(`Error handling issue_comment: ${e.message}`))
  }

  private notifyPullRequest(event: GitHubPREvent): void {
    const pr = event.pull_request
    if (!this.prListener || !pr?.head?.sha) return
    try {
      this.prListener({
        action: event.action,
        repo: event.repository.full_name,
        number: pr.number,
        headSha: pr.head.sha,
        // When GitHub last saw the PR change: the push, for synchronize
        // and opened. Arrival time only when the payload has none.
        pushedAt: Date.parse(pr.updated_at ?? "") || Date.now(),
        draft: !!pr.draft,
        authorLogin: pr.user?.login ?? "",
        title: pr.title ?? "",
        body: pr.body ?? "",
        merged: !!pr.merged,
        ...(pr.head?.ref ? { headRef: pr.head.ref } : {}),
      })
    } catch (e: any) {
      this.log(`pull_request listener failed: ${e?.message || e}`)
    }
  }

  private async handlePR(event: GitHubPREvent): Promise<void> {
    const pr = event.pull_request
    const repo = event.repository.full_name
    // A closed or merged PR leaves the CI fix loop and Needs you (#2212),
    // whoever closed it, before the bot and handler checks below.
    if (event.action === "closed" && pr && this.ciFix.closed(ciFixKey("github", repo, pr.number))) {
      this.log(`[github] ${repo}#${pr.number} closed: CI fix count dropped`)
    }
    if (pr) {
      const key = ciFixKey("github", repo, pr.number)
      if (event.action === "closed" && this.reviewWait.forget(key)) this.log(`[github] ${repo}#${pr.number} closed: review wait ended`)
      else if (event.action === "converted_to_draft" && this.reviewWait.end(key)) this.log(`[github] ${repo}#${pr.number} back to draft: review wait ended`)
      else if (event.action === "synchronize" && pr.head?.sha && this.reviewWait.pushed(key, pr.head.sha)) {
        this.log(`[github] ${repo}#${pr.number} new head ${pr.head.sha}: review wait ended until it is green`)
      }
    }
    if (!this.handler) return

    // Skip bot PRs
    if (this.isBotUser(pr.user.login)) return

    const labels = (((pr as any).labels ?? []) as any[]).map((l: any) => l?.name).filter(Boolean)
    const rule = this.rules?.find(repo)?.github?.pull_request
    const verdict = this.gateEvent(`PR #${pr.number} on ${repo}`, {
      action: event.action,
      senderLogin: event.sender?.login,
      label: event.label?.name,
      ruleActions: rule?.actions,
      defaultActions: this.config.pullRequestActions ?? GITHUB_EVENT_DEFAULTS.pullRequestActions,
      settingName: "pullRequestActions",
      labels,
      pendingKey: `${repo}:pull:${pr.number}`,
      decision: this.rules?.shouldFireGithubPR(repo, {
        action: event.action,
        state: pr.state,
        labels,
        authorUsername: pr.user.login,
      }),
    })
    if (!verdict) return

    const chatId = `${repo}:pull:${pr.number}`
    const agentId = this.resolveAgent(repo)
    const mapping = agentId ? this.config.agentMappings?.find(m => m.agentId === agentId) : undefined
    const projectRule = this.rules?.find(repo)

    this.scheduleDispatch(chatId, event.action, async (actions) => ({
      id: `pr-${repo}-${pr.number}`,
      channel: "github",
      accountId: "default",
      sender: {
        id: chatId,
        name: pr.user.login,
        username: pr.user.login,
      },
      text: `[GitHub PR #${pr.number} ${actions.join(", ")}]: ${stripAgentxMarkers(pr.title)}\nBranch: ${pr.head.ref} -> ${pr.base.ref}\n${forgeBody(pr.body, this.postsAs(pr.user.login))?.slice(0, 500) || ""}\nURL: ${pr.html_url}`,
      timestamp: new Date(),
      raw: event,
      resolvedAgent: agentId,
      preferNode: mapping?.node,
      channelMeta: { channel: "github", ...(await this.getChannelMeta(chatId)), eventActions: actions },
      runbookPath: projectRule?.runbook,
      runbookFiles: projectRule?.runbookFiles,
    }))
  }

  private notifyPullRequestReview(event: GitHubPRReviewEvent): void {
    if (!this.reviewListener || !event.pull_request?.number || !event.review) return
    try {
      this.reviewListener({
        action: event.action,
        repo: event.repository.full_name,
        number: event.pull_request.number,
        state: String(event.review.state ?? "").toLowerCase(),
        login: event.review.user?.login ?? "",
        id: event.review.id,
        body: event.review.body ?? "",
      })
    } catch (e: any) {
      this.log(`pull_request_review listener failed: ${e?.message || e}`)
    }
  }

  private async handlePRReview(event: GitHubPRReviewEvent): Promise<void> {
    if (!this.handler || event.action !== "submitted") return

    const review = event.review
    const repo = event.repository.full_name

    if (this.isBotUser(review.user.login)) return

    // Skip the agent's own signed review; other agents' reviews pass
    const reviewTrusted = this.postsAs(review.user.login)
    if (reviewTrusted && review.body && ownEchoOf(review.body, this.resolveAgent(repo))) return
    if (isUnattributedEcho(review.body, reviewTrusted)) return

    // Only handle reviews with actual content
    if (review.state === "commented" && !review.body) return

    const chatId = `${repo}:pull:${event.pull_request.number}`
    if (this.noWakeSkip(event.pull_request.labels, `review ${review.id} on ${chatId}`)) return
    const agentId = this.resolveAgent(repo)
    if (!this.mentionGate(agentId, review.body, `review ${review.id} on ${chatId}`)) return
    const mapping = agentId ? this.config.agentMappings?.find(m => m.agentId === agentId) : undefined

    const incoming: IncomingMessage = {
      id: `review-${review.id}`,
      channel: "github",
      accountId: "default",
      sender: forgeSender(review.body, { id: chatId, name: review.user.login, username: review.user.login }, reviewTrusted),
      text: `[GitHub PR #${event.pull_request.number} Review (${review.state})]: ${stripAgentxMarkers(event.pull_request.title)}\n${forgeAuthorLabel(review.body, review.user.login, reviewTrusted)} reviewed:\n${forgeBody(review.body, reviewTrusted) || "(no body)"}`,
      timestamp: new Date(),
      raw: event,
      resolvedAgent: agentId,
      preferNode: mapping?.node,
    }

    this.handler(incoming).catch(e => this.log(`Error handling PR review: ${e.message}`))
  }

  private async handlePRReviewComment(event: GitHubPRReviewCommentEvent): Promise<void> {
    if (!this.handler || event.action !== "created") return

    const comment = event.comment
    const repo = event.repository.full_name

    if (this.isBotUser(comment.user.login)) return

    // Skip the agent's own signed comments; other agents' reviews pass
    const commentTrusted = this.postsAs(comment.user.login)
    if (commentTrusted && ownEchoOf(comment.body, this.resolveAgent(repo))) return
    if (isUnattributedEcho(comment.body, commentTrusted)) return

    const chatId = `${repo}:pull:${event.pull_request.number}`
    if (this.noWakeSkip(event.pull_request.labels, `review comment ${comment.id} on ${chatId}`)) return
    const agentId = this.resolveAgent(repo)
    if (!this.mentionGate(agentId, comment.body, `review comment ${comment.id} on ${chatId}`)) return
    const mapping = agentId ? this.config.agentMappings?.find(m => m.agentId === agentId) : undefined

    const incoming: IncomingMessage = {
      id: `review-comment-${comment.id}`,
      channel: "github",
      accountId: "default",
      sender: forgeSender(comment.body, { id: chatId, name: comment.user.login, username: comment.user.login }, commentTrusted),
      text: `[GitHub PR #${event.pull_request.number} Review Comment]: ${stripAgentxMarkers(event.pull_request.title)}\n${forgeAuthorLabel(comment.body, comment.user.login, commentTrusted)} commented on ${comment.path}:${comment.line}:\n${forgeBody(comment.body, commentTrusted)}`,
      timestamp: new Date(),
      raw: event,
      resolvedAgent: agentId,
      preferNode: mapping?.node,
    }

    this.handler(incoming).catch(e => this.log(`Error handling PR review comment: ${e.message}`))
  }

  private async handleIssue(event: GitHubIssueEvent): Promise<void> {
    if (!this.handler) return

    const issue = event.issue
    const repo = event.repository.full_name

    if (this.isBotUser(issue.user.login)) return

    const labels = (((issue as any).labels ?? []) as any[]).map((l: any) => l?.name ?? l).filter(Boolean)
    const rule = this.rules?.find(repo)?.github?.issues
    const verdict = this.gateEvent(`Issue #${issue.number} on ${repo}`, {
      action: event.action,
      senderLogin: event.sender?.login,
      label: event.label?.name,
      ruleActions: rule?.actions,
      defaultActions: this.config.issueActions ?? GITHUB_EVENT_DEFAULTS.issueActions,
      settingName: "issueActions",
      labels,
      pendingKey: `${repo}:issue:${issue.number}`,
      decision: this.rules?.shouldFireGithubIssue(repo, {
        action: event.action,
        state: issue.state,
        labels,
        authorUsername: issue.user.login,
      }),
    })
    if (!verdict) return

    const chatId = `${repo}:issue:${issue.number}`
    const agentId = this.resolveAgent(repo)
    const mapping = agentId ? this.config.agentMappings?.find(m => m.agentId === agentId) : undefined
    const projectRule = this.rules?.find(repo)

    this.scheduleDispatch(chatId, event.action, async (actions) => ({
      id: `issue-${repo}-${issue.number}`,
      channel: "github",
      accountId: "default",
      sender: {
        id: chatId,
        name: issue.user.login,
        username: issue.user.login,
      },
      text: `[GitHub Issue #${issue.number} ${actions.join(", ")}]: ${stripAgentxMarkers(issue.title)}\n${forgeBody(issue.body, this.postsAs(issue.user.login))?.slice(0, 500) || ""}\nURL: ${issue.html_url}`,
      timestamp: new Date(),
      raw: event,
      resolvedAgent: agentId,
      preferNode: mapping?.node,
      // Only the actions: an issue run carries no scope facts today, and
      // a meta with nothing else in it adds nothing to the prompt.
      channelMeta: { channel: "github", eventActions: actions },
      runbookPath: projectRule?.runbook,
      runbookFiles: projectRule?.runbookFiles,
    }))
  }

  /** True (and logged) when a comment's thread carries the no-wake
   *  label: no run, even with an @-mention. */
  private noWakeSkip(labels: unknown[] | undefined, what: string): boolean {
    const noWake = noWakeLabelIn(labels, this.config.noWakeLabel)
    if (noWake) this.log(`${what} skipped: the thread is labelled "${noWake}" (channels.github.noWakeLabel)`)
    return !!noWake
  }

  /**
   * The event gate for issues and pull requests (#612). In order:
   *   1. The project rule's own filter (labels, state, author, and its
   *      `actions` list when it has one).
   *   2. Without a rule `actions` list, the channel's action list: so a
   *      rule that only says `requireLabels` does not let `closed`,
   *      `labeled` or `edited` through.
   *   3. A change one of AgentX's own accounts made starts nothing, unless
   *      it opened or reopened the thread.
   * Adding `triggerLabel` skips steps 2 and 3 (#1719).
   * Before all of them: a thread carrying the no-wake label starts
   * nothing.
   * True when the event may start a run; every drop is logged with why.
   */
  private gateEvent(what: string, input: {
    action: string
    senderLogin?: string
    /** The label added, on `labeled`. */
    label?: string
    ruleActions?: string[]
    defaultActions: readonly string[]
    settingName: "issueActions" | "pullRequestActions"
    decision?: import("@/projects/rules").FilterDecision
    /** The issue's or PR's labels, for the no-wake label. */
    labels?: string[]
    /** The debounce key: a run held for it is dropped on no-wake. */
    pendingKey?: string
  }): boolean {
    const noWake = noWakeLabelIn(input.labels, this.config.noWakeLabel)
    if (noWake) {
      const key = input.pendingKey ?? ""
      const held = this.pending.get(key)
      if (held) {
        clearTimeout(held.timer)
        this.pending.delete(key)
      }
      this.log(`${what} skipped: "${input.action}" on a thread labelled "${noWake}" (channels.github.noWakeLabel)${held ? `; held ${held.actions.join(", ")} dropped` : ""}`)
      return false
    }
    if (input.decision && !input.decision.allow) {
      this.log(`${what} dropped by rule: ${input.decision.reason}`)
      return false
    }
    // Adding the trigger label is an explicit ask, like an @-mention (#1719):
    // the action lists and the own-change check do not apply to it.
    const triggerLabel = this.config.triggerLabel ?? GITHUB_EVENT_DEFAULTS.triggerLabel
    if (input.action === "labeled" && triggerLabel && input.label?.toLowerCase() === triggerLabel.toLowerCase()) return true
    if (!input.ruleActions?.length && !input.defaultActions.includes(input.action)) {
      this.log(`${what} skipped: action="${input.action}" not in channels.github.${input.settingName}=${JSON.stringify(input.defaultActions)} (a project rule's actions list replaces it)`)
      return false
    }
    const ignoreOwn = this.config.ignoreOwnChanges ?? GITHUB_EVENT_DEFAULTS.ignoreOwnChanges
    const sender = input.senderLogin
    if (ignoreOwn && sender && !ALWAYS_COUNTED_ACTIONS.has(input.action) && (this.postsAs(sender) || this.isBotUser(sender))) {
      this.log(`${what} skipped: "${input.action}" by ${sender}, an account AgentX posts with (channels.github.ignoreOwnChanges)`)
      return false
    }
    return true
  }

  /**
   * Hold a run for the debounce window so the events one issue or PR
   * raises in a burst (opened, then labeled, then assigned) start one run
   * with the latest state (#612). A later event replaces the held one and
   * restarts the window; the run names every action it collapsed. With a
   * window of 0 the run starts now.
   */
  private scheduleDispatch(key: string, action: string, build: (actions: string[]) => Promise<IncomingMessage>): void {
    const seconds = this.config.debounceSeconds ?? GITHUB_EVENT_DEFAULTS.debounceSeconds
    if (!(seconds > 0)) {
      this.dispatch(build([action]))
      return
    }
    const held = this.pending.get(key)
    if (held) clearTimeout(held.timer)
    const actions = [...(held?.actions ?? []), action]
    const timer = setTimeout(() => {
      this.pending.delete(key)
      this.dispatch(build(actions))
    }, seconds * 1000)
    timer.unref?.()
    this.pending.set(key, { timer, actions, build })
    this.log(`${key}: ${held ? `${actions.join(", ")} held as one run` : `"${action}" held`} for ${seconds}s (channels.github.debounceSeconds)`)
  }

  private dispatch(message: Promise<IncomingMessage>): void {
    message.then((incoming) => this.handler?.(incoming)).catch(e => this.log(`Error handling GitHub event: ${e.message}`))
  }

  private async handlePush(event: GitHubPushEvent): Promise<void> {
    if (!this.handler) return

    const repo = event.repository.full_name
    const ref = event.ref
    const commits = event.commits || []
    if (commits.length === 0) return

    const agentId = this.resolveAgent(repo)
    const mapping = agentId ? this.config.agentMappings?.find(m => m.agentId === agentId) : undefined

    const commitSummary = commits.slice(0, 5).map(c =>
      `  - ${c.message.split("\n")[0]} (${c.author?.name || c.author?.username || ""})`
    ).join("\n")

    const incoming: IncomingMessage = {
      id: `push-${commits[0]?.id?.slice(0, 8) || Date.now()}`,
      channel: "github",
      accountId: "default",
      sender: {
        id: `${repo}:push:${ref}`,
        name: event.pusher.name,
        username: event.pusher.name,
      },
      text: `[GitHub Push] ${repo} ref:${ref}\n${commits.length} commit(s):\n${commitSummary}`,
      timestamp: new Date(),
      raw: event,
      resolvedAgent: agentId,
      preferNode: mapping?.node,
    }

    this.handler(incoming).catch(e => this.log(`Error handling push: ${e.message}`))
  }

  /** A completed workflow run (#2102). A failure on a PR is held for the
   *  window with the other red runs of its commit, then wakes the agent
   *  that owns the PR (ciWake) once for that commit. A repeated delivery is
   *  dropped. A success resets the PR's count once every run of the PR's
   *  head commit is green and that commit woke nothing. check_suite and check_run stay unhandled. */
  private async handleWorkflowRun(event: GitHubWorkflowRunEvent): Promise<void> {
    const run = event.workflow_run
    if (event.action !== "completed" || !run) return
    const repo = event.repository.full_name
    if (this.ciFix.repeat(`github:${repo}:run:${run.id}:${run.run_attempt ?? 1}`)) {
      this.log(`[github] workflow run ${run.id} attempt ${run.run_attempt ?? 1} on ${repo} delivered again, dropped`)
      return
    }
    try {
      await this.workflowRunCompleted(event, run)
    } finally {
      try {
        this.workflowRunListener?.({ repo, sha: run.head_sha })
      } catch (e: any) {
        this.log(`[github] workflow run listener failed: ${e?.message ?? e}`)
      }
    }
  }

  private async workflowRunCompleted(event: GitHubWorkflowRunEvent, run: NonNullable<GitHubWorkflowRunEvent["workflow_run"]>): Promise<void> {
    const repo = event.repository.full_name
    const prs = run.pull_requests ?? []
    if (run.conclusion === "success") {
      const reviewer = this.config.ci?.reviewer
      for (const pr of prs) {
        const key = ciFixKey("github", repo, pr.number)
        const fix = this.ciFix.has(key)
        // A wait already running on this commit, a commit already reviewed,
        // or one that needs no wait needs no second look (#2368 C1, C2).
        const wait = !!reviewer && !this.reviewWait.settled(key, run.head_sha)
        if (!fix && !wait) continue
        // Only the PR's head commit resets, and one green workflow is not
        // a green commit: another may be red.
        const head = pr.head?.sha ?? (await this.pullRequestInfo(repo, pr.number))?.headSha
        if (!head || head !== run.head_sha || !await this.commitGreen(repo, run.head_sha)) continue
        if (fix) {
          const reset = this.ciFix.green(key, run.head_sha, head)
          this.log(`[github] workflow run ${run.id} passed on ${repo}#${pr.number} (${run.head_sha}): ${reset ? "count reset" : "count kept"}`)
        }
        if (wait) await this.reviewWaitStart(repo, pr.number, run.head_sha, event)
      }
      return
    }
    if (run.conclusion !== "failure" || !this.handler) return
    if (prs.length === 0) {
      this.log(`[github] workflow run ${run.id} on ${repo} failed with no pull request, no wake`)
      return
    }
    for (const pr of prs) {
      const key = ciFixKey("github", repo, pr.number)
      const status = this.ciFix.red(key, run.head_sha, { id: run.id, name: run.name, url: run.html_url },
        (sha, failures) => this.ciWake(repo, pr.number, sha, run.head_branch, failures, event))
      this.log(`[github] workflow run ${run.id} failed on ${repo}#${pr.number} (${run.head_sha}): ${status}`)
    }
  }

  /** The CI fix wake of one PR commit: the agent from the PR body's AgentX
   *  marker, else from the open request of its `agentx/issue-<n>` branch,
   *  else nobody and one note. Never the route agent or the author. */
  private async ciWake(repo: string, number: number, sha: string, runBranch: string, failures: CiFailedRun[], event: GitHubWorkflowRunEvent): Promise<void> {
    const key = ciFixKey("github", repo, number)
    const chatId = `${repo}:pull:${number}`
    const pr = await this.pullRequestInfo(repo, number)
    const noWake = noWakeLabelIn(pr?.labels, this.config.noWakeLabel)
    if (noWake) {
      this.log(`[github] ${chatId}: CI failed on ${sha}, no wake: the PR is labelled "${noWake}" (channels.github.noWakeLabel)`)
      return
    }
    const branch = pr?.headRef ?? runBranch
    // A fork PR's body and branch are the fork author's to write: no agent
    // owns it. GitHub repository names compare case-insensitively.
    // PR unreadable: the run's head_repository, where null (a deleted fork)
    // is still a fork, as in pullRequestInfo (#2130).
    const runHead = event.workflow_run.head_repository
    const headRepo = pr ? pr.headRepo : runHead === null ? null : runHead?.full_name
    const fromFork = headRepo === null || (typeof headRepo === "string" && headRepo.toLowerCase() !== repo.toLowerCase())
    const owner = fromFork ? undefined : ciOwner({
      body: pr?.body,
      branch,
      agentForIssue: (n) => this.config.ciAgentForIssue?.(repo, n),
      knownAgentIds: this.config.knownAgentIds,
      isKnownAgent: this.config.ciKnownAgent,
    })
    if (!owner) {
      if (!pr) { this.log(`[github] ${chatId}: CI failed on ${sha}, PR unreadable and no owner from its branch, no wake`); return }
      this.log(fromFork
        ? `[github] ${chatId}: CI failed on ${sha}, the PR comes from a fork (${headRepo ?? "deleted"}), no agent owns it, no wake`
        : `[github] ${chatId}: CI failed on ${sha}, no agent owns the PR (no marker, no agentx/issue-<n> request), no wake`)
      if (this.ciFix.noOwnerNoteOnce(key)) {
        await this.send({ channel: "github", chatId, text: ciNoOwnerNote(sha) })
          .catch((e: Error) => this.log(`[github] CI no-owner note on ${chatId} failed: ${e.message}`))
      }
      return
    }
    const agentId = owner.agentId
    const cap = this.config.ci?.fixAttempts ?? CI_FIX_ATTEMPTS_DEFAULT
    const decision = this.ciFix.claim(key, {
      provider: "github", repo, number, sha, agentId,
      url: pr?.url ?? `https://github.com/${repo}/pull/${number}`,
      ...(pr?.title ? { title: stripAgentxMarkers(pr.title) } : {}),
    })
    if (decision.action === "note") {
      this.log(`[github] ${chatId}: CI still red after ${decision.count} tries, asking a person`)
      await this.send({ channel: "github", chatId, text: ciStillRedNote(decision.count, sha), agentId })
        .catch((e: Error) => this.log(`[github] CI still-red note on ${chatId} failed: ${e.message}`))
      this.ciStillRedOut(key)
      return
    }
    if (decision.action === "silent") {
      this.log(`[github] ${chatId}: CI failed on ${sha}, no wake (ci.fixAttempts ${cap}, ${decision.count} tries)`)
      return
    }

    const mapping = this.config.agentMappings?.find((m) => m.agentId === agentId)
    const list = failures.map((f) => `  - "${f.name}": ${f.url}`).join("\n")
    const what = failures.length === 1 ? `workflow "${failures[0].name}" failed` : `${failures.length} workflows failed`
    const author = pr?.author
    const incoming: IncomingMessage = {
      id: `workflow-run-${failures[0].id}-${number}`,
      channel: "github",
      accountId: "default",
      sender: { id: chatId, name: author ?? "github", username: author ?? "github" },
      text: `[GitHub PR #${number} CI FAILED] ${repo}: ${what}\n` +
        `Failed runs:\n${list}\nBranch: ${branch}\nCommit: ${sha}\n` +
        `\nPlease fix CI on this PR's branch (${branch}) and push. (CI fix attempt ${decision.count} of ${cap} on this PR.)`,
      timestamp: new Date(),
      raw: event,
      resolvedAgent: agentId,
      preferNode: mapping?.node,
    }
    this.log(`[github] CI failed on ${chatId} (${failures.length} run(s), ${sha}) -> agent "${agentId}" (${owner.via})`)
    void Promise.resolve().then(() => this.handler?.(incoming))
      .catch((e: Error) => this.log(`Error handling workflow run: ${e?.message ?? e}`))
  }

  /** A PR's head commit is all green: its review wait starts, when an agent
   *  owns the PR and it is not a release or fork PR (#2227). */
  private async reviewWaitStart(repo: string, number: number, sha: string, event: GitHubWorkflowRunEvent): Promise<void> {
    const key = ciFixKey("github", repo, number)
    const pr = await this.pullRequestInfo(repo, number)
    if (!pr || pr.headSha !== sha) return
    if (isReleasePr(pr.title, pr.headRef)) return this.reviewWait.skip(key, sha)
    // A draft is not asking for a review yet (#2368).
    if (pr.draft) return
    if (noWakeLabelIn(pr.labels, this.config.noWakeLabel)) return
    const fromFork = pr.headRepo === null || (typeof pr.headRepo === "string" && pr.headRepo.toLowerCase() !== repo.toLowerCase())
    if (fromFork) return this.reviewWait.skip(key, sha)
    const owner = ciOwner({
      body: pr.body,
      branch: pr.headRef ?? event.workflow_run.head_branch,
      agentForIssue: (n) => this.config.ciAgentForIssue?.(repo, n),
      knownAgentIds: this.config.knownAgentIds,
      isKnownAgent: this.config.ciKnownAgent,
    })
    if (!owner) return this.reviewWait.skip(key, sha)
    if (await this.hasReview(repo, number)) { this.reviewWait.reviewed(key, sha); return }
    const started = this.reviewWait.green(key, {
      repo, number, sha, greenAt: new Date().toISOString(), owner: owner.agentId,
      url: pr.url ?? `https://github.com/${repo}/pull/${number}`,
      ...(pr.title ? { title: stripAgentxMarkers(pr.title) } : {}),
    })
    if (started) this.log(`[github] ${repo}#${number} all green on ${sha}, no review yet: review wait started (owner ${owner.agentId})`)
  }

  /** True when the PR has a submitted review already. Unreadable: false. */
  private async hasReview(repo: string, number: number): Promise<boolean> {
    const reviews = await this.ciRead<Array<{ state?: string }>>(repo, `pulls/${number}/reviews?per_page=100`)
    return Array.isArray(reviews) && reviews.some((r) => r.state && r.state !== "PENDING")
  }

  /** A submitted review ends the PR's review wait (#2227). */
  private reviewSeen(event: GitHubPRReviewEvent): void {
    if (event.action !== "submitted" || !event.pull_request) return
    const key = ciFixKey("github", event.repository.full_name, event.pull_request.number)
    const sha = event.review?.commit_id ?? event.pull_request.head?.sha
    if (this.reviewWait.reviewed(key, sha)) this.log(`[github] ${key}: review by ${event.review?.user?.login ?? "?"}, review wait ended`)
  }

  /** A PR comment signed by the reviewer agent, from an account AgentX posts
   *  with, ends the wait: agent reviews are often comments (#2227). */
  private async reviewCommentSeen(event: GitHubIssueCommentEvent): Promise<void> {
    const reviewer = this.config.ci?.reviewer
    if (!reviewer || event.action !== "created" || !event.issue?.pull_request) return
    if (!this.postsAs(event.comment?.user?.login ?? "")) return
    if (detectAgentxMarker(event.comment?.body) !== reviewer) return
    const repo = event.repository.full_name
    const key = ciFixKey("github", repo, event.issue.number)
    // The comment carries no commit: a running wait gives it, else the PR's
    // head now, so a green that comes after the comment starts no wait.
    const sha = this.reviewWait.has(key) ? null : (await this.pullRequestInfo(repo, event.issue.number))?.headSha
    if (this.reviewWait.reviewed(key, sha)) this.log(`[github] ${key}: ${reviewer} commented, review wait ended`)
    else if (sha) this.log(`[github] ${key}: ${reviewer} commented on ${sha}, no review wait for it`)
  }

  /** Send the review-wait wakes that are due (#2227). */
  async reviewTick(now = Date.now()): Promise<ReviewWaitDue[]> {
    const reviewer = this.config.ci?.reviewer
    if (!reviewer || !this.handler) return []
    const due = this.reviewWait.due(now)
    for (const d of due) {
      const agentId = d.kind === "reviewer" ? reviewer : d.entry.owner
      const chatId = `${d.entry.repo}:pull:${d.entry.number}`
      const mapping = this.config.agentMappings?.find((m) => m.agentId === agentId)
      const incoming: IncomingMessage = {
        id: `review-wait-${d.kind}-${d.entry.repo}-${d.entry.number}-${d.entry.sha}`,
        channel: "github",
        accountId: "default",
        sender: { id: chatId, name: "github", username: "github" },
        text: d.kind === "reviewer" ? reviewWakeText(d.entry, d.minutes) : reviewOwnerText(d.entry, d.minutes, reviewer),
        timestamp: new Date(now),
        raw: { reviewWait: d },
        resolvedAgent: agentId,
        preferNode: mapping?.node,
      }
      this.log(`[github] ${chatId}: green ${d.minutes} min with no review -> ${d.kind} "${agentId}"`)
      await Promise.resolve(this.handler(incoming)).catch((e: Error) => this.log(`[github] review-wait wake on ${chatId} failed: ${e?.message ?? e}`))
    }
    return due
  }

  /** Hand the saved still-red details to the daemon (#2212). */
  private ciStillRedOut(key: string): void {
    const red = this.ciFix.stillRed(key)
    if (!red || !this.config.onCiStillRed) return
    try { this.config.onCiStillRed(red) } catch (e: any) { this.log(`[github] CI still-red step on ${key} failed: ${e?.message ?? e}`) }
  }

  /** A PR's body, head branch and commit, author and labels; the
   *  workflow_run payload carries only its number and head. */
  private async pullRequestInfo(repo: string, number: number): Promise<{ body?: string; headRef?: string; headSha?: string; author?: string; labels?: unknown[]; headRepo?: string | null; title?: string; url?: string; draft?: boolean } | undefined> {
    const data = await this.ciRead<{ body?: string | null; head?: { ref?: string; sha?: string; repo?: { full_name?: string } | null }; user?: { login?: string }; labels?: unknown[]; title?: string; html_url?: string; draft?: boolean }>(repo, `pulls/${number}`)
    // head.repo is null when the fork was deleted: still a fork.
    const headRepo = data?.head?.repo === null ? null : data?.head?.repo?.full_name
    return data ? { body: data.body ?? undefined, headRef: data.head?.ref, headSha: data.head?.sha, author: data.user?.login, labels: data.labels, headRepo, title: data.title, url: data.html_url, draft: data.draft === true } : undefined
  }

  /** Every workflow run of `sha` finished green (skipped and neutral count
   *  as green). Unreadable: false, so the count stays. */
  private async commitGreen(repo: string, sha: string): Promise<boolean> {
    const data = await this.ciRead<{ workflow_runs?: Array<{ status?: string; conclusion?: string | null }> }>(repo, `actions/runs?head_sha=${sha}&per_page=100`)
    const runs = data?.workflow_runs
    if (!runs) return false
    return runs.every((r) => r.status === "completed" && ["success", "skipped", "neutral"].includes(r.conclusion ?? ""))
  }

  private async ciRead<T>(repo: string, path: string): Promise<T | undefined> {
    const token = await this.getTokenForRepo(repo)
    try {
      const res = await fetch(`https://api.github.com/repos/${repo}/${path}`, {
        headers: {
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          Accept: "application/vnd.github+json",
          "User-Agent": "AgentX",
        },
      })
      if (!res.ok) { this.log(`[github] ${repo} ${path} read failed (${res.status})`); return undefined }
      return await res.json() as T
    } catch (e: any) {
      this.log(`[github] ${repo} ${path} read error: ${e.message}`)
      return undefined
    }
  }

  // --- Helpers ---

  /** The agent routed for a repository, if any. */
  agentFor(repo: string): string | undefined {
    return this.resolveAgent(repo)
  }

  /** True for a login AgentX posts with (its App bot, a PAT owner, a
   *  mapped agent account): PRs it opens are agent PRs. Other bots, such
   *  as a dependency updater, are not. */
  isAgentLogin(login: string): boolean {
    return this.postsAs(login) || this.isBotUser(login)
  }

  /** A comment, review or review comment starts a run only when it
   *  @-mentions the repo's agent: its id, a `mentions` handle or a GitHub
   *  login it posts with (#1719). A plain comment starts nothing, not even
   *  a follow-up to an open cloud session. */
  private mentionGate(agentId: string | undefined, body: string | undefined, what: string): boolean {
    if (!agentId) return false
    const mapping = this.config.agentMappings?.find((m) => m.agentId === agentId)
    const handles = [agentId, ...(this.agentMentions?.(agentId) ?? []), ...(mapping?.githubUsernames ?? [])]
      .map((h) => h.trim().replace(/^@?/, "@"))
      .filter((h) => h.length > 1)
    if (mentionsAgent(body, handles)) return true
    this.log(`[github] ${what} skipped: it does not @-mention ${agentId} (${handles.join(", ")})`)
    return false
  }

  private resolveAgent(repo: string): string | undefined {
    for (const route of this.config.routes) {
      if (route.repo === repo || route.repo === "*") {
        return route.agent
      }
    }
    return undefined
  }

  /** True for a login AgentX posts with (App bot, a PAT owner, a
   *  configured githubUsernames entry — the loop guard's list — or a
   *  login a mesh peer posts with). */
  postsAs(login: string): boolean {
    const lc = login.toLowerCase()
    if (this.postingLogins.has(lc)) return true
    if (this.peerPostingLogins?.().some((u) => u.toLowerCase() === lc)) return true
    return mappedForgeUsernames(this.config.agentMappings, "githubUsernames").some((u) => u.toLowerCase() === lc)
  }

  private isBotUser(username: string): boolean {
    return this.botUsernames.has(username.toLowerCase())
  }

  private getAgentToken(agentId?: string): string | undefined {
    if (!agentId || !this.config.agentMappings?.length) return undefined
    const mapping = this.config.agentMappings.find(m => m.agentId === agentId)
    if (!mapping) return undefined
    return this.resolveToken(mapping.token, mapping.tokenFile)
  }

  private resolveToken(token?: string, tokenFile?: string): string | undefined {
    if (token) return token
    if (tokenFile) {
      try {
        return readFileSync(tokenFile, "utf-8").trim().split("\n")[0].trim()
      } catch (e: any) {
        this.log(`Failed to read token file ${tokenFile}: ${e.message}`)
      }
    }
    return undefined
  }

  private verifySignature(payload: string, signature?: string): boolean {
    if (!signature || !this.config.webhookSecret) return false
    const expected = Buffer.from("sha256=" + createHmac("sha256", this.config.webhookSecret).update(payload).digest("hex"))
    const given = Buffer.from(signature)
    return given.length === expected.length && timingSafeEqual(given, expected)
  }

  private async reactToComment(repo: string, commentId: number): Promise<void> {
    const token = await this.getTokenForRepo(repo)
    if (!token) return
    try {
      await fetch(`https://api.github.com/repos/${repo}/issues/comments/${commentId}/reactions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
          Accept: "application/vnd.github+json",
          "User-Agent": "AgentX",
        },
        body: JSON.stringify({ content: "eyes" }),
      })
    } catch { /* best effort */ }
  }

  // --- GitHub App auth ---

  /**
   * Get a valid token for a given repo.
   * Prefers GitHub App installation token, falls back to PAT.
   */
  async getTokenForRepo(repo?: string): Promise<string | undefined> {
    if (this.appPrivateKey && this.config.appId && repo) {
      const token = await this.getInstallationToken(repo)
      if (token) return token
    }
    return this.globalToken
  }

  /**
   * Generate a JWT signed with the GitHub App private key.
   * Valid for 10 minutes (GitHub's max).
   */
  private generateAppJWT(): string {
    const now = Math.floor(Date.now() / 1000)
    const payload = {
      iat: now - 60,      // issued at (60s clock skew buffer)
      exp: now + 600,     // expires in 10 min
      iss: this.config.clientId || String(this.config.appId),
    }

    // Build JWT manually (header.payload.signature)
    const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT" })).toString("base64url")
    const body = Buffer.from(JSON.stringify(payload)).toString("base64url")
    const unsigned = `${header}.${body}`

    const sign = createSign("RSA-SHA256")
    sign.update(unsigned)
    const signature = sign.sign(this.appPrivateKey!, "base64url")

    return `${unsigned}.${signature}`
  }

  /**
   * Get an installation access token for a repo.
   * Caches tokens until they expire (1 hour).
   */
  private async getInstallationToken(repo: string): Promise<string | undefined> {
    // Check cache
    const cached = this.installationTokens.get(repo)
    if (cached && cached.expiresAt > Date.now() + 60000) {
      return cached.token
    }

    try {
      const jwt = this.generateAppJWT()

      // Find installation for this repo
      const installRes = await fetch(`https://api.github.com/repos/${repo}/installation`, {
        headers: {
          Authorization: `Bearer ${jwt}`,
          Accept: "application/vnd.github+json",
          "User-Agent": "AgentX",
        },
      })
      if (!installRes.ok) {
        this.log(`GitHub App not installed on ${repo}: ${installRes.status}`)
        return undefined
      }
      const install = await installRes.json() as any

      // Create installation access token
      const tokenRes = await fetch(`https://api.github.com/app/installations/${install.id}/access_tokens`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${jwt}`,
          Accept: "application/vnd.github+json",
          "User-Agent": "AgentX",
        },
      })
      if (!tokenRes.ok) {
        this.log(`Failed to get installation token for ${repo}: ${tokenRes.status}`)
        return undefined
      }
      const tokenData = await tokenRes.json() as any
      const expiresAt = new Date(tokenData.expires_at).getTime()

      this.installationTokens.set(repo, { token: tokenData.token, expiresAt })
      this.log(`Got installation token for ${repo} (expires: ${tokenData.expires_at})`)
      return tokenData.token
    } catch (e: any) {
      this.log(`Installation token error for ${repo}: ${e.message}`)
      return undefined
    }
  }
}
