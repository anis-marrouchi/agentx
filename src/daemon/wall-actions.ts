import { randomUUID } from "crypto"
import { redactSecrets } from "@/agents/memory-trust"
import type { InboxContext } from "@/approvals/inbox"
import { requestStoreFor } from "@/approvals/inbox"
import { summarize } from "@/requests/card-view"
import { readRequestSettings } from "@/requests/settings"
import { COMMENT_MAX, DIFF_BATCH_MAX, OPEN_STATES, TEXT_MAX } from "@/requests/store"
import { agentsOf, handleRequestsPanel, REQUESTS_PANEL_PREFIX } from "./requests-panel"
import { HUB_NAME } from "./ui/hub-name"
import { diffCommentsMessage, diffTarget, handleWallDiff, handleWallDiffFile, parseDiffComments, shaOf, WALL_DIFF_FILE_PATH, WALL_DIFF_PATH, type WallDiffDeps } from "./wall-diff"

// --- What the owner does from a Wall post (#1316) ---
//
// The Wall reads; these are its only writes, each one the owner's, each
// behind the owner-only guard (isWallWrite below, #1454) and the dashboard
// token gate (board-dashboard.ts mounts them below both):
//
//   POST /api/admin/wall/comment      {id, text}  a comment on a post. It goes
//        to the agent that has the task now exactly as a reply from the
//        Approvals page or the Desk does (requests-panel.ts "reply"): the
//        request is handed back to it with the words, and the daemon's
//        requests check starts its turn within a minute. The comment is
//        also kept on the request, so it shows in the post's thread. On a
//        closed post (#1355) the comment opens it again, in progress, and
//        the agent picks it up the same way.
//   GET  /api/admin/wall/diff?id=<post>[&pr=<ref>]  the post's PRs or MRs
//        and one's diff (#2102, wall-diff.ts). A read, beside the Space read.
//   GET  /api/admin/wall/diff-file?id=<post>&path=<file>[&pr=<ref>]  one
//        file the PR changes, whole, at its head: the Hub's File tab
//        (#2101 R15, wall-diff.ts). A read.
//   POST /api/admin/wall/diff-comments  {id, pr?, headSha?, comments: [{file, side, line, text, code?}]}
//        line comments from the post's Diff view (#2102, wall-diff.ts): one
//        message naming the pull or merge request and the commit read, each
//        comment in order, handed to the agent exactly as a comment is, up
//        to DIFF_BATCH_MAX characters. moved: true when the head moved.
//   POST /api/admin/wall/post         {agent, text}  a new post (#1355): the
//        owner gives an agent of this node a task from the Wall's composer.
//        It opens as a request owed to the owner, and the requests check
//        gives it to the agent as a new turn within a minute.
//   POST /api/admin/wall/call         {id}  the agent that has the task now
//        calls the owner on AgentX Voice about it (the daemon's
//        POST /calls/owner, with the operator key). Or {agent} (#1355): that
//        agent of this node calls, from its agent page.
//   GET  /api/admin/wall/space        the talk running on this computer,
//        its transcript redacted
//   POST /api/admin/wall/space        {id, agent, with, topic, context?}
//        a Space: two agents talk about the post out loud on this
//        computer's speakers (the daemon's talk mode, POST /talk)
//   POST /api/admin/wall/space/say    {text}  the owner's words into it
//   POST /api/admin/wall/space/stop   end it
//   POST /api/admin/wall/budget       {scope, id?, monthlyUsd, warnRatio?}
//        a monthly budget from the Cost page (#1423): the same handler as
//        POST /api/admin/budgets in board-dashboard.ts, here so the guard
//        keeps it the owner's
//   POST /api/admin/wall/decide       {key, action, …}  an answer on Needs
//        you or on a post (#1440): the body and handler of POST
//        /api/admin/approvals/decide (approvals-panel.ts)
//   POST /api/admin/wall/decide/popup {key}  show it on the Mac: POST
//        /api/admin/approvals/popup
//   POST /api/admin/wall/review/approve {msgHash}  decide a pending review
//   POST /api/admin/wall/review/reject  {msgHash}  (#1440): the graph
//        page's /api/admin/graph/classifications/approve|reject
//        (graph-panel.ts). These answers sit here so the guard keeps them
//        the owner's (#1454); the old routes stay for /approvals and /graph.
//   POST /api/admin/wall/request/reply   {id, text}
//   POST /api/admin/wall/request/handoff {id, agentId, note?}
//   POST /api/admin/wall/request/close   {id, action: done|drop}  a request
//        on Needs you (#1440): the Open requests calls of /approvals
//        (requests-panel.ts), under the same guard.
//   GET  /api/admin/wall/run-on?id=<post>  where a post's issue runs and
//        the nodes it can run on (#2104): the daemon's GET /issue-run-on
//        (issue-run-on.ts), {current, stale, choices}
//   POST /api/admin/wall/run-on {id, node}  run the issue on that node,
//        or with node "local" bring it back to this Mac: the daemon's
//        POST /issue-run-on, which checks the move first
//
// A comment and a call go to the node that keeps the post (the client
// sends the post's peer, and the dashboard proxy forwards). A Space always
// runs on this computer: its agents may live on mesh peers, and their
// voices play here, where the owner listens.

export const WALL_ACTIONS_PREFIX = "/api/admin/wall"
export const WALL_COMMENT_PATH = `${WALL_ACTIONS_PREFIX}/comment`
export const WALL_DIFF_COMMENTS_PATH = `${WALL_ACTIONS_PREFIX}/diff-comments`
export const WALL_CALL_PATH = `${WALL_ACTIONS_PREFIX}/call`
export const WALL_POST_PATH = `${WALL_ACTIONS_PREFIX}/post`
export const WALL_SPACE_PATH = `${WALL_ACTIONS_PREFIX}/space`
export const WALL_BUDGET_PATH = `${WALL_ACTIONS_PREFIX}/budget`
/** POST {name, repos[], agents[]}: add a project (#2454, wall-project-settings.ts). */
export const WALL_PROJECT_PATH = `${WALL_ACTIONS_PREFIX}/project`
export const WALL_DECIDE_PATH = `${WALL_ACTIONS_PREFIX}/decide`
export const WALL_DECIDE_POPUP_PATH = `${WALL_DECIDE_PATH}/popup`
export const WALL_REVIEW_PATH = `${WALL_ACTIONS_PREFIX}/review`
export const WALL_REQUEST_PATH = `${WALL_ACTIONS_PREFIX}/request`
export const WALL_RUN_ON_PATH = `${WALL_ACTIONS_PREFIX}/run-on`

/** The Approvals or graph route a Wall answer is served by, or null (#1440). */
export function wallAnswerRoute(method: string, path: string): string | null {
  if (method !== "POST") return null
  if (path === WALL_DECIDE_PATH) return "/api/admin/approvals/decide"
  if (path === WALL_DECIDE_POPUP_PATH) return "/api/admin/approvals/popup"
  if (path === `${WALL_REVIEW_PATH}/approve`) return "/api/admin/graph/classifications/approve"
  if (path === `${WALL_REVIEW_PATH}/reject`) return "/api/admin/graph/classifications/reject"
  for (const act of ["reply", "handoff", "close"]) {
    if (path === `${WALL_REQUEST_PATH}/${act}`) return `/api/admin/approvals/requests/${act}`
  }
  return null
}

// Settings on the Wall (#1428) writes under the prefix too, so the guard
// keeps it the owner's. Each route is the classic /admin call of the same
// name with /wall/settings taken out, served by the same handler
// (admin-panel.ts), so no settings logic changes:
//   POST   /api/admin/wall/settings/org/hold               {agent, paused}
//   POST   /api/admin/wall/settings/org/chart              one org chart change (#1678)
//   POST   /api/admin/wall/settings/agents                 a new agent
//   PATCH  /api/admin/wall/settings/agents                 {id, patch}
//   DELETE /api/admin/wall/settings/agents                 {id}
//   POST   /api/admin/wall/settings/agents/access          {id, access}
//   POST   /api/admin/wall/settings/agents/integrations    add one
//   DELETE /api/admin/wall/settings/agents/integrations    remove one
//   POST   /api/admin/wall/settings/agents/test            a test drive
//   PUT    /api/admin/wall/settings/files                  save a file
//   POST   /api/admin/wall/settings/files/skill            add a skill
//   DELETE /api/admin/wall/settings/files/skill            delete a skill
//   POST   /api/admin/wall/settings/wiki/curator           the wiki curator
//   POST   /api/admin/wall/settings/crons                  a new schedule
//   DELETE /api/admin/wall/settings/crons                  {id}
//   POST   /api/admin/wall/settings/crons/preview          {schedule}: its next runs
//   POST   /api/admin/wall/settings/webhooks               a new webhook
//   PATCH  /api/admin/wall/settings/webhooks               {id, patch}
//   DELETE /api/admin/wall/settings/webhooks               {id}
//   POST   /api/admin/wall/settings/webhooks/triggers      {id, triggers?, defaultWorkflow?}
//   POST|PATCH|DELETE /api/admin/wall/settings/channels/telegram, POST …/telegram/toggle
//   POST|DELETE /api/admin/wall/settings/channels/email, POST …/email/toggle
//   POST   /api/admin/wall/settings/channels/{slack,discord,gitlab}[/toggle]
//   POST   /api/admin/wall/settings/agent/<id>/handovers   hand a chat over
//   DELETE /api/admin/wall/settings/agent/<id>/handovers   release one
// (those two are the classic agent page's, served by agent-panel.ts)
//   POST|DELETE /api/admin/wall/settings/mesh/peers, POST …/mesh/toggle, …/mesh/health
//   POST|DELETE /api/admin/wall/settings/business/{orgchart,project,client,contact}
//   POST|DELETE /api/admin/wall/settings/boards, …/boards/columns
//   POST|DELETE /api/admin/wall/settings/actions, POST …/actions/run
//   POST|DELETE /api/admin/wall/settings/tokens               mint, revoke
//   POST   /api/admin/wall/settings/screen, …/wiki-notes      screen capture, wiki notes
//   POST   /api/admin/wall/settings/config/raw                agentx.json itself
//   POST   /api/admin/wall/settings/approvals/settings        approvals (approvals-panel.ts)
//   POST   /api/admin/wall/settings/approvals/requests/settings  requests (requests-panel.ts)
//   POST   /api/admin/wall/settings/guests/<id>/<pause|resume|end>  a guest grant (wallGuestsTarget)
//   POST   /api/admin/wall/settings/hub-layout                  simple or full, item switches (#2226 S1)
//   POST   /api/admin/wall/settings/voice/settings, …/voice/key, …/voice/test, …/voice/provider-key, …/voice/stt-models  voice engine and provider, keys, Qwen test and speech model download (#2796, #2859, #3908)
//   POST   /api/admin/wall/settings/decisions/settings, …/decisions/key, …/decisions/test  who decides what, a service's key, a test question (#3962)
export const WALL_SETTINGS_PREFIX = `${WALL_ACTIONS_PREFIX}/settings`
const WALL_SETTINGS_WRITES = new Set([
  "POST /org/hold", "POST /org/chart", "POST /agents", "PATCH /agents", "DELETE /agents", "POST /agents/access",
  "POST /agents/integrations", "DELETE /agents/integrations", "POST /agents/test",
  "PUT /files", "POST /files/skill", "DELETE /files/skill", "POST /wiki/curator",
  // Phase 2: Schedules and Webhooks.
  "POST /crons", "DELETE /crons", "POST /crons/preview",
  "POST /webhooks", "PATCH /webhooks", "DELETE /webhooks", "POST /webhooks/triggers",
  // Phase 2: Channels.
  "POST /channels/telegram", "PATCH /channels/telegram", "DELETE /channels/telegram", "POST /channels/telegram/toggle",
  "POST /channels/email", "DELETE /channels/email", "POST /channels/email/toggle",
  "POST /channels/slack", "POST /channels/slack/toggle", "POST /channels/discord", "POST /channels/discord/toggle",
  "POST /channels/gitlab", "POST /channels/gitlab/toggle",
  // Phase 2: WhatsApp (sweep, watched chats) and Inbox (notification routing).
  "POST /channels/whatsapp/ingest", "POST /whatsapp-triage", "POST /whatsapp-triage/rules", "PATCH /whatsapp-triage/rules", "DELETE /whatsapp-triage/rules",
  "POST /notifications",
  // Phase 3: Mesh, Business, Boards, Actions, Tokens, Screen capture, wiki
  // notes and Advanced (agentx.json itself), then the approval and request
  // settings that /approvals had (served by approvals-panel.ts).
  "POST /mesh/peers", "DELETE /mesh/peers", "POST /mesh/toggle", "POST /mesh/health",
  "POST /business/orgchart", "DELETE /business/orgchart", "POST /business/project", "DELETE /business/project",
  "POST /business/client", "DELETE /business/client", "POST /business/contact", "DELETE /business/contact",
  "POST /boards", "DELETE /boards", "POST /boards/columns", "DELETE /boards/columns",
  "POST /actions", "DELETE /actions", "POST /actions/run",
  "POST /tokens", "DELETE /tokens", "POST /screen", "POST /wiki-notes", "POST /config/raw",
  "POST /approvals/settings", "POST /approvals/requests/settings",
  // The Hub's layout (#2226 S1).
  "POST /hub-layout",
  // Settings › Voice (#2796): the voice settings and the Qwen Live key;
  // each provider's key (#2859); a language's speech model (#3908).
  "POST /voice/settings", "POST /voice/key", "POST /voice/test", "POST /voice/provider-key", "POST /voice/stt-models",
  // The orb's and Lumen's switches there (#3962).
  "POST /voice/switches",
  // Settings › Decisions (#3962).
  "POST /decisions/settings", "POST /decisions/key", "POST /decisions/test",
])
/** Settings reads that are the owner's alone: the handler refuses anyone
 *  else (admin-panel.ts, `owner`), since a GET is not under the write guard. */
const WALL_SETTINGS_OWNER_READS = new Set([
  // The senders a Telegram bot refused lately (#2487 C1).
  "GET /channels/telegram/blocked",
])
/** An agent's handovers, written from its Handovers tab (agent-panel.ts's id shape). */
const WALL_SETTINGS_HANDOVERS = /^\/agent\/[a-z0-9][a-z0-9_-]*\/handovers$/

/** Settings › Guests (#1449): POST …/settings/guests/<id>/<pause|resume|end>
 *  stands for the classic /guests page's POST /api/guests/<id>/<op>, which the
 *  dashboard forwards to the daemon's /mesh/guests. Returns that path, or null. */
export function wallGuestsTarget(method: string, path: string): string | null {
  const m = method === "POST" && path.match(/^\/api\/admin\/wall\/settings\/guests\/([^/]+)\/(pause|resume|end)$/)
  return m ? `/api/guests/${m[1]}/${m[2]}` : null
}

/** The classic /api/admin path a Settings write stands for, or null when it
 *  is not one of them. */
export function wallSettingsTarget(method: string, path: string): string | null {
  if (!path.startsWith(`${WALL_SETTINGS_PREFIX}/`)) return null
  const rest = path.slice(WALL_SETTINGS_PREFIX.length)
  if (WALL_SETTINGS_WRITES.has(`${method} ${rest}`) || WALL_SETTINGS_OWNER_READS.has(`${method} ${rest}`)) return `/api/admin${rest}`
  return (method === "POST" || method === "DELETE") && WALL_SETTINGS_HANDOVERS.test(rest) ? `/api/admin${rest}` : null
}

const AGENT_RE = /^[A-Za-z0-9_.:-]{1,64}$/
const TOPIC_MAX = 200
const CONTEXT_MAX = 1500
/** The longest reason a call carries (calls/service REASON_MAX). */
const REASON_MAX = 200

export type Reply = { status: number; body: unknown }

export interface WallActionDeps {
  /** Where the requests live: this node's folder. */
  inbox: InboxContext
  /** A call to this node's daemon, with the dashboard's token and the
   *  operator key. */
  daemon: (method: "GET" | "POST", path: string, body?: unknown) => Promise<Reply>
  now?: () => number
  /** The Diff view's reads (#2102, wall-diff.ts). Null: no requests here. */
  diff?: WallDiffDeps | null
}

/** A write on the Wall (#1454): any method but a read under its prefix.
 *  Every one is the owner's, so board-dashboard.ts refuses it without the
 *  owner's token (wallOwnerOk) before any route or the peer proxy sees it.
 *  A new Wall write goes under this prefix and is guarded by that alone;
 *  test/wall-owner-guard.test.ts fails for one that does not. */
export function isWallWrite(method: string, path: string): boolean {
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") return false
  return path === WALL_ACTIONS_PREFIX || path.startsWith(`${WALL_ACTIONS_PREFIX}/`)
}

/** Is this one of the Wall's write routes, or the Space or diff read? */
export function isWallActionPath(path: string): boolean {
  return path === WALL_COMMENT_PATH || path === WALL_DIFF_PATH || path === WALL_DIFF_FILE_PATH || path === WALL_DIFF_COMMENTS_PATH || path === WALL_POST_PATH || path === WALL_CALL_PATH || path === WALL_SPACE_PATH || path.startsWith(`${WALL_SPACE_PATH}/`) ||
    path === WALL_RUN_ON_PATH
}

const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "")

/** The talk view with what agents said passed through redactSecrets. */
export function redactTalk(view: unknown): unknown {
  if (!view || typeof view !== "object") return view
  const v = view as Record<string, unknown>
  const out: Record<string, unknown> = { ...v }
  if (Array.isArray(v.transcript)) {
    out.transcript = v.transcript.map((t: any) => ({ name: String(t?.name ?? ""), text: redactSecrets(String(t?.text ?? "")) }))
  }
  if (typeof v.saying === "string") out.saying = redactSecrets(v.saying)
  if (typeof v.goal === "string") out.goal = redactSecrets(v.goal)
  return out
}

/** A comment on a post, from the Wall (#1316): the agent that has it now
 *  gets the words as a reply from the Approvals page or the Desk would give
 *  them, and they stay in the post's thread. On a closed post (#1355) it
 *  opens the post again. Wall comments and diff comments (#2102) both
 *  go through here. */
async function commentOnPost(id: string, text: string, deps: WallActionDeps, now: number, max?: number): Promise<Reply> {
  const store = requestStoreFor(deps.inbox)
  const r = store?.get(id)
  if (!store || !r || r.state === "candidate") return { status: 404, body: { error: `no post "${id}" on this computer` } }
  // A comment on a closed post opens it again for its agent (#1355).
  if (!(OPEN_STATES as readonly string[]).includes(r.state)) {
    if (!readRequestSettings(deps.inbox.configPath).enabled) {
      return { status: 409, body: { error: "Requests are off on this computer, so nothing would give the agent the comment." } }
    }
    if (!store.reopen(id, text, now, max)) return { status: 409, body: { error: `${id} changed while sending; try again` } }
    store.comment(id, `wc-${now}-${randomUUID().slice(0, 8)}`, text, now, max)
    return { status: 200, body: { ok: true, agentId: r.agentId, reopened: true, message: `Sent to ${r.agentId}: the post was ${r.state}, so it opens again, and its answer shows in the thread.` } }
  }
  // The same reply the Approvals page and the Desk send.
  const sent = await handleRequestsPanel("POST", `${REQUESTS_PANEL_PREFIX}/reply`, { id, text }, { ...deps.inbox, now, ...(max ? { textMax: max } : {}) })
  if (sent.status !== 200) return sent
  store.comment(id, `wc-${now}-${randomUUID().slice(0, 8)}`, text, now, max)
  return { status: 200, body: { ok: true, agentId: r.agentId, message: `Sent to ${r.agentId}: it goes on with this post within a minute, and its answer shows in the thread.` } }
}

export async function handleWallAction(method: string, path: string, body: Record<string, unknown>, deps: WallActionDeps): Promise<Reply | null> {
  if (!isWallActionPath(path)) return null
  const now = deps.now?.() ?? Date.now()

  if (path === WALL_COMMENT_PATH) {
    if (method !== "POST") return { status: 405, body: { error: "POST" } }
    const id = str(body.id)
    const text = str(body.text)
    if (!id || !text) return { status: 400, body: { error: "send { id, text }" } }
    if (text.length > COMMENT_MAX) return { status: 400, body: { error: `the comment is longer than ${COMMENT_MAX} characters` } }
    return commentOnPost(id, text, deps, now)
  }

  if (path === WALL_DIFF_COMMENTS_PATH) {
    if (method !== "POST") return { status: 405, body: { error: "POST" } }
    const id = str(body.id)
    if (!id) return { status: 400, body: { error: "send { id, comments }" } }
    const parsed = parseDiffComments(body.comments)
    if ("error" in parsed) return { status: 400, body: { error: parsed.error } }
    const t = await diffTarget(id, str(body.pr), deps.diff)
    if ("status" in t) return t
    if (!t.pick) return { status: 400, body: { error: "No pull or merge request names this issue yet" } }
    // The head now, against the one the lines were read at: unknown when
    // the forge does not answer, and then nothing is said about a move.
    const head = shaOf((await deps.diff!.forge.pull(t.pick.home).catch(() => null))?.headSha)
    const read = shaOf(body.headSha) ?? head
    const moved = !!(read && head && read !== head)
    const text = diffCommentsMessage(t.pick.home, parsed.comments, { commit: read, movedTo: moved ? head : null })
    if (text.length > DIFF_BATCH_MAX) return { status: 400, body: { error: `the comments come to more than ${DIFF_BATCH_MAX} characters together; send fewer at a time` } }
    const sent = await commentOnPost(id, text, deps, now, DIFF_BATCH_MAX)
    return sent.status === 200 && moved ? { status: 200, body: { ...(sent.body as object), moved: true, headSha: head } } : sent
  }

  if (path === WALL_DIFF_PATH) {
    if (method !== "GET") return { status: 405, body: { error: "GET" } }
    return handleWallDiff(body, deps.diff)
  }

  if (path === WALL_DIFF_FILE_PATH) {
    if (method !== "GET") return { status: 405, body: { error: "GET" } }
    return handleWallDiffFile(body, deps.diff)
  }

  if (path === WALL_POST_PATH) {
    if (method !== "POST") return { status: 405, body: { error: "POST" } }
    const agentId = str(body.agent)
    const text = str(body.text)
    if (!AGENT_RE.test(agentId) || !text) return { status: 400, body: { error: "send { agent, text }" } }
    if (text.length > TEXT_MAX) return { status: 400, body: { error: `the post is longer than ${TEXT_MAX} characters` } }
    const agent = agentsOf(deps.inbox.configPath).find((a) => a.id === agentId)
    if (!agent) return { status: 404, body: { error: `"${agentId}" is not an agent on this computer` } }
    // The agent is told by the requests check, which is off with the feature.
    if (!readRequestSettings(deps.inbox.configPath).enabled) {
      return { status: 409, body: { error: "Requests are off on this computer, so nothing would give the agent the post." } }
    }
    const store = requestStoreFor(deps.inbox)
    if (!store) return { status: 503, body: { error: "the requests store is not available" } }
    const id = `wp-${now}-${randomUUID().slice(0, 8)}`
    store.addWallPost({ id, agentId, text, now })
    return { status: 200, body: { ok: true, id, agentId, message: `Posted: ${agent.name} gets it within a minute, and its answer shows on the post.` } }
  }

  if (path === WALL_CALL_PATH) {
    if (method !== "POST") return { status: 405, body: { error: "POST" } }
    const id = str(body.id)
    const agentId = str(body.agent)
    if (!id && agentId) {
      const agent = AGENT_RE.test(agentId) ? agentsOf(deps.inbox.configPath).find((a) => a.id === agentId) : null
      if (!agent) return { status: 404, body: { error: `"${agentId}" is not an agent on this computer` } }
      return deps.daemon("POST", "/calls/owner", { agentId, reason: `The owner called from the ${HUB_NAME}` })
    }
    if (!id) return { status: 400, body: { error: "send { id } or { agent }" } }
    const store = requestStoreFor(deps.inbox)
    const r = store?.get(id)
    if (!store || !r || r.state === "candidate") return { status: 404, body: { error: `no post "${id}" on this computer` } }
    const about = (r.headline ?? summarize(r.text, 140)).replace(/\s+/g, " ").trim()
    const reason = `${HUB_NAME} post ${id}: ${about}`.slice(0, REASON_MAX)
    return deps.daemon("POST", "/calls/owner", { agentId: r.agentId, reason })
  }

  // Where a post's issue runs (#2104): the daemon checks and moves it.
  if (path === WALL_RUN_ON_PATH) {
    if (method === "GET") {
      const id = str((body as Record<string, unknown>).id)
      if (!id) return { status: 400, body: { error: "send ?id=<post>" } }
      return deps.daemon("GET", `/issue-run-on?id=${encodeURIComponent(id)}`)
    }
    if (method !== "POST") return { status: 405, body: { error: "GET or POST" } }
    const id = str(body.id)
    const drop = str(body.dropLeftBehind)
    if (id && drop) {
      if (!AGENT_RE.test(drop)) return { status: 400, body: { error: "dropLeftBehind: a mesh node's name" } }
      return deps.daemon("POST", "/issue-run-on", { id, dropLeftBehind: drop, by: "owner" })
    }
    const node = str(body.node)
    if (!id || !node) return { status: 400, body: { error: "send { id, node }" } }
    if (!AGENT_RE.test(node)) return { status: 400, body: { error: "node: a mesh node's name, \"local\" or \"default\"" } }
    // A forced move (#2104 Q4) carries the owner's confirm: the offline node's name.
    const force = body.force === true ? { force: true, confirm: str(body.confirm) } : {}
    return deps.daemon("POST", "/issue-run-on", { id, node, by: "owner", ...force })
  }

  // The Space: talk mode, on this computer.
  if (path === WALL_SPACE_PATH && method === "GET") {
    const r = await deps.daemon("GET", "/talk")
    return { status: r.status, body: redactTalk(r.body) }
  }
  if (path === WALL_SPACE_PATH && method === "POST") {
    const agent = str(body.agent)
    const other = str(body.with)
    const topic = str(body.topic).replace(/\s+/g, " ").slice(0, TOPIC_MAX)
    if (!AGENT_RE.test(agent) || !AGENT_RE.test(other)) return { status: 400, body: { error: "send { agent, with }: two agent ids" } }
    if (agent === other) return { status: 400, body: { error: "pick another agent to talk with" } }
    if (!topic) return { status: 400, body: { error: "send { topic }: what the post is about" } }
    const id = str(body.id)
    const context = redactSecrets([
      id ? `This talk is about ${HUB_NAME} post ${id}.` : "",
      str(body.context).slice(0, CONTEXT_MAX),
    ].filter(Boolean).join("\n"))
    const r = await deps.daemon("POST", "/talk", { agents: [agent, other], topic, context, maxTurns: 10 })
    return { status: r.status, body: redactTalk(r.body) }
  }
  if (path === `${WALL_SPACE_PATH}/say`) {
    if (method !== "POST") return { status: 405, body: { error: "POST" } }
    const text = str(body.text).slice(0, 1000)
    if (!text) return { status: 400, body: { error: "send { text }" } }
    return deps.daemon("POST", "/voice/door", { text })
  }
  if (path === `${WALL_SPACE_PATH}/stop`) {
    if (method !== "POST") return { status: 405, body: { error: "POST" } }
    return deps.daemon("POST", "/talk/stop", {})
  }
  return { status: 404, body: { error: "not found" } }
}
